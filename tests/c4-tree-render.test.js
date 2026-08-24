const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const JSONView = require('../extension/json-view-core.js');
const { createWindow, createConsole } = require('./helpers/dom-stub.js');

// RED (PLANS C4 task 4.3): tree rendering against the SPECS §5 DOM contract,
// driven by the real core (default state: expanded when depth < 3).
// extension/content.js does not exist yet — every test in this file fails
// (ENOENT at module load) until the C4 GREEN task lands it.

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

test('[FR-4] default render of a 4-level object: rows at depths 1..3 only; depth-3 containers collapsed, no .jv-children', () => {
  load('{"a":{"b":{"c":{"d":"x"}}}}', (w) => {
    const nodes = w.document.querySelectorAll('.jv-node');
    for (const d of [1, 2, 3]) {
      assert.ok(nodes.some((n) => depth(n) === d), `rows must be rendered through depth ${d}`);
    }
    for (const n of nodes) {
      assert.ok(depth(n) <= 3, `no .jv-node may exist at depth ${depth(n)} (default render stops at depth 3)`);
    }
    for (const n of nodes.filter((x) => depth(x) === 3)) {
      assert.equal(n.getAttribute('data-collapsed'), 'true', 'depth-3 containers are present but collapsed');
      assert.equal(n.querySelector('.jv-children'), null, 'collapsed node: .jv-children absent from the DOM');
    }
  });
});

test('[FR-4] expand/collapse: toggle click renders .jv-children; second click removes them', () => {
  load('{"a":{"b":{"c":{"d":"x"}}}}', (w) => {
    const deep = w.document.querySelectorAll('.jv-node').find((n) => depth(n) === 3);
    assert.ok(deep, 'the depth-3 container row must be present by default');
    const toggle = deep.querySelector('.jv-toggle');
    assert.ok(toggle, 'container row must have a .jv-toggle');
    toggle.click(); // expand
    assert.equal(deep.getAttribute('data-collapsed'), 'false');
    const children = deep.querySelector('.jv-children');
    assert.ok(children, '.jv-children present after expand');
    assert.ok(children.querySelectorAll('.jv-node').length >= 1, 'child rows rendered inside .jv-children');
    toggle.click(); // collapse
    assert.equal(deep.getAttribute('data-collapsed'), 'true');
    assert.equal(deep.querySelector('.jv-children'), null, '.jv-children removed from the DOM on collapse');
  });
});

test('[FR-4] root object row: key absent or hidden, has .jv-toggle and .jv-summary "{…} 2"', () => {
  load('{"a":1,"b":2}', (w) => {
    const root = rootNode(w);
    assert.ok(root, 'the root .jv-node must exist');
    const row = root.querySelector('.jv-row');
    assert.ok(row, 'the root .jv-row must exist');
    const key = row.querySelector('.jv-key');
    if (key) assert.equal(key.style.display, 'none', 'the root .jv-key must be hidden if present');
    assert.ok(row.querySelector('.jv-toggle'), 'the root object row must have a .jv-toggle');
    const summary = row.querySelector('.jv-summary');
    assert.ok(summary, 'the root object row must have a .jv-summary');
    assert.equal(summary.textContent, '{…} 2'); // … is U+2026
  });
});

test('[FR-4] scalar root: exactly one node; row without toggle/summary; .jv-value text "s"', () => {
  load('"s"', (w) => {
    const nodes = w.document.querySelectorAll('.jv-node');
    assert.equal(nodes.length, 1, 'a scalar root renders exactly one .jv-node');
    const row = nodes[0].querySelector('.jv-row');
    assert.ok(row, 'the scalar node must have a .jv-row');
    assert.equal(row.querySelector('.jv-toggle'), null, 'scalar row has no .jv-toggle');
    assert.equal(row.querySelector('.jv-summary'), null, 'scalar row has no .jv-summary');
    const value = row.querySelector('.jv-value');
    assert.ok(value, 'scalar row must have a .jv-value');
    assert.equal(value.textContent, '"s"');
  });
});

