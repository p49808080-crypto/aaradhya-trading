
require("dotenv").config();

const express = require("express");
const path = require("path");
const crypto = require("crypto");
const os = require("os");
const { SmartAPI, WebSocketV2 } = require("smartapi-javascript");

const app = express();
const PORT = Number(process.env.PORT) || 10000;

const PROJECT = "AARADHYA TRADING";
const VERSION = "11.0.0";

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

const markets = {
  "NIFTY 50": { exchangeType: 1, token: "99926000" },
  "BANKNIFTY": { exchangeType: 1, token: "99926009" },
  "SENSEX": { exchangeType: 3, token: "99919000" }
};

const feed = {};

for (const name of Object.keys(markets)) {
  feed[name] = {
    name,
    token: markets[name].token,
    price: null,
    previousClose: null,
    change: null,
    changePercent: null,
    signal: "WAIT",
    reason: "Waiting for live data",
    lastUpdate: null,
    connected: false,
    ticks: []
  };
}

let loginConnected = false;
let websocketConnected = false;
let lastLogin = null;
let lastError = null;
let lastErrorCode = null;
let smartApi = null;
let socket = null;
let reconnectTimer = null;
let reconnectDelay = 30000;
let stopped = false;
let loginInProgress = false;

// ---------------------------
// TOTP
// ---------------------------

function makeTOTP(secret) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const clean = secret.toUpperCase().replace(/[^A-Z2-7]/g, "");

  let bits = "";

  for (const char of clean) {
    const value = alphabet.indexOf(char);
    if (value < 0) throw new Error("Invalid TOTP secret");
    bits += value.toString(2).padStart(5, "0");
  }

  const bytes = [];

  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(parseInt(bits.slice(i, i + 8), 2));
  }

  const key = Buffer.from(bytes);
  const counter = Buffer.alloc(8);

  counter.writeBigUInt64BE(
    BigInt(Math.floor(Date.now() / 30000))
  );

  const hash = crypto
    .createHmac("sha1", key)
    .update(counter)
    .digest();

  const offset = hash[hash.length - 1] & 15;

  const binary =
    ((hash[offset] & 127) << 24) |
    ((hash[offset + 1] & 255) << 16) |
    ((hash[offset + 2] & 255) << 8) |
    (hash[offset + 3] & 255);

  return String(binary % 1000000).padStart(6, "0");
}

// ---------------------------
// ERROR HANDLING
// ---------------------------

function safeError(error) {
  const response = error?.response?.data;

  lastErrorCode =
    response?.errorcode ||
    response?.errorCode ||
    null;

  lastError =
    response?.message ||
    error?.message ||
    "Unknown Angel One error";

  console.error("ANGEL ERROR:", {
    message: lastError,
    errorcode: lastErrorCode,
    httpStatus: error?.response?.status
  });
}

// ---------------------------
// EMA SIGNAL
// ---------------------------

function ema(values, period) {
  if (values.length < period) return null;

  const multiplier = 2 / (period + 1);

  let result = values
    .slice(0, period)
    .reduce((a, b) => a + b, 0) / period;

  for (let i = period; i < values.length; i++) {
    result =
      values[i] * multiplier +
      result * (1 - multiplier);
  }

  return result;
}

function updateSignal(market) {
  if (market.ticks.length < 21) {
    market.signal = "WAIT";
    market.reason = "Collecting live prices";
    return;
  }

  const fast = ema(market.ticks, 9);
  const slow = ema(market.ticks, 21);

  if (fast === null || slow === null) return;

  const difference = ((fast - slow) / slow) * 100;

  if (difference > 0.025) {
    market.signal = "BUY";
    market.reason = "EMA 9 above EMA 21";
  } else if (difference < -0.025) {
    market.signal = "SELL";
    market.reason = "EMA 9 below EMA 21";
  } else {
    market.signal = "WAIT";
    market.reason = "No clear trend";
  }

  market.ema9 = Number(fast.toFixed(2));
  market.ema21 = Number(slow.toFixed(2));
}

// ---------------------------
// WEBSOCKET TICK
// ---------------------------

function handleTick(data) {
  try {
    const tick =
      typeof data === "string" ?
      JSON.parse(data) : data;

    const token = String(
      tick.token ||
      tick.symbolToken ||
      tick.symboltoken ||
      ""
    );

    const name = Object.keys(markets).find(
      key => markets[key].token === token
    );

    if (!name) return;

    let price = Number(
      tick.last_traded_price ??
      tick.lastTradedPrice ??
      tick.ltp
    );

    if (!Number.isFinite(price) || price <= 0) return;

    // SmartAPI prices are generally paise.
    if (price > 100000) price /= 100;

    const market = feed[name];

    market.price = Number(price.toFixed(2));
    market.lastUpdate = new Date().toISOString();
    market.connected = true;

    const close = Number(
      tick.close ?? tick.close_price ?? tick.closePrice
    );

    if (Number.isFinite(close) && close > 0) {
      market.previousClose = close > 100000 ?
        close / 100 : close;
    }

    if (market.previousClose) {
      market.change = Number(
        (market.price - market.previousClose).toFixed(2)
      );

      market.changePercent = Number(
        (market.change / market.previousClose * 100).toFixed(2)
      );
    }

    market.ticks.push(market.price);

    if (market.ticks.length > 200) {
      market.ticks.shift();
    }

    updateSignal(market);

  } catch (error) {
    console.error("TICK ERROR:", error.message);
  }
}

// ---------------------------
// WEBSOCKET
// ---------------------------

