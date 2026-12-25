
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

app.get("/", (req, res) => {
  res.sendFile(__dirname + "/public/index.html");
});

app.get("/api/status", (req, res) => {
  res.json({
    status: "online",
    project: PROJECT,
    mode: "NON_TRADING_ANALYSIS",
    dataMode: "LIVE_DATA_NOT_CONNECTED",
    markets,
    liveDataConnected: false,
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
    message: "Waiting for an authorized live market data connection.",
    data: {
      "NIFTY 50": null,
      "BANKNIFTY": null,
      "SENSEX": null
    },
    lastUpdate: null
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
