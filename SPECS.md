# SPECS.md

## 0. Status

| | |
|---|---|
| Version | 0.12 |
| Date | 2026-08-26 |
| State | Validated: v0.12 delta owner-validated 2026-08-26 (FR-12 review deltas — R4 dual review of v0.11: §6 item 10 reworded to the actual double-click behavior, FR-12 gains the search-interaction and text-drag bullets); prior state: Validated: v0.11 delta owner-validated 2026-08-26 (UX: FR-12 row-click toggle on container rows); prior state: Validated: v0.10 delta owner-validated 2026-08-26 (UX: key colon separator + fixed row height, both design sections); prior state: owner review + R4 dual review (general + security-reviewer); all 32 findings dispositioned (accepted, none rejected) |
| Changes | Per AGENTS.md R2: propose → owner validates → land here → implement. History lives in git. v0.3 (owner-directed, 2026-08-22): §6 runner documented as `node --test tests/*.test.js` — Node v26.7.0 rejects the bare-directory form; no behavior change. v0.4: `planRender` added to the §3 core API (FR-8 render model); FR-5 depth rule corrected (depth-N nodes present but collapsed); `.jv-error-title` added to the §5 error card. v0.5 (2026-08-22): `planRender` gains an effective depth 200 cap with a non-enumerable `depthCapped` truncation indicator (R4 security review of C3 — bounds worst-case work and memory of deeply nested untrusted input). v0.6 (2026-08-22, owner-validated after the first Safari manual test of C5): FR-6 raw view corrected — (a) the raw-state `.jv-body` hiding is CSS-only under `data-state="raw"` (the content script never writes `.jv-body`'s inline display — the JS-side write desynced from the CSS state and blanked the tree view on return to it); (b) the raw state offsets the original body below the toolbar via a captured/restored inline `padding-top` set to the toolbar's measured height (the `pointer-events` pass-through alone still left the fixed toolbar strip occluding the top of the restored document), and `#jv-root` is a top strip (toolbar height only) in `raw` state. v0.7 (2026-08-22, owner-validated — executes C6 follow-up C6-03, option (a)): depth-200 notice defined and spec'd — FR-8 gains the one-time `div.jv-notice` line (between toolbar and tree body, static text, driven by full-tree render plans' `depthCapped` only) and FR-9's count row reads `k of N · depth limited` while a capped search is active; FR-9's 'Navigation vs. budget' bullet reworded to the validated C6 behavior (navigation cycles only among rendered matches and never triggers extra rendering). v0.8 (owner-directed, 2026-08-25): extension icon — `icon.png` (128×128) declared in the §4 manifest (`icons["128"]`) and §4 file list; §8 icon open question updated. No behavior change. v0.9 (owner-directed, 2026-08-25): UX enhancement — §5 intent-level styling re-specified: transform-free two-state toggle caret (collapsed = static right-pointing polygon, fill `--jv-null`; expanded = static down-pointing polygon, fill `--jv-fg`; no `transform`), rows vertically center-aligned, `.jv-children` indent moved from margin to padding, dotted indent guides (1 px, 2 px/4 px dots; one vertical line per level at x = 8 px spanning first-to-last child row center, one 8 px horizontal tick per child row); new `--jv-guide` token (light/dark). §6 gains manual item 8. CSS-only — no DOM/JS/FR behavior change. v0.10 (owner-directed, 2026-08-26): UX — §5 intent-level styling: (a) static colon separator after every non-root key — `.jv-key::after` (`content: ":"`, fill `--jv-null`); CSS-only, the `.jv-key` text stays the raw key; (b) fixed row height at the line box — `height: 1.5em` on `.jv-row`, borderless hover action buttons (`#jv-root .jv-actions button { border: 0 }`) — so the FR-11 hover actions never change a row's height or shift the rows below. CSS-only — no DOM/JS/FR behavior change. §6 gains manual item 9. v0.11 (owner-validated, 2026-08-26): UX — FR-12 row click: a click anywhere on a container row (caret to count) toggles the node; clicks targeting a `<button>` (caret, copy actions) keep their own behavior; multi-clicks (`event.detail > 1`) are ignored (text selection, not toggle); leaf rows inert. §5 adds the pointer-cursor affordance on container rows; §6 gains manual item 10. v0.12 (owner-validated after the R4 dual review of v0.11, 2026-08-26): FR-12 review deltas — (a) §6 item 10 reworded to the actual double-click behavior (the first click of the pair still toggles; the multi-click guard suppresses only the second click — fixes a self-contradiction introduced in v0.11); (b) FR-12 gains two interaction bullets: search state survives a row-click collapse (count and input stay; detached match rows are inert until the next search or clear; no throw, no re-render), and a within-row text-selection drag ending in a detail-1 click toggles (v1 deliberately has no getSelection() suppression). FR-12's Accepts extended (object and array rows; a non-button child injected inside a button never double-toggles; the search-collapse pin). Spec-only — the guard implementation already matched (b); (a) corrects the manual item, not the behavior. |