async function connectSocket(session) {
  try {
    socket = new WebSocketV2({
      jwttoken: session.jwtToken,
      apikey: process.env.ANGEL_API_KEY,
      clientcode: process.env.ANGEL_CLIENT_ID,
      feedtype: session.feedToken
    });

    socket.on("tick", handleTick);

    socket.on("error", error => {
      websocketConnected = false;
      safeError(error);
      scheduleReconnect();
    });

    socket.on("close", () => {
      websocketConnected = false;

      for (const market of Object.values(feed)) {
        market.connected = false;
      }

      scheduleReconnect();
    });

    await socket.connect();

    websocketConnected = true;
    lastError = null;
    lastErrorCode = null;
    reconnectDelay = 30000;

    socket.fetchData({
      correlationID: "AARADHYA001",
      action: 1,
      mode: 1,
      exchangeType: 1,
      tokens: ["99926000", "99926009"]
    });

    socket.fetchData({
      correlationID: "AARADHYA002",
      action: 1,
      mode: 1,
      exchangeType: 3,
      tokens: ["99919000"]
    });

    console.log("ANGEL WEBSOCKET CONNECTED");
    console.log("MARKET SUBSCRIPTIONS SENT");

  } catch (error) {
    websocketConnected = false;
    safeError(error);
    scheduleReconnect();
  }
}

// ---------------------------
// LOGIN
// ---------------------------

async function startConnection() {
  if (stopped || loginInProgress) return;

  loginInProgress = true;

  try {
    const required = [
      "ANGEL_API_KEY",
      "ANGEL_CLIENT_ID",
      "ANGEL_PIN",
      "ANGEL_TOTP_SECRET"
    ];

    const missing = required.filter(
      key => !process.env[key]
    );

    if (missing.length) {
      throw new Error(
        "Missing environment variables: " + missing.join(", ")
      );
    }

    console.log("ANGEL LOGIN STARTED");

    smartApi = new SmartAPI({
      api_key: process.env.ANGEL_API_KEY
    });

    const totp = makeTOTP(
      process.env.ANGEL_TOTP_SECRET
    );

    let response;

    try {
      response = await smartApi.generateSession(
        process.env.ANGEL_CLIENT_ID,
        process.env.ANGEL_PIN,
        totp
      );
    } catch (error) {
      safeError(error);
      throw new Error("Angel SDK login request failed");
    }

    console.log("ANGEL LOGIN DIAGNOSTIC:", {
      status: response?.status,
      message: response?.message,
      errorcode: response?.errorcode,
      dataPresent: !!response?.data
    });

    if (!response || response.status !== true || !response.data) {
      lastErrorCode = response?.errorcode || null;
      lastError = response?.message || "Angel One login rejected";

      throw new Error(lastError);
    }

    const session = response.data;

    if (!session.jwtToken || !session.feedToken) {
      throw new Error("JWT or Feed Token missing in login response");
    }

    loginConnected = true;
    lastLogin = new Date().toISOString();
    lastError = null;
    lastErrorCode = null;

    console.log("ANGEL LOGIN SUCCESSFUL");

    await connectSocket(session);

  } catch (error) {
    loginConnected = false;
    websocketConnected = false;

    if (!lastError || lastError === "Angel One login rejected") {
      lastError = error.message;
    }

    console.error("ANGEL STARTUP ERROR:", lastError);
    scheduleReconnect();

  } finally {
    loginInProgress = false;
  }
}

// ---------------------------
// RECONNECT
// ---------------------------

function scheduleReconnect() {
  if (stopped || reconnectTimer) return;

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    startConnection();
  }, reconnectDelay);

  reconnectDelay = Math.min(reconnectDelay * 2, 300000);

  if (reconnectTimer.unref) {
    reconnectTimer.unref();
  }
}

// ---------------------------
// API
// ---------------------------

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.get("/api", (req, res) => {
  res.json({
    status: "online",
    project: PROJECT,
    version: VERSION
  });
});

app.get("/api/status", (req, res) => {
  res.json({
    status: "online",
    project: PROJECT,
    version: VERSION,
    mode: "READ_ONLY",
    dataMode: websocketConnected ?
      "LIVE_DATA" : "LIVE_DATA_NOT_CONNECTED",
    markets: Object.keys(markets),
    loginConnected,
    liveDataConnected: websocketConnected,
    randomPricesEnabled: false,
    demoPricesEnabled: false,
    realOrdersEnabled: false,
    lastLogin,
    lastError,
    lastErrorCode
  });
});

app.get("/api/provider-status", (req, res) => {
  res.json({
    provider: "ANGEL ONE SMARTAPI",
    connected: websocketConnected,
    loginConnected,
    websocketConnected,
    lastLogin,
    lastError,
    lastErrorCode
  });
});

app.get("/api/market-data", (req, res) => {
  res.json({
    connected: websocketConnected,
    data: feed
  });
});

app.get("/api/signals", (req, res) => {
  const signals = {};

  for (const name of Object.keys(feed)) {
    signals[name] = {
      price: feed[name].price,
      signal: feed[name].signal,
      reason: feed[name].reason,
      lastUpdate: feed[name].lastUpdate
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
    uptime: process.uptime()
  });
});

// ---------------------------
// SERVER
// ---------------------------

const server = app.listen(PORT, "0.0.0.0", () => {
  console.log("--------------------------------");
  console.log(PROJECT + " V" + VERSION);
  console.log("Server running on " + PORT);
  console.log("READ ONLY MODE");
  console.log("REAL ORDERS DISABLED");
  console.log("--------------------------------");

  startConnection();
});

// ---------------------------
// SHUTDOWN
// ---------------------------

function shutdown() {
  stopped = true;

  if (reconnectTimer) clearTimeout(reconnectTimer);

  if (socket) {
    try {
      socket.close();
    } catch (_) {}
  }

  server.close(() => process.exit(0));

  setTimeout(() => process.exit(0), 5000).unref();
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
