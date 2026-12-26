
require("dotenv").config();

const express = require("express");
const path = require("path");
const fs = require("fs");
const { SmartAPI, WebSocketV2 } = require("smartapi-javascript");
const { authenticator } = require("otplib");

const app = express();

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

const PORT = Number(process.env.PORT) || 10000;
const VERSION = "20.0.0";

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const PAPER_FILE = path.join(DATA_DIR, "paper-state.json");
const STARTING_BALANCE = Number(process.env.PAPER_STARTING_BALANCE) || 50000;

const MARKETS = {
  NIFTY: {
    name: "NIFTY 50",
    exchange: "NSE",
    exchangeType: 1,
    token: "99926000"
  },
  BANKNIFTY: {
    name: "BANK NIFTY",
    exchange: "NSE",
    exchangeType: 1,
    token: "99926009"
  },
  SENSEX: {
    name: "SENSEX",
    exchange: "BSE",
    exchangeType: 3,
    token: "99919000"
  }
};

const INTERVALS = {
  ONE_MINUTE: 60,
  FIVE_MINUTE: 300,
  FIFTEEN_MINUTE: 900
};

let smartApi = null;
let socket = null;

let jwtToken = null;
let feedToken = null;

let loginInProgress = false;
let reconnectInProgress = false;

let connected = false;
let feedHealthy = false;

let lastError = null;
let lastUpdate = null;
let lastTickAt = null;

const ticks = {};
const candles = {};
const candleCache = {};
const signals = {};

for (const key of Object.keys(MARKETS)) {
  ticks[key] = null;
  candles[key] = [];
  candleCache[key] = {};

  signals[key] = {
    signal: "WAIT",
    strength: 0,
    reason: "Waiting for live market data"
  };
}

// ---------------- HELPERS ----------------

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function parseEpoch(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  if (typeof value === "number" || /^\d+$/.test(String(value))) {
    const n = Number(value);
    return Math.floor(n > 1e12 ? n / 1000 : n);
  }

  const t = new Date(value).getTime();

  return Number.isFinite(t)
    ? Math.floor(t / 1000)
    : null;
}

function istDate(date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date).reduce((obj, item) => {
    obj[item.type] = item.value;
    return obj;
  }, {});

  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

// ---------------- CANDLE NORMALIZATION ----------------

function normalizeCandle(row) {
  if (!row) return null;

  let t, o, h, l, c, v;

  if (Array.isArray(row)) {
    [t, o, h, l, c, v] = row;
  } else {
    t = row.time ?? row.timestamp ?? row.date;
    o = row.open;
    h = row.high;
    l = row.low;
    c = row.close;
    v = row.volume;
  }

  const time = parseEpoch(t);

  const candle = {
    time,
    open: num(o),
    high: num(h),
    low: num(l),
    close: num(c),
    volume: num(v)
  };

  if (
    !time ||
    [candle.open, candle.high, candle.low, candle.close]
      .some(x => x <= 0)
  ) {
    return null;
  }

  return candle;
}

function mergeCandles(oldRows, newRows, max = 2500) {
  const map = new Map();

  for (const candle of oldRows || []) {
    map.set(candle.time, candle);
  }

  for (const candle of newRows || []) {
    map.set(candle.time, candle);
  }

  return [...map.values()]
    .sort((a, b) => a.time - b.time)
    .slice(-max);
}

// ---------------- TIMEFRAME MANAGEMENT ----------------

function aggregate(rows, seconds) {
  const map = new Map();

  for (const candle of rows) {
    const bucket = Math.floor(candle.time / seconds) * seconds;
    const old = map.get(bucket);

    if (!old) {
      map.set(bucket, {
        time: bucket,
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
        volume: num(candle.volume)
      });
    } else {
      old.high = Math.max(old.high, candle.high);
      old.low = Math.min(old.low, candle.low);
      old.close = candle.close;
      old.volume += num(candle.volume);
    }
  }

  return [...map.values()]
    .sort((a, b) => a.time - b.time)
    .slice(-2500);
}

