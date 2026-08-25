// tests/helpers/dom-stub.js — minimal, zero-dependency DOM shim for the
// content-script tests (C4+). TEST-ONLY: nothing under extension/ references
// it. Keep under ~200 lines; extend only when a test needs it (PLANS §1.6).
//
// Selector grammar — the only forms querySelector(All) accepts:
//   #id · .class · tag (case-insensitive) · tag.class... (in that order)
//   A B — one descendant level: B is a descendant (any depth) of an A
// Document (pre-order) results. No `>`, no attribute selectors, no comma
// lists — tests must avoid those.
//
// Simplifications vs. a real DOM (intentional, YAGNI):
//   - textContent: plain string property; setting it does NOT clear children.
//   - No event bubbling: dispatch()/click() fire only that element's listeners.
//   - Element.querySelector(All) matches descendants only (like real DOM);
//     document queries include documentElement.
//   - Timers never fire alone: w.setTimeout records { fn, ms }; w.flushTimers()
//     runs all pending callbacks in scheduling order (incl. those scheduled
//     during the flush) and clears them.
//   - scrollIntoView() records the element: on the creating window's scrollLog
//     array, or the module-level scrollLog export for bare createElement() els.
//   - getBoundingClientRect() reads el._rect ({ width, height }, default
//     zero) — tests set _rect to simulate a measured layout.

'use strict';

const moduleScrollLog = []; // scrollIntoView calls from window-less elements

// Call-recording console; swap into globalThis.console around a content-script load.
function createConsole() {
  const calls = [];
  const record = (name) => (...args) => calls.push([name, args]);
  return { calls, log: record('log'), warn: record('warn'), error: record('error') };
}

// --- selectors (shared by Document and Element) ---------------------------

// Parse one atomic selector (#id, .class, tag, tag.class...) into a matcher.
function parseAtom(sel) {
  const s = sel.trim();
  if (s[0] === '#') {
    const id = s.slice(1);
    if (!/^[\w-]+$/.test(id)) throw new Error('dom-stub: bad id selector: ' + sel);
    return (el) => el.getAttribute('id') === id;
  }
  const m = s.match(/^([a-zA-Z][a-zA-Z0-9]*|)((?:\.[\w-]+)*)$/);
  if (!m) throw new Error('dom-stub: unsupported selector: ' + sel);
  const tag = m[1] ? m[1].toUpperCase() : null;
  const classes = m[2] ? m[2].split('.').filter(Boolean) : [];
  return (el) =>
    (tag === null || el.tagName === tag) && classes.every((c) => el.classList.contains(c));
}

// True if el has a strict ancestor matching atom, stopping at limit (inclusive).
function hasAncestor(el, atom, limit) {
  let p = el.parent;
  while (p) {
    if (atom(p)) return true;
    if (p === limit) return false;
    p = p.parent;
  }
  return false;
}

// Pre-order (document order) nodes of root's subtree.
function eachDescendant(root, includeRoot) {
  const nodes = [];
  const stack = includeRoot ? [root] : root.children.slice().reverse();
  while (stack.length) {
    const el = stack.pop();
    nodes.push(el);
    for (let i = el.children.length - 1; i >= 0; i--) stack.push(el.children[i]);
  }
  return nodes;
}

function selectAll(candidates, ancestorLimit, sel) {
  const parts = sel.trim().split(/\s+/);
  if (parts.length > 2) throw new Error('dom-stub: one descendant level max: ' + sel);
  const atoms = parts.map(parseAtom);
  if (atoms.length === 1) return candidates.filter(atoms[0]);
  return candidates.filter((el) => atoms[1](el) && hasAncestor(el, atoms[0], ancestorLimit));
}

// --- elements ---------------------------------------------------------------

// classList backed by the `class` attribute (single source of truth).
function makeClassList(el) {
  const read = () => (el.attributes.class || '').split(/\s+/).filter(Boolean);
  const write = (names) =>
    (names.length ? el.setAttribute('class', names.join(' ')) : el.removeAttribute('class'));
  const add = (...names) => {
    const set = new Set([...read(), ...names]);
    write([...set]);
  };
  const remove = (...names) => write(read().filter((n) => !new Set(names).has(n)));
  const contains = (name) => read().includes(name);
  const toggle = (name) => {
    const had = contains(name);
    if (had) remove(name); else add(name);
    return !had;
  };
  return { add, remove, contains, toggle };
}

