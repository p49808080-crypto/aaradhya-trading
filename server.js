
const MARKET_TOKENS = {
  "99926000": "NIFTY 50",
  "99926009": "BANKNIFTY",
  "99919000": "SENSEX"
};

// Decode Angel One WebSocket 2.0 LTP packet
function decodeAngelLTP(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 51) {
    throw new Error("Invalid LTP packet");
  }

  const mode = buffer.readUInt8(0);
  const exchangeType = buffer.readUInt8(1);

  if (mode !== 1) {
    throw new Error("Not an LTP packet");
  }

  const token = buffer
    .subarray(2, 27)
    .toString("utf8")
    .replace(/\0/g, "")
    .trim();

  const exchangeTimestamp = Number(
    buffer.readBigInt64LE(35)
  );

  const pricePaise = Number(
    buffer.readBigInt64LE(43)
  );

  const market = MARKET_TOKENS[token];

  if (!market || !Number.isFinite(pricePaise) ||
      pricePaise <= 0) {
    throw new Error("Invalid market tick");
  }

  return {
    market,
    token,
    exchangeType,
    price: pricePaise / 100,
    timestamp: new Date(exchangeTimestamp).toISOString()
  };
}
