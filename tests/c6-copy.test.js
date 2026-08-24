// RED (PLANS C6 task 6.2): per-node copy actions (FR-11) and the toolbar's
// Copy JSON button (FR-5) against SPECS FR-11 / FR-5 and the §5 DOM
// contract — span.jv-actions carries the hover actions .jv-copy-value and
// .jv-copy-path (the latter on every row EXCEPT the root).
//
// extension/content.js is at C5 state: every .jv-row ends with an EMPTY
// span.jv-actions ("per-node copy actions are wired in C6") and the
// button.jv-copy toolbar control has NO listener yet. Every test in this
// file therefore fails on a missing action button (null query → assert) or
// an unwritten clipboard, until the C6 GREEN task wires the copy handlers
// (FR-11 value/path semantics, the inline "value too deep to copy" and
// "clipboard unavailable" states, and the FR-5 Copy JSON raw-text write).
//
// Deliberate deviation from the PLANS 6.2 row (owner-validated in the RED
// brief): the "value too deep to copy" test synthesizes the engine depth
// limit by patching JSON.stringify in the load setup hook (which runs
// BEFORE the content script loads). Verified on Node v26.7.0 / V8 that
// JSON.stringify does NOT throw on well-formed nesting up to 300,000 deep —
// the spec's real trigger is Safari/JSC's stack limit, which the harness
// cannot reproduce. The patch is restored in a finally around the whole
// test body, so it cannot leak into other tests even on assertion failure.

const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const JSONView = require('../extension/json-view-core.js');
const { createWindow, createConsole } = require('./helpers/dom-stub.js');

const src = fs.readFileSync(path.join(__dirname, '../extension/content.js'), 'utf8');

// --- local helpers (PLANS §1.6: one self-contained load per test) ----------

// Fresh window (application/json) with the given core (the real one by
// default — pass a fake/spy core to inject failures); `setup(w)` — if given
// — runs AFTER the window/body are prepared but BEFORE the content script
// loads (presetting state a real page/engine would already have); `fn(w,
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

// The decision-1 clipboard fake, set on the window AFTER load and BEFORE
// any click: writeText records synchronously at call time, so assertions
// can follow the click immediately. Returns a `written()` getter.
function recordingClipboard(w) {
  let written = null;
  w.navigator.clipboard = {
    writeText: (t) => { written = t; return Promise.resolve(); },
  };
  return () => written;
}

// The .jv-node row at the given display path (SPECS §5: data-path is
// pathToString(segments), root = "" — display-only; the typed segments live
// in the content script's per-node WeakMap).
function nodeByPath(w, dataPath) {
  const node = w.document.querySelectorAll('.jv-node').find((n) => n.getAttribute('data-path') === dataPath);
  assert.ok(node, `.jv-node[data-path="${dataPath}"] must be in the DOM`);
  return node;
}

// The row's own hover-action button (SPECS §5: span.jv-actions carries
// .jv-copy-value and, on non-root rows, .jv-copy-path). The stub supports
// exactly one descendant level — which is this shape: the button is a
// direct child of the row's own .jv-actions.
function actionButton(node, cls) {
  const btn = node.querySelector(`.jv-actions .${cls}`);
  assert.ok(btn, `the row must carry a .jv-actions .${cls} button (FR-11)`);
  return btn;
}

// Expand (or collapse) the container row at the given path. The stub has no
// event bubbling, so the click goes to the row's own .jv-toggle.
function togglePath(w, dataPath) {
  const toggle = nodeByPath(w, dataPath).querySelector('.jv-toggle');
  assert.ok(toggle, `the container row ${dataPath || '(root)'} must have a .jv-toggle`);
  toggle.click();
}

// --- FR-11: per-node copy actions -------------------------------------------

test('[FR-11] per-row actions: every row has .jv-copy-value in .jv-actions; non-root rows also .jv-copy-path; the root row has NO .jv-copy-path', () => {
  load('{"a":{"b":1}}', (w) => {
    // Default render (depth < 3): exactly the rows root(""), a, a.b.
    const root = nodeByPath(w, '');
    const a = nodeByPath(w, 'a');
    const aB = nodeByPath(w, 'a.b');

    for (const node of [root, a, aB]) {
      const label = node.getAttribute('data-path') || '(root)';
      assert.ok(node.querySelector('.jv-actions'), `row ${label}: span.jv-actions must exist`);
      actionButton(node, 'jv-copy-value'); // every row: Copy value
    }
    for (const node of [a, aB]) {
      actionButton(node, 'jv-copy-path'); // non-root rows: + Copy path
    }
    // C6 in-test correction: the pin as originally written —
    // root.querySelector('.jv-actions .jv-copy-path') === null — was
    // impossible: the stub's `A B` selector matches B at ANY depth under an
    // A, so it finds the NESTED rows' path buttons (which the positive pins
    // above require) and can never return null. Scope the negative check to
    // the root's OWN .jv-actions (the first one in pre-order): it contains
    // only the root row's own buttons.
    const rootActions = root.querySelector('.jv-actions');
    assert.ok(rootActions, 'the root row has a .jv-actions');
    assert.equal(rootActions.querySelector('.jv-copy-path'), null, 'the root row shows ONLY Copy value (FR-11)');
  });
});

test("[FR-11] copy value: string leaf → unquoted text; number → '42'; null → 'null'", () => {
  load('{"s":"hello","n":42,"z":null}', (w) => {
    const written = recordingClipboard(w);
    actionButton(nodeByPath(w, 's'), 'jv-copy-value').click();
    assert.equal(written(), 'hello', 'a string leaf copies its UNQUOTED text — not "hello"');
    actionButton(nodeByPath(w, 'n'), 'jv-copy-value').click();
    assert.equal(written(), '42', 'a number leaf copies String(value)');
    actionButton(nodeByPath(w, 'z'), 'jv-copy-value').click();
    assert.equal(written(), 'null', 'a null leaf copies "null"');
  });
});

