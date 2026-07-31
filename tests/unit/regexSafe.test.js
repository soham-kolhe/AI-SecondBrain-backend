const test = require('node:test');
const assert = require('node:assert');
const { escapeRegExp, exactNameFilter, containsFilter } = require('../../utils/regexSafe');

test('Regex Safe Utilities', async (t) => {
  await t.test('escapeRegExp should escape special regex characters', () => {
    const raw = 'hello. world? (testing)* [123]';
    const escaped = escapeRegExp(raw);
    assert.strictEqual(escaped, 'hello\\. world\\? \\(testing\\)\\* \\[123\\]');
  });

  await t.test('escapeRegExp should return empty string if input is not a string', () => {
    assert.strictEqual(escapeRegExp(null), '');
    assert.strictEqual(escapeRegExp(undefined), '');
    assert.strictEqual(escapeRegExp(123), '');
  });

  await t.test('exactNameFilter should return regex object anchored at start and end', () => {
    const filter = exactNameFilter(' physics-notes.pdf ');
    assert.ok(filter.$regex instanceof RegExp);
    assert.strictEqual(filter.$regex.source, '^physics-notes\\.pdf$');
    assert.ok(filter.$regex.ignoreCase);
  });

  await t.test('containsFilter should return RegExp representing substring match', () => {
    const filter = containsFilter('chem');
    assert.ok(filter.$regex instanceof RegExp);
    assert.strictEqual(filter.$regex.source, 'chem');
    assert.ok(filter.$regex.ignoreCase);
  });
});