function rebuild(symbol) {
  candleCache[symbol].ONE_MINUTE = candles[symbol];

  candleCache[symbol].FIVE_MINUTE =
    aggregate(candles[symbol], 300);

  candleCache[symbol].FIFTEEN_MINUTE =
    aggregate(candles[symbol], 900);
}

// ---------------- INDICATORS ----------------

function ema(values, period) {
  if (values.length < period) return null;

  let value =
    values.slice(0, period).reduce((a, b) => a + b, 0) /
    period;

  const k = 2 / (period + 1);

  for (let i = period; i < values.length; i++) {
    value = (values[i] - value) * k + value;
  }

  return value;
}

function rsi(values, period = 14) {
  if (values.length <= period) return null;

  let gains = 0;
  let losses = 0;

  for (let i = values.length - period; i < values.length; i++) {
    const diff = values[i] - values[i - 1];

    if (diff > 0) gains += diff;
    else losses -= diff;
  }

  if (losses === 0) return 100;

  return 100 - 100 / (1 + gains / losses);
}

// ---------------- BUY SELL SIGNAL ----------------

function calculateSignal(rows) {
  if (!rows || rows.length < 55) {
    return {
      signal: "WAIT",
      strength: 0,
      score: 0,
      reason: `Waiting for 55 candles (${rows?.length || 0}/55)`
    };
  }

  const closes = rows.map(x => x.close);

  const e9 = ema(closes, 9);
  const e21 = ema(closes, 21);
  const e50 = ema(closes, 50);
  const rv = rsi(closes, 14);

  if ([e9, e21, e50, rv].some(x => x === null)) {
    return {
      signal: "WAIT",
      strength: 0,
      reason: "Indicators are calculating"
    };
  }

  const price = closes[closes.length - 1];
  const previous = closes[closes.length - 2];

  let score = 0;
  const reasons = [];

  function vote(condition, yes, no) {
    score += condition ? 1 : -1;
    reasons.push(condition ? yes : no);
  }

  vote(e9 > e21, "EMA 9 above EMA 21", "EMA 9 below EMA 21");
  vote(e21 > e50, "EMA 21 above EMA 50", "EMA 21 below EMA 50");
  vote(price > e9, "Price above EMA 9", "Price below EMA 9");
  vote(price > previous, "Latest candle rising", "Latest candle falling");

  if (rv >= 50 && rv <= 70) {
    score++;
    reasons.push("RSI bullish zone");
  } else if (rv < 45) {
    score--;
    reasons.push("RSI weak zone");
  }

  let signal = "WAIT";

  if (score >= 4) signal = "STRONG BUY";
  else if (score >= 2) signal = "BUY";
  else if (score <= -4) signal = "STRONG SELL";
  else if (score <= -2) signal = "SELL";

  return {
    signal,
    score,
    strength: Math.min(100, Math.round(Math.abs(score) / 5 * 100)),
    price: +price.toFixed(2),
    ema9: +e9.toFixed(2),
    ema21: +e21.toFixed(2),
    ema50: +e50.toFixed(2),
    rsi: +rv.toFixed(2),
    reasons,
    reason: reasons.join(" · ")
  };
}

function refreshSignal(symbol) {
  signals[symbol] = calculateSignal(candles[symbol]);
}

// ---------------- LIVE CANDLE UPDATE ----------------

function addTickCandle(symbol, price, timestamp) {
  if (!MARKETS[symbol] || !Number.isFinite(price) || price <= 0) {
    return;
  }

  const time = Math.floor((timestamp || Date.now()) / 60000) * 60;
  const rows = candles[symbol];

  let current = rows[rows.length - 1];

  if (!current || current.time !== time) {
    current = {
      time,
      open: price,
      high: price,
      low: price,
      close: price,
      volume: 0
    };

    rows.push(current);
  } else {
    current.high = Math.max(current.high, price);
    current.low = Math.min(current.low, price);
    current.close = price;
  }

  if (rows.length > 2500) rows.shift();

  rebuild(symbol);
  refreshSignal(symbol);
}

