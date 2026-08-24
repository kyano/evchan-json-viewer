// EVChan JSON Viewer — content script (C4: activation gate, tree rendering,
// error card). FR-1, FR-2, FR-4, FR-8 (DOM side), FR-10, SPECS §5.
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

  // Closure state (PLANS §1.5):
  //   rawText  — FR-2 raw response text, extracted exactly once.
  //   parsed   — cached parseSafe result; never re-parsed.
  //   view     — current view: 'tree' | 'error' | 'raw' (C5's toggle reads it).
  //   nodeData — per-node typed state: .jv-node element →
  //              { segments, value, renderedCount, showMoreBtn }.
  let rawText = '';
  let parsed = null;
  let view = 'tree';
  const nodeData = new WeakMap();
  // Structural refs to the extension UI, set once by buildRoot.
  let rootEl = null;
  let bodyEl = null;

  // --- error handling (FR-4) -------------------------------------------------

  // One static-prefix console.error per failure — the engine's err.message
  // only; never raw response text, parsed values, or stack traces.
  function logError(detail, err) {
    const message = err && typeof err.message === 'string' ? err.message : 'unknown error';
    console.error(`${ERROR_PREFIX} ${detail}`, message);
  }

  // Per-handler isolation: every user-gesture handler gets its own
  // try/catch. Handlers build DOM detached and commit at the end, so a
  // throw cannot leave a half-built element attached or the toolbar
  // unresponsive.
  function safeHandler(detail, fn) {
    return function () {
      try {
        fn();
      } catch (err) {
        logError(detail, err);
      }
    };
  }

  // --- small pure helpers ----------------------------------------------------

  function isContainerRow(row) {
    return row.type === 'object' || row.type === 'array';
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
      if (row.leaf.truncated) valueEl.classList.add('jv-truncated');
      rowEl.appendChild(valueEl);
    }
    // Empty in C4; per-node copy actions are wired in C6.
    const actionsEl = document.createElement('span');
    actionsEl.classList.add('jv-actions');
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

  // FR-6, C4 direction only ('Show tree' lands in C5): the raw view shows
  // the original (Safari) body again; the toolbar stays.
  function onShowRaw() {
    rootEl.setAttribute('data-state', 'raw');
    view = 'raw';
    document.body.style.display = '';
    bodyEl.style.display = 'none';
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
    viewRaw.addEventListener('click', safeHandler('view raw failed', onShowRaw));
    card.appendChild(viewRaw);

    return card;
  }

  // The whole UI, built DETACHED: #jv-root[data-state] > header.jv-toolbar
  // (brand only — the toolbar controls land in C5) + main.jv-body (the root
  // tree node, or the error card). Only attached by the entry — and only
  // then is the original body hidden (FR-4).
  function buildRoot() {
    rootEl = document.createElement('div');
    rootEl.setAttribute('id', 'jv-root');
    rootEl.setAttribute('data-state', parsed.ok ? 'tree' : 'error');

    const header = document.createElement('header');
    header.classList.add('jv-toolbar');
    const brand = document.createElement('span');
    brand.classList.add('jv-brand');
    brand.textContent = 'EVChan JSON Viewer';
    header.appendChild(brand);
    rootEl.appendChild(header);

    bodyEl = document.createElement('main');
    bodyEl.classList.add('jv-body');
    rootEl.appendChild(bodyEl);

    if (parsed.ok) {
      // FR-4 default: rows through depth 3 (depth-3 containers present but
      // collapsed), FR-8 cap + budget in force from the first op.
      const plan = window.JSONView.planRender(parsed.value, {
        expanded: (path, depth) => depth < DEFAULT_DEPTH,
        renderedCount: new Map(),
        budget: BUDGET,
        cap: CAP,
      });
      const rootRow = plan.rows[0];
      const rootNode = createNodeElement(rootRow, [], parsed.value);
      bodyEl.appendChild(rootNode);
      const childRows = plan.rows.slice(1);
      if (childRows.length > 0) {
        const rootRec = nodeData.get(rootNode);
        const rootChildren = childrenOf(rootNode);
        rootRec.renderedCount += appendNodeRows(rootChildren, childRows, [], parsed.value).added;
        syncShowMore(rootChildren, rootNode, rootRec);
      }
    } else {
      bodyEl.appendChild(buildErrorCard(parsed.error));
    }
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
      rawText = document.body.textContent; // FR-2 — the one and only read
      parsed = window.JSONView.parseSafe(rawText);
      view = parsed.ok ? 'tree' : 'error';
      document.documentElement.appendChild(buildRoot());
      document.body.style.display = 'none'; // only after successful attach
    } catch (err) {
      // The owned reference, not a page-wide query (on a hostile page the
      // selector could resolve to a host element); guard both cleanups.
      if (rootEl && rootEl.parentNode) rootEl.remove();
      if (document.body) document.body.style.display = '';
      logError('failed to activate', err);
    }
  }

  entry();
})();
