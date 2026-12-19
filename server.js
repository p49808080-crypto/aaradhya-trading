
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

// Backend status
app.get("/api/status", (req, res) => {
  res.json({
    status: "online",
    project: PROJECT,
    mode: "DEMO_ANALYSIS",
    markets,
    dataMode: "LIVE_DATA_NOT_CONNECTED",
    liveDataConnected: false,
    demoAnalysisEnabled: true,
    randomPricesEnabled: false,
    realOrdersEnabled: false,
    message: "Waiting for an approved live market data feed"
  });
});

// Demo portfolio
app.get("/api/portfolio", (req, res) => {
  res.json({
    mode: "DEMO",
    balance: 100000,
    availableBalance: 100000,
    totalTrades: 0,
    openTrades: 0,
    profitLoss: 0,
    currency: "INR"
  });
});

// Market information
app.get("/api/markets", (req, res) => {
  res.json({
    status: "success",
    dataMode: "LIVE_DATA_NOT_CONNECTED",
    markets: markets.map(name => ({
      name,
      price: null,
      change: null,
      marketDataAvailable: false
    }))
  });
});

// Demo analysis configuration
app.get("/api/analysis/config", (req, res) => {
  res.json({
    status: "success",
    mode: "DEMO_ANALYSIS",
    indicators: [
      "EMA 9",
      "EMA 21",
      "RSI",
      "MACD"
    ],
    availableSignals: [
      "BUY",
      "SELL",
      "WAIT"
    ],
    levels: [
      "Entry",
      "Target 1",
      "Target 2",
      "Stop Loss"
    ],
    disclaimer: "Educational demo only. Not a live trading recommendation."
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
