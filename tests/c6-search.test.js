const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const JSONView = require('../extension/json-view-core.js');
const { createWindow, createConsole } = require('./helpers/dom-stub.js');

// RED (PLANS C6 task 6.1): FR-9 search UI against SPECS FR-9 and the §5 DOM
// contract (search classes on .jv-row, 'k of N' count, 200 ms debounce,
// keyboard cycling with wrap, additive ancestor expansion, the 500-
// renderable-match cap, and the FR-8 budget interplay). The C5 content.js
// builds the search STRUCTURE — input.jv-search, .jv-search-count,
// button.jv-search-prev/.jv-search-next — but wires no listeners
// ("structural in C5, wired in C6"), so every positive pin in this file
// (count text, .jv-match rows, the active row, timer runs) fails until the
// C6 GREEN task implements the search engine. A few negative pins (the
// initial empty count, the pre-timer "nothing happened" pins) pass
// trivially against the unwired script — expected in RED.
//
// Two flagged additions beyond the PLANS 6.1 list:
//   [FR-5] the toolbar prev/next buttons must be wired — §5 lists the
//   controls (test 13).
//   [FR-6] 'Show tree' re-renders "the default state (depth 3, no search
//   active)" — so it clears a running search (test 14).

const src = fs.readFileSync(path.join(__dirname, '../extension/content.js'), 'utf8');

// --- fixtures (PLANS §1.6: large structures built programmatically) ---------

// Three leaf values matching 'pie', in document order m1 < m2 < m3.
const PIE = '{"m1":"apple pie","m2":"cherry pie","m3":"berry pie"}';
// A value hit ('Hello World'), a value hit ('world'), and a key ('name').
const KEYED = '{"name":"Hello World","msg":"world"}';
// A match (a.b.c.d) under collapsed depth-3 containers, plus an unrelated
// branch (z.y.w) that can be pre-expanded and must never be collapsed.
const EXPANSION = '{"a":{"b":{"c":{"d":"targetvalue","x":1}}},"z":{"y":{"w":"keepme"}}}';

// --- local helpers (mirroring tests/c5-toolbar.test.js) ----------------------

// Fresh window (application/json) with the given core (the real one by
// default — pass a fake/spy core to inject failures); `setup(w)` — if given
// — runs AFTER the window/body are prepared but BEFORE the content script
// loads (presetting stub state a real page would already have); `fn(w,
// fake)` runs after the load, under a swapped-in fake console (restored in
// `finally`).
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

// Depth of a .jv-node element: number of .jv-node ancestors + 1 (root = 1).
function depth(node) {
  let d = 1;
  for (let p = node.parent; p; p = p.parent) if (p.classList.contains('jv-node')) d += 1;
  return d;
}

// The root .jv-node: the one at depth 1.
function rootNode(w) {
  return w.document.querySelectorAll('.jv-node').find((n) => depth(n) === 1);
}

// Set the depth select's value and fire its 'change' — the stub dispatches
// to the element's own listeners only (no bubbling), so the listener must
// sit on the select itself.
function setDepth(w, v) {
  const select = w.document.querySelector('select.jv-depth');
  assert.ok(select, 'select.jv-depth must exist in the toolbar');
  select.value = v;
  select.dispatch('change');
}

// --- FR-9 helpers --------------------------------------------------------------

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

// The FR-9 keyboard contract: keydown on the search input ITSELF (the stub
// has no bubbling, so the listener sits on the input; the event is
// { type, target, ...props } and carries no preventDefault).
function pressKey(w, keyProps) {
  searchInput(w).dispatch('keydown', keyProps);
}

// .jv-node whose display-only data-path equals dataPath, or null. The stub
// has no attribute selectors — query all .jv-node and filter.
function nodeForPath(w, dataPath) {
  return (
    w.document.querySelectorAll('.jv-node').find((n) => n.getAttribute('data-path') === dataPath) ||
    null
  );
}

// The .jv-row of the node at dataPath (asserts the node is in the DOM).
function rowForPath(w, dataPath) {
  const node = nodeForPath(w, dataPath);
  assert.ok(node, `.jv-node with data-path "${dataPath}" must be in the DOM`);
  return node.querySelector('.jv-row');
}

// The data-path of the .jv-node owning a row.
function pathOf(row) {
  return row.parent.getAttribute('data-path');
}

// Every element carrying .jv-match (SPECS §5: search classes go on the
// .jv-row element).
function matchRows(w) {
  return w.document.querySelectorAll('.jv-match');
}

