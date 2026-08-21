const { test } = require('node:test');
const assert = require('node:assert/strict');
const JSONView = require('../extension/json-view-core.js');

// FR-11 — pathToString contract (SPECS.md §3): "" · "a" · "a.b" · "a[3]" ·
// 'a["x y"]'; a key is bare iff /^[A-Za-z_$][A-Za-z0-9_$]*$/, otherwise the
// key is JSON-quoted (rendered inside [brackets], first segment included);
// numeric segments render as [i].

test('[FR-11] pathToString: root (no segments) → empty string', () => {
  assert.equal(JSONView.pathToString([]), '');
});

test('[FR-11] pathToString: single bare key', () => {
  assert.equal(JSONView.pathToString(['a']), 'a');
});

test('[FR-11] pathToString: two bare keys join with a dot', () => {
  assert.equal(JSONView.pathToString(['a', 'b']), 'a.b');
});

test('[FR-11] pathToString: numeric segment renders as [i]', () => {
  assert.equal(JSONView.pathToString(['a', 3]), 'a[3]');
});

test('[FR-11] pathToString: non-bare string segment is JSON-quoted in brackets', () => {
  assert.equal(JSONView.pathToString(['a', 'x y']), 'a["x y"]');
});

test('[FR-11] pathToString: mixed chain renders a.b[3]["x y"].c', () => {
  assert.equal(JSONView.pathToString(['a', 'b', 3, 'x y', 'c']), 'a.b[3]["x y"].c');
});

test('[FR-11] pathToString: $- and _-prefixed keys stay bare', () => {
  // Spec/plan disagreement (see session report): PLANS.md Task 2.3 prints
  // ['$','_x'] → '$_x', which reads as a SINGLE key. Two bare keys must join
  // with a dot (same table's ['a','b'] → 'a.b' row; SPECS.md §3 example
  // "a.b") or the path string becomes ambiguous ('ab' = ['ab'] or ['a','b']).
  assert.equal(JSONView.pathToString(['$', '_x']), '$._x');
});

test('[FR-11] pathToString: string key "0" is quoted (digit start, segment is a STRING)', () => {
  assert.equal(JSONView.pathToString(['0']), '["0"]');
});

test('[FR-11] pathToString: numeric first segment renders as [i]', () => {
  assert.equal(JSONView.pathToString([0]), '[0]');
});

test('[FR-11] pathToString: non-bare string as FIRST segment is quoted in brackets', () => {
  // Spec/plan disagreement (see session report): PLANS.md Task 2.3 prints
  // ['a b','c d'] → 'a["a b"]["c d"]', but that string reads as THREE
  // segments and no consistent rule maps these two segments to it. Under the
  // contract — first non-bare string key → ["key"], exactly as the same
  // table's ['0'] → '["0"]' row — the correct form is '["a b"]["c d"]'.
  // The plan's literal expected string is pinned by the extra test below for
  // the segments ['a', 'a b', 'c d'] that actually produce it.
  assert.equal(JSONView.pathToString(['a b', 'c d']), '["a b"]["c d"]');
});

test('[FR-11] pathToString: key with an embedded double quote is JSON-stringified', () => {
  assert.equal(JSONView.pathToString(['k"q']), '["k\\"q"]');
});

test('[FR-11] pathToString: bare key then non-bare keys (plan example string)', () => {
  // The expected string PLANS.md Task 2.3 shows for ['a b','c d'] is what
  // THESE segments produce (see disagreement note above).
  assert.equal(JSONView.pathToString(['a', 'a b', 'c d']), 'a["a b"]["c d"]');
});

test('[FR-11] pathToString: empty-string key is quoted', () => {
  assert.equal(JSONView.pathToString(['']), '[""]');
});

test('[FR-11] pathToString: consecutive numeric segments', () => {
  assert.equal(JSONView.pathToString([0, 1]), '[0][1]');
});
