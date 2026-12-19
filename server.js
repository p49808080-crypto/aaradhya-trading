
const express = require("express");
const cors = require("cors");
require("dotenv").config();

const app = express();
const PORT = process.env.PORT || 10000;

app.use(cors());
app.use(express.json());
app.use(express.static("public"));

const PROJECT = "AARADHYA TRADING";

const markets = [
  "NIFTY 50",
  "BANKNIFTY",
  "SENSEX"
];

let marketFeed = {
  connected: false,
  provider: "ANGEL ONE SMARTAPI",
  lastUpdate: null,
  data: {
    "NIFTY 50": null,
    "BANKNIFTY": null,
    "SENSEX": null
  }
};

// Backend status
app.get("/api/status", (req, res) => {
  res.json({
    status: "online",
    project: PROJECT,
    mode: "MARKET_DATA_DISPLAY",
    markets,
    dataMode: marketFeed.connected
      ? "LIVE_MARKET_DATA"
      : "LIVE_DATA_NOT_CONNECTED",
    liveDataConnected: marketFeed.connected,
    randomPricesEnabled: false,
    demoPricesEnabled: false,
    realOrdersEnabled: false,
    lastUpdate: marketFeed.lastUpdate
  });
});

// Market feed status
app.get("/api/feed/status", (req, res) => {
  res.json({
    provider: marketFeed.provider,
    connected: marketFeed.connected,
    lastUpdate: marketFeed.lastUpdate
  });
});

// Market information
app.get("/api/markets", (req, res) => {
  res.json({
    status: "success",
    dataMode: marketFeed.connected
      ? "LIVE_MARKET_DATA"
      : "LIVE_DATA_NOT_CONNECTED",
    markets: markets.map(name => ({
      name,
      price: marketFeed.data[name]?.price ?? null,
      change: marketFeed.data[name]?.change ?? null,
      marketDataAvailable: Boolean(marketFeed.data[name])
    }))
  });
});

// Portfolio - display only
app.get("/api/portfolio", (req, res) => {
  res.json({
    mode: "DISPLAY_ONLY",
    realOrdersEnabled: false,
    currency: "INR"
  });
});

// Analysis configuration
app.get("/api/analysis/config", (req, res) => {
  res.json({
    status: "success",
    mode: "MARKET_DATA_DISPLAY",
    indicators: [
      "EMA 9",
      "EMA 21",
      "RSI",
      "MACD"
    ],
    availableSignals: [],
    disclaimer:
      "Market data display only. No trading recommendations."
  });
});

// Health check
app.get("/health", (req, res) => {
  res.json({
    healthy: true,
    project: PROJECT
  });
});

// Main page
app.get("/", (req, res) => {
  res.sendFile(__dirname + "/public/index.html");
});

// 404
app.use((req, res) => {
  res.status(404).json({
    status: "error",
    message: "API endpoint not found"
  });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`${PROJECT} running on port ${PORT}`);
});