function activeRowCount(w) {
  return w.document.querySelectorAll('.jv-match-active').length;
}

// --- FR-9: debounce --------------------------------------------------------------

test('[FR-9] debounce: 3 rapid inputs → handler runs once, 200 ms after the last (no run before the timer fires)', () => {
  // Timer spy: counts how often a debounce callback actually RUNS.
  // Installed in the setup hook — BEFORE the content script loads — so
  // every window.setTimeout the script schedules goes through it.
  const spy = { runs: 0 };
  load(
    PIE,
    (w) => {
      const search = searchInput(w);
      for (const q of ['p', 'pi', 'pie']) {
        search.value = q;
        search.dispatch('input'); // three rapid inputs
      }

      // Before the timer fires: nothing ran, nothing rendered.
      assert.equal(spy.runs, 0, 'no search may run before the debounce timer fires');
      assert.equal(matchRows(w).length, 0, 'no .jv-match rows before the timer fires');
      assert.equal(countText(w), '', 'no count before the timer fires');

      w.flushTimers();
      assert.equal(spy.runs, 1, '3 rapid inputs must run the search exactly once (on the last input)');
      assert.equal(countText(w), '1 of 3', 'the search is fully applied after the timer fires');
      assert.equal(matchRows(w).length, 3, 'all three "pie" matches are highlighted');

      w.flushTimers();
      assert.equal(spy.runs, 1, 'no self-rescheduling: a second flush must not re-run the search');
    },
    undefined,
    (w) => {
      const real = w.setTimeout;
      w.setTimeout = (fn, ms) => real(() => { spy.runs += 1; fn(); }, ms);
    },
  );
});

// --- FR-9: count, active, scroll ---------------------------------------------------

test('[FR-9] count & active: 3 value matches → \'1 of 3\', 3 .jv-match rows, first match active and scrolled into view', () => {
  load(PIE, (w) => {
    typeAndFlush(w, 'pie');

    assert.equal(countText(w), '1 of 3', 'after each search the FIRST match is active (1-based)');

    const matches = matchRows(w);
    assert.equal(matches.length, 3, 'exactly 3 rows match');
    for (const row of matches) {
      assert.ok(row.classList.contains('jv-row'), 'search classes go on the .jv-row (SPECS §5)');
    }
    assert.deepEqual(
      matches.map(pathOf).sort(),
      ['m1', 'm2', 'm3'],
      'the matched rows are the three leaf rows',
    );

    const first = rowForPath(w, 'm1');
    assert.ok(first.classList.contains('jv-match-active'), 'the first match row is active');
    for (const p of ['m2', 'm3']) {
      assert.ok(!rowForPath(w, p).classList.contains('jv-match-active'), `row ${p} is not active`);
    }
    assert.ok(w.scrollLog.length > 0, 'the active row must be scrolled into view');
    assert.equal(w.scrollLog.at(-1), first, 'the active (first) match row is scrolled into view');
  });
});

// --- FR-9: matching semantics -------------------------------------------------------

test('[FR-9] matches keys and values; case-insensitive (\'WORLD\' hits value \'Hello World\'; \'NAME\' hits key \'name\')', () => {
  load(KEYED, (w) => {
    typeAndFlush(w, 'WORLD');
    assert.equal(countText(w), '1 of 2');
    let matches = matchRows(w);
    assert.equal(matches.length, 2, '\'WORLD\' hits both "Hello World" and "world" (values)');
    assert.deepEqual(
      matches.map(pathOf).sort(),
      ['msg', 'name'],
      'the matched rows are "name" and "msg"',
    );

    typeAndFlush(w, 'NAME'); // re-type: value change + input + flush
    assert.equal(countText(w), '1 of 1');
    matches = matchRows(w);
    assert.equal(matches.length, 1, 'the new query replaces the old highlights');
    assert.equal(matches[0] && pathOf(matches[0]), 'name', '\'NAME\' matches only the key "name"');
  });
});

// --- FR-9: keyboard cycling -----------------------------------------------------------

