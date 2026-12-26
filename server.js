
"use strict";

require("dotenv").config();

const express = require("express");
const path = require("path");
const { SmartAPI, WebSocketV2 } = require("smartapi-javascript");
const { authenticator } = require("otplib");

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

const PORT = Number(process.env.PORT) || 10000;
const PROJECT = "AARADHYA TRADING";
const VERSION = "20.1.0";

const MARKETS = {
  "NIFTY 50": {
    token: "99926000",
    exchangeType: 1
  },
  "BANKNIFTY": {
    token: "99926009",
    exchangeType: 1
  },
  "SENSEX": {
    token: "99919000",
    exchangeType: 3
  }
};

const marketData = {};

for (const name of Object.keys(MARKETS)) {
  marketData[name] = {
    name,
    token: MARKETS[name].token,
    price: null,
    previousPrice: null,
    change: null,
    changePercent: null,
    signal: "WAIT",
    signalStrength: 0,
    connected: false,
    lastUpdate: null,
    history: []
  };
}

let smartApi = null;
let socket = null;
let connected = false;
let loginStatus = "NOT_STARTED";
let lastError = null;
let lastTickTime = null;
let reconnecting = false;

function cleanError(error) {
  return String(
    error?.message || error || "Unknown error"
  ).slice(0, 250);
}

function getMarketByToken(token) {
  return Object.keys(MARKETS).find(
    name => MARKETS[name].token === String(token)
  );
}

function calculateSignal(market) {
  const prices = market.history;

  if (prices.length < 6) {
    market.signal = "WAIT";
    market.signalStrength = 0;
    return;
  }

  const first = prices[prices.length - 6];
  const last = prices[prices.length - 1];

  if (!first || !last) return;

  const movement = ((last - first) / first) * 100;

  if (movement >= 0.025) {
    market.signal = "BUY";
    market.signalStrength = Math.min(
      100,
      Math.round(Math.abs(movement) * 1500)
    );
  } else if (movement <= -0.025) {
    market.signal = "SELL";
    market.signalStrength = Math.min(
      100,
      Math.round(Math.abs(movement) * 1500)
    );
  } else {
    market.signal = "WAIT";
    market.signalStrength = 0;
  }
}

function extractTickValues(packet) {
  if (!packet) return [];

  if (Array.isArray(packet)) {
    return packet.flatMap(extractTickValues);
  }

  if (Buffer.isBuffer(packet)) {
    return [];
  }

  if (typeof packet === "string") {
    try {
      return extractTickValues(JSON.parse(packet));
    } catch {
      return [];
    }
  }

  if (typeof packet !== "object") return [];

  if (packet.data && typeof packet.data === "object") {
    return extractTickValues(packet.data);
  }

  const token =
    packet.token ||
    packet.symbolToken ||
    packet.symboltoken ||
    packet.instrumentToken;

  let price =
    packet.ltp ??
    packet.last_traded_price ??
    packet.lastTradedPrice ??
    packet.lastPrice ??
    packet.close;

  if (token === undefined || price === undefined) {
    return [];
  }

  price = Number(price);

  if (!Number.isFinite(price) || price <= 0) {
    return [];
  }

  // SmartAPI market feed prices may be expressed in paise.
  if (Number.isInteger(price) && price > 100000) {
    price = price / 100;
  }

  return [{
    token: String(token),
    price
  }];
}

function handleTick(packet) {
  const ticks = extractTickValues(packet);

  for (const tick of ticks) {
    const name = getMarketByToken(tick.token);

    if (!name) continue;

    const market = marketData[name];

    market.previousPrice = market.price;
    market.price = tick.price;

    if (market.previousPrice !== null) {
      market.change =
        market.price - market.previousPrice;
    }

    market.history.push(market.price);

    if (market.history.length > 100) {
      market.history.shift();
    }

    const first = market.history[0];

    market.changePercent = first
      ? ((market.price - first) / first) * 100
      : 0;

    market.lastUpdate = new Date().toISOString();
    market.connected = true;

    calculateSignal(market);

    lastTickTime = market.lastUpdate;
  }
}

function getStatus() {
  const feedHealthy = Object.values(marketData).some(
    market => market.connected && market.price !== null
  );

  return {
    status: "online",
    project: PROJECT,
    version: VERSION,
    mode: "READ_ONLY",
    dataMode: feedHealthy
      ? "LIVE_DATA_CONNECTED"
      : "LIVE_DATA_NOT_CONNECTED",
    provider: "ANGEL ONE SMARTAPI",
    loginStatus,
    connected,
    feedHealthy,
    randomPricesEnabled: false,
    demoPricesEnabled: false,
    realOrdersEnabled: false,
    lastTickTime,
    lastError,
    markets: Object.keys(MARKETS)
  };
}

