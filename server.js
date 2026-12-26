
const express = require("express");
const cors = require("cors");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 10000;

const PROJECT = "AARADHYA TRADING";
const VERSION = "9.0.0";

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

const markets = ["NIFTY 50", "BANKNIFTY", "SENSEX"];

const marketData = {
  "NIFTY 50": null,
  "BANKNIFTY": null,
  "SENSEX": null
};

const feed = {
  connected: false,
  provider: "ANGEL ONE SMARTAPI",
  lastUpdate: null,
  message: "Waiting for authorized live data connection"
};

const STALE_AFTER_MS = 15000;

function isFeedFresh() {
  if (!feed.connected || !feed.lastUpdate) return false;

  const age = Date.now() - new Date(feed.lastUpdate).getTime();

  return Number.isFinite(age) &&
    age >= 0 &&
    age <= STALE_AFTER_MS;
}

function getFeedStatus() {
  const connected = isFeedFresh();

  return {
    connected,
    provider: feed.provider,
    lastUpdate: connected ? feed.lastUpdate : null,
    message: connected
      ? "Receiving recent market data"
      : "Live data not connected or stale"
  };
}

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.get("/api/status", (req, res) => {
  const status = getFeedStatus();

  res.json({
    status: "online",
    project: PROJECT,
    version: VERSION,
    mode: "READ_ONLY",
    dataMode: status.connected
      ? "LIVE_DATA_RECEIVED"
      : "LIVE_DATA_NOT_CONNECTED",
    markets,
    liveDataConnected: status.connected,
    provider: feed.provider,
    randomPricesEnabled: false,
    demoPricesEnabled: false,
    realOrdersEnabled: false,
    tradingSignalsEnabled: false,
    lastUpdate: status.lastUpdate,
    message: status.message
  });
});

app.get("/api/market", (req, res) => {
  const status = getFeedStatus();

  const data = {};

  for (const market of markets) {
    data[market] = status.connected
      ? marketData[market]
      : null;
  }

  res.json({
    connected: status.connected,
    provider: feed.provider,
    lastUpdate: status.lastUpdate,
    data
  });
});

app.get("/api/market/:name", (req, res) => {
  const name = decodeURIComponent(req.params.name).toUpperCase();

  const market = markets.find(
    item => item.toUpperCase() === name
  );

  if (!market) {
    return res.status(404).json({
      error: "Market not found"
    });
  }

  const status = getFeedStatus();
  const item = status.connected ? marketData[market] : null;

  res.json({
    market,
    price: item ? item.price : null,
    signal: "WAIT",
    connected: Boolean(item),
    timestamp: item ? item.timestamp : null,
    message: item
      ? "Live data received; signal engine inactive"
      : "Waiting for verified live market data"
  });
});

app.get("/api/signals", (req, res) => {
  const status = getFeedStatus();

  res.json({
    connected: status.connected,
    signalsAvailable: false,
    message: "Signal engine is not active",
    signals: markets.map(market => ({
      market,
      signal: "WAIT",
      price: status.connected && marketData[market]
        ? marketData[market].price
        : null,
      reason: "Live signal calculation is not active"
    }))
  });
});

app.get("/api/health", (req, res) => {
  res.json({
    status: "healthy",
    project: PROJECT,
    version: VERSION,
    uptime: Math.floor(process.uptime())
  });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`${PROJECT} V${VERSION} running on port ${PORT}`);
  console.log("READ ONLY mode");
  console.log("Random prices: DISABLED");
  console.log("Demo prices: DISABLED");
  console.log("Real orders: DISABLED");
  console.log("Live feed: NOT CONNECTED");
});