test('[FR-9] next (↓ and Enter) and prev (↑ and Shift+Enter) cycle the active match, wrapping around', () => {
  load(PIE, (w) => {
    typeAndFlush(w, 'pie');
    assert.equal(countText(w), '1 of 3', 'the first match is active after the search');

    pressKey(w, { key: 'ArrowDown' });
    assert.equal(countText(w), '2 of 3');
    const m2 = rowForPath(w, 'm2');
    assert.ok(m2.classList.contains('jv-match-active'), 'ArrowDown activates the second match');
    assert.ok(w.scrollLog.length > 0, 'navigation scrolls the active row into view');
    assert.equal(w.scrollLog.at(-1), m2, 'the newly active row is scrolled into view');

    pressKey(w, { key: 'ArrowDown' });
    assert.equal(countText(w), '3 of 3');
    assert.ok(rowForPath(w, 'm3').classList.contains('jv-match-active'));

    pressKey(w, { key: 'ArrowDown' });
    assert.equal(countText(w), '1 of 3', 'next wraps around to the first match');
    assert.ok(rowForPath(w, 'm1').classList.contains('jv-match-active'));

    pressKey(w, { key: 'Enter' });
    assert.equal(countText(w), '2 of 3', 'Enter advances like ↓');
    assert.ok(rowForPath(w, 'm2').classList.contains('jv-match-active'));

    pressKey(w, { key: 'Enter', shiftKey: true });
    assert.equal(countText(w), '1 of 3', 'Shift+Enter goes back like ↑');
    assert.ok(rowForPath(w, 'm1').classList.contains('jv-match-active'));

    pressKey(w, { key: 'ArrowUp' });
    assert.equal(countText(w), '3 of 3', 'prev wraps the other way');
    assert.ok(rowForPath(w, 'm3').classList.contains('jv-match-active'));
  });
});

test('[FR-9] a new search re-activates the first match', () => {
  load(PIE, (w) => {
    typeAndFlush(w, 'pie');
    pressKey(w, { key: 'ArrowDown' });
    pressKey(w, { key: 'ArrowDown' });
    assert.equal(countText(w), '3 of 3', 'navigated to the last match');

    typeAndFlush(w, 'pie'); // re-type the same query: a new search
    assert.equal(countText(w), '1 of 3', 'a new search re-activates the FIRST match');
    assert.ok(rowForPath(w, 'm1').classList.contains('jv-match-active'), 'the active row is back on m1');
    assert.ok(!rowForPath(w, 'm3').classList.contains('jv-match-active'), 'm3 is no longer active');
  });
});

// --- FR-9: additive expansion -----------------------------------------------------------

test('[FR-9] additive expansion: a match under a collapsed depth-3 node expands its ancestors; nodes expanded before the search stay expanded (search never collapses)', () => {
  load(EXPANSION, (w) => {
    // Default render (FR-4): rows through depth 3 — b and y are present but
    // collapsed; c and w are absent.
    for (const n of w.document.querySelectorAll('.jv-node')) {
      assert.ok(depth(n) <= 3, 'the default render stops at depth 3');
    }
    assert.equal(nodeForPath(w, 'a.b').getAttribute('data-collapsed'), 'true', 'a.b is a collapsed depth-3 container');
    assert.equal(nodeForPath(w, 'z.y').getAttribute('data-collapsed'), 'true', 'z.y is a collapsed depth-3 container');
    assert.equal(nodeForPath(w, 'a.b.c'), null, 'c (depth 4) is absent by default');
    assert.equal(nodeForPath(w, 'z.y.w'), null, 'w (depth 4) is absent by default');

    // Pre-expand z.y — a node the search does not touch.
    nodeForPath(w, 'z.y').querySelector('.jv-toggle').click();
    assert.equal(nodeForPath(w, 'z.y').getAttribute('data-collapsed'), 'false', 'y is expanded');
    assert.ok(rowForPath(w, 'z.y.w'), 'expanding y renders its child w row');

    typeAndFlush(w, 'targetvalue');

    const dRow = rowForPath(w, 'a.b.c.d');
    assert.ok(dRow.classList.contains('jv-match'), 'the matched row carries .jv-match');
    assert.ok(dRow.classList.contains('jv-match-active'), 'the matched row is the active match');
    assert.equal(countText(w), '1 of 1');
    assert.equal(matchRows(w).length, 1, 'exactly one row matches');

    // The match\'s collapsed ancestors are expanded …
    assert.equal(rootNode(w).getAttribute('data-collapsed'), 'false', 'the root is expanded');
    assert.equal(nodeForPath(w, 'a.b').getAttribute('data-collapsed'), 'false', 'a.b is expanded');
    assert.equal(nodeForPath(w, 'a.b.c').getAttribute('data-collapsed'), 'false', 'a.b.c is expanded');
    // … and the search never collapses what was already expanded.
    assert.equal(nodeForPath(w, 'z.y').getAttribute('data-collapsed'), 'false', 'the pre-expanded z.y stays expanded');
    assert.ok(rowForPath(w, 'z.y.w'), 'z.y.w (rendered before the search) survives the search re-render');
  });
});