test('[FR-4] empty container: expanding {} renders an empty .jv-children with no show-more', () => {
  load('{"empty":{}}', (w) => {
    const node = w.document.querySelectorAll('.jv-node').find((n) => {
      const k = n.querySelector('.jv-key');
      return k && k.textContent === 'empty';
    });
    assert.ok(node, "the 'empty' node row must be present by default");
    const toggle = node.querySelector('.jv-toggle');
    assert.ok(toggle, 'the empty container row must have a .jv-toggle');
    toggle.click();
    assert.equal(node.getAttribute('data-collapsed'), 'false');
    const children = node.querySelector('.jv-children');
    assert.ok(children, 'empty containers render an (empty) .jv-children');
    assert.equal(children.querySelectorAll('.jv-node').length, 0, 'zero child rows');
    assert.equal(children.querySelector('.jv-show-more'), null, 'no show-more for a fully rendered empty container');
  });
});

test('[FR-4] child order: integer-like keys ascending first, then string keys in insertion order', () => {
  load('{"10":1,"2":1,"b":1,"a":1}', (w) => {
    const root = rootNode(w);
    const children = root.querySelector('.jv-children');
    assert.ok(children, 'the root object is expanded by default, so .jv-children is present');
    const keys = children.querySelectorAll('.jv-node').map((n) => n.querySelector('.jv-key').textContent);
    assert.deepEqual(keys, ['2', '10', 'b', 'a']);
  });
});

test('[FR-8] 100k-item array: 500 leaf rows + one "Show more (99500 more)"; click appends 500 and relabels', () => {
  // Built programmatically — no giant literal (PLANS §1.6).
  const body = JSON.stringify(Array.from({ length: 100000 }, (_, i) => i));
  load(body, (w) => {
    const nodes = w.document.querySelectorAll('.jv-node');
    assert.equal(nodes.length, 501, 'root + 500 leaf rows');
    assert.equal(nodes.filter((n) => n.querySelector('.jv-toggle')).length, 1, 'only the root array has a toggle; the 500 children are leaves');
    const more = w.document.querySelectorAll('button.jv-show-more');
    assert.equal(more.length, 1, 'exactly one show-more button');
    assert.equal(more[0].textContent, 'Show more (99500 more)');
    more[0].click();
    assert.equal(w.document.querySelectorAll('.jv-node').length, 1001, 'root + 1000 leaf rows');
    assert.equal(w.document.querySelector('button.jv-show-more').textContent, 'Show more (99000 more)');
  });
});

test('[FR-4] no DOM injection: HTML-looking key renders as text; no img element, no onerror attributes', () => {
  const key = '<img src=x onerror=alert(1)>';
  load(JSON.stringify({ [key]: 1 }), (w) => {
    const keys = w.document.querySelectorAll('.jv-key');
    assert.ok(keys.some((k) => k.textContent === key), 'the key must be rendered as text content');
    assert.equal(w.document.querySelectorAll('img').length, 0, 'no img element may exist in the tree');
    for (const el of everyElement(w.document.documentElement)) {
      assert.ok(!el.hasAttribute('onerror'), `no element may carry an onerror attribute (found on <${el.tagName.toLowerCase()}>)`);
    }
  });
});

test('[FR-8] nested containers keep their own show-more buttons; show-more click targets the right container', () => {
  // 3 nested containers x 1000 leaves: each renders 500 of 1000 (the FR-8
  // cap) and ends its .jv-children with its OWN show-more button; the root
  // (all 3 children rendered) has none.
  const wide = () => Object.fromEntries(Array.from({ length: 1000 }, (_, i) => ['k' + i, i]));
  const body = JSON.stringify({ a: wide(), b: wide(), c: wide() });
  load(body, (w) => {
    const root = rootNode(w);
    const rootChildren = root.querySelector('.jv-children');
    assert.ok(rootChildren, 'the root object is expanded by default, so .jv-children is present');
    // DIRECT children only — querySelectorAll would also match the 1500
    // nested leaf rows below the three containers.
    const nested = rootChildren.children.filter((c) => c.classList.contains('jv-node'));
    assert.equal(nested.length, 3, 'the root renders all 3 of its children');
    const directButtons = rootChildren.children.filter((c) => c.classList.contains('jv-show-more'));
    assert.equal(directButtons.length, 0, 'the root itself has no show-more button (all 3 children rendered)');
    const containers = nested.map((n) => n.querySelector('.jv-children'));
    containers.forEach((ch, i) => {
      assert.ok(ch, `nested container ${i} is expanded by default (depth < 3), so .jv-children is present`);
      const btns = ch.querySelectorAll('button.jv-show-more');
      assert.equal(btns.length, 1, `nested container ${i} keeps exactly one of its OWN show-more buttons`);
      assert.equal(btns[0].textContent, 'Show more (500 more)', `nested container ${i}: 500 of 1000 rendered per the FR-8 cap`);
    });
    // Click the FIRST container's button: only that container may change.
    containers[0].querySelector('button.jv-show-more').click();
    assert.equal(containers[0].querySelectorAll('.jv-node').length, 1000, 'clicked container now renders all 1000 rows');
    assert.equal(containers[0].querySelector('button.jv-show-more'), null, 'clicked container: no show-more once fully rendered');
    for (const i of [1, 2]) {
      const btn = containers[i].querySelector('button.jv-show-more');
      assert.ok(btn, `sibling container ${i} still has its own button`);
      assert.equal(btn.textContent, 'Show more (500 more)', `sibling container ${i} is untouched by the click`);
    }
  });
});