## 1. Product

**EVChan JSON Viewer** is a Safari WebExtension. When a page's response is
JSON, it replaces Safari's flat colored text with an interactive tree:
collapsible nodes, syntax highlighting, search, and copy actions.

> As a developer, when I open an API URL in Safari, I want to collapse and
> search the response, so I can find the value I need without scrolling a
> wall of text.

Constraints: content-script only — no background script, no network access,
no permissions, no build step, no dependencies. Safari only.

## 2. Functional requirements

Each FR: behavior + edge cases + acceptance. Test titles reference the FR
number (1:1 traceability).

### FR-1 · Activation (content-type detection)

The content script runs on all `http/https` pages but activates **only** when
`document.contentType` is a JSON media type:

- Match, case-insensitive, parameters ignored: `application/json` **or** any
  `*+json` (e.g. `application/hal+json`, `application/problem+json`).
- Predicate is a pure core function: `isJsonContentType(contentType) → boolean`.
- Any other page: the script exits immediately — zero DOM, zero globals, zero
  console noise. `text/plain` or HTML pages containing JSON-looking text do
  **not** activate (heuristic detection is a non-goal, §7).

**Accepts:** `application/json` ✓ · `APPLICATION/JSON; charset=utf-8` ✓ ·
`application/problem+json` ✓ · `text/html` ✗ · `text/plain` ✗ ·
`application/xml` ✗ · empty string ✗

### FR-2 · Extraction

Source text = `document.body.textContent`. Safari renders JSON bodies as
(syntax-highlighted) text, so `textContent` yields the raw JSON.

- Empty/whitespace-only body → parse error with message `"Empty response"`.
- Extraction happens exactly once, at activation; this raw text is the single
  source for parse, render, copy, and search.
- Safari's span structure is an implementation detail; FR-2 depends only on
  `textContent`.

**Accepts:** a page served as `{"a":1}` (with Safari highlight spans)
extracts to text that parses to `{a:1}`.

### FR-3 · Defensive parsing (`parseSafe`)

All parsing goes through one core entry point with a strict result contract:

```
parseSafe(text) → { ok: true, value }
               | { ok: false, error: { message, position: { line, column } | null } }
```

- **Prototype-pollution guard:** `__proto__` is never an own key in any parsed
  object. Implementation: `JSON.parse`, then a depth-first pass that
  `delete`s any own `__proto__` key (a reviver cannot delete keys).
- **All six root types render** (object, array, string, number, boolean, null).
- **Duplicate keys:** last one wins (native `JSON.parse` semantics).
- **`position` is best-effort, required when available:** 1-based
  `{ line, column }` computed by `parseErrorPosition(text, message)` (§3) —
  it parses the offset from the engine's error string when the engine
  provides one; `position: null` only when it does not. `message` is always
  present.

**Accepts:** valid inputs for all six root types → `ok`; truncated JSON,
trailing comma, `NaN`, single-quoted strings → `ok:false` with non-empty
`message`; `parseSafe('{"__proto__":{"polluted":true}}')` → `ok:true`,
`Object.hasOwn(value, "__proto__") === false`,
`Object.getOwnPropertyNames(value).length === 0`, and
`({}).polluted === undefined`; the nested case `{"a":{"__proto__":{...}}}`
is cleaned at depth 2 as well.

