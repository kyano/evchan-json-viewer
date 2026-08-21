const { test } = require('node:test');
const assert = require('node:assert/strict');
const JSONView = require('../extension/json-view-core.js');

const ROOT_TYPES = [
  ['{}', {}],
  ['[]', []],
  ['"s"', 's'],
  ['42', 42],
  ['true', true],
  ['null', null],
];

test('[FR-3] parseSafe succeeds for all six root types', () => {
  for (const [text, expected] of ROOT_TYPES) {
    const result = JSONView.parseSafe(text);
    assert.equal(result.ok, true, `parseSafe(${JSON.stringify(text)}) should be ok`);
    assert.deepEqual(result.value, expected, `parseSafe(${JSON.stringify(text)}).value`);
  }
});

const INVALID_INPUTS = [
  ['{"a":', 'truncated'],
  ['{"a":1,}', 'trailing comma'],
  ['NaN', 'bare NaN'],
  ["'single'", 'single-quoted string'],
];

test('[FR-3] parseSafe reports ok:false with a non-empty message for invalid JSON', () => {
  for (const [text, label] of INVALID_INPUTS) {
    const result = JSONView.parseSafe(text);
    assert.equal(result.ok, false, `parseSafe(${JSON.stringify(text)}) (${label}) should fail`);
    assert.equal(typeof result.error.message, 'string', `${label}: message present`);
    assert.ok(result.error.message.length > 0, `${label}: message non-empty`);
  }
});

test('[FR-3] parseSafe position contract on ok:false: null or { line >= 1, column >= 1 }, never exact values', () => {
  for (const [text] of INVALID_INPUTS) {
    const result = JSONView.parseSafe(text);
    const { position } = result.error;
    if (position !== null) {
      assert.equal(typeof position, 'object', `${JSON.stringify(text)}: position is an object`);
      assert.ok(Number.isInteger(position.line) && position.line >= 1, `${JSON.stringify(text)}: line >= 1`);
      assert.ok(Number.isInteger(position.column) && position.column >= 1, `${JSON.stringify(text)}: column >= 1`);
    }
  }
});

test('[FR-3] parseSafe treats empty or whitespace-only text as "Empty response"', () => {
  for (const text of ['', '   \n\t ']) {
    const result = JSONView.parseSafe(text);
    assert.equal(result.ok, false, `parseSafe(${JSON.stringify(text)}) should fail`);
    assert.equal(result.error.message, 'Empty response');
    assert.equal(result.error.position, null);
  }
});

test('[FR-3] parseSafe: duplicate keys — last one wins', () => {
  const result = JSONView.parseSafe('{"a":1,"a":2}');
  assert.equal(result.ok, true);
  assert.equal(result.value.a, 2);
});

test('[FR-3] parseSafe strips an own __proto__ key at the top level without polluting globals', () => {
  const result = JSONView.parseSafe('{"__proto__":{"polluted":true}}');
  assert.equal(result.ok, true);
  assert.equal(Object.hasOwn(result.value, '__proto__'), false);
  assert.equal(Object.getOwnPropertyNames(result.value).length, 0);
  assert.equal({}.polluted, undefined);
});

test('[FR-3] parseSafe strips an own __proto__ key nested at depth 2', () => {
  const result = JSONView.parseSafe('{"a":{"__proto__":{"x":1},"b":2}}');
  assert.equal(result.ok, true);
  assert.equal(Object.hasOwn(result.value.a, '__proto__'), false);
  assert.equal(result.value.a.b, 2);
});

test('[FR-3] parseSafe strips an own __proto__ key inside an array', () => {
  const result = JSONView.parseSafe('[{"__proto__":{"x":1}}]');
  assert.equal(result.ok, true);
  assert.equal(Object.hasOwn(result.value[0], '__proto__'), false);
});

test('[FR-3] parseSafe: constructor.prototype payload cannot pollute the Object prototype', () => {
  const result = JSONView.parseSafe('{"constructor":{"prototype":{"p2":true}}}');
  assert.equal(result.ok, true);
  assert.equal({}.p2, undefined);
});

test('[FR-3] parseSafe: assigning a parsed value cannot substitute the target prototype', () => {
  const result = JSONView.parseSafe('{"__proto__":{"x":1}}');
  assert.equal(result.ok, true);
  assert.equal(Object.getPrototypeOf(Object.assign({}, result.value)), Object.prototype);
});

test('[FR-3] parseSafe handles arbitrarily deep input without overflowing the call stack', () => {
  let text = '1';
  for (let i = 0; i < 100000; i += 1) text = `[${text}]`;
  const result = JSONView.parseSafe(text);
  assert.equal(result.ok, true);
  let node = result.value;
  for (let i = 0; i < 100000; i += 1) {
    assert.ok(Array.isArray(node));
    node = node[0];
  }
  assert.equal(node, 1);
});
