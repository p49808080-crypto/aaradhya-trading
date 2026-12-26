
const express = require("express");
const cors = require("cors");
require("dotenv").config();

const app = express();
const PORT = process.env.PORT || 10000;

app.use(cors());
app.use(express.json());
app.use(express.static("public"));

const PROJECT = "AARADHYA TRADING";
const VERSION = "4.0.0";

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
    version: VERSION,
    mode: "READ_ONLY",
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
    lastUpdate: connected
      ? Math.max(...markets.map(
          name => marketData[name].timestamp || 0
        ))
      : null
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
    message: connected
      ? "Live market feed connected"
      : "Waiting for verified live feed"
  });
});

app.get("/api/markets", (req, res) => {
  res.json({
    markets: markets.map(name => ({
      name,
      ...marketData[name]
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
    version: VERSION
  });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(
    `${PROJECT} v${VERSION} running on port ${PORT}`
  );
});
