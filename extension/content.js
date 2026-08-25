// EVChan JSON Viewer — content script (C6: activation gate, tree rendering,
// toolbar + view toggle, error card, search UI, per-node + Copy JSON
// actions). FR-1, FR-2, FR-4, FR-5, FR-6, FR-7, FR-8 (DOM side), FR-9,
// FR-10, FR-11, FR-12, SPECS §5.
//
// Plain script (no modules/require), loaded AFTER json-view-core.js, which
// attaches window.JSONView (manifest js order). A single IIFE holds
// everything: no globals are leaked and the only top-level side effect is
// running the entry.
//
// Invariants (AGENTS §5, PLANS §1.5, SPECS §5):
//   FR-1 — a non-JSON page exits BEFORE touching DOM, console, or state.
//   FR-2 — document.body.textContent is read EXACTLY ONCE, at activation;
//          the cached raw text is the single source for everything after.
//   FR-3 — one parseSafe call; the result is cached, never re-parsed.
//   FR-4 — the entry body sits in a try/catch envelope, and every user-
//          gesture handler has its own: a thrown error logs one
//          static-prefix console.error (err.message only — never raw
//          response text, parsed values, or stack traces) and leaves the
//          UI responsive.
//   FR-5 — the toolbar re-renders (depth select, Expand all, Collapse
//          all) are planRender predicates over the CACHED parse — never a
//          re-parse, never a re-extraction.
//   FR-6 — the view toggle (tree | error | raw) re-renders from the
//          cached parse; the toolbar stays in all three states. 'raw'
//          shows the original (Safari) body offset below the toolbar: the
//          body's padding-top is set to the toolbar's measured height and
//          restored to the captured original on exit; the .jv-body
//          visibility in raw state is CSS-owned under data-state="raw"
//          (the script never writes its inline display).
//   FR-9 — the search runs over the CACHED parse (findMatches — never a
//          re-parse); a 200 ms debounce settles each input burst into
//          exactly one run; expansion is ADDITIVE (pre-expanded nodes and
//          match ancestors only — the search never collapses); clearing
//          removes highlights/count/input only — the expansion stays.
//   FR-11 — the copy actions (per-row value/path, Copy JSON) write to the
//          clipboard on click: JSON-derived text never enters the DOM; a
//          missing or rejecting clipboard, or a too-deep JSON.stringify,
//          lands in a static inline button state and never throws.
//   §5   — all JSON/engine-derived text goes through textContent or
//          setAttribute only; the HTML-string injection APIs forbidden by
//          SPECS §5 are used nowhere in this extension.
//   FR-8 — render ops are windowed by planRender (500 children per
//          container, 20,000-row budget); all tree building is iterative —
//          untrusted depth never recurses.

