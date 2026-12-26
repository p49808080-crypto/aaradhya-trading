
require("dotenv").config();

const express = require("express");
const path = require("path");
const os = require("os");
const { WebSocketV2 } = require("smartapi-javascript");
const { authenticator } = require("otplib");

const app = express();
const PORT = Number(process.env.PORT) || 10000;

const PROJECT = "AARADHYA TRADING";
const VERSION = "20.3.0";
const ANGEL_HOST = "https://apiconnect.angelone.in";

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
let socket = null;
let reconnectTimer = null;
let reconnectDelay = 30000;
let loginInProgress = false;
let stopped = false;
let socketGeneration = 0;
let session = null;

// -------------------------
// NETWORK
// -------------------------

function getLocalNetworkDetails() {
  const interfaces = os.networkInterfaces();

  for (const entries of Object.values(interfaces)) {
    for (const item of entries || []) {
      if (item.family === "IPv4" && !item.internal) {
        return {
          localIP: item.address,
          mac: item.mac || "00:00:00:00:00:00"
        };
      }
    }
  }

  return {
    localIP: "127.0.0.1",
    mac: "00:00:00:00:00:00"
  };
}

async function getPublicIP() {
  if (process.env.ANGEL_PUBLIC_IP) {
    return process.env.ANGEL_PUBLIC_IP.trim();
  }

  const response = await fetch(
    "https://api.ipify.org?format=json",
    { signal: AbortSignal.timeout(10000) }
  );

  if (!response.ok) {
    throw new Error("Public IP detection failed");
  }

  const result = await response.json();

  if (!result.ip) {
    throw new Error("Public IP unavailable");
  }

  return result.ip;
}

// -------------------------
// ERROR
// -------------------------

function safeError(error) {
  lastError = error?.message || "Unknown error";
  lastErrorCode = error?.cause?.code || error?.code || null;

  console.error("ANGEL ERROR:", {
    message: lastError,
    code: lastErrorCode
  });
}

// -------------------------
// EMA
// -------------------------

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

// -------------------------
// SIGNAL
// -------------------------

function updateSignal(market) {
  if (market.ticks.length < 21) {
    market.signal = "WAIT";
    market.reason = "Collecting live price ticks";
    return;
  }

  const fast = ema(market.ticks, 9);
  const slow = ema(market.ticks, 21);

  if (fast === null || slow === null || slow === 0) {
    return;
  }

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

// -------------------------
// TICK HANDLER
// -------------------------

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
        (rawClose > 100000
          ? rawClose / 100
          : rawClose).toFixed(2)
      );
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

// -------------------------
// SOCKET
// -------------------------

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

async function connectSocket(currentSession) {
  const generation = ++socketGeneration;

  closeSocket();

  try {
    const newSocket = new WebSocketV2({
      jwttoken: currentSession.jwtToken,
      apikey: process.env.ANGEL_API_KEY.trim(),
      clientcode: process.env.ANGEL_CLIENT_ID.trim(),
      feedtype: currentSession.feedToken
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

      safeError(error);
      websocketConnected = false;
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

// -------------------------
// ANGEL LOGIN
// -------------------------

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

    console.log("ANGEL REST LOGIN STARTED");

    const apiKey = process.env.ANGEL_API_KEY.trim();
    const clientId = process.env.ANGEL_CLIENT_ID.trim();
    const pin = process.env.ANGEL_PIN.trim();

    const secret = process.env.ANGEL_TOTP_SECRET
      .replace(/\s+/g, "")
      .toUpperCase();

    authenticator.options = {
      step: 30,
      digits: 6,
      window: 1
    };

    const totp = authenticator.generate(secret);

    const network = getLocalNetworkDetails();
    const publicIP = await getPublicIP();

    const localIP =
      process.env.ANGEL_LOCAL_IP?.trim() ||
      network.localIP;

    const macAddress =
      process.env.ANGEL_MAC_ADDRESS?.trim() ||
      network.mac;

    console.log("ANGEL NETWORK DETAILS:", {
      localIP,
      publicIP,
      macAvailable: !!macAddress
    });

    const loginResponse = await fetch(
      ANGEL_HOST +
      "/rest/auth/angelbroking/user/v1/loginByPassword",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json",
          "X-UserType": "USER",
          "X-SourceID": "WEB",
          "X-ClientLocalIP": localIP,
          "X-ClientPublicIP": publicIP,
          "X-MACAddress": macAddress,
          "X-PrivateKey": apiKey
        },
        body: JSON.stringify({
          clientcode: clientId,
          password: pin,
          totp: totp
        }),
        signal: AbortSignal.timeout(20000)
      }
    );

    const responseText = await loginResponse.text();

    let result;

    try {
      result = JSON.parse(responseText);
    } catch (_) {
      throw new Error(
        "Angel returned non-JSON response. HTTP " +
        loginResponse.status
      );
    }

    console.log("ANGEL LOGIN RESULT:", {
      httpStatus: loginResponse.status,
      status: result.status,
      message: result.message || null,
      errorcode: result.errorcode || null,
      dataPresent: !!result.data
    });

    if (
      !loginResponse.ok ||
      result.status !== true ||
      !result.data
    ) {
      throw new Error(
        result.message || "Angel login failed"
      );
    }

    session = result.data;

    if (!session.jwtToken || !session.feedToken) {
      throw new Error("JWT or Feed Token missing");
    }

    loginConnected = true;
    lastLogin = new Date().toISOString();
    lastError = null;
    lastErrorCode = null;

    console.log("ANGEL REST LOGIN SUCCESSFUL");

    await connectSocket(session);

  } catch (error) {
    loginConnected = false;
    websocketConnected = false;

    safeError(error);

    console.error("ANGEL STARTUP ERROR:", lastError);

    scheduleReconnect();

  } finally {
    loginInProgress = false;
  }
}

// -------------------------
// RECONNECT
// -------------------------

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

// -------------------------
// API ROUTES
// -------------------------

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

app.get("/api/health", (req, res) => {
  res.json({
    status: "OK",
    uptime: process.uptime()
  });
});

// ANGEL CONNECTIVITY TEST
app.get("/api/angel-connectivity", async (req, res) => {
  try {
    const response = await fetch(
      ANGEL_HOST,
      { signal: AbortSignal.timeout(12000) }
    );

    res.json({
      reachable: true,
      httpStatus: response.status,
      endpoint: "ANGEL_IPV4"
    });

  } catch (error) {
    res.json({
      reachable: false,
      error: error.message,
      code: error.cause?.code || error.code || null
    });
  }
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

// -------------------------
// SERVER START
// -------------------------

const server = app.listen(PORT, "0.0.0.0", () => {
  console.log("--------------------------------");
  console.log(PROJECT + " V" + VERSION);
  console.log("Server running on " + PORT);
  console.log("ANGEL IPV4 REST API");
  console.log("READ ONLY MODE");
  console.log("REAL ORDERS DISABLED");
  console.log("--------------------------------");

  startConnection();
});

// -------------------------
// SHUTDOWN
// -------------------------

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