### FR-4 · Tree rendering

On successful parse: the tree is built in a detached container, and the
original body (never removed — FR-6) is set to `display:none` **only after**
`#jv-root` is successfully attached.

- Depth: root = depth 1; by default rows are rendered **through depth 3**
  (depth-3 nodes present but collapsed).
- Every object/array node row: toggle button, key (except root), summary
  `{…} N` (object, N = key count) or `[…] N` (array, N = item count).
- Leaf rows: key + formatted value (FR-7). The root row has no key.
- **Lazy rendering:** children of a collapsed node are absent from the DOM;
  expanding renders them (subject to the FR-8 cap).
- **Child order:** objects enumerate in JS own-property order (integer-like
  keys ascending first, then string keys in insertion order); arrays in index
  order. This order defines rendering and match order.
- **Empty containers:** `{}`/`[]` render an empty `.jv-children`.
- All six root types render; a scalar root shows a single leaf row.
- The whole content-script entry is wrapped in try/catch. On any error the
  catch block, in order: removes any partially attached extension UI,
  restores the original body's visibility, logs one `console.error`
  (static prefix + `error.message` only — never raw response text, parsed
  values, or stack traces), and exits. The page is never left with a hidden
  body and no viewer UI.
- Every user-gesture and debounce handler is wrapped the same way: a thrown
  error reverts (or completes) the in-progress DOM mutation, logs at most one
  `console.error`, and never leaves the toolbar unresponsive.

**Accepts:** manual — object/array/scalar pages render with the correct
default expansion; collapsing removes children from the DOM. Unit —
`nodeSummary`, `formatLeaf` (§3).

### FR-5 · Toolbar

Sticky top bar, branded "EVChan JSON Viewer". Controls, left to right: search box
+ count + `↑`/`↓` (FR-9) · depth select `1|2|3` (default 3) · *Expand all* ·
*Collapse all* · *Copy JSON* · *Show raw* ↔ *Show tree* (FR-6).

- **Expand all:** every node expanded (subject to the FR-8 cap).
- **Collapse all:** root row visible, everything else collapsed.
- **Depth N:** nodes at depth < N expanded, deeper collapsed — i.e. rows
  through depth N, with depth-N nodes present but collapsed.
