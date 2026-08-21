const { test } = require('node:test');
const assert = require('node:assert/strict');
const JSONView = require('../extension/json-view-core.js');

// This file also hosts the valueAt tests (later C2 task); keep the structure
// flat (top-level test() calls) so appending stays trivial.
// Expected strings use the explicit \u2026 escape: the ellipsis is U+2026, a
// SINGLE character — a three-ASCII-dot "..." typo in the implementation
// fails these tests.

test('[FR-4] nodeSummary: empty object renders "{…} 0"', () => {
  assert.equal(JSONView.nodeSummary({}), '{\u2026} 0');
});

test('[FR-4] nodeSummary: object renders "{…} N" with N = own key count', () => {
  assert.equal(JSONView.nodeSummary({ a: 1, b: 2 }), '{\u2026} 2');
});

test('[FR-4] nodeSummary: empty array renders "[…] 0"', () => {
  assert.equal(JSONView.nodeSummary([]), '[\u2026] 0');
});

test('[FR-4] nodeSummary: array renders "[…] N" with N = item count', () => {
  assert.equal(JSONView.nodeSummary([1, 2, 3]), '[\u2026] 3');
});

test('[FR-4] nodeSummary: leaf values render as formatLeaf(value).text', () => {
  const cases = [
    ['s', '"s"'],
    [42, '42'],
    [null, 'null'],
    [true, 'true'],
  ];
  for (const [value, expected] of cases) {
    assert.equal(JSONView.nodeSummary(value), expected);
    assert.equal(JSONView.nodeSummary(value), JSONView.formatLeaf(value).text);
  }
});

test('[FR-4] nodeSummary: the ellipsis is the single char U+2026, not "..." three dots', () => {
  const objectSummary = JSONView.nodeSummary({ a: 1, b: 2 });
  const arraySummary = JSONView.nodeSummary([1, 2, 3]);
  assert.equal(objectSummary.charCodeAt(1), 0x2026, 'object summary: charAt(1) must be U+2026');
  assert.equal(arraySummary.charCodeAt(1), 0x2026, 'array summary: charAt(1) must be U+2026');
  // '{…} 2' and '[…] 3' are 5 chars each; the "..." typo would make them 7.
  assert.equal(objectSummary.length, 5, 'object summary length');
  assert.equal(arraySummary.length, 5, 'array summary length');
});

// --- FR-11 — valueAt (C2 task 2.4) -----------------------------------------
// This file imports node:assert/strict, where assert.deepEqual IS strict
// deep equality: the { found: false } expectations below pin the exact
// result shape (no `value` key), per the §3 contract (`value?` is optional)
// and the minimum-shape decision in PLANS.md task 2.4.

test('[FR-11] valueAt: resolves a mixed object/array path to the leaf value', () => {
  assert.deepEqual(JSONView.valueAt({ a: { b: [10, 20] } }, ['a', 'b', 1]), { found: true, value: 20 });
});

test('[FR-11] valueAt: a missing object key is not found', () => {
  assert.deepEqual(JSONView.valueAt({ a: { b: [10, 20] } }, ['a', 'c']), { found: false });
});

test('[FR-11] valueAt: a numeric segment into an object is not a valid key', () => {
  assert.deepEqual(JSONView.valueAt({ a: { b: [10, 20] } }, [0]), { found: false });
});

test('[FR-11] valueAt: null is a found leaf value', () => {
  assert.deepEqual(JSONView.valueAt({ a: null }, ['a']), { found: true, value: null });
});

test('[FR-11] valueAt: an out-of-range array index is not found', () => {
  assert.deepEqual(JSONView.valueAt({ a: { b: [10] } }, ['a', 'b', 5]), { found: false });
});

test('[FR-11] valueAt: resolves a path through nested array indices', () => {
  assert.deepEqual(JSONView.valueAt([['x']], [0, 0]), { found: true, value: 'x' });
});

test('[FR-11] valueAt: an empty path is the root itself (the walk starts at root)', () => {
  const root = { a: 1 };
  assert.deepEqual(JSONView.valueAt(root, []), { found: true, value: root });
});

test('[FR-11] valueAt: a string integer-like key resolves an own key', () => {
  assert.deepEqual(JSONView.valueAt({ 0: 'x' }, ['0']), { found: true, value: 'x' });
});

test('[FR-11] valueAt: a leaf with remaining segments is not found', () => {
  assert.deepEqual(JSONView.valueAt({ a: null }, ['a', 0]), { found: false });
});

test('[FR-11] valueAt: -0 reads as 0', () => {
  assert.deepEqual(JSONView.valueAt([5], [-0]), { found: true, value: 5 });
});