(function () {
  'use strict';

  const ERROR_PREFIX = '[EVChan JSON Viewer]';
  const BUDGET = 20000;     // FR-8 — max rows per render op
  const CAP = 500;          // FR-8 — max children per container per op
  const DEFAULT_DEPTH = 3;  // FR-4 — default render: rows through depth 3
  // FR-8 — the one-time notice text (SPECS v0.7). Static — never
  // JSON-derived, so the §5 textContent-only rule is satisfied.
  const DEPTH_NOTICE_TEXT = 'Content deeper than 200 levels is not auto-expanded.';
  // FR-9 — the count suffix appended while a capped search is active
  // (findMatches' non-enumerable `capped` marker is true).
  const DEPTH_LIMITED_SUFFIX = ' · depth limited';

  // Closure state (PLANS §1.5):
  //   rawText  — FR-2 raw response text, extracted exactly once.
  //   parsed   — cached parseSafe result; never re-parsed.
  //   view     — current view: 'tree' | 'error' | 'raw'; the FR-6 toggle
  //              reads it.
  //   nodeData — per-node typed state: .jv-node element →
  //              { segments, value, renderedCount, showMoreBtn }.
  //   originalBodyDisplay — the original body's inline display, captured at
  //              entry; 'raw' (and the entry envelope's catch) restore THAT
  //              value — a host page's inline style is not ours to delete.
  //   originalBodyPaddingTop — the original body's inline padding-top,
  //              captured at entry; showRaw offsets it by the toolbar's
  //              measured height and showTree restores THAT value (FR-6).
  //   search   — the active FR-9 search, or null: { matches (the FULL
  //              findMatches path list), rendered (the in-DOM subset, in
  //              document order, each { row, k } — k is the 1-based index
  //              in the FULL matches list, because rendered is NOT always
  //              a contiguous prefix of it), active (index into rendered)
  //              }.
  //   searchTimer — the pending FR-9 debounce timer id, or null.
  let rawText = '';
  let parsed = null;
  let view = 'tree';
  const nodeData = new WeakMap();
  let originalBodyDisplay = '';
  let originalBodyPaddingTop = '';
  let search = null;
  let searchTimer = null;
  // Structural refs to the extension UI, set once by buildRoot — held by
  // reference, never re-queried off the live DOM.
  let rootEl = null;
  let bodyEl = null;
  // The header.jv-toolbar element itself (FR-6's raw offset measures its
  // height); set once by buildToolbar.
  let toolbarEl = null;
  // The FR-8 one-time depth-200 notice (div.jv-notice): created by
  // showDepthNotice on the first depth-capped full-tree render, then never
  // re-shown and never removed for the activation's lifetime.
  let noticeEl = null;
  // Toolbar controls (SPECS §5 — the brand span precedes these nine):
  // search input + count + prev/next, depth select, expand-all,
  // collapse-all, copy, and the view toggle.
  let searchEl = null;
  let countEl = null;
  let prevBtn = null;
  let nextBtn = null;
  let depthSelect = null;
  let expandAllBtn = null;
  let collapseAllBtn = null;
  let copyBtn = null;
  let toggleViewBtn = null;

  // --- error handling (FR-4) -------------------------------------------------

  // One static-prefix console.error per failure — the engine's err.message
  // only; never raw response text, parsed values, or stack traces.
  function logError(detail, err) {
    const message = err && typeof err.message === 'string' ? err.message : 'unknown error';
    console.error(`${ERROR_PREFIX} ${detail}`, message);
  }

  // Per-handler isolation: every user-gesture AND debounce handler gets
  // its own try/catch. Handlers build DOM detached and commit at the end,
  // so a throw cannot leave a half-built element attached or the toolbar
  // unresponsive. The wrapper forwards its arguments to fn — the keydown
  // handler needs the event; the zero-argument call sites are unaffected.
  function safeHandler(detail, fn) {
    return function (...args) {
      try {
        fn(...args);
      } catch (err) {
        logError(detail, err);
      }
    };
  }

  // --- small pure helpers ----------------------------------------------------

  function isContainerRow(row) {
    return row.type === 'object' || row.type === 'array';
  }

  // FR-12 (R4 security follow-up): true iff `target` is a <button> or
  // descends from one before reaching `limit` (the row). The TARGET
  // CHAIN is checked, not the target alone: a hostile host page shares
  // the DOM and can append a non-button child into one of OUR buttons,
  // and a click landing on that child must still be owned by the
  // button, never the row. The walk stops at the row — our element,
  // never a host one — or the document root, so a foreign target
  // simply falls through to the toggle. No query, no JSON-derived data.
  function insideButton(target, limit) {
    for (let node = target; node !== null && node !== limit; node = node.parentNode) {
      if (node.tagName === 'BUTTON') return true;
    }
    return false;
  }

  function totalChildren(value) {
    return Array.isArray(value) ? value.length : Object.keys(value).length;
  }

  // Convention 1.8(6): the DOM layer formats the count (a plain integer).
  function showMoreLabel(n) {
    return `Show more (${n} more)`;
  }

  // The scoped plan's rows[0] is the container itself (pseudo-root) — its
  // element already exists; only the child window is new.
  function childWindow(plan) {
    return plan.rows.slice(1);
  }

  // FR-7: toggle a truncated leaf's .jv-value between the truncated
  // display (leaf.text) and the quoted full text. State is DERIVED from
  // the DOM — the element shows one of exactly those two forms — so no
  // per-node flag is needed. The full form is the core's leaf.full (the
  // original string) wrapped in quotes; the text goes through
  // textContent only (§5).
  function toggleLeafText(valueEl, leaf) {
    const fullText = `"${leaf.full}"`;
    valueEl.textContent = valueEl.textContent === fullText ? leaf.text : fullText;
  }

  // --- DOM building (SPECS §5) ------------------------------------------------

  // One .jv-node element for a planRender row, plus its WeakMap record
  // (typed segments, the value it addresses, rendered child-row count,
  // and — for a container — the REFERENCE to its own live show-more
  // button or null; the button is always found by reference, never by
  // DOM query). All JSON-derived text goes through textContent /
  // setAttribute only.
  function createNodeElement(row, segments, value) {
    const el = document.createElement('div');
    el.classList.add('jv-node');
    el.setAttribute('data-path', window.JSONView.pathToString(segments)); // display-only
    el.setAttribute('data-type', row.type);
    el.setAttribute('data-collapsed', row.collapsed ? 'true' : 'false');
    nodeData.set(el, { segments, value, renderedCount: 0, showMoreBtn: null });

    const rowEl = document.createElement('div');
    rowEl.classList.add('jv-row');
    el.appendChild(rowEl);

    const container = isContainerRow(row);
    if (container) {
      // Containers only — never on leaf rows (SPECS §5).
      const toggle = document.createElement('button');
      toggle.classList.add('jv-toggle');
      toggle.addEventListener('click', safeHandler('toggle failed', () => onToggle(el)));
      rowEl.appendChild(toggle);
      // FR-12: the WHOLE container row is the toggle target (caret to
      // count). Buttons inside the row keep their own clicks (the caret's
      // handler runs; the copy actions do) — a click landing on a button
      // OR inside one (a host-injected non-button child; R4) is owned by
      // that button's handler, so it is skipped here and never
      // double-toggles (the event bubbles to this listener in a real
      // browser; the stub simulates it via dispatch's target). A
      // multi-click (detail > 1) is text selection, not a toggle.
      rowEl.addEventListener('click', safeHandler('row toggle failed', (event) => {
        const target = event && event.target;
        if (target && insideButton(target, rowEl)) return;
        if (event.detail > 1) return;
        onToggle(el);
      }));
    }
    // Every row carries a .jv-key element; at the root row (key null) it is
    // hidden, not absent (SPECS §5: "span.jv-key — hidden at the root").
    // Keeping the element also means an ancestor's .jv-key query always
    // resolves to its OWN key first — never to a nested node's key.
    const keyEl = document.createElement('span');
    keyEl.classList.add('jv-key');
    if (row.key !== null) {
      keyEl.textContent = row.key;
    } else {
      keyEl.style.display = 'none';
    }
    rowEl.appendChild(keyEl);
    if (container) {
      // The ellipsis is U+2026 and comes from the core — don't rebuild it.
      const summaryEl = document.createElement('span');
      summaryEl.classList.add('jv-summary');
      summaryEl.textContent = row.summary;
      rowEl.appendChild(summaryEl);
    } else {
      const valueEl = document.createElement('span');
      valueEl.classList.add('jv-value');
      valueEl.textContent = row.leaf.text;
      if (row.leaf.truncated) {
        // FR-7: truncated strings carry jv-truncated and expand in place
        // on click (click again collapses). Non-truncated leaves are
        // inert — no listener at all.
        valueEl.classList.add('jv-truncated');
        valueEl.addEventListener('click', safeHandler('leaf expand failed', () => toggleLeafText(valueEl, row.leaf)));
      }
      rowEl.appendChild(valueEl);
    }
    // FR-11 hover actions: every row carries Copy value; every row EXCEPT
    // the root (key null) also carries Copy path. The labels are static
    // strings via textContent — never JSON-derived. Each handler closes
    // over this row's value / segments and its OWN button element — held
    // by reference, never re-queried.
    const actionsEl = document.createElement('span');
    actionsEl.classList.add('jv-actions');
    actionsEl.appendChild(createCopyButton('jv-copy-value', 'Copy value', 'copy value failed', (btn) => copyValue(value, btn)));
    if (row.key !== null) {
      actionsEl.appendChild(createCopyButton('jv-copy-path', 'Copy path', 'copy path failed', (btn) => copyPath(segments, btn)));
    }
    rowEl.appendChild(actionsEl);

    return el;
  }

  // A container's .jv-children element, created on first use — lazy, so a
  // collapsed node never carries one.
  function childrenOf(nodeEl) {
    let childrenEl = nodeEl.querySelector('.jv-children');
    if (!childrenEl) {
      childrenEl = document.createElement('div');
      childrenEl.classList.add('jv-children');
      nodeEl.appendChild(childrenEl);
    }
    return childrenEl;
  }

  function createShowMoreButton(nodeEl, remaining) {
    const btn = document.createElement('button');
    btn.classList.add('jv-show-more');
    btn.textContent = showMoreLabel(remaining);
    btn.addEventListener('click', safeHandler('show more failed', () => onShowMore(nodeEl)));
    return btn;
  }

  // (Re)label or remove the container's own show-more button from its
  // rendered count vs. total child count; the button, when present, is the
  // LAST child of its .jv-children (append order maintains that). The
  // button is located by the REFERENCE held on the node's record — never
  // by querySelector, which from this .jv-children would match the first
  // NESTED container's button in pre-order. No-op when childrenEl is null
  // (a collapsed container has none).
  function syncShowMore(childrenEl, nodeEl, rec) {
    if (!childrenEl) return;
    if (rec.showMoreBtn) {
      rec.showMoreBtn.remove();
      rec.showMoreBtn = null;
    }
    const remaining = totalChildren(rec.value) - rec.renderedCount;
    if (remaining > 0) {
      const btn = createShowMoreButton(nodeEl, remaining);
      childrenEl.appendChild(btn);
      rec.showMoreBtn = btn;
    }
  }

  // Flat pre-order rows → nested DOM, appended into `host`. Rows are
  // planRender rows whose segments are RELATIVE to the base container
  // (segments/value): the initial render passes everything below the root
  // (base = the parsed root); expand/show-more pass the container's next
  // child window (base = the container). Every row is at relative depth ≥ 1.
  //
  // Nesting is an explicit stack, not recursion — untrusted depth must never
  // overflow the call stack: a row's parent is the most recent preceding row
  // one level shallower, always already on the stack because rows are
  // pre-order. Per-row show-more buttons are appended here (a container that
  // rendered some children but has more ends its .jv-children with the
  // button; a collapsed one gets its button when it is expanded) and
  // recorded on that row's OWN record (showMoreBtn) — later code finds them
  // by reference, never by DOM query. The BASE container's own count and
  // button are committed by the caller, once its rows are actually in the
  // DOM. Returns { added, top }: added = the number of depth-1 rows (the
  // base's new direct children); top = those elements, as a PLAIN array —
  // a caller must never re-read them off a live collection (in the browser
  // element.children is a live HTMLCollection without slice/iteration).
  function appendNodeRows(host, rows, baseSegments, baseValue) {
    const byDepthEl = [];     // [L] = element of the currently open row at relative depth L
    const byDepthRec = [];    // [L] = its record
    const byDepthValue = [];  // [L] = the value it addresses
    const elements = [];      // index-aligned with rows
    const top = [];           // the depth-1 elements appended to host, in order
    let baseChildren = 0;

    for (const row of rows) {
      const rel = row.segments;
      const depth = rel.length;
      const segments = baseSegments.concat(rel);
      const value = depth === 1
        ? baseValue[rel[0]]
        : byDepthValue[depth - 1][rel[depth - 1]];

      const el = createNodeElement(row, segments, value);
      elements.push(el);
      if (depth === 1) {
        baseChildren += 1;
        host.appendChild(el);
        top.push(el);
      } else {
        byDepthRec[depth - 1].renderedCount += 1;
        childrenOf(byDepthEl[depth - 1]).appendChild(el);
      }
      byDepthEl[depth] = el;
      byDepthRec[depth] = nodeData.get(el);
      byDepthValue[depth] = value;
    }

    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row.showMore !== null && !row.collapsed) {
        // The button belongs to this row's OWN record: a later querySelector
        // from an ancestor's .jv-children would match the first NESTED
        // button in pre-order instead of this container's own.
        const btn = createShowMoreButton(elements[i], row.showMore);
        childrenOf(elements[i]).appendChild(btn);
        nodeData.get(elements[i]).showMoreBtn = btn;
      }
    }
    return { added: baseChildren, top };
  }

  // --- FR-11 copy actions (per-row hover actions + Copy JSON) ----------------

  // The single clipboard-write path (FR-11 per-row, FR-5 Copy JSON):
  // navigator.clipboard.writeText on a user gesture. A MISSING API (non-
  // secure context — a plain http:// page) and a REJECTED write both land
  // in the same inline state on the clicked button and never throw; no
  // fallback (SPECS §7). The state is "brief" per the spec, but v1 keeps
  // it until the next click on that button overwrites it — no auto-revert
  // timer (YAGNI; the tests pin the immediate state only). These are
  // designed inline states, not handler failures — no console.error.
  function writeClipboard(text, btn) {
    const clipboard = navigator.clipboard;
    if (!clipboard || typeof clipboard.writeText !== 'function') {
      btn.textContent = 'clipboard unavailable';
      return;
    }
    Promise.resolve(clipboard.writeText(text)).catch(() => {
      btn.textContent = 'clipboard unavailable';
    });
  }

  // FR-11 Copy value: a string leaf copies its UNQUOTED text; the other
  // leaves (number/boolean/null) copy String(value); object/array copy
  // compact JSON.stringify. `JSON.stringify` resolves DYNAMICALLY at click
  // time — the engine's depth limit is the spec's throw trigger — and a
  // throw sets the inline state and copies NOTHING, without escaping the
  // handler (a designed state — no console.error).
  function copyValue(value, btn) {
    let text;
    if (typeof value === 'string') {
      text = value; // the unquoted leaf text (FR-11)
    } else if (typeof value === 'object' && value !== null) {
      try {
        text = JSON.stringify(value);
      } catch {
        btn.textContent = 'value too deep to copy';
        return; // nothing copied
      }
    } else {
      text = String(value); // number / boolean / null
    }
    writeClipboard(text, btn);
  }

  // FR-11 Copy path: pathToString(segments) — the typed segments from the
  // node's WeakMap record, never re-derived from the display-only
  // data-path attribute.
  function copyPath(segments, btn) {
    writeClipboard(window.JSONView.pathToString(segments), btn);
  }

  // A .jv-actions hover button (FR-11): static label via textContent, its
  // OWN click handler through safeHandler — and the handler receives the
  // button ELEMENT by reference (the inline failure states are written
  // onto it, never re-located by query).
  function createCopyButton(cls, label, detail, onCopy) {
    const btn = document.createElement('button');
    btn.classList.add(cls);
    btn.textContent = label;
    btn.addEventListener('click', safeHandler(detail, () => onCopy(btn)));
    return btn;
  }

  // One toolbar button: class + label, both via textContent (the labels are
  // static strings — never JSON-derived).
  function toolbarButton(cls, label) {
    const btn = document.createElement('button');
    btn.classList.add(cls);
    btn.textContent = label;
    return btn;
  }

  // header.jv-toolbar with the full §5 control set, in order: brand ·
  // search input + count + ↑/↓ (FR-9) · depth select 1|2|3 (default 3) ·
  // Expand all · Collapse all · Copy JSON (FR-5) · Show raw ↔ Show tree
  // (FR-6). The refs land on the closure state; every control is wired
  // here, each through its own safeHandler detail string.
  function buildToolbar(header) {
    toolbarEl = header; // FR-6 — the raw offset measures the toolbar's height
    const brand = document.createElement('span');
    brand.classList.add('jv-brand');
    brand.textContent = 'EVChan JSON Viewer';
    header.appendChild(brand);

    searchEl = document.createElement('input');
    searchEl.classList.add('jv-search');
    searchEl.setAttribute('type', 'search');
    // FR-9 wiring: both listeners on the input ITSELF — the stub has no
    // event bubbling, and the input level is correct in a real browser too.
    searchEl.addEventListener('input', safeHandler('search input failed', onSearchInput));
    searchEl.addEventListener('keydown', safeHandler('search key failed', onSearchKey));
    header.appendChild(searchEl);

    countEl = document.createElement('span');
    countEl.classList.add('jv-search-count');
    header.appendChild(countEl);

    prevBtn = toolbarButton('jv-search-prev', '↑');
    // FR-9: the §5 toolbar arrows drive the same navigation as the
    // keyboard (step is a no-op while no search is active).
    prevBtn.addEventListener('click', safeHandler('search prev failed', () => step(-1)));
    header.appendChild(prevBtn);
    nextBtn = toolbarButton('jv-search-next', '↓');
    nextBtn.addEventListener('click', safeHandler('search next failed', () => step(1)));
    header.appendChild(nextBtn);

    depthSelect = document.createElement('select');
    depthSelect.classList.add('jv-depth');
    // The stub has no <option> semantics: set each option's .value property
    // AND its textContent (in a real browser the two agree).
    for (const value of ['1', '2', '3']) {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = value;
      depthSelect.appendChild(opt);
    }
    depthSelect.value = String(DEFAULT_DEPTH); // FR-5 — the default depth is 3
    header.appendChild(depthSelect);
    depthSelect.addEventListener('change', safeHandler('depth change failed', onDepthChange));

    expandAllBtn = toolbarButton('jv-expand-all', 'Expand all');
    header.appendChild(expandAllBtn);
    expandAllBtn.addEventListener('click', safeHandler('expand all failed', onExpandAll));

    collapseAllBtn = toolbarButton('jv-collapse-all', 'Collapse all');
    header.appendChild(collapseAllBtn);
    collapseAllBtn.addEventListener('click', safeHandler('collapse all failed', onCollapseAll));

    copyBtn = toolbarButton('jv-copy', 'Copy JSON');
    // FR-5 Copy JSON: the EXACT FR-2 raw text captured at entry — original
    // whitespace preserved, never a re-stringified value.
    copyBtn.addEventListener('click', safeHandler('copy JSON failed', () => writeClipboard(rawText, copyBtn)));
    header.appendChild(copyBtn);

    toggleViewBtn = toolbarButton('jv-toggle-view', 'Show raw');
    header.appendChild(toggleViewBtn);
    toggleViewBtn.addEventListener('click', safeHandler('view toggle failed', onToggleView));

    // FR-5 error state: every control EXCEPT the view toggle is disabled.
    // The parse result never changes in v1 — the error state is terminal —
    // so the set is fixed once here, at build time.
    if (!parsed.ok) {
      for (const el of [searchEl, prevBtn, nextBtn, depthSelect, expandAllBtn, collapseAllBtn, copyBtn]) {
        el.setAttribute('disabled', '');
      }
    }
  }

  // --- rendering operations (FR-4 / FR-8) -------------------------------------

  // Per-container scoped plan: C is the pseudo-root (its row = rows[0],
  // skipped by the caller), so only C's next child window is emitted and
  // deeper containers come back collapsed. Deliberate — a full-tree re-plan
  // from the global root would advance the ancestors' cap windows and could
  // skip already-rendered rows (the C3 suite pins the planRender contract).
  function scopedPlan(rec) {
    return window.JSONView.planRender(rec.value, {
      expanded: (path) => path === '',
      renderedCount: new Map([['', rec.renderedCount]]),
      budget: BUDGET,
      cap: CAP,
    });
  }

  function expandNode(nodeEl, rec) {
    // Build the .jv-children fully DETACHED; the final appendChild and
    // attribute flip are the only live-DOM touches, so a throw mid-build
    // leaves the node exactly as it was.
    const childrenEl = document.createElement('div');
    childrenEl.classList.add('jv-children');
    // `top` is unused here: rows are appended into the node's own detached
    // .jv-children, which is attached whole at the end.
    const { added } = appendNodeRows(childrenEl, childWindow(scopedPlan(rec)), rec.segments, rec.value);
    rec.renderedCount += added;
    syncShowMore(childrenEl, nodeEl, rec);
    nodeEl.appendChild(childrenEl);
    nodeEl.setAttribute('data-collapsed', 'false');
  }

  function collapseNode(nodeEl, rec) {
    const childrenEl = nodeEl.querySelector('.jv-children');
    if (childrenEl) childrenEl.remove();
    rec.renderedCount = 0; // convention 1.8(4): re-expanding re-renders the first batch
    rec.showMoreBtn = null; // the button went with .jv-children
    nodeEl.setAttribute('data-collapsed', 'true');
  }

  // .jv-body carries exactly ONE direct child — the root node or the error
  // card. Clear by INDEX: element.children is a LIVE HTMLCollection in the
  // browser (no slice/iteration), so only children[0] is read.
  function clearBody() {
    while (bodyEl.children[0]) bodyEl.children[0].remove();
  }

  // FR-8: the one-time depth-200 notice. Only FULL-TREE render plans drive
  // it: the core's depth cap is relative to the value passed in, so a
  // per-container plan's `depthCapped` (scopedPlan) means "200 levels below
  // that container" and must not be surfaced. Inserted between the toolbar
  // and the tree body; once shown it is never re-shown or removed.
  function showDepthNotice() {
    if (noticeEl) return;
    const el = document.createElement('div');
    el.classList.add('jv-notice');
    el.textContent = DEPTH_NOTICE_TEXT; // static text — never JSON-derived
    rootEl.insertBefore(el, bodyEl);
    noticeEl = el;
  }

  // Full (re)render of the tree from the CACHED parsed value: one planRender
  // call with the given expansion predicate, rows[0] as the root node, the
  // remaining rows appended into the root's children. The predicate encodes
  // FR-4's default (depth < 3), FR-5's depth select (depth < N), expand-all
  // (always true), and collapse-all (always false); FR-8's cap + budget are
  // in force from the first op.
  //
  // Detached build, atomic commit: the replacement root is built fully
  // DETACHED (the plan, the root element, and its child window into the
  // detached root's own .jv-children — all existing machinery works on a
  // detached tree, see expandNode). clearBody + appendChild are the ONLY
  // live-DOM touches, so a throw mid-build leaves the PREVIOUS tree
  // exactly as it was.
  function renderTree(expanded) {
    const plan = window.JSONView.planRender(parsed.value, {
      expanded,
      renderedCount: new Map(),
      budget: BUDGET,
      cap: CAP,
    });
    // The plan's non-enumerable `depthCapped` (SPECS §3) — captured up
    // front and consumed at the commit point below.
    const depthCapped = plan.depthCapped;
    const rootNode = createNodeElement(plan.rows[0], [], parsed.value);
    const childRows = plan.rows.slice(1);
    if (childRows.length > 0) {
      const rootRec = nodeData.get(rootNode);
      const rootChildren = childrenOf(rootNode);
      rootRec.renderedCount += appendNodeRows(rootChildren, childRows, [], parsed.value).added;
      syncShowMore(rootChildren, rootNode, rootRec);
    }
    // Commit — the only live-DOM touches of the whole operation. The
    // notice (FR-8) commits WITH the tree: a throw mid-build above must
    // not leave a notice for a tree that never replaced the old one.
    if (depthCapped) showDepthNotice();
    clearBody();
    bodyEl.appendChild(rootNode);
  }

  // The .jv-body content for the cached parse result: the default-depth
  // tree (FR-4) or the FR-10 error card. Re-render only — never a re-parse
  // (FR-3) and never a re-read of the body (FR-2).
  function renderBody() {
    if (parsed.ok) {
      // FR-4 default: rows through depth 3 (depth-3 containers present but
      // collapsed) — the state the depth select's default ('3') maps to.
      renderTree((path, depth) => depth < DEFAULT_DEPTH);
    } else {
      clearBody();
      bodyEl.appendChild(buildErrorCard(parsed.error));
    }
  }

  // --- user-gesture handlers ---------------------------------------------------

  function onToggle(nodeEl) {
    const rec = nodeData.get(nodeEl);
    if (nodeEl.getAttribute('data-collapsed') === 'true') {
      expandNode(nodeEl, rec);
    } else {
      collapseNode(nodeEl, rec);
    }
  }

  function onShowMore(nodeEl) {
    const rec = nodeData.get(nodeEl);
    const childrenEl = nodeEl.querySelector('.jv-children');
    if (!childrenEl) return; // the button only ever exists inside one
    // Build the next window DETACHED first — a throw leaves the live DOM
    // untouched.
    const staging = document.createElement('div');
    const { added, top } = appendNodeRows(staging, childWindow(scopedPlan(rec)), rec.segments, rec.value);
    // Commit: drop the OWN button (by reference — never a querySelector,
    // which would match a NESTED container's button in pre-order), move
    // the rows in, then relabel or remove. `top` is a plain array —
    // element.children is a live HTMLCollection in the browser (no
    // slice/iteration), so it is never read back off the DOM here.
    if (rec.showMoreBtn) {
      rec.showMoreBtn.remove();
      rec.showMoreBtn = null;
    }
    for (const el of top) childrenEl.appendChild(el);
    rec.renderedCount += added;
    syncShowMore(childrenEl, nodeEl, rec);
  }

  // --- FR-5 toolbar re-renders ---------------------------------------------------

  // Depth N: nodes at depth < N expanded — rows through depth N, with
  // depth-N nodes present but collapsed (spec delta 3b). FR-9: a depth
  // change also CLEARS the search (input, count, highlights) before the
  // re-render. The guard covers the error state, where the select is
  // disabled: the stub cannot emulate 'disabled' (a disabled select can
  // still dispatch there), in a real browser the guard is harmless.
  function onDepthChange() {
    if (!parsed.ok) return;
    clearSearch();
    renderTree((path, depth) => depth < Number(depthSelect.value));
  }

  // FR-5: every node expanded (subject to the FR-8 cap/budget). FR-9: a
  // full re-render detaches the highlighted rows, so the search UI state
  // — input, count, classes, nav state — is dropped with them: clear
  // BEFORE the re-render (the depth-change pattern, generalized to every
  // full re-render of the toolbar).
  function onExpandAll() {
    if (!parsed.ok) return;
    clearSearch();
    renderTree(() => true);
  }

  // FR-5: the root row stays visible, everything else collapsed. FR-9:
  // clear the search first — the full re-render detaches the highlighted
  // rows, dropping the search UI state with them (as in onExpandAll).
  function onCollapseAll() {
    if (!parsed.ok) return;
    clearSearch();
    renderTree(() => false);
  }

  // --- FR-9 search (200 ms debounce, additive expansion, navigation) ---------

  const DEBOUNCE_MS = 200; // FR-9 — the search runs 200 ms after input stops

  // Iterative pre-order walk of every element in the subtree (root
  // included) — an EXPLICIT stack, so untrusted depth must never overflow
  // the call stack. `visit(element)` for each element.
  function walkSubtree(root, visit) {
    const stack = [root];
    while (stack.length) {
      const el = stack.pop();
      visit(el);
      for (let i = el.children.length - 1; i >= 0; i -= 1) stack.push(el.children[i]);
    }
  }

  // The paths of every EXPANDED node (data-collapsed 'false') in the LIVE
  // tree, captured BEFORE the search re-render — the search's expansion is
  // additive (FR-9: it never collapses), so these must survive it.
  function captureExpandedPaths() {
    const expanded = new Set();
    walkSubtree(bodyEl.children[0], (el) => {
      // Host pages share the DOM: a foreign .jv-node-classed element a
      // hostile page injected into our tree has no record — skip it
      // instead of aborting the walk (the contained TypeError on
      // record.segments was the pre-fix behavior, with one spurious
      // 'search failed' log and the search never applied).
      const rec = nodeData.get(el);
      if (!rec) return;
      if (el.classList.contains('jv-node') && el.getAttribute('data-collapsed') === 'false') {
        expanded.add(window.JSONView.pathToString(rec.segments));
      }
    });
    return expanded;
  }

  // Every prefix of every match path — the match itself included, and the
  // EMPTY root path (a match under the root requires the root expanded) —
  // as pathToString strings: the match side of the additive expansion set.
  function matchAncestors(matches) {
    const ancestors = new Set();
    for (const path of matches) {
      for (let i = 0; i <= path.length; i += 1) {
        ancestors.add(window.JSONView.pathToString(path.slice(0, i)));
      }
    }
    return ancestors;
  }

  // The just-rendered tree, walked once: pathToString(segments) → the
  // node's .jv-row. The row is ALWAYS the node's first child (see
  // createNodeElement's append order), so no per-node query is needed.
  function rowPathMap() {
    const rowMap = new Map();
    walkSubtree(bodyEl, (el) => {
      // Same record guard as captureExpandedPaths: a host page can inject
      // record-less .jv-node-classed elements — skip them, never abort.
      const rec = nodeData.get(el);
      if (!rec) return;
      if (el.classList.contains('jv-node')) {
        rowMap.set(window.JSONView.pathToString(rec.segments), el.children[0]);
      }
    });
    return rowMap;
  }

  // Put the active-match class + scroll on `row` and set the 'k of N'
  // count (k and N come from the search state — never re-derived). FR-9:
  // when the core's depth cap truncated the search (the matches array's
  // non-enumerable `capped`), the count row appends the suffix; it clears
  // with the search (clearSearch empties the whole count).
  function activateRow(row) {
    row.classList.add('jv-match-active');
    row.scrollIntoView();
    countEl.textContent =
      `${search.rendered[search.active].k} of ${search.matches.length}` +
      (search.matches.capped === true ? DEPTH_LIMITED_SUFFIX : '');
  }

  // FR-9: the search over the CACHED parsed value — never a re-parse
  // (FR-3), never a re-read of the body (FR-2). `matches` may carry the
  // core's non-enumerable `capped` marker (convention 1.8(2)) when the
  // core's depth-200 cap truncates the search; its one-time notice has no
  // C6 owner (open C5 watch item) — .length and iteration are unaffected,
  // so there is nothing to handle here.
  function runSearch(query) {
    if (!parsed.ok) return; // error state: the search controls are disabled
    const matches = window.JSONView.findMatches(parsed.value, query);
    if (matches.length === 0) {
      // No matches (the empty query included): one clear path for every
      // "no active search" outcome. UNPINNED choice: a non-empty query
      // with zero hits also clears the input. No re-render — the tree is
      // unchanged, so any earlier expansion simply stays.
      clearSearch();
      return;
    }
    // Capture what the LIVE tree has expanded, re-render with the ADDITIVE
    // predicate (pre-expanded ∪ match ancestors — the search never
    // collapses), then map the FRESH tree's rows.
    const preExpanded = captureExpandedPaths();
    const ancestors = matchAncestors(matches);
    renderTree((path) => preExpanded.has(path) || ancestors.has(path));
    const rowMap = rowPathMap();
    // k = the 1-based index in the FULL matches list: rendered is NOT
    // always a contiguous prefix of it (per-container cap windows, budget
    // skips), so k must never come from the position within rendered.
    const rendered = matches
      .map((path, i) => ({ row: rowMap.get(window.JSONView.pathToString(path)), k: i + 1 }))
      .filter((entry) => entry.row);
    if (rendered.length === 0) {
      clearSearch(); // matches exist but none is renderable — same as zero
      return;
    }
    search = { matches, rendered, active: 0 };
    for (const entry of rendered) entry.row.classList.add('jv-match');
    activateRow(rendered[0].row); // first match active — '1 of N'
  }

  // FR-9 navigation: cycle the active match among the RENDERED matches
  // only — the unrendered ones have no row to activate. Bounded modulo
  // arithmetic — one O(1) step, no loop: a step past the last rendered
  // match wraps immediately to the first in-DOM match.
  function step(dir) {
    if (!search) return;
    const n = search.rendered.length;
    const next = (search.active + dir + n) % n;
    search.rendered[search.active].row.classList.remove('jv-match-active');
    search.active = next;
    activateRow(search.rendered[next].row);
  }

  // FR-9 clearing: remove the highlights the CURRENT search tracks (class
  // ops only — a tracked row may already be detached, in which case the op
  // is a no-op for the live DOM) and reset the search UI (input, count,
  // state). Deliberately NO re-render: the expansion caused by the search
  // is not reverted (FR-9).
  function clearSearch() {
    if (search) {
      for (const entry of search.rendered) {
        entry.row.classList.remove('jv-match');
        entry.row.classList.remove('jv-match-active');
      }
    }
    countEl.textContent = '';
    searchEl.value = '';
    search = null;
  }

  // FR-9 input: every 'input' event re-arms the 200 ms debounce — the
  // pending timer is cleared and re-scheduled, so a burst settles into
  // exactly ONE run. window.setTimeout is called DYNAMICALLY (the debounce
  // test installs a counting wrapper there before load), and the callback
  // reads the input at FIRE time — the settled value.
  function onSearchInput() {
    if (!parsed.ok) return; // error state: the input is disabled
    if (searchTimer !== null) window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      searchTimer = null;
      // A debounced callback is a handler too (PLANS §1.5): its own
      // try/catch, one static-prefix log, the toolbar left responsive.
      try {
        runSearch(searchEl.value);
      } catch (err) {
        logError('search failed', err);
      }
    }, DEBOUNCE_MS);
  }

  // FR-9 keyboard, attached on the search input ITSELF (the test stub has
  // no event bubbling — a document-level listener would be unreachable
  // from the input; the input level is correct in a real browser too):
  // ↓/Enter advance, ↑/Shift+Enter go back (step wraps both ways), Esc
  // clears the input, the count, and the highlights (the expansion stays).
  function onSearchKey(event) {
    if (!parsed.ok) return; // error state: the input is disabled
    if (event.key === 'Escape') {
      clearSearch();
    } else if (event.key === 'ArrowDown' || (event.key === 'Enter' && !event.shiftKey)) {
      step(1);
    } else if (event.key === 'ArrowUp' || (event.key === 'Enter' && event.shiftKey)) {
      step(-1);
    }
  }

  // --- FR-6 view state machine (tree | error | raw) ----------------------------

  // The raw view shows the original (Safari) body again, offset below the
  // toolbar (FR-6 v0.6); the toolbar stays. Both entry points — the
  // toolbar toggle and the error card's View raw — funnel here, so the
  // toolbar label always stays in sync.
  function showRaw() {
    rootEl.setAttribute('data-state', 'raw');
    view = 'raw';
    // Restore the body's ORIGINAL inline display (captured at entry) — do
    // not delete the declaration; a host page's inline style is not ours to
    // erase.
    document.body.style.display = originalBodyDisplay;
    // FR-6 (v0.6): offset the restored body below the viewport-pinned
    // toolbar. MEASURED, so a wrapped toolbar (narrow viewport) is
    // handled; the original value was captured at entry and showTree
    // restores it. The .jv-body hiding is CSS-only, keyed on
    // data-state="raw" — no inline display write here (that desync is the
    // bug this fixes).
    document.body.style.paddingTop = toolbarEl.getBoundingClientRect().height + 'px';
    toggleViewBtn.textContent = 'Show tree';
  }

  // Back to the extension view, re-rendered in the DEFAULT state (FR-6,
  // convention 1.8(5) — "depth 3, no search active", so a running search
  // is cleared) from the CACHED parsed value — never a re-parse, never a
  // re-read of the body — or the error card when parsing failed (the state
  // is terminal in v1). The body's padding-top returns to its captured
  // original, undoing showRaw's toolbar offset.
  function showTree() {
    const state = parsed.ok ? 'tree' : 'error';
    rootEl.setAttribute('data-state', state);
    view = state;
    depthSelect.value = String(DEFAULT_DEPTH); // 1.8(5) — the select mirrors the default re-render
    clearSearch(); // FR-6: the default state has no search active
    renderBody();
    document.body.style.display = 'none';
    // FR-6 (v0.6): mirror of showRaw's offset — restore the body's
    // ORIGINAL inline padding-top (captured at entry); a host page's
    // inline style is not ours to erase.
    document.body.style.paddingTop = originalBodyPaddingTop;
    toggleViewBtn.textContent = 'Show raw';
  }

  function onToggleView() {
    if (view === 'raw') showTree();
    else showRaw();
  }

  // --- entry (FR-1 gate, FR-2 extraction, FR-4 envelope, FR-10 card) -----------

  // FR-10 error card (SPECS §5, convention 1.8(3)): engine text via
  // textContent only, so markup in error.message stays inert.
  function buildErrorCard(error) {
    const card = document.createElement('div');
    card.classList.add('jv-error-card');

    const title = document.createElement('div');
    title.classList.add('jv-error-title');
    title.textContent = 'Not valid JSON';
    card.appendChild(title);

    const message = document.createElement('div');
    message.classList.add('jv-error-message');
    message.textContent = error.message;
    card.appendChild(message);

    if (error.position) {
      const position = document.createElement('div');
      position.classList.add('jv-error-position');
      position.textContent = `line ${error.position.line}, column ${error.position.column}`;
      card.appendChild(position);
    }

    const viewRaw = document.createElement('button');
    viewRaw.classList.add('jv-view-raw');
    viewRaw.textContent = 'View raw';
    viewRaw.addEventListener('click', safeHandler('view raw failed', showRaw));
    card.appendChild(viewRaw);

    return card;
  }

  // The whole UI, built DETACHED: #jv-root[data-state] > header.jv-toolbar
  // (the full §5 control set) + main.jv-body (the root tree node, or the
  // error card). Only attached by the entry — and only then is the original
  // body hidden (FR-4).
  function buildRoot() {
    rootEl = document.createElement('div');
    rootEl.setAttribute('id', 'jv-root');
    rootEl.setAttribute('data-state', parsed.ok ? 'tree' : 'error');

    const header = document.createElement('header');
    header.classList.add('jv-toolbar');
    buildToolbar(header);
    rootEl.appendChild(header);

    bodyEl = document.createElement('main');
    bodyEl.classList.add('jv-body');
    rootEl.appendChild(bodyEl);

    renderBody();
    return rootEl;
  }

  // Entry: FR-1 gate (zero footprint on non-JSON pages) → FR-2 one-time
  // extraction → FR-3 defensive parse → build detached → attach → hide the
  // body. FR-4 envelope: on any error, remove a partially attached UI,
  // restore the body, log exactly one prefixed error, and exit.
  function entry() {
    // Gate BEFORE any footprint: a non-JSON page (or a missing core) gets
    // no DOM, no console, no state.
    if (!window.JSONView || !window.JSONView.isJsonContentType(document.contentType)) {
      return;
    }
    try {
      // Capture BEFORE hiding: the `|| ''` because the stub's unset
      // property is undefined while a real browser reports ''.
      originalBodyDisplay = document.body.style.display || '';
      originalBodyPaddingTop = document.body.style.paddingTop || '';
      rawText = document.body.textContent; // FR-2 — the one and only read
      parsed = window.JSONView.parseSafe(rawText);
      view = parsed.ok ? 'tree' : 'error';
      document.documentElement.appendChild(buildRoot());
      document.body.style.display = 'none'; // only after successful attach
    } catch (err) {
      // The owned reference, not a page-wide query (on a hostile page the
      // selector could resolve to a host element); guard both cleanups.
      if (rootEl && rootEl.parentNode) rootEl.remove();
      if (document.body) document.body.style.display = originalBodyDisplay;
      logError('failed to activate', err);
    }
  }

  entry();
})();