- **Copy JSON:** copies the FR-2 raw text.
- **Error state:** all controls except *Show raw*/*Show tree* are disabled.

**Accepts:** manual (Safari) — each control works; the tree re-renders
consistently after each.

### FR-6 · Show raw

- *Show raw*: the tree body is hidden, the original (Safari) body is
  un-hidden; the toolbar stays and the button reads *Show tree*. The
  restored body is offset below the toolbar: the content script sets the
  body's inline `padding-top` to the toolbar's current height (the original
  value is captured at entry and restored on exit, as with the body's
  `display`), so the toolbar never covers raw content.
- The extension's `.jv-body` is hidden in `raw` state by CSS alone, keyed
  on `data-state="raw"`; the content script never writes `.jv-body`'s
  inline display — state-dependent visibility is owned by one layer, so the
  tree view can never be left hidden by a desynced inline write.
- No re-parse: the parsed value is cached in the content script.
- *Show tree*: the tree is re-rendered from the cached value with the default
  state (depth 3, no search active); the body's `padding-top` returns to the
  captured original.

**Accepts:** manual — the raw view shows the original content exactly
(nothing occluded by the toolbar); toggling back and forth works without
reload and the tree view is never left hidden.

### FR-7 · Leaf display

- Strings render quoted, in the string color. Control characters
  (U+0000–U+001F) are escaped (`\n`, `\t`, …) so a value never breaks the
  row layout.
- Strings **> 200 chars** truncate to exactly
  `"` + first 200 escaped chars + ` … (N chars)"` (N = full length, plain
  integer); clicking the value expands it in place (click again to collapse).
- Numbers, booleans, null render as `String(value)`, each in a distinct color.
- Pure: `formatLeaf(value) → { text, truncated, full }` (§3).

**Accepts:** unit — 200 chars → not truncated; 201 → truncated with correct
suffix; boolean/null/number forms exact.

### FR-8 · Large payloads

- A node renders at most **500 child rows**; the remainder sits behind a
  *Show more (N more)* row that appends the next 500 on click (N = plain
  integer, no grouping).
- **Render budget:** a single render operation (initial render, expand,
  *Expand all*, *Show more*) appends at most **20,000 rows** total; when the
  budget is exhausted, remaining children stay collapsed and their parent
  shows *Show more (N more)* regardless of expansion state.
- **Depth-200 notice:** a full-tree render whose plan carries the
  `depthCapped` marker (§3) shows a one-time notice line — `div.jv-notice`,
  between the toolbar and the tree body — with the static text "Content
  deeper than 200 levels is not auto-expanded." Shown once per page
  activation (never removed, never re-shown); absent on non-capped pages.
  Per-node expansions (chevron, *Show more*) are bounded per operation and
  do not trigger or change the notice.

**Accepts:** unit — cap arithmetic (100k items → 500 rows +
"Show more (99500 more)"); nested-wide 500×500 tree → initial render stops
at the 20,000-row budget and the page stays responsive; the one-time depth
notice on *Expand all* of a >200-level document (DOM level). Manual — a
100k-item array page stays responsive.

### FR-9 · Search

- Toolbar search box; debounced 200 ms after input stops.
- Case-insensitive substring match over **keys** and **leaf values**
  (string leaves match their unquoted text; other leaves match
  `String(value)`); case-insensitivity = `toLowerCase` on both sides (full
  Unicode case folding is out of scope).
- Results: count shows `k of N`; after each search the first match is active
  (`1 of N`, 1-based); the count is empty when the query is empty. When the
  core's depth cap truncated the search (§3 `capped` marker — content deeper
  than 200 levels exists but is not searched), the count row reads
  `k of N · depth limited`; the suffix lives only while that search is
  active and clears with it. Ancestors of every renderable match are
  expanded (**additive** — search never collapses); rows get `.jv-match`;
  the active match is scrolled into view.
- `↑`/`↓` (and Enter / Shift+Enter) cycle the active match, wrapping around.
- **Cap:** only matches whose ancestors can be expanded within the FR-8
  budget are expanded/highlighted/navigable — the first 500 *renderable*
  matches in document order; all remaining matches are counted but not
  rendered.
- **Navigation vs. budget:** `↑`/`↓` cycle only among the rendered matches
  (wrapping at both ends); matches that are counted but not rendered (FR-8
  budget) are skipped — navigation never triggers extra rendering.
- Changing the depth select clears the search.
- Clearing the query (empty input or Esc) removes highlight/active state;
  expansion is not reverted.
- Pure: `findMatches(value, query) → path[]` (§3).

**Accepts:** unit — key hit, value hit, case-insensitivity, array-index
paths, stable document order, empty query → `[]`. DOM level — the
`k of N · depth limited` suffix on capped searches. Manual — search on a
large page: count correct, navigation wraps.

### FR-10 · Error display

On `ok:false`, the tree is replaced by an error card: title "Not valid
JSON", `error.message`, `line L, column C` (1-based) when position is
non-null, and a *View raw* button (FR-6). `"Empty response"` (FR-2) uses the
same card.

**Accepts:** manual — an invalid-JSON page shows the card; *View raw*
restores the native view. Unit — rendering an `error.message` containing
`'><img src=x onerror=alert(1)>` creates no element and no handler.

### FR-11 · Per-node actions

Row hover shows actions: **Copy value**, and **Copy path** on every row
except the root (root shows only *Copy value*).

- **Copy value:** string leaf → unquoted text; other leaves →
  `String(value)`; object/array → compact `JSON.stringify`.
- **Copy path:** `pathToString(segments)` — a key is bare when it matches
  `/^[A-Za-z_$][A-Za-z0-9_$]*$/`, otherwise JSON-quoted; array indices as
  `[i]`. Example: `a.b[3]["x y"].c`.
- **Copy value** on object/array: if `JSON.stringify` throws (nesting beyond
  engine limits), show a brief inline "value too deep to copy" state and
  copy nothing; the handler must not throw.
- Clipboard: `navigator.clipboard.writeText` on click (user gesture). Where
  `navigator.clipboard` is unavailable (non-secure context, e.g. plain
  `http://`) or the write rejects, the action shows a brief inline
  "clipboard unavailable" state and does not throw. No fallback in v1 (§7).

**Accepts:** unit — `pathToString`: `[] → ""`; single key; `a.b`; `a[3]`;
`a["x y"]`; the example `a.b[3]["x y"].c`. Manual — clipboard contents correct
in Safari (https page); inline "clipboard unavailable" on an http page.

### FR-12 · Row click (container rows)

- A click anywhere on a **container** row (object/array — the root row
  included) toggles that node: the click target may be the caret, the key,
  the colon, the summary, the count, or row padding — one toggle per click.
- **Buttons keep their own behavior:** a click whose target is a
  `<button>` (the caret, *Copy value*, *Copy path*) is left to that
  button's own handler and never toggles (no double-toggle on caret or
  action-button clicks).
- **Multi-click guard:** a click with `event.detail > 1` — the second or
  later click of a double-click or higher — does not toggle; the gesture
  is treated as text selection, not a toggle. A single click toggles
  exactly once.
- **Search interaction (FR-9):** a row-click collapse may detach rows of
  rendered matches; the search state survives the collapse — count and
  input stay, detached match rows are inert until the next search or
  clear, and navigation over them is a visible no-op. No throw, no
  re-render.
- **Text-selection drag:** a drag that selects text within a row and
  releases over the same element delivers a `detail: 1` click, which
  toggles the row; v1 deliberately adds no `getSelection()`-based
  suppression.
- **Leaf rows are inert:** they carry no toggle; a click on a leaf row
  (any target) changes nothing. FR-7's truncated-value click is
  unchanged.
- **Keyboard / a11y unchanged:** the caret `button.jv-toggle` remains the
  accessible toggle control (Tab + Enter/Space); the row click is a
  pointer affordance only — no new focusable element, no ARIA change.

**Accepts:** DOM — a click on a container row (target = the row) toggles,
object and array rows alike; a bubbled click targeting the key or summary
span toggles; a click targeting the caret or an action button — including
a non-button child injected inside one — does not double-toggle (the
caret's own click still toggles); a click with `detail: 2` does not
toggle; a click on a leaf row changes nothing; a row-click collapse of a
match ancestor with an active search logs no error and the count survives.

## 3. Core API (exact)

Single UMD module `extension/json-view-core.js`: `module.exports` in Node;
in the content-script (isolated) world it attaches as `window.JSONView` —
not visible to the host page (AGENTS.md: leak no globals). DOM-free; every
function pure.

Invariants: all traversals (`valueAt`, `findMatches`, `nodeSummary`) are
strictly read-only; the core must never copy a parsed value's properties
into another object by bracket assignment.

```js
JSONView.isJsonContentType(ct) → boolean
  // case-insensitive; parameters after ';' ignored
  // true iff the media type is "application/json" or the subtype ends "+json"

JSONView.parseErrorPosition(text, message) → { line: number, column: number } | null
  // 1-based. Try in order:
  // 1. /line (\d+) column (\d+)/ in message → use as-is
  // 2. /at position (\d+)/i in message → char offset; line = 1 + newlines
  //    in text before the offset; column = offset - index of that newline
  //    (1-based)
  // 3. otherwise → null
  // Tests use fixed synthetic messages, never the host engine's format.

JSONView.parseSafe(text) →
  { ok: true, value } |
  { ok: false, error: { message: string, position: { line, column } | null } }
  // JSON.parse + depth-first delete of own "__proto__" keys;
  // position = parseErrorPosition(text, error.message);
  // ""/whitespace-only text → error "Empty response"

JSONView.nodeSummary(value) → string
  // object → "{…} N" (key count) · array → "[…] N" (item count)
  // leaf → formatLeaf(value).text

JSONView.formatLeaf(value) → { text: string, truncated: boolean, full?: string }
  // string → quoted; control chars U+0000–U+001F escaped (\n, \t, …)
  // > 200 chars → '"' + first 200 escaped chars + ' … (N chars)"'
  // full = original, present iff truncated === true
  // number/boolean/null → String(value), truncated: false

JSONView.pathToString(segments) → string
  // "" · "a" · "a.b" · "a[3]" · 'a["x y"]'
  // key bare iff /^[A-Za-z_$][A-Za-z0-9_$]*$/, else JSON-quoted

JSONView.valueAt(root, segments) → { found: boolean, value?: unknown }

JSONView.findMatches(value, query) → Array<Array<string | number>>
  // case-insensitive substring over keys and leaf values
  // string leaves match unquoted text; others match String(value)
  // depth-first; objects in JS own-property order (integer-like keys
  // ascending first), arrays in index order; empty query → []
  // terminates on arbitrarily nested input: iterative, or capped at
  // effective depth 200 (deeper content unmatched; the UI's search count
  // row then reads `k of N · depth limited` while the capped search is
  // active — FR-9)

JSONView.planRender(value, state) → { rows: Row[], exhausted: boolean }
  // Pure, iterative, strictly read-only over value.
  // state = {
  //   expanded: (path, depth) → boolean,     // which containers render children
  //   renderedCount: Map<string, number>,    // rows already rendered per
  //                                           // container path (default 0)
  //   budget: number,                        // rows this op may append
  //                                           // (default 20000)
  //   cap: number                            // max children per container
  //                                           // per op (default 500)
  // }
  // Row = { path: string, segments: (string|number)[], type,
  //         key: string|null,                // null at root
  //         leaf: {text, truncated, full?}|null,
  //         summary: string|null,            // containers only
  //         childCount: number|null,         // containers only
  //         collapsed: boolean,              // children absent from rows
  //         showMore: number|null }
  // Rules:
  // - rows in pre-order document order (FR-4 child order); the root row
  //   is always present and counts against the budget
  // - an expanded container c renders children
  //   [renderedCount(c), renderedCount(c)+cap), clipped by the remaining
  //   budget
  // - a container's collapsed = its children are absent from rows
  // - showMore = (total children − rows rendered so far), set when > 0 AND
  //   (some of its children were rendered in this op OR the budget was
  //   exhausted at or before this container); null otherwise
  // - when the budget is exhausted, all remaining containers stay collapsed
  //   and showMore is set, regardless of state.expanded (exhausted: true)
  // - rows are emitted at depths 1..200 only (root = depth 1); children of
  //   a depth-200 container are never emitted; the result always carries a
  //   NON-ENUMERABLE own boolean property `depthCapped` — true iff that cap
  //   truncated the plan (a depth-200 container with at least one child was
  //   visited) — for the UI's one-time `div.jv-notice` line (FR-8), shown
  //   only from full-tree renders — never from per-container plans, whose
  //   depth is relative to the container (same convention as findMatches'
  //   `capped`)
```

## 4. Manifest & packaging

`extension/manifest.json` (verbatim):

```json
{
  "manifest_version": 2,
  "name": "EVChan JSON Viewer",
  "version": "0.1.0",
  "description": "Renders JSON pages as an interactive, collapsible, searchable tree.",
  "icons": {
    "128": "icon.png"
  },
  "content_scripts": [
    {
      "matches": ["http://*/*", "https://*/*"],
      "all_frames": false,
      "js": ["json-view-core.js", "content.js"],
      "css": ["content.css"],
      "run_at": "document_idle"
    }
  ]
}
```

- No `permissions`, no `background`, no host permissions. `all_frames:
  false` — top frame only in v1.
- Files: `manifest.json`, `json-view-core.js`, `content.js`, `content.css`,
  `icon.png` (128×128 PNG, declared as `icons["128"]`).
  `js` order matters: core first.
- Dev load: Safari → Settings → Advanced → enable "Allow unsigned
  extensions" → Settings → Extensions → load the `extension/` folder.

## 5. DOM & UX contract

```
#jv-root[data-state=tree|error|raw]
├─ header.jv-toolbar
│  ├─ span.jv-brand                      "EVChan JSON Viewer"
│  ├─ input.jv-search[type=search]
│  ├─ span.jv-search-count
│  ├─ button.jv-search-prev   button.jv-search-next
│  ├─ select.jv-depth                         1 | 2 | 3 (default 3)
│  ├─ button.jv-expand-all   button.jv-collapse-all
│  ├─ button.jv-copy                          "Copy JSON"
│  └─ button.jv-toggle-view                   "Show raw" | "Show tree"
├─ div.jv-notice                          FR-8 one-time notice; absent unless needed
└─ main.jv-body
   └─ div.jv-node[data-path][data-type][data-collapsed]     (nested)
      ├─ div.jv-row
      │  ├─ button.jv-toggle                  object/array only
      │  ├─ span.jv-key                       hidden at root
      │  ├─ span.jv-summary                   object/array only
      │  ├─ span.jv-value                     leaf; .jv-truncated when cut
      │  └─ span.jv-actions                   hover: .jv-copy-value, .jv-copy-path
      └─ div.jv-children                      absent while collapsed
         ├─ … nested .jv-node …
         └─ button.jv-show-more               "Show more (N more)"