function makeEl(win, tagName) {
  const el = {
    tagName: String(tagName).toUpperCase(),
    parent: null, // null while detached
    children: [],
    textContent: '', // plain property: setting it does NOT clear children
    style: {},
    attributes: {},
    _win: win,
    _listeners: {},
  };
  el.classList = makeClassList(el);
  // Real-DOM alias for the .parent link (PLANS §1.6 — the FR-12 row
  // handler walks parentNode; the stub mirrors it as a getter).
  Object.defineProperty(el, 'parentNode', { get: () => el.parent });
  el.setAttribute = (name, value) => { el.attributes[name] = String(value); };
  el.getAttribute = (name) => (name in el.attributes ? el.attributes[name] : null);
  el.hasAttribute = (name) => name in el.attributes;
  el.removeAttribute = (name) => { delete el.attributes[name]; };
  el.appendChild = (child) => {
    if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1);
    child.parent = el;
    el.children.push(child);
    return child;
  };
  el.insertBefore = (child, ref) => {
    if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1);
    child.parent = el;
    if (ref) {
      const i = el.children.indexOf(ref);
      if (i < 0) throw new Error('dom-stub: insertBefore reference is not a child');
      el.children.splice(i, 0, child);
    } else {
      el.children.push(child);
    }
    return child;
  };
  el.remove = () => {
    const p = el.parent;
    if (p) p.children.splice(p.children.indexOf(el), 1);
    el.parent = null;
  };
  el.addEventListener = (type, fn) => { (el._listeners[type] || (el._listeners[type] = [])).push(fn); };
  el.removeEventListener = (type, fn) => {
    const arr = el._listeners[type];
    if (arr) {
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    }
  };
  // Synchronous dispatch to this element's own listeners (no bubbling); event = { type, target, ...extra }.
  el.dispatch = (type, extra) => {
    const event = { type, target: el, ...extra };
    (el._listeners[type] || []).slice().forEach((fn) => fn(event));
    return event;
  };
  el.click = () => el.dispatch('click');
  el.scrollIntoView = () => { (win ? win.scrollLog : moduleScrollLog).push(el); };
  el.getBoundingClientRect = () => {
    const r = el._rect || { width: 0, height: 0 };
    return { top: 0, left: 0, right: r.width, bottom: r.height, width: r.width, height: r.height };
  };
  el.querySelectorAll = (sel) => selectAll(eachDescendant(el, false), el, sel);
  el.querySelector = (sel) => el.querySelectorAll(sel)[0] || null;
  return el;
}

// --- document & window --------------------------------------------------------

function createDocument(win) {
  const documentElement = makeEl(win, 'html');
  const body = makeEl(win, 'body');
  documentElement.appendChild(body);
  const doc = {
    documentElement,
    body,
    contentType: '', // plain settable string property
    createElement: (tagName) => makeEl(win, tagName),
  };
  doc.querySelectorAll = (sel) => selectAll(eachDescendant(documentElement, true), documentElement, sel);
  doc.querySelector = (sel) => doc.querySelectorAll(sel)[0] || null;
  return doc;
}

function createWindow() {
  const win = { scrollLog: [] }; // elements that called scrollIntoView()
  const pending = new Map(); // id → { fn, ms }; Map keeps scheduling order
  let nextId = 1;
  win.setTimeout = (fn, ms = 0) => {
    const id = nextId++;
    pending.set(id, { fn, ms });
    return id;
  };
  win.clearTimeout = (id) => { pending.delete(id); };
  // Drain all pending timers in scheduling order (incl. ones scheduled during the flush).
  win.flushTimers = () => {
    let guard = 0;
    while (pending.size) {
      const [id, t] = pending.entries().next().value;
      pending.delete(id);
      if (++guard > 10000) throw new Error('dom-stub: flushTimers: >10000 callbacks (loop?)');
      t.fn();
    }
  };
  win.document = createDocument(win);
  win.navigator = {}; // tests set win.navigator.clipboard as needed
  return win;
}

module.exports = {
  createWindow,
  createElement: (tagName) => makeEl(null, tagName), // window-less; scrolls → scrollLog
  createConsole,
  scrollLog: moduleScrollLog,
};
