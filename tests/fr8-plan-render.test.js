const { test } = require('node:test');
const assert = require('node:assert/strict');
const JSONView = require('../extension/json-view-core.js');

// [FR-8] — planRender contract tests (SPECS.md §3, spec delta 3a): pure,
// iterative, pre-order row planning for the FR-8 cap and 20,000-row budget.
// Every emitted row (root, container, leaf) consumes 1 budget unit; an
// expanded container renders children [renderedCount, +cap) clipped by the
// remaining budget; showMore = total − rendered so far, set when > 0 AND
// (children rendered this op OR budget exhausted at/before the container).
//
// IN-TEST CORRECTIONS (precedent: C2 — see the disagreement comments in
// fr7-format-leaf, fr11-path-to-string, fr9-find-matches): cases 6 and 7
// below correct PLANS.md C3 task 3.2's original expectations, owner-confirmed
// 2026-08-22 — the originals (case 6: 401 rows / showMore 100; case 7:
// budget 600 with 601 total rows AND the second array "0 rows rendered")
// were arithmetically impossible under the validated 3a contract: root and
// container rows consume budget, and no single budget model satisfies the
// original cases 2, 6, and 7 simultaneously.
//
// ASSERTION ENCODING FIXES (GREEN-phase verification, 2026-08-22): two
// auxiliary assertions were written against the wrong encoding of behavior
// the tests already pin elsewhere — case 3 expected the third row's path as
// 'b', but pathToString(['a','b']) is 'a.b' (pinned by C2 fr11), and case 7
// read renderedByParent().get('b') as 0 although the helper stores an entry
// only for parents with >=1 child row (undefined when none). Neither fix
// changes the behavior under test.

// --- small local helpers (large structures built programmatically, §1.6) ---

const rangeArray = (n) => Array.from({ length: n }, (_, i) => i);

// n-deep array chain ending in a scalar: root array at depth 1, leaf at
// depth n + 1.
const deepArrayChain = (n) => {
  let value = 'x';
  for (let i = 0; i < n; i += 1) value = [value];
  return value;
};

// Nested-wide tree: root array of n objects, each { arr: [n ints] }.
const nestedWide = (n) => Array.from({ length: n }, () => ({ arr: rangeArray(n) }));

// Map parent path → number of child rows this op emitted for it. The parent
// path is derived from the row's typed segments via the already-pinned
// pathToString (C2, fr11) — no path syntax re-implemented in this test.
function renderedByParent(rows) {
  const counts = new Map();
  for (const row of rows) {
    if (row.segments.length === 0) continue; // the root row has no parent
    const parent = JSONView.pathToString(row.segments.slice(0, -1));
    counts.set(parent, (counts.get(parent) ?? 0) + 1);
  }
  return counts;
}

// Total children of the container at `segments`, read off `root` via the
// already-pinned valueAt (C2) — strictly read-only, never copies properties.
function containerChildTotal(root, segments) {
  const { found, value } = JSONView.valueAt(root, segments);
  assert.ok(found, `valueAt should resolve ${JSON.stringify(segments)}`);
  return Array.isArray(value) ? value.length : Object.keys(value).length;
}

const rowByPath = (rows) => new Map(rows.map((row) => [row.path, row]));

const plan = (value, state) => JSONView.planRender(value, state);

// --- cases ---

test('[FR-8] 100k array, default expansion: 501 rows, showMore 99500', () => {
  const value = rangeArray(100000);
  const state = {
    expanded: (path, depth) => depth < 3,
    renderedCount: new Map(),
    budget: 20000,
    cap: 500,
  };
  const result = plan(value, state);
  const rows = result.rows;
  assert.equal(rows.length, 501); // root + one cap batch of 500 leaves
  assert.equal(result.exhausted, false);
  const root = rows[0];
  assert.equal(root.path, '');
  assert.deepStrictEqual(root.segments, []);
  assert.equal(root.key, null);
  assert.equal(root.type, 'array');
  assert.equal(root.leaf, null);
  assert.equal(root.childCount, 100000);
  assert.equal(root.summary, JSONView.nodeSummary(value)); // '[…] 100000'
  assert.equal(root.collapsed, false);
  assert.equal(root.showMore, 99500); // 100000 − 500 rendered
  // Pre-order document order; first and last leaf of the batch.
  assert.equal(rows[1].path, '[0]');
  assert.deepStrictEqual(rows[1].segments, [0]);
  assert.deepStrictEqual(rows[1].leaf, { text: '0', truncated: false });
  assert.equal(rows[1].summary, null); // leaf rows carry no summary
  assert.equal(rows[1].childCount, null);
  assert.equal(rows[500].path, '[499]');
});