Error state (data-state=error): main.jv-body > .jv-error-card
  (.jv-error-title, .jv-error-message, .jv-error-position,
  button.jv-view-raw); title text "Not valid JSON"
```

Rules:

- `#jv-root` is appended as a child of `document.documentElement`, outside
  the original body — hiding the body must never hide the extension UI.
- `data-path` = `pathToString(segments)` (root = `""`); **display-only** —
  the script retains the typed segment array (and value) per node element
  (e.g. a WeakMap) for copy actions. `data-type` ∈
  `object|array|string|number|boolean|null`; `data-collapsed` = `true|false`.
- The original body is preserved and hidden (`display:none`) in
  `tree`/`error` states; `raw` state un-hides it — offset below the toolbar
  per FR-6 — and hides `.jv-body` via CSS under
  `#jv-root[data-state="raw"]`; in `raw` state `#jv-root` is a top strip
  (toolbar height only), not the full-viewport overlay.
- Search classes on `.jv-row`: `.jv-match`, `.jv-match-active`.
- `div.jv-notice` (FR-8): the one-time depth-200 notice between the toolbar
  and `main.jv-body` — present only when a full-tree render was depth-capped;
  static text set via `textContent`; shown once, never removed; hidden in
  `raw` state (with `.jv-body`).
- All JSON-derived or engine-derived text — keys, values, summaries, paths,
  `error.message`, line/column, match count, *Show more* labels — is set only
  via `textContent` or `setAttribute`. Forbidden anywhere in the extension:
  `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`,
  `DOMParser`, `template.innerHTML`, and CSS `content`/`attr()` carrying
  JSON-derived values.
