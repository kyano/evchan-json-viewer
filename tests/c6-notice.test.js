// tests/c6-notice.test.js — the depth-200 notice (SPECS v0.7): FR-8's
// one-time div.jv-notice line (between toolbar and tree body, driven by
// full-tree render plans' non-enumerable `depthCapped`) and FR-9's
// `k of N · depth limited` count suffix (driven by findMatches'
// non-enumerable `capped`).
//
// RED (C6 follow-up C6-03; the owner chose "implement"): content.js
// currently ignores both markers, so every positive pin in this file
// fails — the .jv-notice element is absent and the count row never gets
// the suffix. The negative pins (no notice on shallow documents, the
// plain `1 of 1` count, the empty count after Esc) pass trivially
// against the unimplemented behavior — expected in RED, and they pin
// that the notice/suffix never fire without a real truncation.
//
// The deep fixture is built in-test: root = {target:1, a:O2}, O_k =
// {a:O_{k+1}} for k=2..199, O200 = {v:'leaf'} — O200 is a depth-200
// container with one child (the child at depth 201 is never examined),
// which is exactly what sets `capped`/`depthCapped`. Verified against
// the real core: 'target' → 1 match (capped); 'a' → 200 matches (the
// 199 chain keys PLUS the 'target' key, which itself contains 'a' —
// capped); expand-all plan → depthCapped (201 rows); default-depth
// plan → not depthCapped (4 rows).
//
// One derived pin beyond the FR bullets (flagged): a search whose
// additive expansion reaches the cap (query 'a') also surfaces the
// .jv-notice — the search re-render IS a full-tree render, so its
// depthCapped plan drives the notice like any other.

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const JSONView = require('../extension/json-view-core.js');
const { createWindow, createConsole } = require('./helpers/dom-stub.js');

const src = fs.readFileSync(path.join(__dirname, '../extension/content.js'), 'utf8');

// --- fixtures -------------------------------------------------------------------

function deepDoc() {
  let v = { v: 'leaf' };
  for (let d = 199; d >= 2; d -= 1) v = { a: v };
  return { target: 1, a: v };
}
const DEEP = JSON.stringify(deepDoc());
const SHALLOW = '{"target":1,"msg":"hello"}';

// The owner-validated notice text (SPECS v0.7, FR-8).
const NOTICE_TEXT = 'Content deeper than 200 levels is not auto-expanded.';

// --- local helpers (mirroring tests/c6-search.test.js) ----------------------------

