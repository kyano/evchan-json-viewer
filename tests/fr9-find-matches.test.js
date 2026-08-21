const { test } = require('node:test');
const assert = require('node:assert/strict');
const JSONView = require('../extension/json-view-core.js');

// FR-9 — findMatches contract (SPECS.md §3): case-insensitive substring over
// keys and leaf values (string leaves match unquoted text, other leaves match
// String(value)); depth-first, pre-order; objects in JS own-property order
// (integer-like keys ascending first, then string keys in insertion order),
// arrays in index order; empty query → []; iterative, capped at effective
// depth 200 (root = depth 1; deeper content unmatched).
// Result contract (convention 1.8(2)): the returned array always carries a
// NON-ENUMERABLE own property `capped` (true iff the cap truncated the
// search), so plain-array deepStrictEqual comparisons still pass.

// Programmatic chain builder (PLANS.md Task 2.5): wraps `inner` in
// `{ x: value }` `wraps` times. With root = depth 1, the 'x'-keyed child
// nodes sit at depths 2..wraps+1 and `inner` at depth wraps+1.
function deepChain(inner, wraps) {
  let value = inner;
  for (let i = 0; i < wraps; i += 1) value = { x: value };
  return value;
}

// The `count` paths of a chain whose 'x'-keyed nodes are visited at depths
// 2..count+1: ['x'], ['x','x'], …, count×'x'.
function xPaths(count) {
  const paths = [];
  for (let i = 1; i <= count; i += 1) paths.push(new Array(i).fill('x'));
  return paths;
}

test('[FR-9] findMatches: empty query → [] (object with would-be hits)', () => {
  const result = JSONView.findMatches({ name: 'x' }, '');
  assert.deepStrictEqual(result, []);
  assert.equal(result.capped, false);
});

test('[FR-9] findMatches: empty query → [] (array with would-be hits)', () => {
  assert.deepStrictEqual(JSONView.findMatches([10, 'twenty', 30], ''), []);
});

test('[FR-9] findMatches: empty query → [] (scalar string with would-be hit)', () => {
  assert.deepStrictEqual(JSONView.findMatches('hit', ''), []);
});

test('[FR-9] findMatches: key hit (case-insensitive) → the key path', () => {
  assert.deepStrictEqual(JSONView.findMatches({ name: 'x' }, 'NAME'), [['name']]);
});

test('[FR-9] findMatches: string leaf value matches its unquoted text', () => {
  assert.deepStrictEqual(JSONView.findMatches({ msg: 'Hello World' }, 'world'), [['msg']]);
});

test('[FR-9] findMatches: number leaf matches String(value)', () => {
  assert.deepStrictEqual(JSONView.findMatches({ n: 123 }, '23'), [['n']]);
});

test('[FR-9] findMatches: boolean leaf matches String(value)', () => {
  assert.deepStrictEqual(JSONView.findMatches({ b: true }, 'true'), [['b']]);
});

test('[FR-9] findMatches: null leaf matches String(value)', () => {
  assert.deepStrictEqual(JSONView.findMatches({ z: null }, 'null'), [['z']]);
});

test('[FR-9] findMatches: array hits carry numeric index paths', () => {
  assert.deepStrictEqual(JSONView.findMatches([10, 'twenty', 30], 'twen'), [[1]]);
  assert.deepStrictEqual(JSONView.findMatches([123], '23'), [[0]]);
});

test('[FR-9] findMatches: nested hits carry the full key path', () => {
  assert.deepStrictEqual(JSONView.findMatches({ a: { b: { k: 'v' } } }, 'k'), [['a', 'b', 'k']]);
});

test('[FR-9] findMatches: key and value both matching yields a SINGLE path', () => {
  assert.deepStrictEqual(JSONView.findMatches({ key: 'KEY' }, 'key'), [['key']]);
});

test('[FR-9] findMatches: scalar root matching yields the empty path', () => {
  assert.deepStrictEqual(JSONView.findMatches('hit', 'hit'), [[]]);
});

test('[FR-9] findMatches: integer-like keys enumerate ascending (single match each)', () => {
  // Insertion order was '10', '2', 'b'; JS own-property order is 2, 10, b.
  const value = { 10: '', 2: '', b: '' };
  assert.deepStrictEqual(JSONView.findMatches(value, '1'), [['10']]);
  assert.deepStrictEqual(JSONView.findMatches(value, 'b'), [['b']]);
});