test('[FR-4] collapse resets the rendered batch: re-expanding re-renders the FIRST 500', () => {
  // Same 100k construction as the [FR-8] 100k test above.
  const body = JSON.stringify(Array.from({ length: 100000 }, (_, i) => i));
  load(body, (w) => {
    const root = rootNode(w);
    const children = root.querySelector('.jv-children');
    assert.equal(children.querySelectorAll('.jv-node').length, 500, 'initial render: the first 500 rows');
    let more = w.document.querySelector('button.jv-show-more');
    assert.equal(more.textContent, 'Show more (99500 more)');
    more.click();
    assert.equal(root.querySelector('.jv-children').querySelectorAll('.jv-node').length, 1000, 'show-more appends the next batch');
    const toggle = root.querySelector('.jv-toggle');
    toggle.click(); // collapse
    assert.equal(root.querySelector('.jv-children'), null, 'collapse removes .jv-children');
    toggle.click(); // expand
    const reExpanded = root.querySelector('.jv-children');
    assert.ok(reExpanded, 're-expand restores .jv-children');
    const nodes = reExpanded.querySelectorAll('.jv-node');
    assert.equal(nodes.length, 500, 're-expand re-renders batch one — 500 rows, not batch two');
    assert.equal(nodes[0].querySelector('.jv-value').textContent, '0', 'batch one starts at index 0 (batch two would start at 500)');
    more = w.document.querySelector('button.jv-show-more');
    assert.equal(more.textContent, 'Show more (99500 more)');
  });
});

test('[FR-7] string leaf over 200 chars renders .jv-value with the jv-truncated class', () => {
  load(JSON.stringify('x'.repeat(300)), (w) => {
    const root = rootNode(w);
    const value = root.querySelector('.jv-value');
    assert.ok(value, 'the scalar root row must have a .jv-value');
    assert.ok(value.classList.contains('jv-truncated'), 'over-200-char strings carry the jv-truncated class');
    // … is U+2026; the suffix format is the core's formatLeaf contract.
    assert.equal(value.textContent, '"' + 'x'.repeat(200) + ' … (300 chars)"');
  });
});

test('[FR-8] nested-wide 500x500 body: initial render stops at the 20,000-row budget', () => {
  // The 500 containers sit at depth 2: the default render (FR-4) expands
  // containers at depth < 3 only, so only depth-2 containers emit their
  // 500 leaves — 500 x 500 leaves is what actually drives the initial
  // render into the 20,000-row budget. (One level deeper and the
  // depth-3 containers render collapsed: 1001 rows, budget never reached.)
  const body = JSON.stringify(Object.fromEntries(Array.from({ length: 500 }, (_, i) => ['k' + i, Array.from({ length: 500 }, (_, j) => j)])));
  load(body, (w) => {
    const nodes = w.document.querySelectorAll('.jv-node');
    assert.ok(nodes.length <= 20001, `initial render must respect the 20,000-row budget (got ${nodes.length} nodes)`);
    assert.ok(w.document.querySelectorAll('button.jv-show-more').length >= 1, 'budget exhaustion leaves show-more affordances, not a silently truncated tree');
  });
});
