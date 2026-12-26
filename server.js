
require("dotenv").config();

const express = require("express");
const path = require("path");
const crypto = require("crypto");
const { SmartAPI, WebSocketV2 } = require("smartapi-javascript");

const app = express();
const PORT = Number(process.env.PORT) || 10000;

const PROJECT = "AARADHYA TRADING";
const VERSION = "10.0.0";

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

const REQUIRED_ENV = [
  "ANGEL_API_KEY",
  "ANGEL_CLIENT_ID",
  "ANGEL_PIN",
  "ANGEL_TOTP_SECRET"
];

const markets = {
  "NIFTY 50": {
    exchangeType: 1,
    token: "99926000"
  },
  "BANKNIFTY": {
    exchangeType: 1,
    token: "99926009"
  },
  "SENSEX": {
    exchangeType: 3,
    token: "99919000"
  }
};

const marketFeed = {};

for (const name of Object.keys(markets)) {
  marketFeed[name] = {
    name,
    token: markets[name].token,
    connected: false,
    ltp: null,
    previousClose: null,
    change: null,
    changePercent: null,
    lastUpdate: null,
    ticks: [],
    signal: "WAIT",
    signalReason: "Waiting for live market data"
  };
}

let smartApi = null;
let webSocket = null;
let loginConnected = false;
let websocketConnected = false;
let lastError = null;
let lastLogin = null;
let reconnectTimer = null;
let shuttingDown = false;

// ------------------------------
// TOTP GENERATOR
// ------------------------------

function base32Decode(input) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const clean = String(input).toUpperCase().replace(/[^A-Z2-7]/g, "");

  let bits = "";

  for (const char of clean) {
    const value = alphabet.indexOf(char);

    if (value < 0) {
      throw new Error("Invalid TOTP secret");
    }

    bits += value.toString(2).padStart(5, "0");
  }

  const bytes = [];

  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(parseInt(bits.slice(i, i + 8), 2));
  }

  return Buffer.from(bytes);
}

function generateTOTP(secret) {
  const key = base32Decode(secret);
  const counter = Math.floor(Date.now() / 1000 / 30);

  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));

  const hash = crypto
    .createHmac("sha1", key)
    .update(message)
    .digest();

  const offset = hash[hash.length - 1] & 0x0f;

  const binary =
    ((hash[offset] & 0x7f) << 24) |
    ((hash[offset + 1] & 0xff) << 16) |
    ((hash[offset + 2] & 0xff) << 8) |
    (hash[offset + 3] & 0xff);

  return String(binary % 1000000).padStart(6, "0");
}

// ------------------------------
// SIGNAL CALCULATION
// ------------------------------

function calculateEMA(values, period) {
  if (values.length < period) return null;

  const multiplier = 2 / (period + 1);

  let ema = values
    .slice(0, period)
    .reduce((sum, value) => sum + value, 0) / period;

  for (let i = period; i < values.length; i++) {
    ema = values[i] * multiplier + ema * (1 - multiplier);
  }

  return ema;
}

function calculateSignal(market) {
  const prices = market.ticks;

  if (prices.length < 21) {
    market.signal = "WAIT";
    market.signalReason = "Collecting live price data";
    return;
  }

  const ema9 = calculateEMA(prices, 9);
  const ema21 = calculateEMA(prices, 21);

  if (ema9 === null || ema21 === null) return;

  const difference = ((ema9 - ema21) / ema21) * 100;

  if (difference > 0.025) {
    market.signal = "BUY";
    market.signalReason = "EMA 9 above EMA 21";
  } else if (difference < -0.025) {
    market.signal = "SELL";
    market.signalReason = "EMA 9 below EMA 21";
  } else {
    market.signal = "WAIT";
    market.signalReason = "No clear EMA trend";
  }

  market.ema9 = Number(ema9.toFixed(2));
  market.ema21 = Number(ema21.toFixed(2));
}

// ------------------------------
// PROCESS LIVE TICKS
// ------------------------------

