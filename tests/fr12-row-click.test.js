// RED (FR-12, SPECS v0.11): row click — a click anywhere on a CONTAINER
// row (caret to count) toggles the node, the root row included; a click
// whose target is a <button> (caret, copy actions) keeps the button's own
// behavior (no double-toggle); a multi-click (event.detail > 1) is text
// selection, not a toggle; leaf rows are inert.
//
// The DOM layer (extension/content.js) renders the rows but the row-level
// toggle listener is MISSING: only button.jv-toggle carries one. The
// behavior tests (row / bubbled key / bubbled summary / root toggles)
// therefore fail — a row click does nothing — until the GREEN task
// attaches the row listener. The guard tests (button targets, detail > 1,
// leaf inertness) pass in BOTH phases: they pin the GREEN handler's skip
// logic so a later rewrite cannot re-toggle on button clicks or
// double-clicks.
//
// Harness copied from tests/fr7-leaf-click.test.js (PLANS §1.6: one
// self-contained load per test). The stub has NO event bubbling: a
// "bubbled child click" is simulated as row.dispatch('click', { target:
// child }), and dispatch('click') leaves event.detail UNDEFINED (a plain
// single click).

const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const JSONView = require('../extension/json-view-core.js');
const { createWindow, createConsole } = require('./helpers/dom-stub.js');

const src = fs.readFileSync(path.join(__dirname, '../extension/content.js'), 'utf8');

// One fixture for every test: default render (depth 3) yields the root
// object (expanded, key hidden), node 'a' (object, depth 2, EXPANDED),
// node 'b' (number leaf, depth 3), node 'leaf' (string leaf, depth 2),
// node 'arr' (array, depth 2, EXPANDED), node arr[0] (number leaf, depth 3).
const FIXTURE = JSON.stringify({ a: { b: 1 }, leaf: 'x', arr: [1] });

// --- local helpers (PLANS §1.6: one self-contained load per test) ----------

// Fresh window (application/json) with the real core; `fn(w, fake)` runs
// after the load, under a swapped-in fake console (restored in `finally`).
function load(bodyText, fn) {
  const w = createWindow();
  w.document.contentType = 'application/json';
  w.document.body.textContent = bodyText;
  w.JSONView = JSONView;
  const fake = createConsole();
  const prev = globalThis.console;
  globalThis.console = fake;
  try {
    new Function('window', 'document', 'navigator', src)(w, w.document, w.navigator);
    fn(w, fake);
  } finally {
    globalThis.console = prev;
  }
}

// The .jv-node whose .jv-key reads `key`. The root row's key is empty
// text (hidden, not absent), so it can never match — the root is
// excluded by construction. The stub's selector grammar has no attribute
// selectors, so the node is located by its key's text.
function nodeOf(w, key) {
  const node = w.document.querySelectorAll('.jv-node').find((n) => {
    const k = n.querySelector('.jv-key');
    return k && k.textContent === key;
  });
  assert.ok(node, `a .jv-node row for key "${key}" must be in the DOM`);
  return node;
}

// The node's row: ALWAYS the first child (createNodeElement's append
// order) — read by index, no query.
function rowOf(node) {
  const row = node.children[0];
  assert.ok(row && row.classList.contains('jv-row'), "the node's first child must be its .jv-row");
  return row;
}

const collapsed = (node) => node.getAttribute('data-collapsed') === 'true';
const hasChildren = (node) => node.querySelector('.jv-children') !== null;

// --- FR-12: row click on container rows -------------------------------------

test('[FR-12] clicking a container row (target = the row) toggles: collapse removes the children, click again restores them', () => {
  load(FIXTURE, (w) => {
    const a = nodeOf(w, 'a');
    // Precondition (FR-4 default: rows through depth 3 — 'a' is depth 2,
    // expanded): the row starts expanded with its children in the DOM.
    assert.equal(collapsed(a), false, 'a (depth 2) starts expanded in the default render');
    assert.equal(hasChildren(a), true, 'a starts with its .jv-children in the DOM');
    rowOf(a).click();
    assert.equal(collapsed(a), true, 'a click on the row toggles the node closed');
    assert.equal(hasChildren(a), false, 'the collapse removes the .jv-children from the DOM');
    rowOf(a).click();
    assert.equal(collapsed(a), false, 'a second click toggles the node open again');
    assert.equal(hasChildren(a), true, 'the re-expansion re-renders the .jv-children');
  });
});