test('[FR-8] nested-wide 500×500 expand-all stops at the 20000-row budget', () => {
  const value = nestedWide(500);
  const state = {
    expanded: () => true, // expand-all
    renderedCount: new Map(),
    budget: 20000,
    cap: 500,
  };
  const result = plan(value, state);
  const rows = result.rows;
  assert.equal(rows.length, 20000); // exactly the budget
  assert.equal(result.exhausted, true);
  // Pre-order: root first, then object row, its arr row, then leaves.
  assert.equal(rows[0].path, '');
  assert.equal(rows[1].path, '[0]');
  assert.equal(rows[2].path, '[0].arr');
  assert.equal(rows[3].path, '[0].arr[0]');
  assert.equal(rows[503].path, '[1]');
  // Budget math: 1 (root) + 39 × 502 (full objects) + 2 (object 39 rows) +
  // 419 (clipped leaves) = 20000 → objects [0]..[39] emitted, [39].arr holds
  // 419 leaves, [40] never emitted.
  assert.equal(rows[19999].path, '[39].arr[418]');
  // Per-parent child counts for this op: no container renders more than cap.
  const rendered = renderedByParent(rows);
  for (const [parent, count] of rendered) {
    assert.ok(count <= 500, `container ${parent} rendered ${count} children in one op`);
  }
  assert.equal(rendered.get(''), 40); // 40 of 500 root children
  assert.equal(rendered.get('[39].arr'), 419);
  const byPath = rowByPath(rows);
  assert.equal(byPath.get('[40]'), undefined);
  // Every emitted container row: children present ⇒ not collapsed; showMore =
  // total − rendered so far when unrendered children remain, null when fully
  // rendered (total derived from the value as the rows are walked).
  for (const row of rows) {
    if (row.type !== 'object' && row.type !== 'array') continue;
    const total = containerChildTotal(value, row.segments);
    const done = rendered.get(row.path) ?? 0;
    const remaining = total - done;
    assert.equal(row.collapsed, false, `container ${row.path} has rendered children`);
    assert.equal(row.showMore, remaining > 0 ? remaining : null, `showMore mismatch at ${row.path}`);
  }
  // Exact pins: 40 of 500 root children, 419 of [39].arr's 500, [38].arr done.
  assert.equal(byPath.get('').showMore, 460);
  assert.equal(byPath.get('[39].arr').showMore, 81);
  assert.equal(byPath.get('[38].arr').showMore, null);
});

test('[FR-8] depth-N: rows only through depth 3, depth-3 containers collapsed', () => {
  const value = { a: { b: { c: { d: 'leaf' } } } }; // root = depth 1, leaf at 5
  const state = {
    expanded: (path, depth) => depth < 3,
    renderedCount: new Map(),
    budget: 20000,
    cap: 500,
  };
  const result = plan(value, state);
  const rows = result.rows;
  assert.equal(rows.length, 3); // root, a, b — nothing deeper
  assert.deepStrictEqual(rows.map((row) => row.path), ['', 'a', 'a.b']);
  // Rows exist at depths 1..3 only (depth = segments.length + 1, root = 1).
  for (const row of rows) {
    assert.ok(row.segments.length <= 2, `row beyond depth 3: ${row.path}`);
  }
  const b = rows[2];
  assert.equal(b.type, 'object');
  assert.equal(b.childCount, 1);
  assert.equal(b.collapsed, true); // depth-3 container present but collapsed
  // Not budget-limited and nothing rendered under the collapsed nodes → no
  // showMore anywhere in this plan.
  for (const row of rows) assert.equal(row.showMore, null);
  assert.equal(rows[0].collapsed, false);
  assert.equal(rows[1].collapsed, false);
  assert.equal(result.exhausted, false);
});

