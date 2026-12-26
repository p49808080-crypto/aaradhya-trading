
require("dotenv").config();

const express = require("express");
const path = require("path");
const util = require("util");
const { SmartAPI, WebSocketV2 } = require("smartapi-javascript");
const { authenticator } = require("otplib");

const app = express();
const PORT = Number(process.env.PORT) || 10000;

const PROJECT = "AARADHYA TRADING";
const VERSION = "20.1.0";

app.use(express.json({ limit: "1mb" }));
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
    ema9: null,
    ema21: null,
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
let loginInProgress = false;
let stopped = false;
let socketGeneration = 0;

// ---------------------------
// SAFE ERROR DIAGNOSTICS
// ---------------------------

function safeError(error) {
  const responseData = error?.response?.data;

  lastErrorCode =
    responseData?.errorcode ||
    responseData?.errorCode ||
    error?.code ||
    null;

  lastError =
    responseData?.message ||
    error?.message ||
    "Unknown Angel One error";

  console.error("ANGEL ERROR DIAGNOSTIC:", {
    name: error?.name || null,
    message: lastError,
    code: lastErrorCode,
    httpStatus: error?.response?.status || null,
    responseType: typeof responseData,
    responseKeys:
      responseData && typeof responseData === "object"
        ? Object.keys(responseData)
        : [],
    networkCode: error?.cause?.code || null
  });
}

// ---------------------------
// EMA
// ---------------------------

function ema(values, period) {
  if (values.length < period) return null;

  const multiplier = 2 / (period + 1);

  let result =
    values.slice(0, period).reduce((a, b) => a + b, 0) /
    period;

  for (let i = period; i < values.length; i++) {
    result =
      values[i] * multiplier +
      result * (1 - multiplier);
  }

  return result;
}

// ---------------------------
// SIGNAL
// ---------------------------

function updateSignal(market) {
  if (market.ticks.length < 21) {
    market.signal = "WAIT";
    market.reason = "Collecting live price ticks";
    return;
  }

  const fast = ema(market.ticks, 9);
  const slow = ema(market.ticks, 21);

  if (fast === null || slow === null || slow === 0) return;

  market.ema9 = Number(fast.toFixed(2));
  market.ema21 = Number(slow.toFixed(2));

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
}

// ---------------------------
// TICK HANDLER
// ---------------------------

