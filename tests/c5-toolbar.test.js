const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const JSONView = require('../extension/json-view-core.js');
const { createWindow, createConsole } = require('./helpers/dom-stub.js');

// RED (PLANS C5 task 5.1): toolbar + view toggle against the SPECS §5 DOM
// contract (FR-5, FR-6). extension/content.js exists since C4, but its
// toolbar carries ONLY the brand span — every test in this file fails on a
// missing toolbar control (null query / short child list) until the C5
// GREEN task builds and wires the toolbar.

const src = fs.readFileSync(path.join(__dirname, '../extension/content.js'), 'utf8');

// --- local helpers (PLANS §1.6: one self-contained load per test) ----------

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

// Load variant with a SPY core: counts how often parseSafe is called
// (FR-6: the parsed value is cached; toggles must never re-parse).
// `fn(w, parseCalls)` runs after the load; parseCalls() returns the count.
function loadSpy(bodyText, fn) {
  const w = createWindow();
  w.document.contentType = 'application/json';
  w.document.body.textContent = bodyText;
  const real = JSONView.parseSafe;
  let calls = 0;
  const spy = Object.assign({}, JSONView, {
    parseSafe: (t) => {
      calls += 1;
      return real(t);
    },
  });
  w.JSONView = spy;
  const fake = createConsole();
  const prev = globalThis.console;
  globalThis.console = fake;
  try {
    new Function('window', 'document', 'navigator', src)(w, w.document, w.navigator);
    fn(w, () => calls);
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

// --- FR-5: toolbar -----------------------------------------------------------

test('[FR-5] toolbar structure per §5: brand, search input+count+prev/next, depth select 1|2|3 value 3, expand/collapse, copy, toggle-view', () => {
  load('{"a":1}', (w) => {
    const toolbar = w.document.querySelector('header.jv-toolbar');
    assert.ok(toolbar, 'header.jv-toolbar must exist');
    // SPECS §5: controls left to right — the toolbar's DIRECT children carry
    // exactly this class sequence.
    const expected = [
      'jv-brand',
      'jv-search',
      'jv-search-count',
      'jv-search-prev',
      'jv-search-next',
      'jv-depth',
      'jv-expand-all',
      'jv-collapse-all',
      'jv-copy',
      'jv-toggle-view',
    ];
    assert.equal(toolbar.children.length, expected.length, 'the toolbar has exactly the §5 controls, in order');
    toolbar.children.forEach((child, i) => {
      assert.ok(child.classList.contains(expected[i]), `toolbar child ${i} must carry class ${expected[i]} (SPECS §5 order)`);
    });

    assert.equal(w.document.querySelector('.jv-brand').textContent, 'EVChan JSON Viewer');

    const search = w.document.querySelector('input.jv-search');
    assert.ok(search, 'input.jv-search must exist');
    assert.equal(search.getAttribute('type'), 'search');

    const depthSelect = w.document.querySelector('select.jv-depth');
    assert.ok(depthSelect, 'select.jv-depth must exist');
    // The stub has no built-in <option> semantics: the implementation sets
    // each OPTION element's .value property.
    assert.deepEqual(depthSelect.children.map((o) => o.value), ['1', '2', '3'], 'the depth select offers exactly 1|2|3, in that order');
    assert.equal(depthSelect.value, '3', 'the default depth is 3 (SPECS §5)');

    assert.equal(w.document.querySelector('button.jv-copy').textContent, 'Copy JSON');
    assert.equal(w.document.querySelector('button.jv-toggle-view').textContent, 'Show raw');
  });
});

test('[FR-5] depth select re-renders the tree: 1 → root only; 2 → rows through depth 2; 3 → default (delta 3b)', () => {
  load('{"a":{"b":{"c":{"d":"x"}}}}', (w) => {
    setDepth(w, '1');
    let nodes = w.document.querySelectorAll('.jv-node');
    assert.equal(nodes.length, 1, 'depth 1 renders exactly one row: the root');
    assert.equal(rootNode(w).getAttribute('data-collapsed'), 'true', 'depth 1: the root is present but collapsed');

    setDepth(w, '2');
    nodes = w.document.querySelectorAll('.jv-node');
    for (const n of nodes) {
      assert.ok(depth(n) <= 2, `depth 2 renders no rows below depth 2 (found depth ${depth(n)})`);
    }
    assert.ok(nodes.some((n) => depth(n) === 2), 'depth 2 renders rows through depth 2');
    assert.ok(!nodes.some((n) => depth(n) === 3), 'depth 2: NO depth-3 node exists');

    // Back to 3 = the FR-4 default render again (spec delta 3b): rows
    // through depth 3, depth-3 nodes present but collapsed.
    setDepth(w, '3');
    nodes = w.document.querySelectorAll('.jv-node');
    for (const d of [1, 2, 3]) {
      assert.ok(nodes.some((n) => depth(n) === d), `depth 3 restores the default render (rows through depth ${d})`);
    }
    for (const n of nodes.filter((x) => depth(x) === 3)) {
      assert.equal(n.getAttribute('data-collapsed'), 'true', 'default state: depth-3 nodes present but collapsed (delta 3b)');
    }
  });
});

test('[FR-5] expand-all expands every container; collapse-all leaves exactly the collapsed root row', () => {
  // 5-level chain, one child per container — well within the FR-8 cap/budget.
  load('{"a":{"b":{"c":{"d":{"e":"x"}}}}}', (w) => {
    // Default: rows through depth 3 only (FR-4) — deeper nodes are absent.
    let nodes = w.document.querySelectorAll('.jv-node');
    for (const n of nodes) {
      assert.ok(depth(n) <= 3, `default render stops at depth 3 (found depth ${depth(n)})`);
    }
    for (const d of [1, 2, 3]) {
      assert.ok(nodes.some((n) => depth(n) === d), `default render has rows at depth ${d}`);
    }

    w.document.querySelector('button.jv-expand-all').click();
    // FR-5: "every node expanded (subject to the FR-8 cap)" — containers
    // only: a leaf row has no children to expand (no .jv-toggle, no
    // .jv-children; the core emits collapsed:false for leaf rows).
    const containers = w.document.querySelectorAll('.jv-node').filter((n) => n.querySelector('.jv-toggle'));
    assert.ok(containers.length > 0, 'the chain contains container rows');
    for (const n of containers) {
      assert.equal(n.getAttribute('data-collapsed'), 'false', `container ${n.getAttribute('data-path') || '(root)'} must be expanded`);
      assert.ok(n.querySelector('.jv-children'), `expanded container ${n.getAttribute('data-path') || '(root)'} carries a .jv-children`);
    }

    w.document.querySelector('button.jv-collapse-all').click();
    assert.equal(w.document.querySelectorAll('.jv-row').length, 1, 'collapse-all leaves exactly the root row in the DOM');
    const root = rootNode(w);
    assert.equal(root.getAttribute('data-collapsed'), 'true', 'the root row stays, collapsed');
    assert.equal(root.querySelector('.jv-children'), null, 'the collapsed root carries no .jv-children');
  });
});

test('[FR-5] depth change: a FAILING re-render keeps the PREVIOUS tree (detached build, atomic commit)', () => {
  const raw = '{"a":{"b":{"c":{"d":"x"}}}}';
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
  load(raw, (w, fake) => {
    // The default state (FR-4): root + depth-2 rows + collapsed depth-3 rows.
    const before = w.document.querySelectorAll('.jv-node');
    assert.ok(before.some((n) => depth(n) === 2), 'default render has depth-2 rows');
    assert.ok(
      before.some((n) => depth(n) === 3 && n.getAttribute('data-collapsed') === 'true'),
      'default render has collapsed depth-3 rows',
    );

    setDepth(w, '2'); // the 2nd planRender call → throws

    // (1) .jv-body still contains the PREVIOUS tree: a cleared-then-failed
    // render would leave .jv-body EMPTY.
    const root = rootNode(w);
    assert.ok(root, 'the root .jv-node must still be in the DOM after a failed re-render');
    const nodes = w.document.querySelectorAll('.jv-node');
    assert.ok(nodes.some((n) => depth(n) === 2), 'the PREVIOUS depth-2 rows must still be in the DOM');
    assert.ok(
      nodes.some((n) => depth(n) === 3 && n.getAttribute('data-collapsed') === 'true'),
      'the PREVIOUS collapsed depth-3 rows must still be in the DOM',
    );

    // (2) exactly one console.error, static-prefix first arg.
    const errors = fake.calls.filter(([name]) => name === 'error');
    assert.equal(errors.length, 1, 'exactly one console.error');
    const [, args] = errors[0];
    assert.equal(typeof args[0], 'string', 'first logged arg is a string');
    assert.ok(args[0].includes('[EVChan JSON Viewer]'), 'first logged arg carries the static prefix');

    // (3) nothing logged carries the raw body text (or Error objects/stacks).
    for (const [, logged] of fake.calls) {
      for (const arg of logged) {
        assert.equal(typeof arg, 'string', 'no Error objects or stack traces may be logged');
        assert.ok(!arg.includes(raw), 'raw body text must never be logged');
      }
    }
  }, fakeCore);
});

// --- FR-6: view toggle --------------------------------------------------------

test('[FR-6] \'Show raw\' click: data-state raw, original body visible, .jv-body carries no inline display (CSS-owned), button becomes \'Show tree\'', () => {
  load('{"a":1}', (w) => {
    const toggle = w.document.querySelector('button.jv-toggle-view');
    assert.ok(toggle, 'button.jv-toggle-view must exist');
    toggle.click();
    assert.equal(w.document.querySelector('#jv-root').getAttribute('data-state'), 'raw');
    assert.equal(w.document.body.style.display, '', 'raw state un-hides the original body');
    assert.equal(
      w.document.querySelector('.jv-body').style.display,
      undefined,
      '.jv-body carries NO inline display — its raw-state hiding is CSS under [data-state="raw"]; the content script never writes its inline display',
    );
    assert.equal(w.document.querySelector('button.jv-toggle-view').textContent, 'Show tree');
  });
});

test('[FR-6] \'Show tree\' click: re-render in DEFAULT state, depth select reset to \'3\', body hidden again', () => {
  load('{"a":{"b":{"c":{"d":"x"}}}}', (w) => {
    setDepth(w, '1'); // shrink to the depth-1 state first
    const toggle = w.document.querySelector('button.jv-toggle-view');
    assert.ok(toggle, 'button.jv-toggle-view must exist');
    toggle.click(); // → raw
    toggle.click(); // → tree
    assert.equal(w.document.querySelector('#jv-root').getAttribute('data-state'), 'tree');
    assert.equal(w.document.querySelector('select.jv-depth').value, '3', 'the depth select resets to 3 to match the default re-render (1.8(5))');
    // The tree comes back in the FR-4 DEFAULT state, not the depth-1 state.
    const nodes = w.document.querySelectorAll('.jv-node');
    for (const d of [1, 2, 3]) {
      assert.ok(nodes.some((n) => depth(n) === d), `default re-render has rows at depth ${d} (not the depth-1 state)`);
    }
    for (const n of nodes.filter((x) => depth(x) === 3)) {
      assert.equal(n.getAttribute('data-collapsed'), 'true', 'default re-render: depth-3 nodes present but collapsed (delta 3b)');
    }
    assert.equal(w.document.body.style.display, 'none', 'tree state hides the original body again');
  });
});

test('[FR-6] no re-parse: parseSafe called exactly once across raw↔tree toggles (spy)', () => {
  loadSpy('{"a":1}', (w, parseCalls) => {
    const toggle = w.document.querySelector('button.jv-toggle-view');
    assert.ok(toggle, 'button.jv-toggle-view must exist');
    toggle.click(); // → raw
    toggle.click(); // → tree
    toggle.click(); // → raw
    assert.equal(parseCalls(), 1, 'FR-6: the parsed value is cached — toggles never re-parse');
  });
});

test('[FR-6] error state: \'View raw\' (card path) → raw with the toolbar label in sync, then \'Show tree\' → error card again', () => {
  load('{"broken": [1, 2,', (w) => {
    const viewRaw = w.document.querySelector('.jv-view-raw');
    assert.ok(viewRaw, '.jv-view-raw must exist on the error card');
    viewRaw.click(); // → raw — the CARD path, not the toolbar toggle
    assert.equal(w.document.querySelector('#jv-root').getAttribute('data-state'), 'raw');
    assert.equal(w.document.body.style.display, '', 'raw state un-hides the original body');
    assert.equal(
      w.document.querySelector('.jv-body').style.display,
      undefined,
      '.jv-body carries NO inline display — its raw-state hiding is CSS under [data-state="raw"]; the content script never writes its inline display',
    );
    assert.equal(
      w.document.querySelector('button.jv-toggle-view').textContent,
      'Show tree',
      'the toolbar label must stay in sync when the raw view is entered from the card',
    );

    w.document.querySelector('button.jv-toggle-view').click(); // → error (terminal in v1)
    assert.equal(w.document.querySelector('#jv-root').getAttribute('data-state'), 'error');
    assert.ok(w.document.querySelector('.jv-body .jv-error-card'), 'the error card comes back in .jv-body');
    assert.equal(w.document.body.style.display, 'none', 'error state hides the original body');
    assert.equal(w.document.querySelector('button.jv-toggle-view').textContent, 'Show raw');
    assert.equal(w.document.querySelector('select.jv-depth').value, '3', 'the depth select mirrors the default state');
  });
});

test('[FR-6] \'Show raw\' restores the body\'s ORIGINAL inline display — it does not delete the declaration', () => {
  load('{"a":1}', (w) => {
    const toggle = w.document.querySelector('button.jv-toggle-view');
    assert.ok(toggle, 'button.jv-toggle-view must exist');
    toggle.click(); // → raw
    assert.equal(w.document.body.style.display, 'flex', 'raw state restores the body\'s original inline display');
  }, undefined, (w) => {
    // Preset BEFORE the content script runs: the stub's body.style is a
    // plain object, so this is the body's "original" inline display.
    w.document.body.style.display = 'flex';
  });
});

test('[FR-6] raw → tree round-trip: .jv-body never left inline-hidden and the DEFAULT tree re-renders (blank-page regression)', () => {
  load('{"a":{"b":{"c":{"d":"x"}}}}', (w) => {
    const toggle = w.document.querySelector('button.jv-toggle-view');
    assert.ok(toggle, 'button.jv-toggle-view must exist');
    toggle.click(); // → raw
    toggle.click(); // → tree
    assert.equal(w.document.querySelector('#jv-root').getAttribute('data-state'), 'tree');
    assert.equal(
      w.document.querySelector('.jv-body').style.display,
      undefined,
      '.jv-body carries NO inline display after the round-trip — the old inline "none" written by showRaw used to survive into tree state and blank the page',
    );
    // The re-rendered DEFAULT tree (FR-4) must actually be present — the
    // blank-page bug hid a perfectly good tree behind a stale inline style.
    const nodes = w.document.querySelectorAll('.jv-node');
    for (const d of [1, 2, 3]) {
      assert.ok(nodes.some((n) => depth(n) === d), `re-rendered default tree has rows at depth ${d}`);
    }
    for (const n of nodes.filter((x) => depth(x) === 3)) {
      assert.equal(n.getAttribute('data-collapsed'), 'true', 'default re-render: depth-3 nodes present but collapsed (delta 3b)');
    }
  });
});

test('[FR-6] error state: raw → \'Show tree\' keeps the error card present, .jv-body has no inline display', () => {
  load('{"broken": [1, 2,', (w) => {
    w.document.querySelector('.jv-view-raw').click(); // → raw (the CARD path)
    w.document.querySelector('button.jv-toggle-view').click(); // → error
    assert.equal(w.document.querySelector('#jv-root').getAttribute('data-state'), 'error');
    assert.ok(w.document.querySelector('.jv-body .jv-error-card'), 'the error card comes back in .jv-body');
    assert.equal(
      w.document.querySelector('.jv-body').style.display,
      undefined,
      '.jv-body carries NO inline display after the error-state round-trip either',
    );
  });
});

test('[FR-6] \'Show raw\' offsets the original body below the toolbar: body padding-top set to the toolbar\'s measured height', () => {
  load('{"a":1}', (w) => {
    const toolbar = w.document.querySelector('header.jv-toolbar');
    assert.ok(toolbar, 'header.jv-toolbar must exist');
    toolbar._rect = { width: 800, height: 37 }; // simulated measured layout
    w.document.querySelector('button.jv-toggle-view').click(); // → raw
    assert.equal(
      w.document.body.style.paddingTop,
      '37px',
      'raw state: the body is offset below the toolbar by its MEASURED height (a wrapped toolbar on a narrow viewport is handled)',
    );
  });
});

test('[FR-6] \'Show tree\' restores the body\'s ORIGINAL padding-top — a preset value survives the round-trip', () => {
  load('{"a":1}', (w) => {
    const toolbar = w.document.querySelector('header.jv-toolbar');
    assert.ok(toolbar, 'header.jv-toolbar must exist');
    toolbar._rect = { width: 800, height: 37 };
    const toggle = w.document.querySelector('button.jv-toggle-view');
    assert.ok(toggle, 'button.jv-toggle-view must exist');
    toggle.click(); // → raw
    assert.equal(w.document.body.style.paddingTop, '37px', 'raw state: padding-top is the toolbar\'s measured height');
    toggle.click(); // → tree
    assert.equal(w.document.body.style.paddingTop, '8px', 'tree state: the body\'s ORIGINAL padding-top is restored, not deleted');
  }, undefined, (w) => {
    // Preset BEFORE the content script runs: the body's "original" inline
    // padding-top (the stub's style is a plain object).
    w.document.body.style.paddingTop = '8px';
  });
});

test('[FR-6] \'Show tree\' restores the body\'s ORIGINAL padding-top — the default (empty) case', () => {
  load('{"a":1}', (w) => {
    const toolbar = w.document.querySelector('header.jv-toolbar');
    assert.ok(toolbar, 'header.jv-toolbar must exist');
    toolbar._rect = { width: 800, height: 37 };
    const toggle = w.document.querySelector('button.jv-toggle-view');
    assert.ok(toggle, 'button.jv-toggle-view must exist');
    toggle.click(); // → raw
    assert.equal(w.document.body.style.paddingTop, '37px', 'raw state: padding-top is the toolbar\'s measured height');
    toggle.click(); // → tree
    assert.equal(w.document.body.style.paddingTop, '', 'tree state: the padding-top returns to the captured original (empty)');
  });
});

test('[FR-5] error state: every toolbar control disabled EXCEPT .jv-toggle-view', () => {
  load('{"broken": [1, 2,', (w) => {
    assert.equal(w.document.querySelector('#jv-root').getAttribute('data-state'), 'error');
    // FR-5: in the error state all controls except Show raw/Show tree are
    // disabled. The stub elements have no built-in `disabled` property, so
    // the contract is the 'disabled' ATTRIBUTE.
    const disabledSelectors = [
      'input.jv-search',
      'button.jv-search-prev',
      'button.jv-search-next',
      'select.jv-depth',
      'button.jv-expand-all',
      'button.jv-collapse-all',
      'button.jv-copy',
    ];
    for (const sel of disabledSelectors) {
      const el = w.document.querySelector(sel);
      assert.ok(el, `${sel} must exist in the toolbar`);
      assert.ok(el.hasAttribute('disabled'), `${sel} must be disabled in the error state (FR-5)`);
    }
    const toggle = w.document.querySelector('button.jv-toggle-view');
    assert.ok(toggle, 'button.jv-toggle-view must exist');
    assert.ok(!toggle.hasAttribute('disabled'), '.jv-toggle-view stays enabled in the error state (FR-5)');
  });
});
