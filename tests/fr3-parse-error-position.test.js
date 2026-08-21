const { test } = require('node:test');
const assert = require('node:assert/strict');
const JSONView = require('../extension/json-view-core.js');

test('[FR-3] parseErrorPosition extracts "line N column M" form as-is', () => {
  assert.deepEqual(
    JSONView.parseErrorPosition('anything', '... at line 3 column 5 ...'),
    { line: 3, column: 5 },
  );
  assert.deepEqual(
    JSONView.parseErrorPosition('anything', 'JSON Parse error: at line 10 column 2'),
    { line: 10, column: 2 },
  );
});

test('[FR-3] parseErrorPosition converts "at position N" offset to 1-based line/column', () => {
  // newlines at indices 5 and 11; only index 5 precedes 10 → line 2;
  // column = 10 − 5 = 5
  assert.deepEqual(
    JSONView.parseErrorPosition('line1\nline2\nline3', 'Unexpected token } in JSON at position 10'),
    { line: 2, column: 5 },
  );
  // no newline → lastNewlineIndex = −1 → column = 2 − (−1) = 3
  assert.deepEqual(
    JSONView.parseErrorPosition('abc', 'Unexpected token } in JSON at position 2'),
    { line: 1, column: 3 },
  );
  // uppercase: the position regex is case-insensitive (/i);
  // offset 7, no newline → column 8
  assert.deepEqual(
    JSONView.parseErrorPosition('abcdefg', '... AT POSITION 7 ...'),
    { line: 1, column: 8 },
  );
});

test('[FR-3] parseErrorPosition: "line N column M" rule takes priority over "at position N"', () => {
  assert.deepEqual(
    JSONView.parseErrorPosition('anything', 'x at line 2 column 3 y at position 9 z'),
    { line: 2, column: 3 },
  );
});

test('[FR-3] parseErrorPosition returns null when no pattern matches', () => {
  assert.equal(
    JSONView.parseErrorPosition('anything', 'Unexpected token x in JSON'),
    null,
  );
});

test('[FR-3] parseErrorPosition returns null for implausible offsets (no unbounded loop)', () => {
  // '9'.repeat(25) → Infinity; 99999999999 → finite but far beyond text length
  assert.equal(JSONView.parseErrorPosition('abc', 'at position ' + '9'.repeat(25)), null);
  assert.equal(JSONView.parseErrorPosition('abc', 'at position 99999999999'), null);
});
