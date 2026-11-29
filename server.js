require("dotenv").config();
const express = require("express");
const cors = require("cors");
const cookieParser = require("cookie-parser");
const connectDB = require("./config/db");

// Routes
const authRoutes = require("./routes/auth");
const fileRoutes = require("./routes/fileRoutes");
const chatRoutes = require("./routes/chatRoutes");
const analyticsRoutes = require("./routes/analyticsRoutes");

const app = express();

// Trust proxy for reverse proxies / PaaS (2 hops for Vercel Edge rewrite + Azure App Service/Heroku)
const trustProxyHops = process.env.TRUST_PROXY_HOPS ? parseInt(process.env.TRUST_PROXY_HOPS, 10) : 2;
app.set("trust proxy", trustProxyHops);

const allowedOrigins = [
  'http://localhost:5173',
  'http://localhost:3000',
  ...(process.env.CLIENT_URL ? process.env.CLIENT_URL.split(',').map(s => s.trim()) : [])
].filter(Boolean);

app.use(cors({
  origin: allowedOrigins,
  credentials: true,
}));
app.use(cookieParser());
app.use(express.json());

// Health check endpoint for cloud probes
app.get(["/health", "/api/health"], (req, res) => {
  res.status(200).json({ status: "ok", timestamp: new Date().toISOString() });
});

// Connect Database
connectDB();

// Mount Routes (supporting both direct root calls and /api prefixed calls)
const mountRoutes = (prefix = "") => {
  app.use(`${prefix}/auth`, authRoutes);
  app.use(`${prefix}/files`, fileRoutes); 
  app.use(`${prefix}/chat`, chatRoutes);  
  app.use(`${prefix}/analytics`, analyticsRoutes);

  // Legacy paths (/ingest, /ask, /proactive-review, /track-performance)
  app.use(`${prefix}`, fileRoutes);
  app.use(`${prefix}`, chatRoutes);
  app.use(`${prefix}`, analyticsRoutes);
};

mountRoutes("");
mountRoutes("/api");

// Centralized error handler
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(err.status || 500).json({
    error: err.message || 'Internal server error',
  });
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`🚀 Server on ${PORT}`));
