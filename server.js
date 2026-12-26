
const express = require("express");
const cors = require("cors");

const app = express();
const PORT = process.env.PORT || 10000;

const PROJECT = "AARADHYA TRADING";
const VERSION = "6.0.0";

app.use(cors());
app.use(express.json());
app.use(express.static("public"));

const markets = {
  "NIFTY 50": null,
  "BANKNIFTY": null,
  "SENSEX": null
};

const marketStatus = {
  connected: false,
  provider: "ANGEL ONE SMARTAPI",
  lastUpdate: null
};

app.get("/", (req, res) => {
  res.sendFile(__dirname + "/public/index.html");
});

app.get("/api/status", (req, res) => {
  res.json({
    status: "online",
    project: PROJECT,
    version: VERSION,
    mode: "READ_ONLY",
    dataMode: "LIVE_DATA_NOT_CONNECTED",
    markets: Object.keys(markets),
    liveDataConnected: marketStatus.connected,
    randomPricesEnabled: false,
    demoPricesEnabled: false,
    realOrdersEnabled: false,
    tradingSignalsEnabled: false,
    lastUpdate: marketStatus.lastUpdate
  });
});

app.get("/api/market", (req, res) => {
  res.json({
    connected: marketStatus.connected,
    provider: marketStatus.provider,
    lastUpdate: marketStatus.lastUpdate,
    data: markets
  });
});

app.get("/api/health", (req, res) => {
  res.json({
    status: "healthy",
    project: PROJECT,
    version: VERSION
  });
});

app.get("/api/market/:name", (req, res) => {
  const name = decodeURIComponent(req.params.name).toUpperCase();

  const key = Object.keys(markets).find(
    item => item.toUpperCase() === name
  );

  if (!key) {
    return res.status(404).json({
      error: "Market not found"
    });
  }

  res.json({
    market: key,
    price: null,
    signal: "WAIT",
    connected: false,
    message: "Live market feed not connected"
  });
});

app.get("/api/signals", (req, res) => {
  res.json({
    connected: false,
    signalsAvailable: false,
    message: "Signals unavailable until verified live data is connected",
    signals: Object.keys(markets).map(market => ({
      market,
      signal: "WAIT",
      price: null,
      reason: "Live data not connected"
    }))
  });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`${PROJECT} V${VERSION} running on port ${PORT}`);
});
