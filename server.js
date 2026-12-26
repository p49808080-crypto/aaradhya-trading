
const express = require("express");
const cors = require("cors");
require("dotenv").config();

const app = express();
const PORT = process.env.PORT || 10000;

app.use(cors());
app.use(express.json());
app.use(express.static("public"));

const PROJECT = "AARADHYA TRADING";

const markets = ["NIFTY 50", "BANKNIFTY", "SENSEX"];

const marketData = Object.fromEntries(
  markets.map(name => [
    name,
    {
      price: null,
      change: null,
      connected: false,
      timestamp: null
    }
  ])
);

let lastUpdate = null;

app.get("/", (req, res) => {
  res.sendFile(__dirname + "/public/index.html");
});

app.get("/api/status", (req, res) => {
  const connected = markets.every(
    name => marketData[name].connected
  );

  res.json({
    status: "online",
    project: PROJECT,
    version: "3.0.0",
    mode: "READ_ONLY_MARKET_DISPLAY",
    dataMode: connected
      ? "LIVE_DATA"
      : "LIVE_DATA_NOT_CONNECTED",
    markets,
    liveDataConnected: connected,
    randomPricesEnabled: false,
    demoPricesEnabled: false,
    candlestickChartEnabled: false,
    realOrdersEnabled: false,
    tradingSignalsEnabled: false,
    lastUpdate
  });
});

app.get("/api/market", (req, res) => {
  const connected = markets.every(
    name => marketData[name].connected
  );

  res.json({
    project: PROJECT,
    provider: "Angel One SmartAPI",
    connected,
    data: marketData,
    lastUpdate,
    message: connected
      ? "Market feed connected"
      : "Waiting for verified live market feed"
  });
});

app.get("/api/markets", (req, res) => {
  res.json({
    connected: markets.every(
      name => marketData[name].connected
    ),
    markets: markets.map(name => ({
      name,
      price: marketData[name].price,
      change: marketData[name].change,
      connected: marketData[name].connected,
      timestamp: marketData[name].timestamp
    }))
  });
});

app.get("/api/market/:name", (req, res) => {
  const name = decodeURIComponent(req.params.name);

  if (!markets.includes(name)) {
    return res.status(404).json({
      error: "Market not found"
    });
  }

  res.json({
    name,
    ...marketData[name]
  });
});

app.get("/api/health", (req, res) => {
  res.json({
    status: "healthy",
    project: PROJECT,
    version: "3.0.0"
  });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(
    `${PROJECT} Version 3.0.0 running on port ${PORT}`
  );
});
