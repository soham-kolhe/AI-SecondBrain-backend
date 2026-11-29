let Redis;
try {
  Redis = require('ioredis');
} catch (e) {
  Redis = null;
}

const logger = require("../utils/logger");

let redisClient = null;
if (Redis && process.env.REDIS_URL) {
  try {
    redisClient = new Redis(process.env.REDIS_URL, {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });
    redisClient.on('error', (err) => {
      logger.error("Redis connection error in rateLimiter", { error: err.message });
    });
  } catch (err) {
    redisClient = null;
  }
}

const rateLimitWindowMs = 15 * 60 * 1000; // 15 minutes

// In-memory fallback store
const askRequests = new Map();
const ingestRequests = new Map();

const checkLimitInMemory = (store, limit, ip) => {
  const now = Date.now();
  if (!store.has(ip)) {
    store.set(ip, []);
  }

  const timestamps = store.get(ip);
  const validTimestamps = timestamps.filter(t => now - t < rateLimitWindowMs);
  
  if (validTimestamps.length >= limit) {
    return false;
  }

  validTimestamps.push(now);
  store.set(ip, validTimestamps);
  return true;
};

const cleanupStore = (store) => {
  const now = Date.now();
  for (const [ip, timestamps] of store.entries()) {
    const valid = timestamps.filter(t => now - t < rateLimitWindowMs);
    if (valid.length === 0) {
      store.delete(ip);
    } else {
      store.set(ip, valid);
    }
  }
};

const cleanupInterval = setInterval(() => {
  cleanupStore(askRequests);
  cleanupStore(ingestRequests);
}, rateLimitWindowMs);
cleanupInterval.unref();

async function checkRateLimit(type, limit, ip) {
  if (redisClient && redisClient.status === 'ready') {
    try {
      const key = `rl:${type}:${ip}`;
      const count = await redisClient.incr(key);
      if (count === 1) {
        await redisClient.expire(key, 900);
      }
      return count <= limit;
    } catch (e) {
      // Fallback to memory on error
    }
  }

  const store = type === 'ask' ? askRequests : ingestRequests;
  return checkLimitInMemory(store, limit, ip);
}

function getClientIp(req) {
  // Rely directly on Express trust proxy (req.ip).
  // Express traverses X-Forwarded-For from right to left based on TRUST_PROXY_HOPS,
  // preventing client spoofing of injected leftmost entries.
  return req.ip || req.socket?.remoteAddress || '127.0.0.1';
}

exports.getClientIp = getClientIp;

exports.askLimiter = async (req, res, next) => {
  const ip = getClientIp(req);
  const isAllowed = await checkRateLimit('ask', 100, ip);
  if (!isAllowed) {
    return res.status(429).json({
      error: "Too many questions asked. Please try again after 15 minutes.",
      code: "RATE_LIMIT_EXCEEDED"
    });
  }
  next();
};

exports.ingestLimiter = async (req, res, next) => {
  const ip = getClientIp(req);
  const isAllowed = await checkRateLimit('ingest', 10, ip);
  if (!isAllowed) {
    return res.status(429).json({
      error: "Too many file ingest attempts. Please try again after 15 minutes.",
      code: "RATE_LIMIT_EXCEEDED"
    });
  }
  next();
};