// --- FR-9: cap & budget -------------------------------------------------------------------

test('[FR-9] cap: 600 key matches → exactly 500 .jv-match rows; count \'1 of 600\'; navigation cycles only among the 500 rendered', () => {
  const body = JSON.stringify(Array.from({ length: 600 }, () => ({ hit: '' })));
  load(body, (w) => {
    typeAndFlush(w, 'hit');
    assert.equal(countText(w), '1 of 600', 'N is the TOTAL findMatches count, including unrendered matches');
    assert.equal(matchRows(w).length, 500, 'only the first 500 renderable matches are highlighted (FR-9 cap)');

    for (let i = 0; i < 499; i += 1) pressKey(w, { key: 'ArrowDown' });
    assert.equal(countText(w), '500 of 600', 'navigation reaches the last rendered match');

    pressKey(w, { key: 'ArrowDown' });
    assert.equal(countText(w), '1 of 600', 'wrap: the 100 unrendered matches are skipped, never active');
  });
});

test('[FR-9] budget skip: matches beyond the render budget are counted but not rendered; navigating past the renderable set skips to the next in-DOM match (no crash, no infinite loop)', () => {
  // 100 arrays × 500 {hit:''} → 50,000 matches; fully rendering them would
  // need ~100,001 rows, far beyond the FR-8 20,000-row budget — so the
  // budget, not the per-container cap, is what binds.
  const body = JSON.stringify(
    Object.fromEntries(
      Array.from({ length: 100 }, (_, i) => [`k${i}`, Array.from({ length: 500 }, () => ({ hit: '' }))]),
    ),
  );
  load(body, (w) => {
    typeAndFlush(w, 'hit');
    assert.equal(countText(w), '1 of 50000', 'N counts ALL matches, rendered or not');

    const n = matchRows(w).length;
    assert.ok(n > 0, 'some matches are rendered in the DOM');
    assert.ok(n < 50000, 'the render budget keeps the rest out of the DOM');

    // C6 in-test correction (runtime, not coverage): capture the input ONCE
    // — the loop presses ~10,000 keys and navigation never re-renders, so
    // re-querying it from the ~150k-element document on every press burned
    // minutes of suite time for no coverage (events and pins identical).
    const search = searchInput(w);
    for (let i = 0; i < n - 1; i += 1) search.dispatch('keydown', { key: 'ArrowDown' });
    assert.equal(countText(w), `${n} of 50000`, 'navigation walks exactly the rendered matches');

    search.dispatch('keydown', { key: 'ArrowDown' });
    assert.equal(
      countText(w),
      '1 of 50000',
      'past the renderable set, next wraps to the first in-DOM match (non-DOM matches are skipped — no crash, no hang)',
    );
  });
});

test('[FR-9] matches exist but none is renderable (all beyond the cap window) → count empty, no highlights', () => {
  // REGRESSION PIN — this behavior predates the C6 review round: the
  // "matches exist but none renderable" path (rendered.length === 0 in
  // runSearch) already lands in clearSearch. 520 root children with the
  // 20 matches in children 500–519 — past the FR-8 per-container cap of
  // 500 — so the render window holds none of them; the count must stay
  // empty (the search is inactive), NOT read '0 of 20'.
  const body = JSON.stringify(Array.from({ length: 520 }, (_, i) => (i < 500 ? null : { hit: '' })));
  load(body, (w) => {
    typeAndFlush(w, 'hit');
    assert.equal(countText(w), '', '20 matches exist but none is in the rendered window — the count is empty, not "0 of 20"');
    assert.equal(searchInput(w).value, '', '…the input is cleared (the search is inactive)');
    assert.equal(matchRows(w).length, 0, '…and no .jv-match rows are highlighted');
  });
});

