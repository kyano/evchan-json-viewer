"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const JSONView = require("../extension/json-view-core.js");
const { createWindow, createConsole } = require("./helpers/dom-stub.js");

/* Checks on the extension stylesheet (SPECS §5, v0.9 delta: transform-free
   two-state caret + dotted indent guides): static source checks, plus one
   live-DOM check that the expanded caret rule is scoped to the toggle's
   own node (the v0.9 caret rule regressed to descendant matching, which
   wrongly styled collapsed nodes that sit under an expanded ancestor). */
const cssSource = fs.readFileSync(
  path.join(__dirname, "..", "extension", "content.css"),
  "utf8"
);
const contentSrc = fs.readFileSync(
  path.join(__dirname, "..", "extension", "content.js"),
  "utf8"
);

test("[§5] no transform declarations (transform-free caret, v0.9)", () => {
  assert.doesNotMatch(cssSource, /transform\s*:/);
});

test("[§5] no rotation on the caret", () => {
  assert.ok(!cssSource.includes("rotate("));
});

// Rule-scoped block extraction — the selectors are unique in the sheet, so
// a literal slice from "selector {" to the first "}" is the rule.
function ruleBlock(selector) {
  const start = cssSource.indexOf(selector + " {");
  assert.ok(start !== -1, `rule not found: ${selector}`);
  return cssSource.slice(start, cssSource.indexOf("}", start) + 1);
}