test('[FR-8] collapse-all: root row only, collapsed', () => {
  const value = { a: { b: { c: { d: 'leaf' } } } };
  const state = {
    expanded: () => false,
    renderedCount: new Map(),
    budget: 20000,
    cap: 500,
  };
  const result = plan(value, state);
  assert.equal(result.rows.length, 1);
  const root = result.rows[0];
  assert.equal(root.path, '');
  assert.equal(root.collapsed, true);
  assert.equal(root.showMore, null); // nothing rendered, budget not exhausted
  assert.equal(root.childCount, 1);
  assert.equal(result.exhausted, false);
});

test('[FR-8] show-more increment renders the next 500 window', () => {
  const value = rangeArray(100000);
  const state = {
    expanded: (path, depth) => depth < 3,
    renderedCount: new Map([['', 500]]), // previous op rendered [0]..[499]
    budget: 20000,
    cap: 500,
  };
  const result = plan(value, state);
  const rows = result.rows;
  assert.equal(rows.length, 501);
  assert.equal(rows[1].path, '[500]'); // window starts at renderedCount
  assert.deepStrictEqual(rows[1].leaf, { text: '500', truncated: false });
  assert.equal(rows[500].path, '[999]');
  const root = rows[0];
  assert.equal(root.collapsed, false);
  assert.equal(root.showMore, 99000); // 100000 − (500 prior + 500 this op)
  assert.equal(result.exhausted, false);
});

test('[FR-8] budget smaller than one cap clips children and exhausts', () => {
  // In-test correction (see header): the plan's original "401 rows / showMore
  // 100" double-counts the budget — the ROOT ROW also consumes 1 unit, so the
  // op emits root + 399 leaves = 400 rows, and showMore = 500 − 399 = 101.
  const value = rangeArray(500);
  const state = {
    expanded: () => true,
    renderedCount: new Map(),
    budget: 400,
    cap: 500,
  };
  const result = plan(value, state);
  const rows = result.rows;
  assert.equal(rows.length, 400); // root row + 399 leaf rows
  assert.equal(rows[0].path, '');
  assert.equal(rows[1].path, '[0]');
  assert.equal(rows[399].path, '[398]');
  assert.equal(rows[0].collapsed, false);
  assert.equal(rows[0].showMore, 101);
  assert.equal(result.exhausted, true);
});

test('[FR-8] budget exhausted before a container leaves it collapsed with showMore', () => {
  // In-test correction (see header): the plan's original "budget 600 → 601
  // total rows, second array 0 rows rendered" is unsatisfiable — root + 'a'
  // row + 500 leaves + 'b' row already spend 503 of a 600 budget, leaving 97
  // for b's children. Budget 503 is the case in which b's row is emitted but
  // zero of its children fit: root + a + 500 leaves + b = 503 rows.
  const value = { a: rangeArray(500), b: rangeArray(500) };
  const state = {
    expanded: () => true, // expand-all — the budget must win over expansion
    renderedCount: new Map(),
    budget: 503,
    cap: 500,
  };
  const result = plan(value, state);
  const rows = result.rows;
  assert.equal(rows.length, 503); // root + a + 500 leaves + b
  assert.equal(rows[0].path, '');
  assert.equal(rows[1].path, 'a');
  assert.equal(rows[2].path, 'a[0]');
  assert.equal(rows[501].path, 'a[499]');
  assert.equal(rows[502].path, 'b');
  const rendered = renderedByParent(rows);
  assert.equal(rendered.get('a'), 500);
  assert.equal(rendered.get('b') ?? 0, 0); // no entry: zero child rows
  const byPath = rowByPath(rows);
  const a = byPath.get('a');
  const b = byPath.get('b');
  assert.equal(a.key, 'a');
  assert.equal(a.type, 'array');
  assert.equal(a.childCount, 500);
  assert.equal(a.collapsed, false); // all 500 children rendered in this op
  assert.equal(a.showMore, null); // 500/500 rendered, 500 ≤ cap → no more
  assert.equal(b.key, 'b');
  assert.equal(b.type, 'array');
  assert.equal(b.childCount, 500);
  assert.equal(b.collapsed, true); // zero child rows despite expand-all
  assert.equal(b.showMore, 500); // budget exhausted at/before it
  assert.equal(result.exhausted, true);
});

test('[FR-8] state field defaults (budget 20000, cap 500, renderedCount 0)', () => {
  const value = rangeArray(100000);
  const state = { expanded: (path, depth) => depth < 3 }; // no other fields
  const result = plan(value, state);
  // Same result shape as case 1: defaults give budget 20000, cap 500, and a
  // renderedCount of 0 per container.
  assert.equal(result.rows.length, 501);
  assert.equal(result.rows[0].path, '');
  assert.equal(result.rows[0].showMore, 99500);
  assert.equal(result.rows[0].childCount, 100000);
  assert.equal(result.rows[0].collapsed, false);
  assert.equal(result.exhausted, false);
});