test("[FR-11] copy value: object → compact JSON.stringify; array → '[1,2]'", () => {
  load('{"o":{"a":1},"arr":[1,2]}', (w) => {
    const written = recordingClipboard(w);
    actionButton(nodeByPath(w, 'o'), 'jv-copy-value').click();
    assert.equal(written(), '{"a":1}', 'an object copies compact JSON.stringify');
    actionButton(nodeByPath(w, 'arr'), 'jv-copy-value').click();
    assert.equal(written(), '[1,2]', 'an array copies compact JSON.stringify');
  });
});

test(`[FR-11] copy path: the row at a.b[3]["x y"].c copies 'a.b[3]["x y"].c'`, () => {
  load('{"a":{"b":[null,null,null,{"x y":{"c":1}}]}}', (w) => {
    const written = recordingClipboard(w);
    // The c row is not in the default render (rows through depth 3) —
    // expand the chain a.b → a.b[3] → a.b[3]["x y"] first.
    togglePath(w, 'a.b');
    togglePath(w, 'a.b[3]');
    togglePath(w, 'a.b[3]["x y"]');
    actionButton(nodeByPath(w, 'a.b[3]["x y"].c'), 'jv-copy-path').click();
    assert.equal(written(), 'a.b[3]["x y"].c', 'copy path writes pathToString(segments) exactly');
  });
});

test("[FR-11] copy value: JSON.stringify throws (engine depth limit, synthetic) → inline 'value too deep to copy', nothing copied, handler does not throw", () => {
  const realStringify = JSON.stringify;
  try {
    load('{"a":1}', (w) => {
      const written = recordingClipboard(w);
      const btn = actionButton(nodeByPath(w, ''), 'jv-copy-value');
      assert.doesNotThrow(() => btn.click(), 'the copy handler must not throw (FR-11)');
      assert.equal(btn.textContent, 'value too deep to copy', 'the clicked button shows the inline "value too deep to copy" state');
      assert.equal(written(), null, 'nothing is copied when JSON.stringify throws');
    }, undefined, (w) => {
      // Synthetic engine depth limit, patched in the setup hook so it is in
      // effect BEFORE the content script loads: the real trigger is
      // Safari/JSC's stringify stack limit, which Node/V8 does not hit on
      // well-formed nesting (verified to 300,000 deep).
      JSON.stringify = () => { throw new RangeError('Maximum call stack size exceeded'); };
    });
  } finally {
    JSON.stringify = realStringify; // restored even on assertion failure — no leak
  }
});

test("[FR-11] clipboard unavailable (navigator.clipboard undefined) → inline 'clipboard unavailable'; never throws", () => {
  load('{"a":1}', (w, fake) => {
    // Deliberately UNSET: the stub's navigator is a plain {} — the
    // non-secure context of a plain http:// page has no clipboard API.
    assert.equal(w.navigator.clipboard, undefined, 'precondition: navigator.clipboard is undefined');
    const btn = actionButton(nodeByPath(w, 'a'), 'jv-copy-value');
    assert.doesNotThrow(() => btn.click(), 'clicking must never throw (FR-11)');
    assert.equal(btn.textContent, 'clipboard unavailable', 'the inline "clipboard unavailable" state is shown');
    assert.equal(fake.calls.filter(([name]) => name === 'error').length, 0, 'a designed state is not a handler failure — no console.error (C6-06)');
  });
});

test("[FR-11] writeText rejects → inline 'clipboard unavailable'; never throws", async () => {
  let btn;
  load('{"a":1}', (w, fake) => {
    w.navigator.clipboard = { writeText: () => Promise.reject(new Error('synthetic denied')) };
    btn = actionButton(nodeByPath(w, 'a'), 'jv-copy-value');
    assert.doesNotThrow(() => btn.click(), 'a rejecting writeText must not throw synchronously (FR-11)');
    // C6-06 regression pin (placed here, in fn, where the fake is in
    // scope): a rejecting write is a designed inline state, not a handler
    // failure — no console.error; the error call, if any, is synchronous
    // in the current code (the settle below still pins the button state).
    assert.equal(fake.calls.filter(([name]) => name === 'error').length, 0, 'a designed state is not a handler failure — no console.error (C6-06)');
  });
  // Let the rejection settle: if the handler left it unhandled, the run
  // fails with an unhandled rejection; the handler must catch it and set
  // the inline state instead.
  await new Promise((r) => setImmediate(r));
  assert.equal(btn.textContent, 'clipboard unavailable', 'the inline "clipboard unavailable" state is set when the write rejects');
});

// --- FR-5: Copy JSON ---------------------------------------------------------

test('[FR-5] Copy JSON button → clipboard receives the EXACT FR-2 raw text (original whitespace preserved)', () => {
  // Multi-line body with original whitespace: the copy must be this exact
  // string — NOT a re-stringified value (which would reformat it).
  const raw = ['{', '  "a": 1,', '  "b": [2, 3]', '}'].join('\n');
  load(raw, (w) => {
    const written = recordingClipboard(w);
    const copyBtn = w.document.querySelector('button.jv-copy');
    assert.ok(copyBtn, 'button.jv-copy must exist in the toolbar');
    assert.doesNotThrow(() => copyBtn.click(), 'the Copy JSON handler must not throw (FR-5)');
    assert.equal(written(), raw, 'Copy JSON writes the FR-2 raw text byte-for-byte (original whitespace preserved)');
  });
});