// ---------------- ANGEL ONE TICK HANDLER ----------------

function handleTickPacket(packet) {
  if (!packet) return;

  if (Array.isArray(packet)) {
    for (const item of packet) {
      handleTickPacket(item);
    }
    return;
  }

  const token = String(
    packet.token ??
    packet.symbolToken ??
    packet.symboltoken ??
    packet.instrument_token ??
    ""
  );

  let rawPrice =
    packet.last_traded_price ??
    packet.lastTradedPrice ??
    packet.ltp ??
    packet.close ??
    packet.last_price;

  let price = num(rawPrice);

  if (price > 100000) {
    price /= 100;
  }

  const epoch = parseEpoch(
    packet.exchange_timestamp ??
    packet.exchangeTimestamp ??
    packet.last_traded_timestamp ??
    packet.timestamp ??
    packet.ltt
  );

  const timestamp = epoch ? epoch * 1000 : Date.now();

  if (!token || price <= 0) return;

  for (const [symbol, market] of Object.entries(MARKETS)) {
    if (token === market.token) {
      ticks[symbol] = {
        price,
        time: Date.now(),
        exchangeTime: timestamp
      };

      lastUpdate = Date.now();
      lastTickAt = lastUpdate;
      feedHealthy = true;

      addTickCandle(symbol, price, timestamp);
      return;
    }
  }
}

// ---------------- ANGEL ONE LOGIN ----------------

async function loginAngelOne() {
  if (loginInProgress) {
    throw new Error("Angel One login already in progress");
  }

  loginInProgress = true;

  try {
    const apiKey = (process.env.ANGEL_API_KEY || "").trim();

    const clientCode = (
      process.env.ANGEL_CLIENT_ID ||
      process.env.ANGEL_CLIENT_CODE ||
      ""
    ).trim();

    const pin = (
      process.env.ANGEL_PIN ||
      process.env.ANGEL_PASSWORD ||
      ""
    ).trim();

    const secret = (process.env.ANGEL_TOTP_SECRET || "")
      .replace(/\s+/g, "")
      .toUpperCase();

    if (!apiKey || !clientCode || !pin || !secret) {
      throw new Error(
        "Missing Render variables: ANGEL_API_KEY, ANGEL_CLIENT_ID, ANGEL_PIN, ANGEL_TOTP_SECRET"
      );
    }

    if (!/^[A-Z2-7]+=*$/i.test(secret)) {
      throw new Error(
        "ANGEL_TOTP_SECRET must be the Base32 secret key, not a QR URL or current OTP"
      );
    }

    authenticator.options = {
      ...authenticator.options,
      algorithm: "sha1",
      digits: 6,
      step: 30
    };

    smartApi = new SmartAPI({
      api_key: apiKey
    });

    const otp = authenticator.generate(secret);

    const response = await smartApi.generateSession(
      clientCode,
      pin,
      otp
    );

    if (!response?.status || !response?.data?.jwtToken) {
      throw new Error(
        `${response?.errorcode || "LOGIN_FAILED"}: ${response?.message || "Angel One login rejected"}`
      );
    }

    jwtToken = response.data.jwtToken;

    feedToken =
      response.data.feedToken ||
      (typeof smartApi.getfeedToken === "function"
        ? smartApi.getfeedToken()
        : null);

    if (!feedToken) {
      jwtToken = null;
      throw new Error("Login succeeded but Feed Token was not returned");
    }

    console.log("[ANGEL LOGIN SUCCESS]");

    return true;

  } finally {
    loginInProgress = false;
  }
}

// ---------------- HISTORICAL DATA ----------------

