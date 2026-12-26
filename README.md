
# AARADHYA TRADING
## Version 3.0.0

Live Market Data Display Dashboard.

### Markets
- NIFTY 50
- BANKNIFTY
- SENSEX

### Features
- Live Market Display
- Market Connection Status
- Automatic Refresh (3 seconds)
- No Random Prices
- No Demo Prices
- No Candlestick Chart
- No Real Order Placement
- Read-Only Dashboard

### Project Structure

aaradhya-trading/
- package.json
- server.js
- public/
  - index.html

### Installation

```bash
npm install
```

### Start Server

```bash
npm start
```

### API Endpoints

- `/api/status`
- `/api/market`
- `/api/markets`
- `/api/market/:name`
- `/api/health`

### Configuration

- randomPricesEnabled: false
- demoPricesEnabled: false
- realOrdersEnabled: false
- candlestickChartEnabled: false
- tradingSignalsEnabled: false

### Live Data Status

The dashboard displays actual market data only when a verified live data feed is connected.

Until then, prices remain `--`.

### Project Name

AARADHYA TRADING

### Version

3.0.0
