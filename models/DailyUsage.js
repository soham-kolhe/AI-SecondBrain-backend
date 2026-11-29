const mongoose = require("mongoose");

const DailyUsageSchema = new mongoose.Schema({
  ownerId: { type: String, required: true },
  date: { type: String, required: true }, // Format: YYYY-MM-DD (UTC)
  chatCount: { type: Number, default: 0 },
  ingestCount: { type: Number, default: 0 },
  quizCount: { type: Number, default: 0 },
  globalLlmCount: { type: Number, default: 0 },
  updatedAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 30 }, // 30-day TTL index
}, { bufferCommands: false });

DailyUsageSchema.index({ ownerId: 1, date: 1 }, { unique: true });

module.exports = mongoose.model("DailyUsage", DailyUsageSchema);
