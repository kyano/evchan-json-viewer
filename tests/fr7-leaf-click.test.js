// RED (FR-7 final-gate fix, owner-validated): click-to-expand for
// truncated leaf values — SPECS v0.7 FR-7: strings > 200 chars truncate
// to the "… (N chars)" form and "clicking the value expands it in place
// (click again to collapse)".
//
// The DOM layer (extension/content.js) already renders the truncated form
// (jv-truncated class — pinned by the [FR-7] render test in
// c4-tree-render.test.js) but the click-to-expand wiring is MISSING: the
// core's formatLeaf `full` field is never consumed. Every behavioral test
// in this file therefore fails (a click does nothing) until the GREEN
// task attaches the leaf click handler.

const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const JSONView = require('../extension/json-view-core.js');
const { createWindow, createConsole } = require('./helpers/dom-stub.js');

const src = fs.readFileSync(path.join(__dirname, '../extension/content.js'), 'utf8');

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

// The .jv-value of the leaf row whose .jv-key reads `key`. The stub's
// selector grammar has no compound class selector (.jv-value.jv-truncated
// is two class atoms on one element — unsupported), so the row is located
// by its key and the value picked off the row, as c4-tree-render does.
// The fixture keeps every key a leaf, so a node's own .jv-value is the
// first one in its subtree.
function valueOf(w, key) {
  const node = w.document.querySelectorAll('.jv-node').find((n) => {
    const k = n.querySelector('.jv-key');
    return k && k.textContent === key;
  });
  assert.ok(node, `a .jv-node row for key "${key}" must be in the DOM`);
  const value = node.querySelector('.jv-value');
  assert.ok(value, `the row for key "${key}" must carry a .jv-value`);
  return value;
}

// --- FR-7: click-to-expand for truncated leaves -----------------------------

test(`[FR-7] clicking a truncated leaf's .jv-value expands it in place: the quoted, un-truncated full text`, () => {
  load(JSON.stringify({ long: 'a'.repeat(250) }), (w) => {
    const value = valueOf(w, 'long');
    // Precondition (the c4 render contract, … is U+2026): the truncated form.
    assert.equal(value.textContent, '"' + 'a'.repeat(200) + ' … (250 chars)"');
    value.click();
    assert.equal(value.textContent, '"' + 'a'.repeat(250) + '"', 'the click expands in place — the quoted full text, no truncation');
  });
});

test('[FR-7] clicking the expanded value again collapses it back to the truncated form', () => {
  load(JSON.stringify({ long: 'a'.repeat(250) }), (w) => {
    const value = valueOf(w, 'long');
    const truncated = '"' + 'a'.repeat(200) + ' … (250 chars)"'; // … is U+2026
    value.click();
    assert.equal(value.textContent, '"' + 'a'.repeat(250) + '"', 'first click: expanded');
    value.click();
    assert.equal(value.textContent, truncated, 'second click: collapsed back to the exact truncated display');
  });
});

test(`[FR-7] a non-truncated leaf's .jv-value is inert: clicks leave the text unchanged`, () => {
  load(JSON.stringify({ long: 'a'.repeat(250), ok: 'x' }), (w) => {
    const value = valueOf(w, 'ok');
    assert.equal(value.textContent, '"x"');
    value.click();
    value.click();
    assert.equal(value.textContent, '"x"', 'clicks on a non-truncated leaf change nothing');
  });
});

test('[FR-7] expansion is per-leaf: clicking one truncated leaf does not change the other', () => {
  load(JSON.stringify({ long: 'a'.repeat(250), longer: 'b'.repeat(210) }), (w) => {
    const a = valueOf(w, 'long');
    const b = valueOf(w, 'longer');
    const bTruncated = '"' + 'b'.repeat(200) + ' … (210 chars)"'; // … is U+2026
    assert.equal(b.textContent, bTruncated);
    a.click();
    assert.equal(a.textContent, '"' + 'a'.repeat(250) + '"', 'the clicked leaf expands');
    assert.equal(b.textContent, bTruncated, 'the sibling truncated leaf is untouched');
  });
});