async function loadHistorical(symbol) {
  if (!smartApi || !jwtToken) return;

  const market = MARKETS[symbol];

  const params = {
    exchange: market.exchange,
    symboltoken: market.token,
    interval: "ONE_MINUTE",
    fromdate: istDate(
      new Date(Date.now() - 5 * 24 * 60 * 60 * 1000)
    ),
    todate: istDate(new Date())
  };

  const response = await smartApi.getCandleData(params);

  if (response?.status && Array.isArray(response.data)) {
    candles[symbol] = mergeCandles(
      candles[symbol],
      response.data.map(normalizeCandle).filter(Boolean)
    );

    rebuild(symbol);
    refreshSignal(symbol);

    console.log(
      `[HISTORY] ${symbol}: ${response.data.length} candles`
    );

  } else {
    console.warn(
      `[HISTORY EMPTY] ${symbol}: ${response?.errorcode || ""} ${response?.message || "No historical data"}`
    );
  }
}

async function loadAllHistorical() {
  for (const symbol of Object.keys(MARKETS)) {
    try {
      await loadHistorical(symbol);
    } catch (error) {
      lastError = `History ${symbol}: ${error.message}`;
      console.error("[HISTORY ERROR]", symbol, error.message);
    }

    await new Promise(resolve => setTimeout(resolve, 500));
  }
}

// ---------------- WEBSOCKET ----------------

async function connectSocket() {
  if (!jwtToken || !feedToken) {
    throw new Error("Angel One login required before WebSocket connection");
  }

  if (socket) {
    try {
      socket.close();
    } catch (_) {}

    socket = null;
  }

  const clientCode = (
    process.env.ANGEL_CLIENT_ID ||
    process.env.ANGEL_CLIENT_CODE ||
    ""
  ).trim();

  const apiKey = (process.env.ANGEL_API_KEY || "").trim();

  socket = new WebSocketV2({
    jwttoken: jwtToken,
    apikey: apiKey,
    clientcode: clientCode,
    feedtype: feedToken
  });

  socket.on("tick", handleTickPacket);
  socket.on("data", handleTickPacket);

  socket.on("error", error => {
    connected = false;
    feedHealthy = false;

    lastError = error?.message || String(error);

    console.error("[WEBSOCKET ERROR]", lastError);
  });

  socket.on("close", () => {
    connected = false;
    feedHealthy = false;

    console.warn("[WEBSOCKET CLOSED]");
  });

  await socket.connect();

  connected = true;
  lastError = null;

  const subscriptions = [
    {
      correlationID: "aaradhya_nifty",
      action: 1,
      mode: 1,
      exchangeType: 1,
      tokens: [MARKETS.NIFTY.token]
    },
    {
      correlationID: "aaradhya_banknifty",
      action: 1,
      mode: 1,
      exchangeType: 1,
      tokens: [MARKETS.BANKNIFTY.token]
    },
    {
      correlationID: "aaradhya_sensex",
      action: 1,
      mode: 1,
      exchangeType: 3,
      tokens: [MARKETS.SENSEX.token]
    }
  ];

  for (const request of subscriptions) {
    await Promise.resolve(socket.fetchData(request));
  }

  console.log("[WEBSOCKET CONNECTED; SUBSCRIPTIONS SENT]");
}

// ---------------- PAPER STORAGE ----------------

let paperState = {
  balance: STARTING_BALANCE,
  positions: [],
  history: []
};

function loadPaper() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });

    if (fs.existsSync(PAPER_FILE)) {
      const saved = JSON.parse(
        fs.readFileSync(PAPER_FILE, "utf8")
      );

      paperState = {
        balance: Number.isFinite(Number(saved.balance))
          ? Number(saved.balance)
          : STARTING_BALANCE,

        positions: Array.isArray(saved.positions)
          ? saved.positions
          : [],

        history: Array.isArray(saved.history)
          ? saved.history
          : []
      };
    }
  } catch (error) {
    console.error("[PAPER READ ERROR]", error.message);
  }
}

function savePaper() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });

    const temp = PAPER_FILE + ".tmp";

    fs.writeFileSync(
      temp,
      JSON.stringify(paperState, null, 2)
    );

    fs.renameSync(temp, PAPER_FILE);

  } catch (error) {
    lastError = `Paper storage: ${error.message}`;
  }
}