function processTick(raw) {
  try {
    const tick = typeof raw === "string" ? JSON.parse(raw) : raw;

    if (!tick || typeof tick !== "object") return;

    const token = String(
      tick.token ||
      tick.symbolToken ||
      tick.symboltoken ||
      ""
    );

    const marketName = Object.keys(markets).find(
      name => markets[name].token === token
    );

    if (!marketName) return;

    const market = marketFeed[marketName];

    let rawPrice =
      tick.last_traded_price ??
      tick.lastTradedPrice ??
      tick.ltp;

    if (rawPrice === undefined || rawPrice === null) return;

    let price = Number(rawPrice);

    if (!Number.isFinite(price) || price <= 0) return;

    // SmartAPI WebSocket LTP is normally in paise.
    // Avoid dividing an already converted price again.
    if (price > 100000) {
      price = price / 100;
    }

    market.ltp = Number(price.toFixed(2));
    market.lastUpdate = new Date().toISOString();
    market.connected = true;

    const closeValue =
      tick.close ??
      tick.close_price ??
      tick.closePrice;

    if (closeValue !== undefined && closeValue !== null) {
      let close = Number(closeValue);

      if (Number.isFinite(close) && close > 0) {
        if (close > 100000) close /= 100;
        market.previousClose = Number(close.toFixed(2));
      }
    }

    if (market.previousClose) {
      market.change = Number(
        (market.ltp - market.previousClose).toFixed(2)
      );

      market.changePercent = Number(
        ((market.change / market.previousClose) * 100).toFixed(2)
      );
    }

    market.ticks.push(market.ltp);

    if (market.ticks.length > 200) {
      market.ticks.shift();
    }

    calculateSignal(market);

  } catch (error) {
    console.error("Tick processing error:", error.message);
  }
}

// ------------------------------
// WEBSOCKET CONNECTION
// ------------------------------

async function connectWebSocket(sessionData) {
  try {
    if (webSocket) {
      try {
        webSocket.close();
      } catch (_) {}
    }

    const jwtToken = sessionData.jwtToken;
    const feedToken = sessionData.feedToken;

    if (!jwtToken || !feedToken) {
      throw new Error("JWT token or Feed token missing");
    }

    webSocket = new WebSocketV2({
      jwttoken: jwtToken,
      apikey: process.env.ANGEL_API_KEY,
      clientcode: process.env.ANGEL_CLIENT_ID,
      feedtype: feedToken
    });

    webSocket.on("tick", processTick);

    webSocket.on("error", error => {
      websocketConnected = false;
      lastError = "WebSocket: " + (error.message || "Connection error");
      console.error(lastError);
    });

    await webSocket.connect();

    websocketConnected = true;
    lastError = null;

    const subscription = {
      correlationID: "AARADHYA100",
      action: 1,
      mode: 3,
      exchangeType: 1,
      tokens: ["99926000", "99926009"]
    };

    webSocket.fetchData(subscription);

    // SENSEX uses BSE cash exchange.
    webSocket.fetchData({
      correlationID: "AARADHYA101",
      action: 1,
      mode: 3,
      exchangeType: 3,
      tokens: ["99919000"]
    });

    console.log("AARADHYA WebSocket connected");
    console.log("Subscribed to NIFTY, BANKNIFTY and SENSEX");

  } catch (error) {
    websocketConnected = false;
    lastError = error.message || "WebSocket connection failed";
    console.error("WebSocket error:", lastError);

    scheduleReconnect();
  }
}

// ------------------------------
// RECONNECT
// ------------------------------

function scheduleReconnect() {
  if (shuttingDown || reconnectTimer) return;

  reconnectTimer = setTimeout(async () => {
    reconnectTimer = null;
    await startAngelConnection();
  }, 30000);

  if (reconnectTimer.unref) reconnectTimer.unref();
}

// ------------------------------
// ANGEL ONE LOGIN
// ------------------------------

