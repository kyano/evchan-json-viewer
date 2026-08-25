const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const JSONView = require('../extension/json-view-core.js');
const { createWindow, createConsole } = require('./helpers/dom-stub.js');

// RED (PLANS C4 task 4.2): activation gate, one-time extraction, error state,
// and the FR-4 envelope. extension/content.js does not exist yet — every test
// in this file fails (ENOENT at module load) until the C4 GREEN task lands it.

const src = fs.readFileSync(path.join(__dirname, '../extension/content.js'), 'utf8');

// --- local helpers (PLANS §1.6: one self-contained load per test) ----------

// Fresh window with content type, body text, and core (real UMD module by
// default) pre-set, ready to load content.js.
function freshWindow(contentType, bodyText, core = JSONView) {
  const w = createWindow();
  w.document.contentType = contentType;
  w.document.body.textContent = bodyText;
  w.JSONView = core;
  return w;
}

// Load content.js into `w` under a swapped-in fake console (content.js refers
// to bare `console`). `fn(w, fake)` runs after the load — while the fake is
// still installed — so DOM interactions and console assertions both work.
// The real console is restored in `finally` even when the load throws.
function run(w, fn) {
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

test('[FR-1] non-JSON content type: zero footprint (no DOM change, no console.error)', () => {
  const w = freshWindow('text/html', '{"a":1}');
  const { documentElement, body } = w.document;
  run(w, (w, fake) => {
    assert.equal(w.document.querySelector('#jv-root'), null, 'no #jv-root anywhere on a text/html page');
    assert.deepEqual(documentElement.children, [body], 'documentElement children unchanged');
    assert.equal(body.style.display, undefined, 'body must not be hidden');
    assert.equal(body.children.length, 0, 'no new children on body');
    assert.deepEqual(body.attributes, {}, 'no new attributes on body');
    assert.ok(!fake.calls.some(([name]) => name === 'error'), 'console.error must never be called');
  });
});

test('[FR-1] JSON content type: #jv-root on documentElement (outside body), body hidden, data-state=tree', () => {
  const w = freshWindow('application/json', '{"a":1,"b":[2]}');
  run(w, (w) => {
    const root = w.document.querySelector('#jv-root');
    assert.ok(root, '#jv-root must exist on a JSON page');
    // Direct child of documentElement — hence also provably not inside body.
    assert.equal(root.parent, w.document.documentElement, '#jv-root is a direct child of documentElement');
    assert.equal(root.getAttribute('data-state'), 'tree');
    assert.equal(w.document.body.style.display, 'none', 'original body hidden');
  });
});

test('[FR-2] body text is extracted exactly once, even across expand/collapse re-renders', () => {
  const raw = '{"a":{"b":{"c":"deep"}}}';
  const reads = { n: 0 };
  const w = freshWindow('application/json', raw);
  // Spy the getter BEFORE loading: every later read of body.textContent counts.
  Object.defineProperty(w.document.body, 'textContent', {
    get() { reads.n += 1; return raw; },
    configurable: true,
  });
  run(w, (w) => {
    const nodes = w.document.querySelectorAll('.jv-node');
    assert.ok(nodes.length >= 1, 'the tree renders at least the root node');
    const deep = nodes.reduce((best, n) => (depth(n) > depth(best) ? n : best));
    assert.equal(depth(deep), 3, 'scenario: default render reaches the depth-3 container');
    const toggle = deep.querySelector('.jv-toggle');
    assert.ok(toggle, 'the depth-3 container must have a .jv-toggle');
    toggle.click(); // expand — renders its children
    toggle.click(); // collapse — removes them again
    const showMore = w.document.querySelector('button.jv-show-more');
    if (showMore) showMore.click(); // exercise a re-render batch if one is present
    assert.equal(reads.n, 1, 'body.textContent must be read exactly once (cached raw text is the single source)');
  });
});

test('[FR-4] invalid JSON: error state, error card inside .jv-body, body hidden', () => {
  const w = freshWindow('application/json', '{"broken": [1, 2,');
  run(w, (w) => {
    const root = w.document.querySelector('#jv-root');
    assert.ok(root, '#jv-root must exist even when parsing fails');
    assert.equal(root.getAttribute('data-state'), 'error');
    assert.ok(w.document.querySelector('.jv-body .jv-error-card'), 'error card must be inside main.jv-body');
    assert.equal(w.document.body.style.display, 'none', 'original body hidden in error state');
  });
});

test('[FR-4] envelope: thrown core error removes the UI, restores the body, logs exactly one prefixed error', () => {
  const fakeCore = {
    isJsonContentType: () => true,
    parseSafe: () => { throw new Error('synthetic core failure'); },
    // Safe no-ops for every other core member content.js might call.
    parseErrorPosition: () => null,
    nodeSummary: () => '',
    formatLeaf: () => ({ text: '', truncated: false }),
    pathToString: () => '',
    valueAt: () => ({ found: false }),
    findMatches: () => [],
    planRender: () => ({ rows: [], exhausted: false }),
  };
  const w = freshWindow('application/json', '{"ENVELOPE-MARKER-XYZ": 1}', fakeCore);
  run(w, (w, fake) => {
    assert.equal(w.document.querySelector('#jv-root'), null, 'no partially attached UI may remain');
    assert.ok(!w.document.body.style.display, 'original body must be visible again');
    const errors = fake.calls.filter(([name]) => name === 'error');
    assert.equal(errors.length, 1, 'exactly one console.error');
    const [, args] = errors[0];
    assert.equal(typeof args[0], 'string', 'first logged arg is a string');
    assert.ok(args[0].includes('[EVChan JSON Viewer]'), 'first logged arg carries the static prefix');
    for (const [, logged] of fake.calls) {
      for (const arg of logged) {
        assert.equal(typeof arg, 'string', 'no Error objects or stack traces may be logged');
      }
    }
    for (const [, logged] of fake.calls) {
      for (const arg of logged) {
        assert.ok(!arg.includes('ENVELOPE-MARKER-XYZ'), 'raw body text must never be logged');
      }
    }
  });
});

test('[FR-4] a throw inside the toggle handler leaves the node untouched and logs one prefixed error', () => {
  const raw = '{"a":{"b":{"c":"deep"}}}';
  // Fake core wrapping the real one: the FIRST planRender (initial render)
  // delegates; every LATER call throws.
  let planCalls = 0;
  const realPlanRender = JSONView.planRender;
  const fakeCore = {
    ...JSONView,
    planRender: (value, opts) => {
      planCalls += 1;
      if (planCalls > 1) throw new Error('synthetic plan failure');
      return realPlanRender(value, opts);
    },
  };
  const w = freshWindow('application/json', raw, fakeCore);
  run(w, (w, fake) => {
    const nodes = w.document.querySelectorAll('.jv-node');
    const deep = nodes.find((n) => depth(n) === 3 && n.getAttribute('data-collapsed') === 'true');
    assert.ok(deep, 'the depth-3 container must be present and collapsed by default');
    const toggle = deep.querySelector('.jv-toggle');
    assert.ok(toggle, 'the collapsed container must have a .jv-toggle');
    toggle.click(); // expand → the second planRender call throws
    assert.equal(deep.getAttribute('data-collapsed'), 'true', 'the node must be left untouched after a failed expand');
    assert.equal(deep.querySelector('.jv-children'), null, 'no .jv-children may be attached after a failed expand');
    const errors = fake.calls.filter(([name]) => name === 'error');
    assert.equal(errors.length, 1, 'exactly one console.error');
    const [, args] = errors[0];
    assert.equal(typeof args[0], 'string', 'first logged arg is a string');
    assert.ok(args[0].includes('[EVChan JSON Viewer]'), 'first logged arg carries the static prefix');
    for (const [, logged] of fake.calls) {
      for (const arg of logged) {
        assert.equal(typeof arg, 'string', 'no Error objects or stack traces may be logged');
        assert.ok(!arg.includes('deep') && !arg.includes(raw), 'no parsed values or raw body text may be logged');
      }
    }
  });
});

test('[FR-4] loading the content script leaks no properties onto the window object', () => {
  const w = freshWindow('application/json', '{"a":1}');
  w.JSONView = JSONView;
  const before = Object.keys(w).sort();
  run(w, () => {
    assert.deepEqual(Object.keys(w).sort(), before, 'no new properties on window after load');
  });
});

test('[FR-10] extension source contains no HTML-injection or remote-resource APIs (source scan)', () => {
  const js = fs.readFileSync(path.join(__dirname, '../extension/content.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '../extension/content.css'), 'utf8');
  // Strip comments FIRST so they can never satisfy or violate the scan.
  const jsClean = js.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const cssClean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const api of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'DOMParser']) {
    assert.ok(!jsClean.includes(api), `content.js must not contain ${api}`);
  }
  // Property names, at-rules, and function names are case-insensitive in
  // CSS, so the checks are too (whitespace-tolerant for function names).
  for (const re of [/url\s*\(/i, /@import/i, /attr\s*\(/i]) {
    assert.ok(!re.test(cssClean), `content.css must not match ${re}`);
  }
  // v0.9/v0.10 (SPECS §5): the only permitted `content` values are the
  // STATIC literals the spec names — the EMPTY string (the dotted indent
  // guides' pseudo-elements) and the single COLON (the v0.10 key
  // separator). attr()/url() above stay forbidden; any other content
  // value is an injection surface and fails the scan. (?:;|$) also covers
  // a content declaration as the block's final declaration, without a
  // trailing semicolon.
  for (const m of cssClean.matchAll(/content\s*:\s*([^;]*)(?:;|$)/gi)) {
    const value = m[1].trim();
    assert.ok(
      value === '""' || value === '":"',
      `content must be a spec-permitted static literal ("" or ":"), found: ${value}`
    );
  }
});

test('[FR-4] every content.css selector is scoped under #jv-root (source scan)', () => {
  const css = fs.readFileSync(path.join(__dirname, '../extension/content.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [];
  for (const m of css.matchAll(/([^{}]+)\{/g)) {
    for (const piece of m[1].split(',')) {
      const sel = piece.trim();
      if (!sel || sel.startsWith('@')) continue; // skip empties and at-rules (@media)
      selectors.push(sel);
    }
  }
  assert.ok(selectors.length > 0, 'the scan must have found at least one selector');
  for (const sel of selectors) {
    // PREFIX, not substring (R4 security review of v0.10): a
    // `body:has(#jv-root)` selector would pass a substring check while
    // still styling host-page elements. Every selector in the sheet
    // already starts with #jv-root, so this is strictly tighter.
    assert.ok(sel.startsWith('#jv-root'), `every selector must be scoped under #jv-root: ${sel}`);
  }
});
