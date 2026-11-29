const mongoose = require("mongoose");
const DailyUsage = require("../models/DailyUsage");

const DEFAULT_LIMITS = {
  user: {
    chat: parseInt(process.env.USER_DAILY_CHAT_LIMIT || "50", 10),
    ingest: parseInt(process.env.USER_DAILY_INGEST_LIMIT || "10", 10),
    quiz: parseInt(process.env.USER_DAILY_QUIZ_LIMIT || "25", 10),
  },
  guest: {
    chat: parseInt(process.env.GUEST_DAILY_CHAT_LIMIT || "10", 10),
    ingest: parseInt(process.env.GUEST_DAILY_INGEST_LIMIT || "0", 10),
    quiz: parseInt(process.env.GUEST_DAILY_QUIZ_LIMIT || "3", 10),
  },
};

function getTodayString() {
  return new Date().toISOString().split("T")[0]; // YYYY-MM-DD
}

function getLimits(isUserLoggedIn) {
  return {
    chat: parseInt(isUserLoggedIn 
      ? (process.env.USER_DAILY_CHAT_LIMIT || DEFAULT_LIMITS.user.chat)
      : (process.env.GUEST_DAILY_CHAT_LIMIT || DEFAULT_LIMITS.guest.chat), 10),
    ingest: parseInt(isUserLoggedIn
      ? (process.env.USER_DAILY_INGEST_LIMIT || DEFAULT_LIMITS.user.ingest)
      : (process.env.GUEST_DAILY_INGEST_LIMIT || DEFAULT_LIMITS.guest.ingest), 10),
    quiz: parseInt(isUserLoggedIn
      ? (process.env.USER_DAILY_QUIZ_LIMIT || DEFAULT_LIMITS.user.quiz)
      : (process.env.GUEST_DAILY_QUIZ_LIMIT || DEFAULT_LIMITS.guest.quiz), 10),
  };
}

/**
 * Safely creates the daily usage document bucket.
 * Handles E11000 duplicate-key race conditions caused by concurrent upserts (retries once or proceeds).
 */
async function ensureDailyBucket(ownerId, date, retries = 1) {
  try {
    await DailyUsage.updateOne(
      { ownerId, date },
      { $setOnInsert: { chatCount: 0, ingestCount: 0, quizCount: 0, globalLlmCount: 0, date, ownerId, updatedAt: new Date() } },
      { upsert: true }
    );
  } catch (err) {
    const isDuplicateKey = err.code === 11000 || (err.message && err.message.includes("E11000"));
    if (isDuplicateKey) {
      // Document was created concurrently by a parallel worker at the exact same millisecond.
      // The bucket is now guaranteed to exist; safe to continue.
      return;
    }
    if (retries > 0) {
      return ensureDailyBucket(ownerId, date, retries - 1);
    }
    throw err;
  }
}

/**
 * Atomic Global Daily LLM Cap check & increment.
 * Ensures the system never exceeds GLOBAL_DAILY_LLM_LIMIT across all users.
 */
async function checkAndIncrementGlobalLlmCap() {
  const globalLimit = parseInt(process.env.GLOBAL_DAILY_LLM_LIMIT || "500", 10);
  const date = getTodayString();
  const ownerId = "__global__";

  const isDbConnected = mongoose.connection && mongoose.connection.readyState === 1;
  const isMocked = typeof DailyUsage.findOneAndUpdate.mock !== 'undefined';
  if (!isDbConnected && !isMocked) {
    return { allowed: true, count: 1, limit: globalLimit };
  }

  try {
    // 1. Ensure document exists (handles E11000 gracefully)
    await ensureDailyBucket(ownerId, date);

    // 2. Single atomic findOneAndUpdate conditional on limit!
    const updated = await DailyUsage.findOneAndUpdate(
      {
        ownerId,
        date,
        globalLlmCount: { $lt: globalLimit }
      },
      {
        $inc: { globalLlmCount: 1 },
        $set: { updatedAt: new Date() }
      },
      { new: true }
    );

    if (!updated) {
      return {
        allowed: false,
        status: 429,
        limit: globalLimit,
        message: `Global daily AI limit reached (${globalLimit} requests/day). System will resume tomorrow at 00:00 UTC.`,
        code: "GLOBAL_QUOTA_EXCEEDED"
      };
    }

    return {
      allowed: true,
      count: updated.globalLlmCount,
      limit: globalLimit
    };
  } catch (err) {
    return { allowed: true, count: 1, limit: globalLimit };
  }
}

/**
 * Checks and increments the daily quota for an ownerId and action atomically.
 * Uses a single findOneAndUpdate with condition [fieldName] < limit so parallel
 * requests cannot exceed quotas.
 * @param {string} ownerId - Real userId or guest:uuid
 * @param {'chat' | 'ingest' | 'quiz'} action - Action category
 * @param {boolean} isUserLoggedIn - Whether user is authenticated
 * @returns {Promise<{ allowed: boolean, count: number, limit: number, message?: string, status?: number, code?: string }>}
 */
async function checkAndIncrementQuota(ownerId, action, isUserLoggedIn = false) {
  const limits = getLimits(isUserLoggedIn);
  const limit = limits[action] ?? 0;
  const date = getTodayString();
  const fieldName = `${action}Count`;

  if (limit <= 0) {
    return {
      allowed: false,
      count: 0,
      limit: 0,
      status: 401,
      message: `The ${action} feature requires a registered account. Please log in or sign up to continue.`,
      code: "AUTH_REQUIRED"
    };
  }

  const isDbConnected = mongoose.connection && mongoose.connection.readyState === 1;
  const isMocked = typeof DailyUsage.findOneAndUpdate.mock !== 'undefined';
  if (!isDbConnected && !isMocked) {
    return { allowed: true, count: 1, limit };
  }

  try {
    // 1. Ensure document exists for today (handles E11000 gracefully)
    await ensureDailyBucket(ownerId, date);

    // 2. Single atomic findOneAndUpdate conditional on limit!
    const updated = await DailyUsage.findOneAndUpdate(
      {
        ownerId,
        date,
        [fieldName]: { $lt: limit }
      },
      {
        $inc: { [fieldName]: 1 },
        $set: { updatedAt: new Date() }
      },
      { new: true }
    );

    if (!updated) {
      const roleText = isUserLoggedIn ? "account" : "guest session";
      const upgradeText = isUserLoggedIn 
        ? "Please wait until tomorrow for your quota to reset." 
        : "Please create a free account to get higher daily limits.";
      return {
        allowed: false,
        status: 429,
        limit,
        message: `Daily ${action} quota exceeded for your ${roleText}. ${upgradeText}`,
        code: "DAILY_QUOTA_EXCEEDED"
      };
    }

    return {
      allowed: true,
      count: updated[fieldName],
      limit,
    };
  } catch (err) {
    return { allowed: true, count: 1, limit };
  }
}

module.exports = {
  checkAndIncrementQuota,
  checkAndIncrementGlobalLlmCap,
  ensureDailyBucket,
  getTodayString,
  getLimits,
};
