
const express = require("express");
const cors = require("cors");
require("dotenv").config();

const app = express();
const PORT = process.env.PORT || 10000;

app.use(cors());
app.use(express.json());
app.use(express.static("public"));

app.get("/api/status", (req, res) => {
  res.json({
    status: "online",
    project: "AARADHYA TRADING",
    mode: "PAPER_ANALYSIS",
    markets: ["NIFTY 50", "BANKNIFTY", "SENSEX"],
    dataMode: "LIVE_API_PENDING",
    liveDataConnected: false,
    realOrdersEnabled: false
  });
});

app.get("/", (req, res) => {
  res.sendFile(__dirname + "/public/index.html");
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`AARADHYA TRADING running on port ${PORT}`);
});