test('[FR-12] a bubbled click targeting the .jv-key span toggles', () => {
  load(FIXTURE, (w) => {
    const a = nodeOf(w, 'a');
    const keyEl = a.querySelector('.jv-key');
    assert.ok(keyEl, "node 'a' must carry a .jv-key span");
    // The stub has no bubbling: the child click that would reach the row
    // handler in a real browser is dispatched ON the row, child as target.
    rowOf(a).dispatch('click', { target: keyEl });
    assert.equal(collapsed(a), true, 'a click whose target is the key span toggles the node');
  });
});

test('[FR-12] a bubbled click targeting the .jv-summary span toggles', () => {
  load(FIXTURE, (w) => {
    const a = nodeOf(w, 'a');
    const summaryEl = a.querySelector('.jv-summary');
    assert.ok(summaryEl, "node 'a' must carry a .jv-summary span");
    rowOf(a).dispatch('click', { target: summaryEl });
    assert.equal(collapsed(a), true, 'a click whose target is the summary span toggles the node');
  });
});

test("[FR-12] a click targeting the caret button does not toggle; the caret's own click still does", () => {
  load(FIXTURE, (w) => {
    const a = nodeOf(w, 'a');
    const toggleBtn = a.querySelector('.jv-toggle');
    assert.ok(toggleBtn, "node 'a' must carry a .jv-toggle caret button");
    // The caret's click bubbles to the row handler in a real browser; the
    // row handler must skip BUTTON targets so it never double-toggles.
    rowOf(a).dispatch('click', { target: toggleBtn });
    assert.equal(collapsed(a), false, 'a click whose target is the caret button must not toggle via the row handler');
    toggleBtn.click();
    assert.equal(collapsed(a), true, "the caret button's own click still toggles the node");
  });
});

test('[FR-12] a click targeting a hover action button (Copy value) does not toggle', () => {
  load(FIXTURE, (w) => {
    const a = nodeOf(w, 'a');
    const actions = a.querySelector('.jv-actions');
    assert.ok(actions, "node 'a' must carry a .jv-actions span");
    const actionBtn = actions.children[0];
    assert.ok(actionBtn && actionBtn.tagName === 'BUTTON', 'the first .jv-actions child must be the Copy value button');
    rowOf(a).dispatch('click', { target: actionBtn });
    assert.equal(collapsed(a), false, 'a click whose target is a hover action button must not toggle the node');
  });
});

test('[FR-12] a multi-click (detail: 2) on a container row does not toggle', () => {
  load(FIXTURE, (w) => {
    const a = nodeOf(w, 'a');
    // detail: 2 = the second click of a double-click — text selection,
    // not a toggle (a plain dispatch leaves detail undefined, so this is
    // the explicit multi-click form).
    rowOf(a).dispatch('click', { detail: 2 });
    assert.equal(collapsed(a), false, 'a click with event.detail > 1 must not toggle the node');
  });
});

test('[FR-12] a click on a leaf row is inert: nothing changes, no console.error', () => {
  load(FIXTURE, (w, fake) => {
    const leaf = nodeOf(w, 'leaf');
    // Precondition: a leaf node carries exactly one child (its row) and
    // never a .jv-children.
    assert.equal(leaf.children.length, 1, 'the leaf node starts with exactly one child (its row)');
    assert.equal(hasChildren(leaf), false, 'the leaf node starts without a .jv-children');
    const leafValueEl = leaf.querySelector('.jv-value');
    assert.ok(leafValueEl, 'the leaf row must carry a .jv-value');
    rowOf(leaf).click();
    rowOf(leaf).dispatch('click', { target: leafValueEl });
    assert.equal(leaf.children.length, 1, 'clicks on a leaf row leave its children unchanged');
    assert.equal(hasChildren(leaf), false, 'clicks on a leaf row never create a .jv-children');
    assert.ok(!fake.calls.some((c) => c[0] === 'error'), 'clicking a leaf row must not log a console.error');
  });
});