test('[FR-8] depth cap: rows only through depth 200, depthCapped set', () => {
  // 300-deep chain: root array = depth 1, leaf at depth 301 — far past the
  // depth-200 cap, and expand-all — the cap must win over expansion.
  const value = deepArrayChain(300);
  const state = {
    expanded: () => true,
    renderedCount: new Map(),
    budget: 20000,
    cap: 500,
  };
  const result = plan(value, state);
  const rows = result.rows;
  assert.equal(rows.length, 200); // one row per depth 1..200
  // The last row is the depth-200 container: present but closed — its one
  // child (depth 201) is never emitted.
  const last = rows[199];
  assert.equal(last.type, 'array');
  assert.equal(last.childCount, 1);
  assert.equal(last.collapsed, true);
  assert.equal(last.showMore, null); // nothing rendered under it, budget left
  assert.equal(result.exhausted, false);
  assert.equal(result.depthCapped, true);
});

test('[FR-8] depth cap: not triggered when no depth-200 container has children', () => {
  // 199-deep chain: the scalar sits exactly at depth 200 — the deepest
  // emitted node is a leaf, so the cap truncated nothing.
  const value = deepArrayChain(199);
  const state = {
    expanded: () => true,
    renderedCount: new Map(),
    budget: 20000,
    cap: 500,
  };
  const result = plan(value, state);
  const rows = result.rows;
  assert.equal(rows.length, 200);
  const last = rows[199];
  assert.equal(last.type, 'string');
  assert.equal(last.leaf.text, '"x"');
  assert.equal(result.depthCapped, false);
  assert.equal(result.exhausted, false);
});

test('[FR-8] depthCapped is a non-enumerable own property of the result', () => {
  const value = deepArrayChain(300);
  const state = {
    expanded: () => true,
    renderedCount: new Map(),
    budget: 20000,
    cap: 500,
  };
  const result = plan(value, state);
  assert.equal(Object.hasOwn(result, 'depthCapped'), true);
  assert.equal(Object.getOwnPropertyDescriptor(result, 'depthCapped').enumerable, false);
  // Must not leak into the enumerable key list (same convention as
  // findMatches' `capped` — see the FR-9 pin).
  assert.deepStrictEqual(Object.keys(result), ['rows', 'exhausted']);
});

test('[FR-8] child order: integer-like keys ascending, then string keys in insertion order', () => {
  const value = { '10': 1, '2': 2, b: 'x', a: 'y' };
  const state = {
    expanded: () => true,
    renderedCount: new Map(),
    budget: 20000,
    cap: 500,
  };
  const result = plan(value, state);
  const rows = result.rows;
  // FR-4 child order pinned end-to-end through the plan: integer-like
  // keys ascending NUMERICALLY first ('2' before '10' — not
  // lexicographic), then string keys in insertion order. Digit-starting
  // keys are JSON-quoted by pathToString (C2, fr11) — hence '["2"]' /
  // '["10"]', never bare.
  assert.deepStrictEqual(rows.map((row) => row.path), ['', '["2"]', '["10"]', 'b', 'a']);
  // Object keys are STRING segments (array indexes are the numeric ones).
  assert.deepStrictEqual(rows[1].segments, ['2']);
  assert.equal(result.exhausted, false);
});

test('[FR-8] scalar root: exactly one leaf row', () => {
  const value = 's';
  const state = {
    expanded: () => true,
    renderedCount: new Map(),
    budget: 20000,
    cap: 500,
  };
  const result = plan(value, state);
  assert.equal(result.rows.length, 1);
  const row = result.rows[0];
  assert.equal(row.path, '');
  assert.equal(row.key, null); // null at the root
  assert.equal(row.type, 'string');
  assert.deepStrictEqual(row.leaf, { text: '"s"', truncated: false });
  assert.equal(row.summary, null); // containers only
  assert.equal(row.childCount, null); // containers only
  assert.equal(row.collapsed, false); // never finalized off false for a leaf
  assert.equal(row.showMore, null);
  assert.equal(result.depthCapped, false); // no container was ever visited
});