- All extension CSS is scoped under `#jv-root` — nothing leaks into the host
  page; host-page CSS is expected to be fought with scoped, high-specificity
  selectors where needed.
- Intent-level styling: monospace font; 16 px indent per level; rows
  vertically center-aligned.
- **Key separator:** every non-root row reads `key: value` — a static colon
  painted as `.jv-key::after` (`content: ":"`, fill `--jv-null`). CSS-only
  (the `.jv-key` text stays the raw key — no DOM/JS change); static content,
  never JSON-derived; hidden with the key at the root row.
- **Fixed row height:** every row is exactly one line box — `height: 1.5em`
  on `.jv-row` (19.5 px at 13 px/1.5). The hover action buttons fit inside
  the line box (`#jv-root .jv-actions button { border: 0 }`); hover must
  never change a row's height or shift the rows below it.
- **Row-click affordance (FR-12):** container rows carry
  `cursor: pointer` (keyed on `data-type` object/array); leaf rows keep
  the default cursor. The caret and action buttons keep their own button
  styling.
- Toggle caret: a transform-free two-state triangle — state reads from both
  orientation and color. Collapsed: the static right-pointing polygon
  `35% 20%, 80% 50%, 35% 80%`, fill `--jv-null`. Expanded: the static
  down-pointing polygon `20% 35%, 50% 80%, 80% 35%` (the same triangle
  rotated 90°), fill `--jv-fg`. No `transform` on the caret (Safari
  render-reliability choice); a 120 ms clip-path + background-color
  transition is allowed.
