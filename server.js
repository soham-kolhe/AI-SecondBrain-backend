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
app.use(cors({
  origin: [
    'http://localhost:5173',
    'http://localhost:3000',
    process.env.CLIENT_URL
  ].filter(Boolean),
  credentials: true,
}));
app.use(cookieParser());
app.use(express.json());

// Connect Database
connectDB();

// Mount Routes
app.use("/auth", authRoutes);
app.use("/files", fileRoutes); 
app.use("/chat", chatRoutes);  
app.use("/analytics", analyticsRoutes);

// Legacy root-level paths (used by client for /ingest, /ask, /proactive-review, /track-performance)
app.use("/", fileRoutes);
app.use("/", chatRoutes);
app.use("/", analyticsRoutes);

// Centralized error handler
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(err.status || 500).json({
    error: err.message || 'Internal server error',
  });
});

app.listen(5000, () => console.log("🚀 Server on 5000"));
