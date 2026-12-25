
const express = require("express");
const cors = require("cors");
require("dotenv").config();

const app = express();
const PORT = process.env.PORT || 10000;

app.use(cors());
app.use(express.json());
app.use(express.static("public"));

const PROJECT = "AARADHYA TRADING";

const marketNames = [
  "NIFTY 50",
  "BANKNIFTY",
  "SENSEX"
];

const marketData = {
  "NIFTY 50": null,
  "BANKNIFTY": null,
  "SENSEX": null
};

const marketIndicators = {
  "NIFTY 50": null,
  "BANKNIFTY": null,
  "SENSEX": null
};

app.get("/", (req, res) => {
  res.sendFile(__dirname + "/public/index.html");
});

app.get("/api/status", (req, res) => {
  const connected = Object.values(marketData).some(
    item => item && item.connected === true
  );

  res.json({
    status: "online",
    project: PROJECT,
    mode: "NON_TRADING_ANALYSIS",
    dataMode: connected ? "LIVE_DATA" : "LIVE_DATA_NOT_CONNECTED",
    markets: marketNames,
    liveDataConnected: connected,
    randomPricesEnabled: false,
    demoPricesEnabled: false,
    realOrdersEnabled: false,
    tradingSignalsEnabled: false,
    lastUpdate: null
  });
});

app.get("/api/market", (req, res) => {
  res.json({
    connected: false,
    provider: "Angel One SmartAPI",
    message: "No verified live feed is connected.",
    data: marketData,
    lastUpdate: null
  });
});

app.get("/api/markets", (req, res) => {
  res.json({
    connected: false,
    markets: marketNames.map(name => ({
      name,
      price: marketData[name]?.price ?? null,
      change: marketData[name]?.change ?? null,
      timestamp: marketData[name]?.timestamp ?? null
    })),
    message: "Live market data unavailable."
  });
});

app.get("/api/market/:name", (req, res) => {
  const name = decodeURIComponent(req.params.name);

  if (!marketNames.includes(name)) {
    return res.status(404).json({
      error: "Market not found"
    });
  }

  const indicators = marketIndicators[name];

  res.json({
    name,
    available: Boolean(indicators?.available),
    indicators: indicators || {
      available: false,
      ema9: null,
      ema21: null,
      ema50: null,
      rsi14: null,
      macd: null,
      vwap: null
    }
  });
});

app.get("/api/health", (req, res) => {
  res.json({
    status: "healthy",
    project: PROJECT
  });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`${PROJECT} running on port ${PORT}`);
});
