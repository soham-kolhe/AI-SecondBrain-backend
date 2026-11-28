const test = require('node:test');
const assert = require('node:assert');
const { calculateSM2, calculateCramMode } = require('../../services/srsService');

test('SM-2 Spaced Repetition Algorithm', async (t) => {
  await t.test('should return interval of 1 day for first review (repetitions = 0) and quality >= 3', () => {
    const result = calculateSM2(0, 0, 2.5, 4);
    assert.strictEqual(result.repetitions, 1);
    assert.strictEqual(result.interval, 1);
    assert.strictEqual(result.easeFactor, 2.5); // 2.5 + (0.1 - (5-4) * (0.08 + (5-4)*0.02)) = 2.5
    
    const todayMidnight = new Date();
    todayMidnight.setDate(todayMidnight.getDate() + 1);
    todayMidnight.setHours(0, 0, 0, 0);
    assert.strictEqual(result.nextReviewDate.getTime(), todayMidnight.getTime());
  });

  await t.test('should return interval of 6 days for second review (repetitions = 1) and quality >= 3', () => {
    const result = calculateSM2(1, 1, 2.5, 5);
    assert.strictEqual(result.repetitions, 2);
    assert.strictEqual(result.interval, 6);
    assert.ok(result.easeFactor > 2.5); // quality 5 should increase easeFactor
  });

  await t.test('should reset repetitions and set interval to 1 day on review quality < 3 (incorrect answer)', () => {
    const result = calculateSM2(4, 18, 2.4, 2);
    assert.strictEqual(result.repetitions, 0);
    assert.strictEqual(result.interval, 1);
    assert.ok(result.easeFactor < 2.4); // quality 2 should decrease ease factor
  });

  await t.test('should enforce a minimum ease factor of 1.3', () => {
    const result = calculateSM2(2, 6, 1.3, 0); // quality 0 (blackout) on low ease factor
    assert.strictEqual(result.easeFactor, 1.3);
  });
});

test('Session-Local Leitner Cram Mode Algorithm', async (t) => {
  await t.test('should queue missed card for repeat after 3 questions in session', () => {
    const result = calculateCramMode(0, false, 3);
    assert.strictEqual(result.nextBox, 0);
    assert.strictEqual(result.repeatAfterQuestions, 3);
    assert.strictEqual(result.isMastered, false);
  });

  await t.test('should advance box and scale delay on correct answer', () => {
    const result = calculateCramMode(1, true, 3);
    assert.strictEqual(result.nextBox, 2);
    assert.strictEqual(result.repeatAfterQuestions, 6);
    assert.strictEqual(result.isMastered, false);
  });

  await t.test('should mark card as mastered after reaching box 3', () => {
    const result = calculateCramMode(2, true, 3);
    assert.strictEqual(result.nextBox, 3);
    assert.strictEqual(result.repeatAfterQuestions, null);
    assert.strictEqual(result.isMastered, true);
  });
});