- Dotted indent guides (file-tree style, pure CSS): `.jv-children` indents
  via `padding-left`, not margin. One 1 px dotted vertical line per nesting
  level (2 px dash / 4 px gap, `--jv-guide`) at x = 8 px — the parent row's
  caret center — spanning from the first child's row center to the last
  child's row center (the line never extends past the last child). One 8 px
  dotted horizontal tick per child row, from the line to the row start, at
  the row's vertical center (10 px at the 13 px/1.5 type size); the root row
  carries no tick. Guides paint outside row boxes (search-highlight
  backgrounds unaffected) and use static empty `content: ""` pseudo-elements
  only.
- Colors via CSS custom properties
  `--jv-key/--jv-string/--jv-number/--jv-boolean/--jv-null/--jv-bg/--jv-fg/--jv-match/--jv-guide`
  with `prefers-color-scheme: dark` variants (values advisory).

## 6. Test strategy

**Unit** — `tests/*.test.js`, run with `node --test tests/*.test.js`
(shell-expanded file list — Node v26.7.0 rejects the bare-directory form,
see §0); test titles start with `[FR-n]` — tests of non-FR spec
sections use `[§n]` (e.g. the §4 manifest checks). Core is imported
through its UMD footer. Coverage floor:

- every §3 function: happy path + edge cases from its FR
- FR-1: the full accepts table
- FR-3: the six root types, the invalid cases, the `__proto__` cases
  (top-level + nested), `parseErrorPosition` against fixed synthetic
  messages (both regex forms + null case)