async function startAngel() {
  if (reconnecting) return;
  reconnecting = true;

  try {
    const apiKey = process.env.ANGEL_API_KEY;
    const clientId =
      process.env.ANGEL_CLIENT_ID ||
      process.env.ANGEL_CLIENT_CODE;
    const pin =
      process.env.ANGEL_PIN ||
      process.env.ANGEL_PASSWORD;
    const totpSecret = process.env.ANGEL_TOTP_SECRET;

    if (!apiKey || !clientId || !pin || !totpSecret) {
      loginStatus = "MISSING_CREDENTIALS";
      lastError =
        "Angel One environment variables are incomplete";
      console.error("[ANGEL]", lastError);
      return;
    }

    if (!/^[A-Z2-7]+=*$/i.test(totpSecret.trim())) {
      loginStatus = "INVALID_TOTP_SECRET";
      lastError = "TOTP secret format is invalid";
      console.error("[ANGEL]", lastError);
      return;
    }

    loginStatus = "LOGGING_IN";
    lastError = null;

    smartApi = new SmartAPI({
      api_key: apiKey
    });

    const otp = authenticator.generate(
      totpSecret.replace(/\s/g, "").toUpperCase()
    );

    const response = await smartApi.generateSession(
      clientId,
      pin,
      otp
    );

    const session = response?.data;

    if (
      response?.status === false ||
      !session?.jwtToken ||
      !session?.feedToken
    ) {
      throw new Error(
        response?.message || "Angel One login rejected"
      );
    }

    const jwtToken = session.jwtToken;
    const feedToken = session.feedToken;

    loginStatus = "LOGIN_SUCCESS";

    console.log("[ANGEL] Login successful");

    socket = new WebSocketV2({
      jwttoken: jwtToken,
      apikey: apiKey,
      clientcode: clientId,
      feedtype: feedToken
    });

    socket.on("tick", handleTick);

    socket.on("error", error => {
      lastError = cleanError(error);
      console.error("[WEBSOCKET ERROR]", lastError);
    });

    socket.on("close", () => {
      connected = false;
      console.log("[WEBSOCKET] Connection closed");
    });

    await socket.connect();

    connected = true;

    console.log("[WEBSOCKET] Connected");

    const subscriptions = [
      {
        correlationID: "AARADHYA_NIFTY",
        action: 1,
        mode: 1,
        exchangeType: 1,
        tokens: ["99926000"]
      },
      {
        correlationID: "AARADHYA_BANKNIFTY",
        action: 1,
        mode: 1,
        exchangeType: 1,
        tokens: ["99926009"]
      },
      {
        correlationID: "AARADHYA_SENSEX",
        action: 1,
        mode: 1,
        exchangeType: 3,
        tokens: ["99919000"]
      }
    ];

    for (const subscription of subscriptions) {
      socket.fetchData(subscription);
    }

    console.log("[WEBSOCKET] Subscriptions requested");

  } catch (error) {
    connected = false;
    loginStatus = "LOGIN_FAILED";
    lastError = cleanError(error);

    console.error(
      "[ANGEL STARTUP ERROR]",
      lastError
    );

  } finally {
    reconnecting = false;
  }
}

// HEALTH
app.get("/api/health", (req, res) => {
  res.json({
    status: "ok",
    project: PROJECT,
    version: VERSION
  });
});

// STATUS
app.get("/api/status", (req, res) => {
  res.json(getStatus());
});

// ALL MARKETS
app.get("/api/markets", (req, res) => {
  res.json({
    provider: "ANGEL ONE SMARTAPI",
    connected,
    feedHealthy: getStatus().feedHealthy,
    randomPricesEnabled: false,
    demoPricesEnabled: false,
    data: marketData
  });
});

// SINGLE MARKET
app.get("/api/markets/:symbol", (req, res) => {
  const symbol = decodeURIComponent(
    req.params.symbol
  ).toUpperCase();

  if (!marketData[symbol]) {
    return res.status(404).json({
      error: "Market not found"
    });
  }

  res.json(marketData[symbol]);
});

// SIGNALS
app.get("/api/signals", (req, res) => {
  const signals = {};

  for (const name of Object.keys(marketData)) {
    const market = marketData[name];

    signals[name] = {
      price: market.price,
      signal: market.signal,
      strength: market.signalStrength,
      lastUpdate: market.lastUpdate,
      connected: market.connected
    };
  }

  res.json({
    project: PROJECT,
    mode: "READ_ONLY",
    realOrdersEnabled: false,
    signals
  });
});

// LIVE STREAM DATA
app.get("/api/live-stream", (req, res) => {
  res.json({
    connected,
    provider: "ANGEL ONE SMARTAPI",
    lastUpdate: lastTickTime,
    data: marketData
  });
});

// CANDLES NOT AVAILABLE IN THIS STREAM-ONLY VERSION
app.get("/api/candles", (req, res) => {
  res.status(503).json({
    error: "Historical candles are not enabled in this version",
    data: []
  });
});

// BLOCK ALL REAL ORDERS
app.all("/api/order", (req, res) => {
  res.status(403).json({
    status: false,
    message: "Real order placement is permanently disabled"
  });
});

app.all("/api/paper/*", (req, res) => {
  res.status(403).json({
    status: false,
    message: "Paper trading is not enabled in this version"
  });
});

// RECONNECT
app.post("/api/reconnect", async (req, res) => {
  if (reconnecting) {
    return res.json({
      status: "already_reconnecting"
    });
  }

  if (socket) {
    try {
      socket.close();
    } catch (error) {
      console.log("[SOCKET CLOSE]", cleanError(error));
    }
  }

  connected = false;

  startAngel();

  res.json({
    status: "reconnect_started"
  });
});

// HOME
app.get("/", (req, res) => {
  res.sendFile(
    path.join(__dirname, "public", "index.html"),
    error => {
      if (error && !res.headersSent) {
        res.status(404).send(
          "AARADHYA TRADING: public/index.html not found"
        );
      }
    }
  );
});

// SERVER
app.listen(PORT, "0.0.0.0", () => {
  console.log(
    `${PROJECT} V${VERSION} running on port ${PORT}`
  );
  console.log("READ-ONLY SIGNAL MODE");
  console.log("Random prices: DISABLED");
  console.log("Demo prices: DISABLED");
  console.log("Real orders: DISABLED");
  console.log("Live feed: WAITING FOR AUTHORIZED CONNECTION");

  startAngel();
});