test('[FR-9] count \'k of N\' uses the FULL-list index of the active match (non-contiguous rendered set)', () => {
  // REGRESSION PIN — this behavior predates the C6 review round: k is the
  // 1-based index in the FULL findMatches list (runSearch's `k: i + 1`),
  // never the position within the rendered set. The render window here
  // holds a[0]–a[499] (k 1–500) and b[0]–b[499] (k 601–1100) — non-
  // contiguous — so stepping past the 500th rendered match must read
  // '601 of 1200', not '501 of 1200'.
  const body = JSON.stringify({
    a: Array.from({ length: 600 }, () => ({ hit: '' })),
    b: Array.from({ length: 600 }, () => ({ hit: '' })),
  });
  load(body, (w) => {
    typeAndFlush(w, 'hit');
    assert.equal(countText(w), '1 of 1200', 'the first rendered match is active — k is its FULL-list index');

    // Capture the input ONCE — 500 presses against a ~2,000-row document,
    // and navigation never re-renders, so the reference stays valid (the
    // same correction as the budget-skip test).
    const search = searchInput(w);
    for (let i = 0; i < 499; i += 1) search.dispatch('keydown', { key: 'ArrowDown' });
    assert.equal(countText(w), '500 of 1200', 'the last rendered "a" match is active (k 500)');

    search.dispatch('keydown', { key: 'ArrowDown' });
    assert.equal(countText(w), '601 of 1200', 'k is the 1-based FULL-list index — the 100 unrendered "a" matches are skipped, never "501 of 1200"');
  });
});

// --- FR-9: clearing ------------------------------------------------------------------------

test('[FR-9] changing the depth select clears the search: input value \'\', count empty, no .jv-match/.jv-match-active', () => {
  load(PIE, (w) => {
    typeAndFlush(w, 'pie');
    assert.equal(countText(w), '1 of 3', 'precondition: the search is active');

    setDepth(w, '2');
    assert.equal(searchInput(w).value, '', 'the depth change clears the search input');
    assert.equal(countText(w), '', '…and the count');
    assert.equal(matchRows(w).length, 0, '…and no .jv-match rows remain');
    assert.equal(activeRowCount(w), 0, '…and no active match remains');
  });
});

test('[FR-9] Expand all and Collapse all clear a running search (a full re-render drops the search UI state)', () => {
  // The depth-change clear, generalized: every full re-render of the
  // toolbar detaches the highlighted rows, so the search UI state (input,
  // count, classes, nav state) is dropped with them.
  load(PIE, (w) => {
    typeAndFlush(w, 'pie');
    assert.equal(countText(w), '1 of 3', 'precondition: the search is active');

    w.document.querySelector('button.jv-expand-all').click();
    assert.equal(searchInput(w).value, '', 'Expand all clears the search input');
    assert.equal(countText(w), '', '…and the count');
    assert.equal(matchRows(w).length, 0, '…and no .jv-match rows remain');
    assert.equal(activeRowCount(w), 0, '…and no active match remains');

    typeAndFlush(w, 'pie');
    assert.equal(countText(w), '1 of 3', 'precondition: a new search is active');

    w.document.querySelector('button.jv-collapse-all').click();
    assert.equal(searchInput(w).value, '', 'Collapse all clears the search input');
    assert.equal(countText(w), '', '…and the count');
    assert.equal(matchRows(w).length, 0, '…and no .jv-match rows remain');
    assert.equal(activeRowCount(w), 0, '…and no active match remains');
  });
});

test('[FR-9] a non-empty query with zero hits clears the input and the count (pinned UNPINNED choice)', () => {
  // REGRESSION PIN — this behavior predates the C6 review round: the
  // runSearch zero-match path ("one clear path for every no-active-search
  // outcome") already clears a non-empty query's input. Pinning it so the
  // C6-01/C6-05 review fixes cannot flip the UNPINNED choice recorded in
  // runSearch's comment.
  load(PIE, (w) => {
    typeAndFlush(w, 'zzz-no-such-hit');
    assert.equal(searchInput(w).value, '', 'zero hits: the input is cleared (the pinned UNPINNED choice)');
    assert.equal(countText(w), '', 'zero hits: the count is empty');
    assert.equal(matchRows(w).length, 0, 'zero hits: no .jv-match rows');
  });
});

