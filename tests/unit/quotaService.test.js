const test = require('node:test');
const assert = require('node:assert');
const { mock } = require('node:test');

const DailyUsage = require('../../models/DailyUsage');
const {
  checkAndIncrementQuota,
  checkAndIncrementGlobalLlmCap,
  getTodayString
} = require('../../services/quotaService');
const { getClientIp } = require('../../middlewares/rateLimiter');

test('Daily Quota & Abuse Protection Service', async (t) => {
  t.afterEach(() => {
    mock.restoreAll();
  });

  await t.test('should return today date string in YYYY-MM-DD format', () => {
    const today = getTodayString();
    assert.match(today, /^\d{4}-\d{2}-\d{2}$/);
  });

  await t.test('should allow chat action and increment count atomically when below limit', async () => {
    mock.method(DailyUsage, 'updateOne', async () => ({}));
    mock.method(DailyUsage, 'findOneAndUpdate', async (filter, update) => {
      // Verify atomic limit condition is passed in the filter
      assert.strictEqual(filter.chatCount.$lt, 50);
      return { chatCount: 1 };
    });

    const res = await checkAndIncrementQuota('user-123', 'chat', true);
    assert.strictEqual(res.allowed, true);
    assert.strictEqual(res.count, 1);
    assert.ok(res.limit > 0);
  });

  await t.test('should atomically reject with 429 when findOneAndUpdate limit condition fails (concurrency safe)', async () => {
    mock.method(DailyUsage, 'updateOne', async () => ({}));
    // When count >= limit, MongoDB findOneAndUpdate returns null because $lt condition does not match
    mock.method(DailyUsage, 'findOneAndUpdate', async () => null);

    const res = await checkAndIncrementQuota('user-123', 'chat', true);
    assert.strictEqual(res.allowed, false);
    assert.strictEqual(res.status, 429);
    assert.strictEqual(res.code, 'DAILY_QUOTA_EXCEEDED');
    assert.ok(res.message.includes('Daily chat quota exceeded'));
  });

  await t.test('should reject with 429 when guest exceeds daily chat quota', async () => {
    mock.method(DailyUsage, 'updateOne', async () => ({}));
    mock.method(DailyUsage, 'findOneAndUpdate', async () => null);

    const res = await checkAndIncrementQuota('guest:uuid-1', 'chat', false);
    assert.strictEqual(res.allowed, false);
    assert.strictEqual(res.status, 429);
    assert.ok(res.message.includes('Daily chat quota exceeded'));
    assert.ok(res.message.includes('create a free account'));
  });

  await t.test('should reject guest ingest attempts with 401 (guest ingest limit = 0)', async () => {
    const res = await checkAndIncrementQuota('guest:uuid-1', 'ingest', false);
    assert.strictEqual(res.allowed, false);
    assert.strictEqual(res.status, 401);
    assert.ok(res.message.includes('requires a registered account'));
  });

  await t.test('should allow user ingest within limit and reject when limit reached', async () => {
    mock.method(DailyUsage, 'updateOne', async () => ({}));
    mock.method(DailyUsage, 'findOneAndUpdate', async (filter) => {
      assert.strictEqual(filter.ingestCount.$lt, 10);
      return { ingestCount: 3 };
    });

    const res1 = await checkAndIncrementQuota('user-123', 'ingest', true);
    assert.strictEqual(res1.allowed, true);

    mock.restoreAll();

    // At limit: findOneAndUpdate condition fails
    mock.method(DailyUsage, 'updateOne', async () => ({}));
    mock.method(DailyUsage, 'findOneAndUpdate', async () => null);
    const res2 = await checkAndIncrementQuota('user-123', 'ingest', true);
    assert.strictEqual(res2.allowed, false);
    assert.strictEqual(res2.status, 429);
  });

  await t.test('Global daily LLM cap allows requests below limit and rejects with 429 at limit', async () => {
    mock.method(DailyUsage, 'updateOne', async () => ({}));
    mock.method(DailyUsage, 'findOneAndUpdate', async (filter) => {
      assert.strictEqual(filter.globalLlmCount.$lt, 500);
      return { globalLlmCount: 15 };
    });

    const resAllowed = await checkAndIncrementGlobalLlmCap();
    assert.strictEqual(resAllowed.allowed, true);
    assert.strictEqual(resAllowed.count, 15);

    mock.restoreAll();

    // When global cap reached (500)
    mock.method(DailyUsage, 'updateOne', async () => ({}));
    mock.method(DailyUsage, 'findOneAndUpdate', async () => null);

    const resBlocked = await checkAndIncrementGlobalLlmCap();
    assert.strictEqual(resBlocked.allowed, false);
    assert.strictEqual(resBlocked.status, 429);
    assert.strictEqual(resBlocked.code, 'GLOBAL_QUOTA_EXCEEDED');
    assert.ok(resBlocked.message.includes('Global daily AI limit reached'));
  });

  await t.test('getClientIp should use req.ip resolved by Express trust-proxy and ignore spoofed leftmost headers', () => {
    // Simulate an Express request where trust proxy has resolved the real client IP into req.ip,
    // while an attacker injected a spoofed leftmost IP into X-Forwarded-For:
    const req = {
      ip: '198.51.100.42', // Real client IP computed by Express
      headers: {
        'x-forwarded-for': '10.99.99.99, 198.51.100.42, 10.0.0.1' // Attacker injected 10.99.99.99
      },
      socket: { remoteAddress: '10.0.0.1' }
    };

    const extractedIp = getClientIp(req);
    // Must return req.ip (198.51.100.42) and NOT the spoofed 10.99.99.99
    assert.strictEqual(extractedIp, '198.51.100.42');
    assert.notStrictEqual(extractedIp, '10.99.99.99');
  });

  await t.test('should handle E11000 duplicate-key error on upsert bucket creation and proceed to findOneAndUpdate', async () => {
    // Simulate concurrent upsert race condition throwing E11000
    mock.method(DailyUsage, 'updateOne', async () => {
      const err = new Error('E11000 duplicate key error collection: second-brain.dailyusages index: ownerId_1_date_1 dup key');
      err.code = 11000;
      throw err;
    });

    mock.method(DailyUsage, 'findOneAndUpdate', async (filter) => {
      assert.strictEqual(filter.chatCount.$lt, 50);
      return { chatCount: 5 };
    });

    const res = await checkAndIncrementQuota('user-parallel', 'chat', true);
    assert.strictEqual(res.allowed, true);
    assert.strictEqual(res.count, 5);
  });

  await t.test('should retry once on transient error during bucket creation and succeed', async () => {
    let callCount = 0;
    mock.method(DailyUsage, 'updateOne', async () => {
      callCount++;
      if (callCount === 1) {
        throw new Error('Transient connection hiccup');
      }
      return {};
    });

    mock.method(DailyUsage, 'findOneAndUpdate', async () => ({ chatCount: 1 }));

    const res = await checkAndIncrementQuota('user-retry', 'chat', true);
    assert.strictEqual(res.allowed, true);
    assert.strictEqual(callCount, 2);
  });
});
