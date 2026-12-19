
const express = require("express");
const cors = require("cors");
require("dotenv").config();

const app = express();
const PORT = process.env.PORT || 10000;
const PROJECT = "AARADHYA TRADING";

app.use(cors());
app.use(express.json({ limit: "1mb" }));
app.use(express.static("public"));

const markets = ["NIFTY 50", "BANKNIFTY", "SENSEX"];

const marketFeed = {
  provider: "AUTHORIZED MARKET DATA",
  connected: false,
  lastUpdate: null,
  data: {
    "NIFTY 50": null,
    "BANKNIFTY": null,
    "SENSEX": null
  }
};

function number(value) {
  return Number.isFinite(Number(value)) ? Number(value) : null;
}

function calculateEMA(values, period) {
  if (values.length < period) return null;

  const multiplier = 2 / (period + 1);
  let ema = values.slice(0, period)
    .reduce((a, b) => a + b, 0) / period;

  for (let i = period; i < values.length; i++) {
    ema = (values[i] - ema) * multiplier + ema;
  }

  return Number(ema.toFixed(2));
}

function calculateRSI(values, period = 14) {
  if (values.length <= period) return null;

  let gains = 0;
  let losses = 0;

  for (let i = 1; i <= period; i++) {
    const change = values[i] - values[i - 1];
    if (change > 0) gains += change;
    else losses -= change;
  }

  let avgGain = gains / period;
  let avgLoss = losses / period;

  for (let i = period + 1; i < values.length; i++) {
    const change = values[i] - values[i - 1];
    avgGain = (avgGain * (period - 1) + Math.max(change, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-change, 0)) / period;
  }

  if (avgLoss === 0) return 100;

  return Number(
    (100 - 100 / (1 + avgGain / avgLoss)).toFixed(2)
  );
}

function calculateMACD(values) {
  if (values.length < 26) return null;

  const fast = calculateEMA(values, 12);
  const slow = calculateEMA(values, 26);

  if (fast === null || slow === null) return null;

  return {
    ema12: fast,
    ema26: slow,
    difference: Number((fast - slow).toFixed(2))
  };
}

function getIndicators(candles) {
  if (!Array.isArray(candles)) return null;

  const closes = candles
    .map(c => number(c.close))
    .filter(v => v !== null);

  if (closes.length < 26) {
    return {
      available: false,
      message: "At least 26 valid candles are required"
    };
  }

  return {
    available: true,
    ema9: calculateEMA(closes, 9),
    ema21: calculateEMA(closes, 21),
    rsi14: calculateRSI(closes, 14),
    macd: calculateMACD(closes)
  };
}

// Status
app.get("/api/status", (req, res) => {
  res.json({
    status: "online",
    project: PROJECT,
    mode: "MARKET_DATA_DISPLAY",
    markets,
    dataMode: marketFeed.connected
      ? "AUTHORIZED_DATA_AVAILABLE"
      : "LIVE_DATA_NOT_CONNECTED",
    liveDataConnected: marketFeed.connected,
    randomPricesEnabled: false,
    demoPricesEnabled: false,
    realOrdersEnabled: false,
    lastUpdate: marketFeed.lastUpdate
  });
});

// Feed status
app.get("/api/feed/status", (req, res) => {
  res.json({
    provider: marketFeed.provider,
    connected: marketFeed.connected,
    lastUpdate: marketFeed.lastUpdate
  });
});

// Market list
app.get("/api/markets", (req, res) => {
  res.json({
    status: "success",
    dataMode: marketFeed.connected
      ? "AUTHORIZED_DATA_AVAILABLE"
      : "LIVE_DATA_NOT_CONNECTED",
    markets: markets.map(name => ({
      name,
      price: marketFeed.data[name]?.price ?? null,
      change: marketFeed.data[name]?.change ?? null,
      marketDataAvailable: Boolean(marketFeed.data[name])
    }))
  });
});

// Individual market candles and indicators
app.get("/api/market/:name", (req, res) => {
  const name = decodeURIComponent(req.params.name).toUpperCase();
  const marketName = markets.find(
    m => m.toUpperCase() === name
  );

  if (!marketName) {
    return res.status(404).json({
      status: "error",
      message: "Market not found"
    });
  }

  const item = marketFeed.data[marketName];

  if (!item) {
    return res.json({
      status: "unavailable",
      market: marketName,
      message: "No authorized market data available"
    });
  }

  res.json({
    status: "success",
    market: marketName,
    price: item.price,
    change: item.change,
    candles: item.candles,
    indicators: getIndicators(item.candles)
  });
});

// Display-only portfolio
app.get("/api/portfolio", (req, res) => {
  res.json({
    mode: "DISPLAY_ONLY",
    realOrdersEnabled: false,
    currency: "INR"
  });
});

// Indicator configuration
app.get("/api/analysis/config", (req, res) => {
  res.json({
    status: "success",
    mode: "EDUCATIONAL_ANALYSIS",
    indicators: ["EMA 9", "EMA 21", "RSI 14", "MACD"],
    availableSignals: [],
    disclaimer: "Indicators are educational information, not trading recommendations."
  });
});

// Health
app.get("/health", (req, res) => {
  res.json({
    healthy: true,
    project: PROJECT
  });
});

// Home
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

const marketStore = {
  "NIFTY 50": null,
  "BANKNIFTY": null,
  "SENSEX": null
};

const DATA_API_KEY = process.env.MARKET_DATA_API_KEY;

// Provider data ingestion
app.post("/api/market-data/update", (req, res) => {
  if (!DATA_API_KEY ||
      req.headers["x-data-api-key"] !== DATA_API_KEY) {
    return res.status(401).json({
      status: "error",
      message: "Unauthorized data source"
    });
  }

  const { market, price, change, candles } = req.body;

  if (!markets.includes(market)) {
    return res.status(400).json({
      status: "error",
      message: "Invalid market"
    });
  }

  if (!Number.isFinite(price) ||
      !Array.isArray(candles)) {
    return res.status(400).json({
      status: "error",
      message: "Invalid market data"
    });
  }

  marketStore[market] = {
    price,
    change: Number.isFinite(change) ? change : null,
    candles: candles.slice(-500),
    updatedAt: new Date().toISOString()
  };

  res.json({ status: "success" });
});

// Display latest market data
app.get("/api/market-data", (req, res) => {
  res.json({
    project: "AARADHYA TRADING",
    connected: Object.values(marketStore).some(Boolean),
    markets: marketStore
  });
});
