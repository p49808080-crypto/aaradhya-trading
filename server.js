
const express = require("express");
const cors = require("cors");

const app = express();
const PORT = process.env.PORT || 10000;

const PROJECT = "AARADHYA TRADING";
const VERSION = "7.0.0";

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

// Only accept validated market ticks from an authorized
// server-side feed adapter. No public write endpoint.
function updateMarket(name, price, timestamp) {
  if (!Object.prototype.hasOwnProperty.call(marketData, name)) {
    return false;
  }

  if (typeof price !== "number" ||
      !Number.isFinite(price) ||
      price <= 0) {
    return false;
  }

  marketData[name] = {
    price,
    signal: "WAIT",
    timestamp: timestamp || new Date().toISOString()
  };

  feed.connected = true;
  feed.lastUpdate = new Date().toISOString();
  feed.message = "Receiving validated market data";

  return true;
}

app.get("/", (req, res) => {
  res.sendFile(__dirname + "/public/index.html");
});

app.get("/api/status", (req, res) => {
  res.json({
    status: "online",
    project: PROJECT,
    version: VERSION,
    mode: "READ_ONLY",
    dataMode: feed.connected
      ? "LIVE_DATA_RECEIVED"
      : "LIVE_DATA_NOT_CONNECTED",
    markets: Object.keys(marketData),
    liveDataConnected: feed.connected,
    provider: feed.provider,
    randomPricesEnabled: false,
    demoPricesEnabled: false,
    realOrdersEnabled: false,
    tradingSignalsEnabled: false,
    lastUpdate: feed.lastUpdate,
    message: feed.message
  });
});

app.get("/api/market", (req, res) => {
  res.json({
    connected: feed.connected,
    provider: feed.provider,
    lastUpdate: feed.lastUpdate,
    data: marketData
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

  const item = marketData[key];

  res.json({
    market: key,
    price: item ? item.price : null,
    signal: "WAIT",
    connected: Boolean(item),
    timestamp: item ? item.timestamp : null,
    message: item
      ? "Live price received; signal engine inactive"
      : "Waiting for verified live market data"
  });
});

app.get("/api/signals", (req, res) => {
  res.json({
    connected: feed.connected,
    signalsAvailable: false,
    message: "Signal engine remains inactive until validated data processing is implemented",
    signals: Object.keys(marketData).map(market => ({
      market,
      signal: "WAIT",
      price: marketData[market]
        ? marketData[market].price
        : null,
      reason: "Signal engine inactive"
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

// No public endpoint can submit prices or change feed status.
// Real orders and broker write operations are not implemented.

app.listen(PORT, "0.0.0.0", () => {
  console.log(
    `${PROJECT} V${VERSION} running on port ${PORT}`
  );
  console.log("READ ONLY mode");
  console.log("Random prices: DISABLED");
  console.log("Demo prices: DISABLED");
  console.log("Real orders: DISABLED");
  console.log("Angel One live adapter: NOT CONNECTED");
});
