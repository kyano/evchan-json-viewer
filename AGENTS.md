# AGENTS.md

Operating manual for AI agents in this repository. Read fully at session start.
Keep changes to this file minimal and human-approved.

## 1. Mission

Safari WebExtension that enhances JSON pages: when a page's response is JSON,
replace Safari's flat colored-text display with an interactive, collapsible,
syntax-highlighted tree. No build step, no dependencies. v1 is content-script only.

## 2. Session bootstrap

1. Load the `superpowers` skill and follow it for the whole session (R1).
2. Read `SPECS.md`, then `README.md`.
   (If `SPECS.md` does not exist yet, the spec is unwritten — R2 blocks all implementation.)
3. Run `git log --oneline -15` and `git status` to orient.
4. Task not covered by a validated `SPECS.md` section? Brainstorm with the
   human and extend `SPECS.md` first (R2). Do not implement.

## 3. Non-negotiable rules

### R1 — Superpowers first

Load the `superpowers` skill at the start of every session, before anything
else, and follow its workflow (brainstorm → plan → implement → review →
verify). If a task conflicts with the skill, the skill wins; surface the
conflict to the human.

### R2 — SPECS.md is the single source of truth

- What we build is defined in `SPECS.md` and nowhere else.
- Code that diverges from the spec is a bug: fix the code, or fix the spec first.
- Spec changes follow: propose → human validates → land in `SPECS.md` → implement.
- No implementation of anything without a validated section in `SPECS.md`.

### R3 — Red-green TDD for every implement step

1. **RED** — write the failing test; run it; observe it fail.
2. **GREEN** — write the minimum production code to pass; run it; observe it pass.
3. **REFACTOR** — clean up with tests green.

No production code without a prior failing test. No "tests later."
Runner: `node --test tests/*.test.js` — use the shell-expanded file list,
not the bare-directory form: Node v26.7.0 rejects `node --test tests/`
(`Cannot find module '…/tests'` before running any test).

### R4 — Dual review gate

Mandatory: before any PR, before declaring any task "done", and on demand.
Dispatch **both** reviews in parallel via subagents:

1. **PR review** — `general` subagent, acting as a senior software engineer
   with ownership of this product. Review documents (`AGENTS.md`, `SPECS.md`,
   `README.md`) **and** code: spec compliance first, then code quality.
2. **Security review** — `security-reviewer` subagent when available;
   otherwise a second `general` subagent given the security brief, so the two
   reviews still run in parallel.
   Security brief: content script on arbitrary third-party pages (DOM-injection
   surface, no global leakage, host page must never break); untrusted JSON
   input (parser edge cases, `__proto__` / prototype pollution); clipboard
   writes; manifest permissions (keep minimal); no network access in v1.

Record both reviews (findings + disposition) in the commit/PR body.

## 4. Repo layout

```
extension/   manifest.json (MV2-style), content script, UMD core, CSS
tests/       *.test.js — run with `node --test tests/*.test.js`
tests/manual/ manual-test fixtures + serve.py (dev server)
AGENTS.md    this file
SPECS.md     single source of truth for what we build
README.md    human-facing docs (setup, manual Safari testing)
```

## 5. Tech constraints & gotchas

- Safari-only target. Use the `browser.*` API. MV2-style manifest.
- Core logic (parse, tree model, search) is DOM-free and Node-testable;
  the DOM layer stays thin.
- The content script must never break the host page: wrap its entry in
  try/catch, leak no globals.
- Parse untrusted JSON defensively (e.g. a reviver that drops `__proto__`
  keys); never let parsed data touch a prototype chain.
- YAGNI: no background script, bundler, framework, or network access in v1
  unless `SPECS.md` says otherwise.
- Manual test: Safari → Settings → Advanced → enable "Allow unsigned
  extensions" → Settings → Extensions → load the `extension/` folder.

## 6. Definition of done

- Tests green: `node --test tests/*.test.js`.
- Dual review per R4 complete and recorded.
- Manual Safari check done — or explicitly flagged "pending manual check".
- `SPECS.md` updated if behavior changed.