- FR-7: the 200/201 boundary (exact truncated string), control-char escape
- FR-8: cap arithmetic, the 20,000-row budget on a nested-wide tree,
  depth-200 notice (`.jv-notice` line + the `k of N · depth limited` search
  count suffix — DOM level)
- FR-9: order (incl. integer-like keys), case, array indices, empty query,
  500-renderable-match cap vs full count
- FR-11: `pathToString` cases

**Manual** (Safari, unsigned load) — checklist. Fixtures: `tests/manual/`
(`object.json`, `array-100k.json`, `invalid.json`, `scalar-*.json`,
`wide-nested.json`, `hal.json`), served by a static server that honors
Content-Type (`*+json` needs an explicit header).

1. `application/json` object page → tree, rows through depth 3 (FR-1/4)
2. `*+json` page activates; HTML page with JSON-looking text is untouched (FR-1)
3. 100k-item array and nested-wide `wide-nested.json` → responsive,
   *Show more* works, budget honored; *Expand all* on `wide-nested.json`
   (>200 levels) shows the one-time depth notice (FR-8)
4. Search: key hit, value hit, count, `↑`/`↓` wrap (FR-9)
5. Invalid JSON → error card → *View raw* (FR-10/6)
6. *Copy JSON* / *Copy value* / *Copy path* → correct clipboard (FR-5/11)
7. Dark and light mode both legible (intent)
8. Carets + guides: collapsed rows show a right-pointing muted caret,
   expanded rows a down-pointing full-ink caret; dotted guides per level
   end at the last child; legible in light and dark (intent)
9. Row display: every non-root row reads `key: value` (static muted colon;
   array indices included, e.g. `0: 10`); sweeping the cursor down the tree
   changes no row's height (no shift on hover); legible in light and dark
   (intent)
10. Row click (FR-12): clicking the key, summary, or the empty part of a
    container row (caret to count) collapses/expands it, including the
    root row; a hovered *Copy value*/*Copy path* click copies and does
    not toggle; double-clicking a key selects the word — the first click
    of the pair still toggles (the multi-click guard suppresses only the
    second click); leaf rows are inert; `cursor: pointer` on container
    rows only; legible in light and dark (intent)

## 7. Non-goals (v2)

- Heuristic JSON detection (non-JSON content types)
- Toolbar button + keyboard shortcut (needs a background script)
- Minify / raw-reformat output
- Search operators, regex, case toggle
- i18n
- BigInt-safe number handling
- Clipboard fallback for insecure contexts
- Settings UI / state persistence across navigations
- Safari App Store submission (v1 is unsigned dev load only)

## 8. Open questions

- **Icon:** `icon.png` (128×128) added, declared in `icons["128"]`. Smaller
  sizes (16/32/48) and Store-compliant artwork remain open for v2.
