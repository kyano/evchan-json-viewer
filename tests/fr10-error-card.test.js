const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const JSONView = require('../extension/json-view-core.js');
const { createWindow, createConsole } = require('./helpers/dom-stub.js');

// RED (PLANS C4 task 4.4): the FR-10 error card. Engine messages are fixed
// synthetic fakes (PLANS §1.6) — never the host engine's format.
// extension/content.js does not exist yet — every test in this file fails
// (ENOENT at module load) until the C4 GREEN task lands it.

const src = fs.readFileSync(path.join(__dirname, '../extension/content.js'), 'utf8');

// --- local helpers (PLANS §1.6: one self-contained load per test) ----------

// Fresh window (application/json, real core by default); `fn(w, fake)` runs
// after the load, under a swapped-in fake console (restored in `finally`).
function load(bodyText, fn, core = JSONView) {
  const w = createWindow();
  w.document.contentType = 'application/json';
  w.document.body.textContent = bodyText;
  w.JSONView = core;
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

// Fake core whose parseSafe yields a fixed synthetic error result; every
// other core member is a safe no-op (content.js may call any of them).
function failingCore(error) {
  return {
    isJsonContentType: () => true,
    parseSafe: () => ({ ok: false, error }),
    parseErrorPosition: () => null,
    nodeSummary: () => '',
    formatLeaf: () => ({ text: '', truncated: false }),
    pathToString: () => '',
    valueAt: () => ({ found: false }),
    findMatches: () => [],
    planRender: () => ({ rows: [], exhausted: false }),
  };
}

// Every element in the stub tree (document order), for whole-tree walks.
function everyElement(root) {
  const out = [];
  const stack = [root];
  while (stack.length) {
    const el = stack.pop();
    out.push(el);
    for (let i = el.children.length - 1; i >= 0; i -= 1) stack.push(el.children[i]);
  }
  return out;
}

test('[FR-10] markup in error.message renders as text: no img element, no onerror attributes', () => {
  const message = '"><img src=x onerror=alert(1)>';
  // Body text is irrelevant — the fake parseSafe ignores it.
  load('{"a": ', (w) => {
    const el = w.document.querySelector('.jv-error-message');
    assert.ok(el, 'the error message element must exist');
    assert.equal(el.textContent, message, 'message rendered verbatim via textContent');
    assert.equal(w.document.querySelectorAll('img').length, 0, 'no img element anywhere in the tree');
    for (const node of everyElement(w.document.documentElement)) {
      assert.ok(!node.hasAttribute('onerror'), `no element may carry an onerror attribute (found on <${node.tagName.toLowerCase()}>)`);
    }
  }, failingCore({ message, position: null }));
});

test('[FR-10] non-null position renders "line 2, column 5"', () => {
  load('{"a": ', (w) => {
    const el = w.document.querySelector('.jv-error-position');
    assert.ok(el, 'the position element must exist when position is non-null');
    assert.equal(el.textContent, 'line 2, column 5');
  }, failingCore({ message: 'synthetic failure', position: { line: 2, column: 5 } }));
});

test('[FR-10] null position: no .jv-error-position element', () => {
  load('{"a": ', (w) => {
    assert.equal(w.document.querySelector('.jv-error-position'), null);
  }, failingCore({ message: 'synthetic failure', position: null }));
});

test('[FR-10] card structure + View raw: click → raw state, body visible, .jv-body carries no inline display (CSS-owned)', () => {
  load('{"a": ', (w) => {
    assert.ok(w.document.querySelector('.jv-body .jv-error-card'), 'error card must be inside main.jv-body');
    const title = w.document.querySelector('.jv-error-title');
    assert.ok(title, 'the error card must have a title');
    assert.equal(title.textContent, 'Not valid JSON');
    const viewRaw = w.document.querySelector('button.jv-view-raw');
    assert.ok(viewRaw, 'the error card must have a View raw button');
    assert.equal(w.document.querySelector('#jv-root').getAttribute('data-state'), 'error');
    viewRaw.click();
    assert.equal(w.document.querySelector('#jv-root').getAttribute('data-state'), 'raw');
    assert.ok(!w.document.body.style.display, 'original body visible in raw state');
    const body = w.document.querySelector('.jv-body');
    assert.ok(body, '.jv-body must still exist in raw state');
    assert.equal(
      body.style.display,
      undefined,
      '.jv-body carries NO inline display — its raw-state hiding is CSS under [data-state="raw"]; the content script never writes its inline display (FR-6 v0.6)',
    );
  }, failingCore({ message: 'synthetic failure', position: null }));
});

test('[FR-2] whitespace-only body: error card with "Empty response"', () => {
  load('   \n\t ', (w) => {
    assert.equal(w.document.querySelector('#jv-root').getAttribute('data-state'), 'error');
    const el = w.document.querySelector('.jv-error-message');
    assert.ok(el, 'the error message element must exist');
    assert.equal(el.textContent, 'Empty response');
  });
});
