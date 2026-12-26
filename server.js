
const express = require("express");
const cors = require("cors");

const app = express();
const PORT = process.env.PORT || 10000;

const PROJECT = "AARADHYA TRADING";
const VERSION = "5.0.0";

app.use(cors());
app.use(express.json());
app.use(express.static("public"));

const markets = ["NIFTY 50", "BANKNIFTY", "SENSEX"];

const marketData = Object.fromEntries(
  markets.map(name => [
    name,
    {
      price: null,
      change: null,
      changePercent: null,
      connected: false,
      timestamp: null,
      source: null
    }
  ])
);

function getConnectionStatus() {
  return markets.every(
    name => marketData[name].connected
  );
}

app.get("/", (req, res) => {
  res.sendFile(__dirname + "/public/index.html");
});

app.get("/api/status", (req, res) => {
  const connected = getConnectionStatus();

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
    realOrdersEnabled: false,
    tradingSignalsEnabled: false,
    lastUpdate: connected
      ? Math.max(
          ...markets.map(
            name => marketData[name].timestamp || 0
          )
        )
      : null
  });
});

app.get("/api/market", (req, res) => {
  const connected = getConnectionStatus();

  res.json({
    project: PROJECT,
    provider: "External verified feed required",
    connected,
    data: marketData,
    message: connected
      ? "Market feed connected"
      : "No verified live market feed connected"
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

app.use((req, res) => {
  res.status(404).json({
    error: "API endpoint not found"
  });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(
    `${PROJECT} v${VERSION} running on port ${PORT}`
  );
});
