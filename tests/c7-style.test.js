"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

/* Static source checks on the extension stylesheet (SPECS §5, v0.9 delta:
   transform-free two-state caret + dotted indent guides). */
const cssSource = fs.readFileSync(
  path.join(__dirname, "..", "extension", "content.css"),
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

test("[§5] collapsed caret: right polygon + muted fill (base .jv-toggle rule)", () => {
  const rule = ruleBlock("#jv-root .jv-toggle");
  assert.ok(rule.includes("polygon(35% 20%, 80% 50%, 35% 80%)"), "collapsed state must carry the right-pointing polygon");
  assert.ok(rule.includes("background: var(--jv-null)"), "collapsed state must carry the muted fill");
});

test("[§5] expanded caret: down polygon + full-ink fill ([data-collapsed=\"false\"] rule)", () => {
  const rule = ruleBlock('#jv-root .jv-node[data-collapsed="false"] .jv-toggle');
  assert.ok(rule.includes("polygon(20% 35%, 50% 80%, 80% 35%)"), "expanded state must carry the down-pointing polygon");
  assert.ok(rule.includes("background: var(--jv-fg)"), "expanded state must carry the full-ink fill");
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
