const { test } = require('node:test');
const assert = require('node:assert/strict');
const JSONView = require('../extension/json-view-core.js');

test('[FR-7] formatLeaf quotes the empty string', () => {
  assert.deepStrictEqual(JSONView.formatLeaf(''), { text: '""', truncated: false });
});

test('[FR-7] formatLeaf escapes a newline in a string leaf', () => {
  assert.deepStrictEqual(JSONView.formatLeaf('a\nb'), { text: '"a\\nb"', truncated: false });
});

test('[FR-7] formatLeaf escapes an embedded double quote', () => {
  // PLANS.md Task 2.1 prints '""q"' here, which contradicts convention 1.8(1)
  // (JSON-style \" escape) and the plan's own GREEN rule; the JSON-style
  // form is the contract (see session report on this spec/plan disagreement).
  assert.deepStrictEqual(JSONView.formatLeaf('"q'), { text: '"\\"q"', truncated: false });
});

test('[FR-7] formatLeaf escapes a backslash', () => {
  assert.deepStrictEqual(JSONView.formatLeaf('\\'), { text: '"\\\\"', truncated: false });
});

test('[FR-7] formatLeaf escapes other control chars as \\u00XX (lowercase, 4 digits)', () => {
  assert.deepStrictEqual(JSONView.formatLeaf('\u0001'), { text: '"\\u0001"', truncated: false });
});

test('[FR-7] formatLeaf: exactly 200 chars is not truncated', () => {
  const original = 'a'.repeat(200);
  const result = JSONView.formatLeaf(original);
  assert.deepStrictEqual(result, { text: `"${original}"`, truncated: false });
  assert.equal(result.text.length, 202);
});

test('[FR-7] formatLeaf: 201 chars truncates to first 200 escaped chars + " (N chars)" suffix, with full', () => {
  const original = 'a'.repeat(201);
  assert.deepStrictEqual(JSONView.formatLeaf(original), {
    text: `"${'a'.repeat(200)} … (201 chars)"`,
    truncated: true,
    full: original,
  });
});

test('[FR-7] formatLeaf: truncation counts the ORIGINAL length; the escaped slice may end mid-escape', () => {
  const original = 'x'.repeat(199) + '\n' + 'y'; // 201 chars; escapes to 202
  const escaped = 'x'.repeat(199) + '\\n' + 'y';
  assert.ok(escaped.slice(0, 200).endsWith('\\'), 'test data: slice ends mid-escape (backslash of \\n)');
  assert.deepStrictEqual(JSONView.formatLeaf(original), {
    text: `"${escaped.slice(0, 200)} … (201 chars)"`,
    truncated: true,
    full: original,
  });
});

test('[FR-7] formatLeaf renders number, boolean, and null leaves as String(value)', () => {
  const cases = [
    [42, '42'],
    [1.5, '1.5'],
    [-0, '0'],
    [true, 'true'],
    [false, 'false'],
    [null, 'null'],
  ];
  for (const [value, expected] of cases) {
    assert.deepStrictEqual(JSONView.formatLeaf(value), { text: expected, truncated: false });
  }
});

test('[FR-7] formatLeaf: non-truncated results carry no full property', () => {
  for (const value of ['', 'a\nb', '"q', 'a'.repeat(200), 42, true, null]) {
    const result = JSONView.formatLeaf(value);
    assert.ok(!('full' in result), `${JSON.stringify(value)}: no full property`);
  }
});

test('[FR-7] formatLeaf escapes tab, carriage return, backspace, and form feed by name', () => {
  assert.deepStrictEqual(JSONView.formatLeaf('a\tb'), { text: '"a\\tb"', truncated: false });
  assert.deepStrictEqual(JSONView.formatLeaf('a\rb'), { text: '"a\\rb"', truncated: false });
  assert.deepStrictEqual(JSONView.formatLeaf('a\bb\fc'), { text: '"a\\bb\\fc"', truncated: false });
});

test('[FR-7] formatLeaf: control-dense truncation pins the 200-escaped-char boundary (early exit)', () => {
  // Each \u0001 escapes to 6 chars: 33×6 = 198, so the 200-char slice ends
  // 2 chars into the 34th escape ('\\u'). Protects the early-exit fix.
  const original = '\u0001'.repeat(250);
  assert.deepStrictEqual(JSONView.formatLeaf(original), {
    text: '"' + ('\\u0001'.repeat(33) + '\\u') + ' … (250 chars)"',
    truncated: true,
    full: original,
  });
});