function handleTick(data) {
  try {
    let tick = data;

    if (typeof tick === "string") {
      tick = JSON.parse(tick);
    }

    if (Array.isArray(tick)) {
      tick.forEach(handleTick);
      return;
    }

    if (!tick || typeof tick !== "object") return;

    if (tick.data && typeof tick.data === "object") {
      tick = tick.data;
    }

    const token = String(
      tick.token ??
      tick.symbolToken ??
      tick.symboltoken ??
      tick.symbol_token ??
      ""
    );

    const name = Object.keys(markets).find(
      key => markets[key].token === token
    );

    if (!name) return;

    const rawPrice = Number(
      tick.last_traded_price ??
      tick.lastTradedPrice ??
      tick.ltp
    );

    if (!Number.isFinite(rawPrice) || rawPrice <= 0) return;

    const price = rawPrice > 100000
      ? rawPrice / 100
      : rawPrice;

    const market = feed[name];

    market.price = Number(price.toFixed(2));
    market.lastUpdate = new Date().toISOString();
    market.connected = true;

    const rawClose = Number(
      tick.close ??
      tick.close_price ??
      tick.closePrice
    );

    if (Number.isFinite(rawClose) && rawClose > 0) {
      market.previousClose = Number(
        (rawClose > 100000 ? rawClose / 100 : rawClose).toFixed(2)
      );
    }

    if (market.previousClose) {
      market.change = Number(
        (market.price - market.previousClose).toFixed(2)
      );

      market.changePercent = Number(
        (
          market.change /
          market.previousClose *
          100
        ).toFixed(2)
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
// SOCKET CLOSE
// ---------------------------

function closeSocket() {
  const oldSocket = socket;

  socket = null;
  websocketConnected = false;

  for (const market of Object.values(feed)) {
    market.connected = false;
  }

  if (oldSocket) {
    try {
      oldSocket.close();
    } catch (_) {}
  }
}

// ---------------------------
// WEBSOCKET
// ---------------------------

async function connectSocket(session) {
  const generation = ++socketGeneration;

  closeSocket();

  try {
    const newSocket = new WebSocketV2({
      jwttoken: session.jwtToken,
      apikey: process.env.ANGEL_API_KEY.trim(),
      clientcode: process.env.ANGEL_CLIENT_ID.trim(),
      feedtype: session.feedToken
    });

    socket = newSocket;

    newSocket.on("tick", handleTick);

    newSocket.on("open", () => {
      if (generation === socketGeneration) {
        console.log("ANGEL WEBSOCKET OPEN");
      }
    });

    newSocket.on("error", error => {
      if (generation !== socketGeneration) return;

      websocketConnected = false;
      safeError(error);
      scheduleReconnect();
    });

    newSocket.on("close", () => {
      if (generation !== socketGeneration) return;

      websocketConnected = false;

      for (const market of Object.values(feed)) {
        market.connected = false;
      }

      console.log("ANGEL WEBSOCKET CLOSED");
      scheduleReconnect();
    });

    console.log("ANGEL WEBSOCKET CONNECTING");

    await newSocket.connect();

    if (generation !== socketGeneration || stopped) {
      try {
        newSocket.close();
      } catch (_) {}
      return;
    }

    websocketConnected = true;
    lastError = null;
    lastErrorCode = null;
    reconnectDelay = 30000;

    console.log("ANGEL WEBSOCKET CONNECTED");

    newSocket.fetchData({
      correlationID: "AARADHYA001",
      action: 1,
      mode: 1,
      exchangeType: 1,
      tokens: ["99926000", "99926009"]
    });

    newSocket.fetchData({
      correlationID: "AARADHYA002",
      action: 1,
      mode: 1,
      exchangeType: 3,
      tokens: ["99919000"]
    });

    console.log("MARKET SUBSCRIPTIONS SENT");

  } catch (error) {
    if (generation !== socketGeneration) return;

    websocketConnected = false;
    safeError(error);
    closeSocket();
    scheduleReconnect();
  }
}

// ---------------------------
// ANGEL LOGIN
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
      key => !String(process.env[key] || "").trim()
    );

    if (missing.length) {
      throw new Error(
        "Missing environment variables: " + missing.join(", ")
      );
    }

    console.log("ANGEL LOGIN STARTED");

    const apiKey = process.env.ANGEL_API_KEY.trim();
    const clientId = process.env.ANGEL_CLIENT_ID.trim();
    const pin = process.env.ANGEL_PIN.trim();

    const secret = process.env.ANGEL_TOTP_SECRET
      .replace(/\s+/g, "")
      .toUpperCase();

    authenticator.options = {
      step: 30,
      digits: 6
    };

    const totp = authenticator.generate(secret);

    smartApi = new SmartAPI({
      api_key: apiKey
    });

    let response;

    try {
      response = await smartApi.generateSession(
        clientId,
        pin,
        totp
      );
    } catch (error) {
      safeError(error);
      throw new Error("Angel One SDK login request failed");
    }

    console.log("ANGEL RESPONSE TYPE:", typeof response);

    console.log(
      "ANGEL RESPONSE CLASS:",
      response?.constructor?.name || "unknown"
    );

    console.log(
      "ANGEL RESPONSE PROPERTIES:",
      response && typeof response === "object"
        ? Object.getOwnPropertyNames(response)
        : []
    );

    console.log(
      "ANGEL RESPONSE INSPECT:",
      util.inspect(response, {
        depth: 3,
        colors: false,
        maxArrayLength: 10
      })
    );

    if (
      !response ||
      typeof response !== "object" ||
      Array.isArray(response) ||
      Object.keys(response).length === 0
    ) {
      lastError = "Angel SDK returned an empty response";
      lastErrorCode = null;

      console.error(
        "ANGEL EMPTY RESPONSE: SDK did not provide login details."
      );

      throw new Error(lastError);
    }

    console.log("ANGEL LOGIN DIAGNOSTIC:", {
      status: response.status,
      message: response.message,
      errorcode: response.errorcode || response.errorCode || null,
      dataPresent: !!response.data
    });

    if (response.status !== true || !response.data) {
      lastErrorCode =
        response.errorcode ||
        response.errorCode ||
        null;

      lastError =
        response.message ||
        "Angel One login rejected";

      throw new Error(lastError);
    }

    const session = response.data;

    if (!session.jwtToken || !session.feedToken) {
      throw new Error(
        "JWT or Feed Token missing in login response"
      );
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

  console.log(
    "ANGEL RECONNECT SCHEDULED:",
    reconnectDelay / 1000,
    "seconds"
  );

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    startConnection();
  }, reconnectDelay);

  reconnectDelay = Math.min(
    reconnectDelay * 2,
    300000
  );

  if (reconnectTimer.unref) {
    reconnectTimer.unref();
  }
}

// ---------------------------
// API ROUTES
// ---------------------------

app.get("/", (req, res) => {
  res.sendFile(
    path.join(__dirname, "public", "index.html")
  );
});

app.get("/api", (req, res) => {
  res.json({
    status: "online",
    project: PROJECT,
    version: VERSION
  });
});

app.get("/api/health", (req, res) => {
  res.json({
    status: "OK",
    uptime: process.uptime()
  });
});

app.get("/api/status", (req, res) => {
  res.json({
    status: "online",
    project: PROJECT,
    version: VERSION,
    mode: "READ_ONLY",
    dataMode: websocketConnected
      ? "LIVE_DATA"
      : "LIVE_DATA_NOT_CONNECTED",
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
      ema9: feed[name].ema9,
      ema21: feed[name].ema21,
      lastUpdate: feed[name].lastUpdate
    };
  }

  res.json({
    project: PROJECT,
    version: VERSION,
    mode: "READ_ONLY",
    realOrdersEnabled: false,
    signals
  });
});

// ---------------------------
// SERVER START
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
  if (stopped) return;

  stopped = true;

  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  socketGeneration++;
  closeSocket();

  server.close(() => {
    process.exit(0);
  });

  setTimeout(() => {
    process.exit(0);
  }, 5000).unref();
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