function ltp(symbol) {
  return num(ticks[symbol]?.price);
}

// ---------------- API ROUTES ----------------

app.get("/api/health", (req, res) => {
  res.json({
    ok: true,
    app: "AARADHYA TRADING",
    version: VERSION,
    server: "ONLINE",
    realOrdersEnabled: false,
    timestamp: Date.now()
  });
});

app.get("/api/status", (req, res) => {
  res.json({
    status: "online",
    project: "AARADHYA TRADING",
    version: VERSION,
    mode: "READ_ONLY_SIGNAL",

    dataMode: feedHealthy
      ? "LIVE_DATA_CONNECTED"
      : "LIVE_DATA_NOT_CONNECTED",

    angelOne: Boolean(jwtToken),
    websocket: connected,
    feedHealthy,

    realOrdersEnabled: false,

    lastError,
    lastUpdate,
    lastTickAt,

    markets: Object.fromEntries(
      Object.entries(MARKETS).map(([key, market]) => [
        key,
        {
          name: market.name,
          ltp: ltp(key),
          hasLiveTick: Boolean(ticks[key])
        }
      ])
    )
  });
});

app.get("/api/markets", (req, res) => {
  const result = {};

  for (const [symbol, market] of Object.entries(MARKETS)) {
    result[symbol] = {
      ...market,
      ltp: ltp(symbol),
      tick: ticks[symbol],
      signal: signals[symbol],
      candles: candleCache[symbol].ONE_MINUTE || []
    };
  }

  res.json({
    success: true,
    markets: result
  });
});

// ---------------- CANDLE API ----------------

function sendCandles(req, res, symbol) {
  const interval = String(
    req.query.interval || "ONE_MINUTE"
  ).toUpperCase();

  if (!MARKETS[symbol]) {
    return res.status(400).json({
      success: false,
      error: "Unknown market"
    });
  }

  if (!INTERVALS[interval]) {
    return res.status(400).json({
      success: false,
      error: "Unsupported interval"
    });
  }

  const rows = candleCache[symbol][interval] || [];

  res.json({
    success: true,
    symbol,
    interval,
    candles: rows,
    signal: calculateSignal(rows),
    count: rows.length
  });
}

app.get("/api/candles", (req, res) => {
  sendCandles(
    req,
    res,
    String(req.query.market || "NIFTY").toUpperCase()
  );
});

app.get("/api/candles/:symbol", (req, res) => {
  sendCandles(
    req,
    res,
    req.params.symbol.toUpperCase()
  );
});

app.get("/api/signals", (req, res) => {
  res.json(signals);
});

// ---------------- PAPER API ----------------

app.get("/api/paper", (req, res) => {
  res.json({
    mode: "PAPER_ONLY",
    realOrdersEnabled: false,
    ...paperState
  });
});

app.post("/api/paper/buy", (req, res) => {
  const symbol = String(req.body.symbol || "").toUpperCase();
  const quantity = Math.floor(num(req.body.quantity));
  const price = ltp(symbol);

  if (!MARKETS[symbol]) {
    return res.status(400).json({
      success: false,
      error: "Invalid symbol"
    });
  }

  if (!price || quantity < 1) {
    return res.status(400).json({
      success: false,
      error: "Live price or valid quantity unavailable"
    });
  }

  const cost = price * quantity;

  if (cost > paperState.balance) {
    return res.status(400).json({
      success: false,
      error: "Insufficient paper balance"
    });
  }

  paperState.balance -= cost;

  const position = {
    id: Date.now(),
    symbol,
    quantity,
    entryPrice: price,
    time: new Date().toISOString()
  };

  paperState.positions.push(position);

  paperState.history.unshift({
    ...position,
    action: "PAPER BUY"
  });

  savePaper();

  res.json({
    success: true,
    mode: "PAPER_ONLY",
    realOrdersEnabled: false,
    balance: paperState.balance,
    position
  });
});

