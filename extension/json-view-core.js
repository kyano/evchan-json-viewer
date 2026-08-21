(function (root, factory) {
  if (typeof module === 'object' && typeof module.exports === 'object') {
    module.exports = factory();
  } else {
    root.JSONView = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  // --- pure functions: no DOM, no I/O, no globals, no module state ---

  // FR-1 — case-insensitive; parameters after ';' ignored.
  // true iff the media type is "application/json" or the subtype (the part
  // after the last "/") ends with "+json".
  function isJsonContentType(contentType) {
    const mediaType = String(contentType).trim().split(';', 1)[0].trim().toLowerCase();
    const subtype = mediaType.slice(mediaType.lastIndexOf('/') + 1);
    return mediaType === 'application/json' || subtype.endsWith('+json');
  }

  // FR-3 — best-effort 1-based { line, column } from an engine error string.
  // Rule 1 wins: /line (\d+) column (\d+)/ used as-is.
  // Rule 2: /at position (\d+)/i → char offset into text; line = 1 + number
  // of newlines before the offset; column = offset − lastNewlineIndex, where
  // lastNewlineIndex is −1 when no newline precedes the offset.
  // Otherwise null.
  function offsetToPosition(text, offset) {
    let line = 1;
    let lastNewlineIndex = -1;
    for (let i = 0; i < offset; i += 1) {
      if (text.charCodeAt(i) === 10 /* '\n' */) {
        line += 1;
        lastNewlineIndex = i;
      }
    }
    return { line, column: offset - lastNewlineIndex };
  }

  function parseErrorPosition(text, message) {
    const lineColumn = /line (\d+) column (\d+)/.exec(message);
    if (lineColumn) {
      return { line: Number(lineColumn[1]), column: Number(lineColumn[2]) };
    }
    const position = /at position (\d+)/i.exec(message);
    if (position) {
      const offset = Number(position[1]);
      // Real engine offsets are always ≤ text.length; anything else (huge or
      // non-integer) is not credibly available → null, per spec.
      if (!Number.isInteger(offset) || offset > text.length) return null;
      return offsetToPosition(text, offset);
    }
    return null;
  }

  // Iterative depth-first pass (explicit stack — untrusted depth must never
  // overflow the call stack) that deletes any OWN "__proto__" key from
  // parsed objects/arrays. The only mutation the core ever performs.
  function stripOwnProtoKeys(value) {
    const stack = [value];
    while (stack.length > 0) {
      const node = stack.pop();
      if (Array.isArray(node)) {
        for (const item of node) stack.push(item);
      } else if (node !== null && typeof node === 'object') {
        if (Object.hasOwn(node, '__proto__')) delete node.__proto__;
        for (const key of Object.keys(node)) stack.push(node[key]);
      }
    }
  }

  // FR-3 — single defensive-parse entry point with a strict result contract.
  // ""/whitespace-only → "Empty response" error (position null); otherwise
  // JSON.parse, strip own __proto__ keys on success, and on failure report
  // the engine message plus a best-effort position.
  function parseSafe(text) {
    if (String(text).trim() === '') {
      return { ok: false, error: { message: 'Empty response', position: null } };
    }
    try {
      const value = JSON.parse(text);
      stripOwnProtoKeys(value);
      return { ok: true, value };
    } catch (err) {
      return {
        ok: false,
        error: { message: err.message, position: parseErrorPosition(text, err.message) },
      };
    }
  }

  return {
    isJsonContentType,
    parseErrorPosition,
    parseSafe,
  };
}));