test('[FR-12] clicking the root container row toggles the root: all children collapse and restore', () => {
  load(FIXTURE, (w) => {
    const rootNode = w.document.querySelector('.jv-body').children[0];
    assert.ok(rootNode && rootNode.classList.contains('jv-node'), 'the .jv-body must hold the root node as its first child');
    const rootRow = rowOf(rootNode);
    const rootSummary = rootRow.querySelector('.jv-summary');
    assert.ok(rootSummary, 'the root row (an object) must carry a .jv-summary');
    // The root row is a container row too (SPECS FR-12: "the root row
    // included") — the same row handler applies.
    rootRow.dispatch('click', { target: rootSummary });
    assert.equal(collapsed(rootNode), true, 'a click on the root row collapses the root');
    assert.equal(rootNode.querySelector('.jv-children'), null, 'the root collapse removes every child from the DOM');
    rootRow.click();
    assert.equal(collapsed(rootNode), false, 'a second click re-expands the root');
    assert.ok(rootNode.querySelector('.jv-children'), 'the root re-expansion restores its children');
  });
});

test('[FR-12] clicking an array container row toggles (the array side of object/array)', () => {
  load(FIXTURE, (w) => {
    const arr = nodeOf(w, 'arr');
    assert.equal(arr.getAttribute('data-type'), 'array', "the 'arr' node must be an array container");
    assert.equal(collapsed(arr), false, 'arr (depth 2) starts expanded in the default render');
    rowOf(arr).click();
    assert.equal(collapsed(arr), true, 'a click on the array row toggles it closed');
    assert.equal(hasChildren(arr), false, 'the collapse removes the .jv-children');
    rowOf(arr).click();
    assert.equal(collapsed(arr), false, 'a second click re-expands the array row');
    assert.equal(hasChildren(arr), true, 'the re-expansion re-renders the .jv-children');
  });
});

test('[FR-12] a click targeting a non-button child injected into the caret button does not double-toggle (R4)', () => {
  load(FIXTURE, (w) => {
    const a = nodeOf(w, 'a');
    const toggleBtn = a.querySelector('.jv-toggle');
    // A hostile host page shares the DOM and can append a non-button
    // child into one of OUR buttons; a click landing on that child must
    // still be owned by the button (R4 security follow-up), never the row.
    const injected = w.document.createElement('span');
    toggleBtn.appendChild(injected);
    rowOf(a).dispatch('click', { target: injected });
    assert.equal(collapsed(a), false, 'a click inside the caret button must not toggle via the row handler');
    toggleBtn.click();
    assert.equal(collapsed(a), true, "the caret button's own click still toggles the node");
  });
});

test('[FR-12] a row-click collapse of a match ancestor with an active search: no error, the count survives, navigation continues (FR-9)', () => {
  load(FIXTURE, (w, fake) => {
    // '1' matches the two number leaves (b and arr[0]); document order
    // puts b first, so the search starts '1 of 2' on b's row.
    const searchEl = w.document.querySelector('.jv-search');
    searchEl.value = '1';
    searchEl.dispatch('input');
    w.flushTimers(); // the 200 ms debounce settles into exactly one run
    const countEl = w.document.querySelector('.jv-search-count');
    assert.equal(countEl.textContent, '1 of 2', 'the search matches b and arr[0]; the first is active');
    // Row-click collapse b's ANCESTOR (node 'a') — the match row detaches.
    const a = nodeOf(w, 'a');
    rowOf(a).click();
    assert.equal(collapsed(a), true, 'the row click collapses node a');
    assert.ok(!fake.calls.some((c) => c[0] === 'error'), 'the collapse must not log a console.error (graceful FR-9 degradation)');
    assert.equal(countEl.textContent, '1 of 2', 'the search count survives the collapse (FR-12: state survives)');
    // Navigation proceeds to the next RENDERED match (arr[0] is untouched).
    w.document.querySelector('.jv-search-next').click();
    assert.equal(countEl.textContent, '2 of 2', 'the next rendered match (arr[0]) becomes active');
  });
});