// Fresh window (application/json) with the given core; `setup(w)` — if
// given — runs before the content script loads; `fn(w, fake)` runs after
// the load, under a swapped-in fake console (restored in `finally`).
function load(bodyText, fn, core = JSONView, setup) {
  const w = createWindow();
  w.document.contentType = 'application/json';
  w.document.body.textContent = bodyText;
  w.JSONView = core;
  if (setup) setup(w);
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

function searchInput(w) {
  const el = w.document.querySelector('input.jv-search');
  assert.ok(el, 'input.jv-search must exist in the toolbar');
  return el;
}

function countText(w) {
  const el = w.document.querySelector('.jv-search-count');
  assert.ok(el, '.jv-search-count must exist in the toolbar');
  return el.textContent;
}

// The FR-9 typing contract: the handler reads searchEl.value at fire time.
function type(w, q) {
  const search = searchInput(w);
  search.value = q;
  search.dispatch('input');
}

function typeAndFlush(w, q) {
  type(w, q);
  w.flushTimers(); // close the 200 ms debounce window
}

// Keydown on the search input ITSELF (the stub has no bubbling).
function pressKey(w, keyProps) {
  searchInput(w).dispatch('keydown', keyProps);
}

function noticeEls(w) {
  return w.document.querySelectorAll('div.jv-notice');
}

// The single .jv-notice, asserting it is present EXACTLY once.
function theNotice(w) {
  const els = noticeEls(w);
  assert.equal(els.length, 1, 'exactly one div.jv-notice in the document');
  return els[0];
}

function jvRoot(w) {
  const el = w.document.querySelector('#jv-root');
  assert.ok(el, '#jv-root must be attached');
  return el;
}

function toolbar(w) {
  const el = w.document.querySelector('header.jv-toolbar');
  assert.ok(el, 'header.jv-toolbar must exist');
  return el;
}

function treeBody(w) {
  const el = w.document.querySelector('main.jv-body');
  assert.ok(el, 'main.jv-body must exist');
  return el;
}

function expandAll(w) {
  const btn = w.document.querySelector('button.jv-expand-all');
  assert.ok(btn, 'button.jv-expand-all must exist in the toolbar');
  btn.click();
}

function collapseAll(w) {
  const btn = w.document.querySelector('button.jv-collapse-all');
  assert.ok(btn, 'button.jv-collapse-all must exist in the toolbar');
  btn.click();
}

// --- FR-8 · the one-time .jv-notice line -------------------------------------------

test('[FR-8] no notice on the initial default render of a >200-level document', (t) => {
  load(DEEP, (w) => {
    // The default render (depth < 3) never reaches the depth-200 cap.
    assert.equal(noticeEls(w).length, 0, 'no .jv-notice before any full expansion');
  });
});

test('[FR-8] Expand all on a >200-level document shows the one-time notice between toolbar and tree', (t) => {
  load(DEEP, (w) => {
    expandAll(w);
    const notice = theNotice(w);
    assert.equal(notice.textContent, NOTICE_TEXT, 'the exact owner-validated text');
    const root = jvRoot(w);
    const i = root.children.indexOf(notice);
    assert.ok(i > 0, 'the notice is a direct child of #jv-root, not first');
    assert.equal(root.children[i - 1], toolbar(w), 'directly below the toolbar');
    assert.equal(root.children[i + 1], treeBody(w), 'directly above the tree body');
  });
});

test('[FR-8] the notice persists after Collapse all (never removed, never re-added)', (t) => {
  load(DEEP, (w) => {
    expandAll(w);
    const first = theNotice(w);
    collapseAll(w); // a second full-tree render (not depth-capped)
    assert.equal(noticeEls(w).length, 1, 'still exactly one .jv-notice');
    assert.equal(theNotice(w), first, 'the SAME element — not re-created');
  });
});

test('[FR-8] no notice on a shallow document after Expand all', (t) => {
  load(SHALLOW, (w) => {
    expandAll(w);
    assert.equal(noticeEls(w).length, 0, 'a plan that never hit the cap shows nothing');
  });
});

test('[FR-8] a per-node expansion of a >200-level subtree does not trigger the notice', (t) => {
  // Regression pin (review finding N-01): the depth-3 "chain" node's OWN
  // subtree runs 200 levels deep, so the chevron's per-container plan is
  // depth-capped at its LOCAL depth 200 (global 202). SPECS v0.7 FR-8:
  // per-node expansions (chevron, Show more) must NOT surface the notice —
  // only full-tree renders may. The implementation is trivially correct
  // today (expandNode never reads the scoped plan's depthCapped); this pin
  // guards against a refactor moving the notice into a shared plan helper.
  let v = 'end';
  for (let i = 0; i < 199; i += 1) v = { c: v };
  load(JSON.stringify({ top: { chain: v } }), (w) => {
    const nodes = w.document.querySelectorAll('.jv-node');
    const chain = nodes.find((n) => n.getAttribute('data-path') === 'top.chain');
    assert.ok(chain, 'the depth-3 "chain" node must be rendered (collapsed)');
    chain.querySelector('.jv-toggle').click(); // one chevron expansion
    assert.equal(noticeEls(w).length, 0, 'per-node expansion never shows the notice');
  });
});

// --- FR-9 · the `k of N · depth limited` count suffix --------------------------------

test('[FR-9] a capped search shows the count suffix (1 of 1 · depth limited)', (t) => {
  load(DEEP, (w) => {
    typeAndFlush(w, 'target');
    assert.equal(countText(w), '1 of 1 · depth limited');
  });
});

test('[FR-9] the suffix carries the FULL match count (1 of 200 · depth limited) and the notice', (t) => {
  load(DEEP, (w) => {
    typeAndFlush(w, 'a');
    // 199 chain keys + the 'target' key (contains 'a') = 200, all rendered.
    assert.equal(countText(w), '1 of 200 · depth limited');
    // Derived pin (flagged in the header): the search's additive expansion
    // reached the cap, so this full-tree render also surfaces the notice.
    assert.equal(noticeEls(w).length, 1, 'the search render hit the cap too');
    // Review finding N-02: the suffix must survive navigation (activateRow
    // rewrites the count on every step).
    pressKey(w, { key: 'ArrowDown' });
    assert.equal(countText(w), '2 of 200 · depth limited');
  });
});

test('[FR-9] an uncapped search shows the plain count (no suffix)', (t) => {
  load(SHALLOW, (w) => {
    typeAndFlush(w, 'target');
    assert.equal(countText(w), '1 of 1');
  });
});

test('[FR-9] Esc clears the suffix with the search (count empty)', (t) => {
  load(DEEP, (w) => {
    typeAndFlush(w, 'target');
    assert.equal(countText(w), '1 of 1 · depth limited');
    pressKey(w, { key: 'Escape' });
    assert.equal(countText(w), '', 'the count — suffix included — is empty');
  });
});
