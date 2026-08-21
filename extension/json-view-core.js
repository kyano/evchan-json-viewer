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

  // FR-7 — JSON-style escape for a leaf string (convention 1.8(1)):
  // " → \", \ → \\, \n \t \r \b \f by name, and any other control char
  // U+0000–U+001F as \u00XX (lowercase hex, 4 digits). Explicit loop (not
  // JSON.stringify) so the escape mapping is exactly the convention.
  // Optional stopAfter bounds the ESCAPED output length (early exit — the
  // original is never escaped past what the caller displays).
  function escapeLeafString(value, stopAfter) {
    let escaped = '';
    const stop = stopAfter === undefined ? Infinity : stopAfter;
    for (let i = 0; i < value.length && escaped.length < stop; i += 1) {
      const code = value.charCodeAt(i);
      let out;
      switch (code) {
        case 34: /* '"'  */ out = '\\"'; break;
        case 92: /* '\\' */ out = '\\\\'; break;
        case 8:  /* '\b' */ out = '\\b'; break;
        case 9:  /* '\t' */ out = '\\t'; break;
        case 10: /* '\n' */ out = '\\n'; break;
        case 12: /* '\f' */ out = '\\f'; break;
        case 13: /* '\r' */ out = '\\r'; break;
        default:
          out = code < 32 ? '\\u' + code.toString(16).padStart(4, '0') : value[i];
      }
      if (escaped.length + out.length > stop) out = out.slice(0, stop - escaped.length);
      escaped += out;
    }
    return escaped;
  }

  // FR-7 — display form of a leaf value. Strings are quoted and
  // JSON-style escaped; a string whose ORIGINAL length exceeds 200 chars
  // truncates to '"' + first 200 escaped chars + ' … (N chars)"' (N =
  // original length) and carries full = the original string. The truncated
  // branch escapes lazily up to 200 escaped chars (O(200), not O(original
  // length)). `full` is present iff truncated === true.
  // number/boolean/null → String(value), never truncated. Pure and strictly
  // read-only over its input.
  function formatLeaf(value) {
    if (typeof value === 'string') {
      if (value.length > 200) {
        const escaped = escapeLeafString(value, 200);
        return {
          text: `"${escaped} … (${value.length} chars)"`,
          truncated: true,
          full: value,
        };
      }
      return { text: `"${escapeLeafString(value)}"`, truncated: false };
    }
    return { text: String(value), truncated: false };
  }

  // FR-4 — one-line summary of a node (SPECS.md §3): object → "{…} N"
  // (N = own key count) · array → "[…] N" (N = item count) · leaf →
  // formatLeaf(value).text. The ellipsis is U+2026 (a single character, not
  // three ASCII dots). Pure and strictly read-only over its input.
  function nodeSummary(value) {
    if (Array.isArray(value)) {
      return `[…] ${value.length}`;
    }
    if (value !== null && typeof value === 'object') {
      return `{…} ${Object.keys(value).length}`;
    }
    return formatLeaf(value).text;
  }

  // FR-11 — display/copy form of a typed segment path (SPECS.md §3): '' for
  // the root · a string key is bare iff /^[A-Za-z_$][A-Za-z0-9_$]*$/,
  // otherwise it is JSON-quoted inside [brackets] (first segment included,
  // e.g. ['0'] → '["0"]') · a numeric segment is [i] · bare keys join with
  // "." except the first. Example: ['a','b',3,'x y','c'] → 'a.b[3]["x y"].c'.
  // Pure and strictly read-only over its input.
  function pathToString(segments) {
    let out = '';
    for (let i = 0; i < segments.length; i += 1) {
      const segment = segments[i];
      if (typeof segment === 'number') {
        out += `[${segment}]`;
      } else if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(segment)) {
        out += i === 0 ? segment : `.${segment}`;
      } else {
        out += `[${JSON.stringify(segment)}]`;
      }
    }
    return out;
  }

  // FR-11 — resolve a typed segment path to the value it addresses
  // (SPECS.md §3): valueAt(root, segments) → { found: true, value } |
  // { found: false } (no value key when not found; an empty path is the
  // root itself). Iterative walk — one explicit loop over the segments, no
  // recursion, so untrusted depth can never overflow the call stack.
  // Array: the segment must be an integer index with 0 ≤ index < length
  // (-0 reads as 0). Plain object: the segment must be a STRING own key
  // (a numeric segment is never a valid object key). A leaf with remaining
  // segments → not found. Strictly read-only over root: only index/property
  // reads — never a property copy by bracket assignment.
  function valueAt(root, segments) {
    let current = root;
    for (let i = 0; i < segments.length; i += 1) {
      const segment = segments[i];
      if (Array.isArray(current)) {
        if (!Number.isInteger(segment) || segment < 0 || segment >= current.length) {
          return { found: false };
        }
      } else if (current !== null && typeof current === 'object') {
        if (typeof segment !== 'string' || !Object.hasOwn(current, segment)) {
          return { found: false };
        }
      } else {
        return { found: false };
      }
      current = current[segment];
    }
    return { found: true, value: current };
  }

  // FR-9 — case-insensitive substring search over keys and leaf values
  // (SPECS.md §3): findMatches(value, query) → Array<Array<string | number>>.
  // Depth-first, pre-order; objects enumerate in JS own-property order
  // (integer-like keys ascending first, then string keys in insertion order),
  // arrays in index order. A node's path is pushed AT MOST ONCE even when
  // both its key and a leaf value match; containers never match on "value"
  // (string leaves match their raw text, other leaves String(value)); the
  // root matches only as a scalar leaf, with path [].
  // Depth convention: root = depth 1. The traversal is iterative (explicit
  // stack — untrusted depth must never overflow the call stack) and never
  // descends past depth 200: nodes at depths 1..200 are examined, children
  // of a depth-200 container are never visited.
  // Result contract (convention 1.8(2)): the returned array always carries a
  // NON-ENUMERABLE own property `capped` — true iff the cap truncated the
  // search, i.e. a visited depth-200 node was a container with at least one
  // child. Non-enumerable so plain-array deepStrictEqual comparisons still
  // pass; the UI (C4+) reads result.capped for the one-time notice.
  // Empty query → [] without any traversal. Strictly read-only over value
  // (path arrays hold keys/indexes, never value copies); never throws on
  // contract inputs.
  function findMatches(value, query) {
    const needle = String(query).toLowerCase();
    const matches = [];
    let capped = false;
    if (needle !== '') {
      const maxDepth = 200; // root = depth 1
      const stack = [{ node: value, key: null, path: [], depth: 1 }];
      while (stack.length > 0) {
        const { node, key, path, depth } = stack.pop();
        // "Keys" are OBJECT keys (string); array frames carry a numeric
        // index, which is a path segment, not searchable key text.
        let matched = typeof key === 'string' && key.toLowerCase().includes(needle);
        if (!matched) {
          // Leaves: string / number / boolean / null. String(node) is the
          // raw text for string leaves and String(value) for the rest.
          const isLeaf = node === null
            || typeof node === 'string'
            || typeof node === 'number'
            || typeof node === 'boolean';
          if (isLeaf) matched = String(node).toLowerCase().includes(needle);
        }
        if (matched) matches.push(path);
        if (depth === maxDepth) {
          // Nothing deeper is examined; report the truncation only when a
          // depth-200 container had children that could not be visited.
          const hasChild = Array.isArray(node)
            ? node.length > 0
            : node !== null && typeof node === 'object' && Object.keys(node).length > 0;
          if (hasChild) capped = true;
          continue;
        }
        // Push children in REVERSE enumeration order so the first child is
        // popped (and visited) first — pre-order is preserved.
        if (Array.isArray(node)) {
          for (let i = node.length - 1; i >= 0; i -= 1) {
            stack.push({ node: node[i], key: i, path: path.concat(i), depth: depth + 1 });
          }
        } else if (node !== null && typeof node === 'object') {
          const keys = Object.keys(node);
          for (let i = keys.length - 1; i >= 0; i -= 1) {
            stack.push({ node: node[keys[i]], key: keys[i], path: path.concat(keys[i]), depth: depth + 1 });
          }
        }
      }
    }
    Object.defineProperty(matches, 'capped', { value: capped, enumerable: false });
    return matches;
  }

  // FR-8 — the six DOM-layer type strings (SPECS.md §3), derived with
  // the same discriminators nodeSummary and formatLeaf use: arrays
  // first, then null, then plain objects, then the primitive's own
  // typeof. Pure and strictly read-only over its input.
  function nodeType(value) {
    if (Array.isArray(value)) return 'array';
    if (value === null) return 'null';
    if (typeof value === 'object') return 'object';
    return typeof value; // 'string' | 'number' | 'boolean'
  }

  // FR-8 — one row of a planRender result (the Row contract in
  // SPECS.md §3), built field by field — parsed values are never
  // spread or copied into a row. `key` is the frame's typed segment
  // (array index, object key, null at the root); rows carry it as a
  // string per the contract. Containers carry summary/childCount;
  // leaves carry `leaf`. `collapsed`/`showMore` start false/null and
  // are finalized by the pass in planRender once this op's child rows
  // are accounted for. Pure and strictly read-only over its inputs.
  function rowFor(segments, key, node, isContainer, childCount) {
    return {
      path: pathToString(segments),
      segments,
      type: nodeType(node),
      key: key === null ? null : String(key),
      leaf: isContainer ? null : formatLeaf(node),
      summary: isContainer ? nodeSummary(node) : null,
      childCount,
      collapsed: false, // containers: finalized by the pass in planRender
      showMore: null,   // containers: finalized by the pass in planRender
    };
  }

  // FR-8 — planRender (SPECS.md §3, spec delta 3a): pure, iterative,
  // strictly read-only pre-order row plan for the FR-8 cap and the
  // 20,000-row budget. Every emitted row — root, container, leaf —
  // consumes one budget unit; an expanded container c emits the child
  // window [renderedCount(c), renderedCount(c) + cap) clipped by the
  // budget remaining after c's own row. A container's `collapsed` is
  // true iff zero of its child rows are emitted in this op; `showMore`
  // is totalChildren − renderedSoFar − emittedThisOp when that is > 0
  // AND (some child rows were emitted this op, OR the budget was
  // exhausted at or before the container's children), else null.
  // `exhausted` is true iff the budget reached 0 during the op — every
  // container whose turn arrives after that is still emitted (if its
  // row unit fits) but renders no children, stays collapsed, and
  // carries `showMore`, regardless of `expanded`.
  // Depth cap (spec v0.5): rows are emitted at depths 1..200 only
  // (root = depth 1); the children of a depth-200 container are never
  // emitted, regardless of `expanded` or budget. The result always
  // carries a NON-ENUMERABLE own boolean property `depthCapped` — true
  // iff a depth-200 container with at least one child was visited —
  // for the UI's one-time notice (same convention as findMatches'
  // `capped`: defineProperty, enumerable: false, so plain key lists
  // stay ['rows', 'exhausted']).
  // Iterative pre-order traversal via an explicit LIFO stack — untrusted
  // depth must never overflow the call stack; children are pushed in
  // reverse enumeration order so the first child is popped (and emitted)
  // first. A stack frame is O(1) in fresh allocations: it stores
  // { node, key, depth, parentFrame } (parentFrame = the parent
  // container's frame, null at the root) and rebuilds its path ONCE,
  // at pop, from the parent frame's cached segments — no per-push array
  // concatenation. Object children enumerate in plain Object.keys order
  // (integer-like keys ascending, then string keys in insertion order —
  // FR-4, never sorted), the key list computed ONCE per emitted object
  // container and reused for both `childCount` and the child-window
  // enumeration; arrays in index order.
  // state: expanded(path, depth) → boolean · renderedCount:
  // Map<path, n> rows already rendered per container (default 0) ·
  // budget (default 20000) · cap (default 500). Rows are built by
  // rowFor field by field — parsed values are never spread or copied
  // into them; `value` and module state are never mutated.
  function planRender(value, state) {
    const budgetTotal = state?.budget ?? 20000;
    const cap = state?.cap ?? 500;
    const expanded = state?.expanded;
    const renderedCount = state?.renderedCount;
    const maxDepth = 200; // root = depth 1
    const rows = [];
    // Emitted container frames, in emission order; `collapsed`/`showMore`
    // are finalized once their pushed child rows are accounted for.
    const containerFrames = [];
    // LIFO stack of frames { node, key, depth, parentFrame } — nodes
    // whose row is not yet emitted. A frame's `key` is its typed path
    // segment (array index, object key, null at the root); rows string
    // it per the Row contract.
    const stack = [{ node: value, key: null, depth: 1, parentFrame: null }];
    let budget = budgetTotal;
    let depthCapped = false;

    while (budget > 0 && stack.length > 0) {
      const frame = stack.pop();
      const { node, key, depth, parentFrame } = frame;
      // Path segments for this frame, cached on it: children pushed
      // from here reference the parent's cached path — never a fresh
      // concatenation per pushed frame.
      frame.segments = parentFrame ? parentFrame.segments.concat(key) : [];
      const segments = frame.segments;
      const isContainer = node !== null && typeof node === 'object';
      // Object keys ONCE per emitted object container: reused for
      // childCount and the child-window enumeration below.
      const objectKeys = isContainer && !Array.isArray(node) ? Object.keys(node) : null;
      const childCount = isContainer
        ? (objectKeys ? objectKeys.length : node.length)
        : null;
      const row = rowFor(segments, key, node, isContainer, childCount);
      rows.push(row);
      budget -= 1;
      if (parentFrame) parentFrame.childrenEmitted += 1;
      if (!isContainer) continue;

      // Depth cap (root = depth 1): a depth-200 container is emitted
      // but its children never; the truncation is reported only when
      // it actually had children to lose.
      const atCap = depth === maxDepth;
      if (atCap && childCount > 0) depthCapped = true;
      const renderedSoFar = renderedCount?.get(row.path) ?? 0;
      // Container bookkeeping lives on the frame itself: children
      // pushed from here carry `parentFrame: frame` and count into
      // it above.
      frame.row = row;
      frame.totalChildren = childCount;
      frame.renderedSoFar = renderedSoFar;
      frame.childrenEmitted = 0;
      // Budget AFTER this container's own row: 0 means the op is
      // exhausted at (or before) this container's children.
      frame.exhaustedAtChildren = budget === 0;
      containerFrames.push(frame);
      if (atCap || budget === 0 || !expanded || !expanded(row.path, depth)) continue;

      // Window [renderedSoFar, renderedSoFar + toRender), clipped by cap
      // and the budget left after this row.
      const toRender = Math.max(0, Math.min(cap, budget, childCount - renderedSoFar));
      const end = renderedSoFar + toRender;
      if (Array.isArray(node)) {
        for (let i = end - 1; i >= renderedSoFar; i -= 1) {
          stack.push({ node: node[i], key: i, depth: depth + 1, parentFrame: frame });
        }
      } else {
        for (let i = end - 1; i >= renderedSoFar; i -= 1) {
          const childKey = objectKeys[i];
          stack.push({ node: node[childKey], key: childKey, depth: depth + 1, parentFrame: frame });
        }
      }
    }

    for (const frame of containerFrames) {
      const remaining = frame.totalChildren - frame.renderedSoFar - frame.childrenEmitted;
      frame.row.collapsed = frame.childrenEmitted === 0;
      frame.row.showMore = remaining > 0
        && (frame.childrenEmitted > 0 || frame.exhaustedAtChildren)
        ? remaining
        : null;
    }

    const result = { rows, exhausted: budget === 0 };
    // Non-enumerable own property, same convention as findMatches'
    // `capped` — present on every result, invisible to plain key lists.
    Object.defineProperty(result, 'depthCapped', { value: depthCapped, enumerable: false });
    return result;
  }

  return {
    isJsonContentType,
    parseErrorPosition,
    parseSafe,
    nodeSummary,
    formatLeaf,
    pathToString,
    valueAt,
    findMatches,
    planRender,
  };
}));