// The EXPANDED caret rule identified by CONTENT, not by its selector: the
// down polygon is unique to that rule, so this stays valid across selector
// rewrites (as long as the polygon stays unique to it). Selector = the
// trimmed text between the previous rule's "}" and this rule's "{".
function expandedCaretSelector() {
  const noComments = cssSource.replace(/\/\*[\s\S]*?\*\//g, "");
  const poly = noComments.indexOf("polygon(20% 35%, 50% 80%, 80% 35%)");
  assert.ok(poly !== -1, "the down-pointing (expanded) polygon must exist in the sheet");
  const open = noComments.lastIndexOf("{", poly);
  assert.ok(open !== -1, "the down polygon must sit inside a rule block");
  const prevClose = noComments.lastIndexOf("}", open);
  assert.ok(prevClose !== -1, "a rule must close before the expanded caret rule");
  return noComments.slice(prevClose + 1, open).trim();
}

test("[§5] collapsed caret: right polygon + muted fill (base .jv-toggle rule)", () => {
  const rule = ruleBlock("#jv-root .jv-toggle");
  assert.ok(rule.includes("polygon(35% 20%, 80% 50%, 35% 80%)"), "collapsed state must carry the right-pointing polygon");
  assert.ok(rule.includes("background: var(--jv-null)"), "collapsed state must carry the muted fill");
});

test("[§5] expanded caret: down polygon + full-ink fill ([data-collapsed=\"false\"] > .jv-row > .jv-toggle rule)", () => {
  const rule = ruleBlock('#jv-root .jv-node[data-collapsed="false"] > .jv-row > .jv-toggle');
  assert.ok(rule.includes("polygon(20% 35%, 50% 80%, 80% 35%)"), "expanded state must carry the down-pointing polygon");
  assert.ok(rule.includes("background: var(--jv-fg)"), "expanded state must carry the full-ink fill");
});

// --- Mini CSS-subset evaluator (test-only) ---------------------------------
// The dom-stub's querySelector(All) does not support attribute or child
// selectors, so the semantic caret test evaluates the extracted rule
// itself. Supported: compound atoms (#id, .class, tag, [attr="value"],
// combinable within one atom) joined by descendant (whitespace) or child
// (">") combinators, matched right-to-left over the stub's .parent links.
// Out-of-subset shapes (pseudo-classes, groups, ...) throw — or come back
// as a non-match when the element fails an earlier supported part, which the
// test's set-equality assertion then fails; either way a selector rewrite
// forces a deliberate update here.
const COMPOUND_PART =
  /^(?:(#([\w-]+))|(\.([\w-]+))|([a-zA-Z][a-zA-Z0-9]*)|(\[([\w-]+)="([^"]*)"\]))/;

// True iff el matches every simple selector of the compound atom.
function matchCompound(el, atom) {
  let i = 0;
  while (i < atom.length) {
    const m = COMPOUND_PART.exec(atom.slice(i));
    if (!m) throw new Error("mini-selector: unsupported atom syntax: " + atom);
    const id = m[2], cls = m[4], tag = m[5], attrName = m[7], attrValue = m[8];
    if (id !== undefined && el.getAttribute("id") !== id) return false;
    if (cls !== undefined && !el.classList.contains(cls)) return false;
    if (tag !== undefined && el.tagName !== tag.toUpperCase()) return false;
    if (attrName !== undefined && el.getAttribute(attrName) !== attrValue) return false;
    i += m[0].length;
  }
  return true;
}

// LTR tokens [atom, comb, atom, ...] (comb = "child" | "desc"); throws on
// any shape outside the subset (bad combinator placement, empty selector).
function parseSelector(selector) {
  const raw = [];
  const re = /([^\s>]+)|>/g;
  let m;
  while ((m = re.exec(selector)) !== null) raw.push(m[1] !== undefined ? m[1] : "child");
  if (raw.length === 0 || raw[0] === "child")
    throw new Error("mini-selector: must start with an atom: " + selector);
  const norm = [raw[0]];
  for (let i = 1; i < raw.length; ) {
    if (raw[i] === "child") {
      const next = raw[i + 1];
      if (next === undefined || next === "child")
        throw new Error('mini-selector: misplaced ">": ' + selector);
      norm.push("child", next);
      i += 2;
    } else {
      norm.push("desc", raw[i]);
      i += 1;
    }
  }
  return norm;
}

// Pure right-to-left match over the .parent chain; no shared state.
function match(el, selector) {
  const seq = parseSelector(selector);
  if (!matchCompound(el, seq[seq.length - 1])) return false;
  let cur = el;
  for (let i = seq.length - 3; i >= 0; i -= 2) {
    if (seq[i + 1] === "child") {
      cur = cur.parent;
      if (!cur || !matchCompound(cur, seq[i])) return false;
    } else {
      let p = cur.parent;
      while (p && !matchCompound(p, seq[i])) p = p.parent;
      if (!p) return false;
      cur = p;
    }
  }
  return true;
}

// Load the REAL content script against a fresh dom-stub window (the
// c5-toolbar harness pattern) — the caret test needs the live DOM the
// script renders, not just the sheet text.
function loadTree(bodyText, fn) {
  const w = createWindow();
  w.document.contentType = "application/json";
  w.document.body.textContent = bodyText;
  w.JSONView = JSONView;
  const fake = createConsole();
  const prev = globalThis.console;
  globalThis.console = fake;
  try {
    new Function("window", "document", "navigator", contentSrc)(w, w.document, w.navigator);
    fn(w);
  } finally {
    globalThis.console = prev;
  }
}

test("[§5] expanded caret rule matches exactly the toggles of nodes whose own state is expanded (scoped to the owning node)", () => {
  const selector = expandedCaretSelector();
  // Default render (SPECS FR-4: rows through depth 3) of the fixture yields
  // toggles for: root (expanded), a (depth 2, expanded), a.b (depth 3,
  // COLLAPSED), d (depth 2, expanded). c (the "leaf" string) sits at depth
  // 4 — below the render window, absent from the DOM; e (1) is a rendered
  // leaf (no toggle).
  loadTree('{"a":{"b":{"c":"leaf"}},"d":{"e":1}}', (w) => {
    const toggles = w.document.querySelectorAll("button.jv-toggle");
    assert.equal(toggles.length, 4, "the fixture must render exactly four toggles (root, a, a.b, d)");
    const matched = [];
    const ownExpanded = [];
    for (const toggle of toggles) {
      // The test reads state from the OWNING node — §5 DOM contract:
      // .jv-node > .jv-row > button.jv-toggle (row and toggle are direct
      // children). Fail loudly if that contract ever drifts.
      assert.ok(toggle.classList.contains("jv-toggle"), "the element must carry .jv-toggle");
      assert.ok(toggle.parent && toggle.parent.classList.contains("jv-row"), "the toggle's parent must be its .jv-row");
      const owner = toggle.parent.parent;
      assert.ok(owner && owner.classList.contains("jv-node"), "the row's parent must be the owning .jv-node");
      if (match(toggle, selector)) matched.push(toggle);
      if (owner.getAttribute("data-collapsed") === "false") ownExpanded.push(toggle);
    }
    // Anti-vacuity (PR review minor #1): without at least one collapsed
    // container, ANY selector shape — buggy descendant scoping included —
    // would match exactly the expanded set and the check would pass hollow.
    assert.ok(
      ownExpanded.length < toggles.length,
      "the fixture must include at least one COLLAPSED container with a toggle, or the scoping check is vacuous"
    );
    // data-path is unique per node (root = ""), so sorted paths = sets.
    const pathOf = (t) => {
      const p = t.parent.parent.getAttribute("data-path");
      return p === "" ? "(root)" : p;
    };
    const wrong = matched.filter((t) => !ownExpanded.includes(t)).map(pathOf);
    const missed = ownExpanded.filter((t) => !matched.includes(t)).map(pathOf);
    assert.deepEqual(
      matched.map(pathOf).sort(),
      ownExpanded.map(pathOf).sort(),
      `selector ${JSON.stringify(selector)} must match exactly the toggles whose OWN node is expanded ` +
        `(matched but should not: ${wrong.join(", ") || "none"}; missed: ${missed.join(", ") || "none"})`
    );
  });
});

test("[§5] guide geometry: 1px line at caret center, 10px row-center anchors, 8px tick, 2/4 dot stops", () => {
  const segment = ruleBlock("#jv-root .jv-children > .jv-node::before");
  assert.ok(segment.includes("left: -8px"), "the line sits at x = 8px (the parent caret center)");
  assert.ok(segment.includes("width: 1px"), "1px line");
  assert.ok(segment.includes("0 2px, transparent 2px 6px"), "2px dash / 4px gap");
  assert.ok(ruleBlock("#jv-root .jv-children > .jv-node:first-of-type::before").includes("top: 10px"), "the line starts at the first child's row center");
  assert.ok(ruleBlock("#jv-root .jv-children > .jv-node:last-of-type::before").includes("height: 10px"), "the line ends at the last child's row center");
  const tick = ruleBlock("#jv-root .jv-children > .jv-node > .jv-row::before");
  assert.ok(tick.includes("left: -8px"), "the tick starts at the line");
  assert.ok(tick.includes("top: 10px"), "the tick sits at the row center");
  assert.ok(tick.includes("width: 8px"), "the tick spans line to row start");
  assert.ok(tick.includes("0 2px, transparent 2px 6px"), "2px dash / 4px gap");
});

test("[§5] --jv-guide declared exactly twice (light + dark themes)", () => {
  const noComments = cssSource.replace(/\/\*[\s\S]*?\*\//g, "");
  const declarations = noComments.split("--jv-guide:").length - 1;
  assert.equal(declarations, 2);
});

test("[§5] guide colors present in both themes (#d0d7de light, #30363d dark)", () => {
  assert.ok(cssSource.includes("#d0d7de"));
  assert.ok(cssSource.includes("#30363d"));
});

test("[§5] children indent is padding-based (.jv-children rule: padding-left: 16px, no margin)", () => {
  const rule = cssSource.match(/#jv-root \.jv-children \{[^}]*\}/);
  assert.ok(rule, "the #jv-root .jv-children base rule must exist");
  assert.ok(rule[0].includes("padding-left: 16px"), "the indent must be padding-left: 16px");
  assert.ok(!/margin/.test(rule[0]), "the .jv-children base rule must not use margin");
});

test("[§5] rows vertically center-aligned (align-items: center, not baseline)", () => {
  assert.ok(!cssSource.includes("align-items: baseline"));
  assert.ok(cssSource.includes("align-items: center"));
});

test("[§5] guide selectors present (node segment, row tick, of-type pseudo-classes)", () => {
  for (const selector of [
    ".jv-children > .jv-node::before",
    ".jv-children > .jv-node > .jv-row::before",
    ":first-of-type",
    ":last-of-type",
    ":only-of-type",
  ]) {
    assert.ok(cssSource.includes(selector), `missing selector: ${selector}`);
  }
});

test("[§5] no bare root-row tick rule (tick selector is child-scoped)", () => {
  assert.doesNotMatch(cssSource, /#jv-root \.jv-row::before/);
});

test("[§5] key separator: .jv-key::after rule — static content \":\" + muted fill (v0.10)", () => {
  const rule = ruleBlock("#jv-root .jv-key::after");
  assert.ok(rule.includes("content: \":\""), "the separator must be a static colon");
  assert.ok(rule.includes("color: var(--jv-null)"), "the separator must carry the muted fill");
});

test("[§5] key separator content is static (no attr()) (v0.10)", () => {
  const rule = ruleBlock("#jv-root .jv-key::after");
  assert.ok(!rule.includes("attr("), "JSON-derived values may never reach CSS content (§5)");
});

// The declarations of a rule block, as trimmed `prop: value` strings —
// exact-declaration asserts (R4 review of v0.10): a substring check would
// also pass `min-height: 1.5em` or `border: 0.5px`, re-allowing exactly
// the hover growth the pins exist to forbid.
function declarationsOf(rule) {
  return rule
    .slice(rule.indexOf("{") + 1, rule.lastIndexOf("}"))
    .split(";")
    .map((d) => d.trim())
    .filter((d) => d !== "");
}

test("[§5] fixed row height: .jv-row rule sets height: 1.5em (v0.10)", () => {
  const declarations = declarationsOf(ruleBlock("#jv-root .jv-row"));
  assert.ok(
    declarations.includes("height: 1.5em"),
    "the row must be pinned with an exact `height: 1.5em` declaration (min-height would re-allow hover growth)"
  );
});

test("[§5] hover action buttons fit the row: .jv-actions button rule sets border: 0 (v0.10)", () => {
  const declarations = declarationsOf(ruleBlock("#jv-root .jv-actions button"));
  assert.ok(
    declarations.includes("border: 0"),
    "the action buttons must be exactly `border: 0` (a fractional border would overflow the pinned row)"
  );
});

test("[§5] row-click affordance: the cursor rule matches every container row and no leaf row (FR-12)", () => {
  // The cursor rule's selector, extracted by ANCHOR: `.jv-node[data-type=
  // "object"] > .jv-row` is unique to that rule in the sheet. Unlike
  // expandedCaretSelector (whose anchor sits INSIDE the rule block), this
  // anchor sits in the SELECTOR — before the rule's "{" — so the opening
  // brace is found FORWARD (indexOf), and the selector is the trimmed text
  // between the previous rule's "}" and that "{".
  const noComments = cssSource.replace(/\/\*[\s\S]*?\*\//g, "");
  const idx = noComments.indexOf('.jv-node[data-type="object"] > .jv-row');
  assert.ok(idx !== -1, "the container-row cursor rule must exist (FR-12)");
  const open = noComments.indexOf("{", idx);
  assert.ok(open !== -1, "the anchor must sit before its rule's opening brace");
  const prevClose = noComments.lastIndexOf("}", open);
  assert.ok(prevClose !== -1, "a rule must close before the cursor rule");
  const parts = noComments
    .slice(prevClose + 1, open)
    .trim()
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p !== "");
  assert.ok(parts.length >= 1, "the cursor rule must carry at least one selector part");
  // Default render (SPECS FR-4: rows through depth 3) of the fixture:
  // root (object), a (object) and arr (array) are the container rows;
  // b (number), leaf (string) and arr[0] (number) are the leaf rows.
  loadTree(JSON.stringify({ a: { b: 1 }, leaf: "x", arr: [1] }), (w) => {
    const rows = w.document.querySelectorAll(".jv-row");
    let containerRows = 0;
    let leafRows = 0;
    for (const row of rows) {
      const node = row.parent;
      assert.ok(node && node.classList.contains("jv-node"), "every .jv-row must sit inside its owning .jv-node");
      const isContainer = node.getAttribute("data-type") === "object" || node.getAttribute("data-type") === "array";
      if (isContainer) containerRows += 1;
      else leafRows += 1;
      const matched = parts.some((p) => match(row, p));
      assert.equal(
        matched,
        isContainer,
        `row ${JSON.stringify(node.getAttribute("data-path"))} (data-type ${node.getAttribute("data-type")}): ` +
          `cursor-rule match ${matched} must equal container-ness ${isContainer}`
      );
    }
    // Anti-vacuity: with only container rows (or only leaf rows) ANY
    // selector shape could pass; the fixture must exercise both sides.
    assert.ok(containerRows >= 1, "at least one container row must be examined");
    assert.ok(leafRows >= 1, "at least one leaf row must be examined");
  });
});