async function startAngelConnection() {
  try {
    if (shuttingDown) return;

    const missing = REQUIRED_ENV.filter(
      key => !process.env[key]
    );

    if (missing.length) {
      loginConnected = false;
      lastError = "Missing environment variables: " + missing.join(", ");
      console.error(lastError);
      return;
    }

    console.log("Connecting to Angel One SmartAPI...");

    smartApi = new SmartAPI({
      api_key: process.env.ANGEL_API_KEY
    });

    const totp = generateTOTP(
      process.env.ANGEL_TOTP_SECRET
    );

    const response = await smartApi.generateSession(
      process.env.ANGEL_CLIENT_ID,
      process.env.ANGEL_PIN,
      totp
    );

    if (!response || response.status !== true || !response.data) {
      throw new Error(
        response?.message || "Angel One login unsuccessful"
      );
    }

    const sessionData = response.data;

    if (!sessionData.jwtToken || !sessionData.feedToken) {
      throw new Error("Login response missing session tokens");
    }

    loginConnected = true;
    lastLogin = new Date().toISOString();
    lastError = null;

    console.log("Angel One login successful");

    await connectWebSocket(sessionData);

  } catch (error) {
    loginConnected = false;
    websocketConnected = false;

    lastError = error.message || "Angel One authentication failed";

    console.error("Angel One login error:", lastError);

    scheduleReconnect();
  }
}

// ------------------------------
// API ENDPOINTS
// ------------------------------

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.get("/api", (req, res) => {
  res.json({
    status: "online",
    project: PROJECT,
    version: VERSION,
    message: "AARADHYA TRADING API"
  });
});

app.get("/api/status", (req, res) => {
  res.json({
    status: "online",
    project: PROJECT,
    version: VERSION,
    mode: "READ_ONLY",
    dataMode: websocketConnected ? "LIVE_DATA" : "LIVE_DATA_NOT_CONNECTED",
    markets: Object.keys(markets),
    loginConnected,
    liveDataConnected: websocketConnected,
    randomPricesEnabled: false,
    demoPricesEnabled: false,
    realOrdersEnabled: false,
    lastLogin,
    lastError
  });
});

app.get("/api/provider-status", (req, res) => {
  res.json({
    provider: "ANGEL ONE SMARTAPI",
    connected: websocketConnected,
    loginConnected,
    websocketConnected,
    lastLogin,
    lastError
  });
});

app.get("/api/market", (req, res) => {
  res.json({
    connected: websocketConnected,
    markets: marketFeed
  });
});

app.get("/api/market-data", (req, res) => {
  res.json({
    connected: websocketConnected,
    data: marketFeed
  });
});

app.get("/api/signals", (req, res) => {
  const signals = {};

  for (const name of Object.keys(marketFeed)) {
    const market = marketFeed[name];

    signals[name] = {
      signal: market.signal,
      price: market.ltp,
      reason: market.signalReason,
      lastUpdate: market.lastUpdate
    };
  }

  res.json({
    project: PROJECT,
    mode: "READ_ONLY",
    signals
  });
});

app.get("/api/health", (req, res) => {
  res.json({
    status: "OK",
    uptime: process.uptime(),
    memory: process.memoryUsage().rss
  });
});

// ------------------------------
// SERVER START
// ------------------------------

const server = app.listen(PORT, "0.0.0.0", () => {
  console.log("--------------------------------");
  console.log(PROJECT + " V" + VERSION);
  console.log("Server running on port " + PORT);
  console.log("Mode: READ ONLY");
  console.log("Real orders: DISABLED");
  console.log("--------------------------------");

  startAngelConnection();
});

// ------------------------------
// SAFE SHUTDOWN
// ------------------------------

function shutdown() {
  shuttingDown = true;

  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  if (webSocket) {
    try {
      webSocket.close();
    } catch (_) {}
  }

  server.close(() => process.exit(0));

  setTimeout(() => process.exit(0), 5000).unref();
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
