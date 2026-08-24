# EVChan JSON Viewer

**EVChan JSON Viewer** is a Safari WebExtension. When a page's response is
JSON, it replaces Safari's flat colored text with an interactive tree:
collapsible nodes, syntax highlighting, search, and copy actions.

## v1 constraints

- Content-script only — no background script.
- No permissions (no host permissions either).
- No network access.
- No build step, no dependencies.
- Safari only.
- Unsigned dev load only — not for Safari App Store distribution (see
  `SPECS.md` §7 for the full list of v1 non-goals).

## Repo layout

```
extension/     manifest.json, content script, UMD core, CSS
tests/         *.test.js — unit tests
tests/helpers/ dom-stub.js — test-only DOM shim
tests/manual/  manual-test fixtures + serve.py (dev server)
SPECS.md       single source of truth for what this project builds
AGENTS.md      operating manual for agents
README.md      this file
```

## Load the extension (development)

1. Safari → Settings → Advanced → enable **"Allow unsigned extensions"**.
2. Safari → Settings → Extensions → load the `extension/` folder.

## Run the tests

Requires Node ≥ 18. From the repo root:

```
node --test tests/*.test.js
```

That is the shell-expanded file list. Do not use the bare-directory form
(`node --test tests/`) — Node v26.7.0 rejects it before running any test.

## Manual testing

The manual fixtures live in `tests/manual/`:

| Fixture | Used for |
|---|---|
| `object.json` | item 1 — the `application/json` object page |
| `hal.json` | item 2 — the `*+json` page (served as `application/hal+json`) |
| `array-100k.json` | item 3 — the 100k-item array |
| `wide-nested.json` | item 3 — nested-wide tree, >200 levels deep |
| `invalid.json` | item 5 — truncated JSON (must not parse) |
| `scalar-string.json`, `scalar-number.json`, `scalar-boolean.json`, `scalar-null.json` | scalar roots — each renders a single leaf row |

Serve them from the repo root:

```
python3 tests/manual/serve.py
```

The server serves `tests/manual/` on http://127.0.0.1:8000 and sets the
Content-Type each fixture needs (`*.json` → `application/json`,
`hal.json` → `application/hal+json` — the `*+json` case requires the explicit
header). An optional port argument is supported:
`python3 tests/manual/serve.py 8080`.

With the extension loaded, open the fixture URLs in Safari and reproduce the
checklist (SPECS.md §6):

1. **Object page** — `object.json` (`application/json`) → tree, rows through
   depth 3 (FR-1/4).
2. **Activation** — `hal.json` (`*+json`) activates; an HTML page with
   JSON-looking text is untouched (FR-1).
3. **Large payloads** — the 100k-item array (`array-100k.json`) and
   nested-wide `wide-nested.json` → responsive, *Show more* works, budget
   honored; *Expand all* on `wide-nested.json` (>200 levels) shows the
   one-time depth notice: “Content deeper than 200 levels is not
   auto-expanded.” (FR-8)
4. **Search** — key hit, value hit, count, `↑`/`↓` wrap (FR-9).
5. **Invalid JSON** — `invalid.json` → error card → *View raw* (FR-10/6).
6. **Copy** — *Copy JSON* / *Copy value* / *Copy path* → correct clipboard
   (FR-5/11).
7. **Appearance** — dark and light mode both legible (intent).

## Source of truth

`SPECS.md` is the single source of truth for what this project builds.
`AGENTS.md` is the operating manual for agents working in this repository.
