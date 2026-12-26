
const express = require("express");
const cors = require("cors");

const app = express();
const PORT = process.env.PORT || 10000;

const PROJECT = "AARADHYA TRADING";
const VERSION = "8.0.0";
const STALE_AFTER_MS = 15000;

app.use(cors());
app.use(express.json());
app.use(express.static("public"));

const marketData = {
  "NIFTY 50": null,
  "BANKNIFTY": null,
  "SENSEX": null
};

const feed = {
  connected: false,
  provider: "ANGEL ONE SMARTAPI",
  mode: "LTP",
  lastUpdate: null,
  message: "Waiting for authorized live feed"
};

function isFeedFresh() {
  if (!feed.lastUpdate) return false;

  return Date.now() - new Date(feed.lastUpdate).getTime()
    <= STALE_AFTER_MS;
}

function getConnectionStatus() {
  const connected = feed.connected && isFeedFresh();

  return {
    connected,
    provider: feed.provider,
    lastUpdate: connected ? feed.lastUpdate : null,
    message: connected
      ? "Receiving recent market data"
      : "Live feed not connected or data is stale"
  };
}

app.get("/", (req, res) => {
  res.sendFile(__dirname + "/public/index.html");
});

app.get("/api/status", (req, res) => {
  const connection = getConnectionStatus();

  res.json({
    status: "online",
    project: PROJECT,
    version: VERSION,
    mode: "READ_ONLY",
    dataMode: connection.connected
      ? "LIVE_DATA_RECEIVED"
      : "LIVE_DATA_NOT_CONNECTED",
    markets: Object.keys(marketData),
    liveDataConnected: connection.connected,
    provider: feed.provider,
    randomPricesEnabled: false,
    demoPricesEnabled: false,
    realOrdersEnabled: false,
    tradingSignalsEnabled: false,
    lastUpdate: connection.lastUpdate,
    message: connection.message
  });
});

app.get("/api/market", (req, res) => {
  const connection = getConnectionStatus();

  const data = {};

  for (const name of Object.keys(marketData)) {
    const item = marketData[name];

    data[name] = connection.connected ? item : null;
  }

  res.json({
    connected: connection.connected,
    provider: feed.provider,
    lastUpdate: connection.lastUpdate,
    data
  });
});

app.get("/api/market/:name", (req, res) => {
  const name = decodeURIComponent(req.params.name).toUpperCase();

  const key = Object.keys(marketData).find(
    item => item.toUpperCase() === name
  );

  if (!key) {
    return res.status(404).json({
      error: "Market not found"
    });
  }

  const connection = getConnectionStatus();
  const item = connection.connected ? marketData[key] : null;

  res.json({
    market: key,
    price: item ? item.price : null,
    signal: "WAIT",
    connected: Boolean(item),
    timestamp: item ? item.timestamp : null,
    message: item
      ? "Recent market data received; signal engine inactive"
      : "Waiting for verified live market data"
  });
});

app.get("/api/signals", (req, res) => {
  const connection = getConnectionStatus();

  res.json({
    connected: connection.connected,
    signalsAvailable: false,
    message: "Signal engine is not active",
    signals: Object.keys(marketData).map(market => ({
      market,
      signal: "WAIT",
      price: connection.connected && marketData[market]
        ? marketData[market].price
        : null,
      reason: "Validated signal engine not active"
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
  console.log("Live feed: WAITING FOR AUTHORIZED CONNECTION");
});