app.post("/api/paper/sell", (req, res) => {
  const id = num(req.body.id);

  const position = paperState.positions.find(
    x => Number(x.id) === id
  );

  if (!position) {
    return res.status(404).json({
      success: false,
      error: "Paper position not found"
    });
  }

  const price = ltp(position.symbol);

  if (!price) {
    return res.status(400).json({
      success: false,
      error: "Live price unavailable"
    });
  }

  const pnl =
    (price - position.entryPrice) * position.quantity;

  paperState.balance += price * position.quantity;

  paperState.positions = paperState.positions.filter(
    x => Number(x.id) !== id
  );

  paperState.history.unshift({
    ...position,
    action: "PAPER SELL",
    exitPrice: price,
    pnl,
    exitTime: new Date().toISOString()
  });

  savePaper();

  res.json({
    success: true,
    mode: "PAPER_ONLY",
    realOrdersEnabled: false,
    balance: paperState.balance,
    pnl
  });
});

// ---------------- LIVE STREAM API ----------------

app.get("/api/live-stream", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");

  res.flushHeaders?.();

  const send = () => {
    res.write(
      `data: ${JSON.stringify({
        ticks,
        signals,
        connected,
        feedHealthy,
        lastUpdate
      })}\n\n`
    );
  };

  send();

  const timer = setInterval(send, 1000);

  req.on("close", () => {
    clearInterval(timer);
  });
});

// ---------------- RECONNECT API ----------------

app.post("/api/reconnect", async (req, res) => {
  if (reconnectInProgress) {
    return res.status(409).json({
      success: false,
      error: "Reconnect already in progress"
    });
  }

  reconnectInProgress = true;

  try {
    connected = false;
    feedHealthy = false;

    await loginAngelOne();
    await loadAllHistorical();
    await connectSocket();

    res.json({
      success: true,
      message: "Login and WebSocket subscription request completed. Waiting for first live tick."
    });

  } catch (error) {
    connected = false;
    feedHealthy = false;
    lastError = error.message;

    res.status(500).json({
      success: false,
      error: error.message
    });

  } finally {
    reconnectInProgress = false;
  }
});

// ---------------- REAL ORDERS DISABLED ----------------

app.post("/api/order", (req, res) => {
  res.status(403).json({
    success: false,
    mode: "READ_ONLY_SIGNAL",
    realOrdersEnabled: false,
    message: "Real orders are disabled."
  });
});

// ---------------- FRONTEND ----------------

app.get("*", (req, res) => {
  res.sendFile(
    path.join(__dirname, "public", "index.html")
  );
});

// ---------------- STARTUP ----------------

async function startAngel() {
  if (reconnectInProgress) return;

  reconnectInProgress = true;

  try {
    await loginAngelOne();
    await loadAllHistorical();
    await connectSocket();

    console.log(
      "[ANGEL STARTUP COMPLETE] Waiting for live ticks."
    );

  } catch (error) {
    connected = false;
    feedHealthy = false;
    lastError = error.message;

    console.error(
      "[ANGEL STARTUP ERROR]",
      lastError
    );

  } finally {
    reconnectInProgress = false;
  }
}

loadPaper();

app.listen(PORT, "0.0.0.0", () => {
  console.log(
    `AARADHYA TRADING ${VERSION} running on port ${PORT}`
  );

  console.log(
    "READ-ONLY SIGNAL MODE. REAL ORDERS DISABLED."
  );

  startAngel();
});

// Historical refresh every five minutes
setInterval(() => {
  if (smartApi && jwtToken) {
    loadAllHistorical().catch(error => {
      lastError = error.message;
      console.error("[HISTORY REFRESH ERROR]", error.message);
    });
  }
}, 5 * 60 * 1000);

// Mark feed unhealthy if no tick arrives for 30 seconds
setInterval(() => {
  if (lastTickAt && Date.now() - lastTickAt > 30000) {
    feedHealthy = false;
  }
}, 5000);