test('[FR-9] Esc clears input, count, highlights and active; expansion caused by the search is NOT reverted', () => {
  load(EXPANSION, (w) => {
    typeAndFlush(w, 'targetvalue');
    assert.equal(countText(w), '1 of 1', 'precondition: the search is active');
    assert.ok(rowForPath(w, 'a.b.c.d'), 'precondition: the search expanded the match\'s ancestors');

    pressKey(w, { key: 'Escape' });
    assert.equal(searchInput(w).value, '', 'Esc clears the input');
    assert.equal(countText(w), '', 'Esc clears the count');
    assert.equal(matchRows(w).length, 0, 'Esc removes every .jv-match');
    assert.equal(activeRowCount(w), 0, 'Esc removes the active state');
    assert.ok(rowForPath(w, 'a.b.c.d'), 'expansion caused by the search is NOT reverted — the matched row stays in the DOM');
    assert.equal(nodeForPath(w, 'a.b.c').getAttribute('data-collapsed'), 'false', '…the match\'s ancestors stay expanded');
  });
});

test('[FR-9] empty input clears highlights and active; expansion is NOT reverted', () => {
  load(EXPANSION, (w) => {
    typeAndFlush(w, 'targetvalue');
    assert.equal(countText(w), '1 of 1', 'precondition: the search is active');

    type(w, ''); // empty query + input event (the debounced clear)
    w.flushTimers();

    assert.equal(searchInput(w).value, '', 'the input stays empty');
    assert.equal(countText(w), '', 'the count is cleared');
    assert.equal(matchRows(w).length, 0, 'no .jv-match rows remain');
    assert.equal(activeRowCount(w), 0, 'no active match remains');
    assert.ok(rowForPath(w, 'a.b.c.d'), 'expansion caused by the search is NOT reverted — the matched row stays in the DOM');
    assert.equal(nodeForPath(w, 'a.b.c').getAttribute('data-collapsed'), 'false', '…the match\'s ancestors stay expanded');
  });
});

test('[FR-9] empty query → count empty (initial state)', () => {
  load('{"a":1}', (w) => {
    assert.equal(countText(w), '', 'no search active → the count is empty');
  });
});

// --- flagged additions beyond the PLANS 6.1 list ---------------------------------------------

test('[FR-5] prev/next toolbar buttons cycle the active match (added pin — §5 lists the controls; they must be wired)', () => {
  load(PIE, (w) => {
    typeAndFlush(w, 'pie');
    assert.equal(countText(w), '1 of 3', 'precondition: the search is active');

    w.document.querySelector('button.jv-search-next').click();
    assert.equal(countText(w), '2 of 3', 'the next button advances the active match');
    assert.ok(rowForPath(w, 'm2').classList.contains('jv-match-active'), 'the active row moved to m2');

    w.document.querySelector('button.jv-search-prev').click();
    assert.equal(countText(w), '1 of 3', 'the prev button goes back');
    assert.ok(rowForPath(w, 'm1').classList.contains('jv-match-active'), 'the active row moved back to m1');
  });
});

test('[FR-6] \'Show tree\' after a search re-renders the default state with no search active (added pin — FR-6 spec: "default state (depth 3, no search active)")', () => {
  load(PIE, (w) => {
    typeAndFlush(w, 'pie');
    assert.equal(countText(w), '1 of 3', 'precondition: the search is active');

    const toggle = w.document.querySelector('button.jv-toggle-view');
    toggle.click(); // → raw
    toggle.click(); // → tree (FR-6: default state)

    assert.equal(searchInput(w).value, '', 'the default state has no search active — the input is cleared');
    assert.equal(countText(w), '', '…the count is empty');
    assert.equal(matchRows(w).length, 0, '…no .jv-match rows remain');
    assert.equal(activeRowCount(w), 0, '…no active match remains');
  });
});

// --- FR-9: robustness (host DOM) -----------------------------------------------------------

test('[FR-9] a host-injected .jv-node without a WeakMap record does not break the search (no console.error)', () => {
  // A hostile host page can append foreign elements into the shared DOM —
  // here a .jv-node-classed div with no content-script record. The
  // search's walks must skip it, not abort: the pre-fix behavior was a
  // contained TypeError (nodeData.get(el).segments on a record-less
  // element) — one 'search failed' console.error, the search never
  // applied.
  load(PIE, (w, fake) => {
    const foreign = w.document.createElement('div');
    foreign.classList.add('jv-node');
    foreign.setAttribute('data-collapsed', 'false');
    rootNode(w).querySelector('.jv-children').appendChild(foreign);

    typeAndFlush(w, 'pie');
    assert.equal(countText(w), '1 of 3', 'the search is fully applied despite the foreign node');
    assert.equal(matchRows(w).length, 3, 'exactly 3 .jv-match rows');
    assert.equal(
      fake.calls.filter(([name]) => name === 'error').length,
      0,
      'a foreign node is skipped, not a handler failure',
    );
  });
});