test('[FR-9] findMatches: matching integer-like keys come out in ASCENDING numeric order', () => {
  // Spec/plan disagreement (see session report): PLANS.md Task 2.5 prints
  // {'10':'','2':'','b':''} '2' → [['2'], ['10']], but key '10' does not
  // contain '2' — impossible as written. The plan's own annotation ("own
  // order: 2 before 10") states the intent: matching integer-like keys are
  // reported in ascending numeric order, not insertion order. Pinned here
  // with an object where BOTH keys actually match (precedent: the
  // disagreement comments in fr7-format-leaf.test.js and
  // fr11-path-to-string.test.js).
  const value = { 12: '', 2: '', b: '' };
  assert.deepStrictEqual(JSONView.findMatches(value, '2'), [['2'], ['12']]);
});

test('[FR-9] findMatches: string keys keep insertion order', () => {
  const value = { kz: '', k10: '', kb: '', k2: '' };
  assert.deepStrictEqual(JSONView.findMatches(value, 'k'), [['kz'], ['k10'], ['kb'], ['k2']]);
});

test('[FR-9] findMatches: depth cap 200 — 250-deep chain yields 199 x-key hits, capped', () => {
  // 'x'-keyed nodes at depths 2..250; leaf 'hit' at depth 251; only depths
  // ≤ 200 examined → 'x' nodes at depths 2..200 → exactly 199 matches.
  const value = deepChain('hit', 250);
  const result = JSONView.findMatches(value, 'x');
  assert.equal(result.length, 199);
  assert.deepStrictEqual(result[0], ['x']);
  assert.deepStrictEqual(result[result.length - 1], new Array(199).fill('x'));
  assert.deepStrictEqual(result, xPaths(199));
  assert.equal(result.capped, true);
});

test('[FR-9] findMatches: depth cap 200 — leaf below the cap is unmatched, capped', () => {
  const value = deepChain('hit', 250); // 'hit' sits at depth 251 > 200
  const result = JSONView.findMatches(value, 'hit');
  assert.deepStrictEqual(result, []);
  assert.equal(result.capped, true);
});

// --- contract pinning (convention 1.8(2) + depth-cap boundary) ---

test('[FR-9] findMatches: the `capped` marker is a NON-ENUMERABLE own property', () => {
  const result = JSONView.findMatches({ a: 1 }, 'zz');
  assert.equal(Object.prototype.hasOwnProperty.call(result, 'capped'), true);
  assert.equal(Object.getOwnPropertyDescriptor(result, 'capped').enumerable, false);
});

test('[FR-9] findMatches: boundary — leaf at exactly depth 200 matches, cap not set', () => {
  // 'x'-keyed nodes at depths 2..199; leaf 'end' at depth 200 (examined);
  // no container with children sits at depth 200.
  const value = deepChain('end', 199);
  const result = JSONView.findMatches(value, 'end');
  assert.deepStrictEqual(result, [new Array(199).fill('x')]);
  assert.equal(result.capped, false);
});

test('[FR-9] findMatches: an EMPTY depth-200 container does not set the cap', () => {
  // {} sits at depth 200 and has no children → nothing was truncated.
  const value = deepChain({}, 199);
  const result = JSONView.findMatches(value, 'x');
  assert.equal(result.length, 199);
  assert.equal(result.capped, false);
});

test('[FR-9] findMatches: a depth-200 container WITH children sets the cap', () => {
  // {a:1} sits at depth 200; its child at depth 201 could not be examined.
  const value = deepChain({ a: 1 }, 199);
  const result = JSONView.findMatches(value, 'x');
  assert.equal(result.length, 199);
  assert.equal(result.capped, true);
});

test('[FR-9] findMatches: a depth-200 ARRAY with children sets the cap (length branch)', () => {
  // [1] sits at depth 200; its single child at depth 201 could not be
  // examined → cap set via the array `node.length > 0` branch.
  const value = deepChain([1], 199);
  const result = JSONView.findMatches(value, 'x');
  assert.equal(result.length, 199);
  assert.equal(result.capped, true);
});

test('[FR-9] findMatches: an EMPTY depth-200 array does not set the cap', () => {
  // [] sits at depth 200 and has no children → nothing was truncated.
  const value = deepChain([], 199);
  const result = JSONView.findMatches(value, 'x');
  assert.equal(result.length, 199);
  assert.equal(result.capped, false);
});
