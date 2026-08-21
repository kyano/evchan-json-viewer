const { test } = require('node:test');
const assert = require('node:assert/strict');
const JSONView = require('../extension/json-view-core.js');

const ACCEPTS = [
  ['application/json', true],
  ['APPLICATION/JSON; charset=utf-8', true],
  ['application/json;charset=UTF-8', true], // no space after ';'
  ['application/problem+json', true],
  ['application/hal+json', true],
  ['application/vnd.api+json', true], // subtype ends with '+json'
  ['text/html', false],
  ['text/plain', false],
  ['application/xml', false],
  ['', false],
];

test('[FR-1] isJsonContentType matches the full accepts table', () => {
  for (const [contentType, expected] of ACCEPTS) {
    assert.equal(
      JSONView.isJsonContentType(contentType),
      expected,
      `isJsonContentType(${JSON.stringify(contentType)})`,
    );
  }
});
