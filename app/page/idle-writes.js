/* Writes that change nothing cost nothing.
   The page repaints its chrome (header, status words, composer chips, terminal and file switches, tab badges...) on every poll, and most
   of those paints write the value an element already has. A browser still treats such a write as a change: setting the same text replaces
   the text node (a layout), setting the same hidden/title/aria value dirties style. On a long chat (tens of thousands of nodes) that was
   ~9 style recalcs and ~3 layouts a second while the page sat idle (perf_reading_e2e_test.ts, idle CPU).
   This file makes the common setters skip a write whose value is already there. Nothing else changes: a write that changes the value
   goes through as before. Loaded first, so every module's paint gets it. */
(function (root) {
  'use strict';
  if (!root || !root.Node || root.__aibIdleWrites) return;
  root.__aibIdleWrites = true;
  const wrap = (proto, name, same) => {
    const d = Object.getOwnPropertyDescriptor(proto, name);
    if (!d || !d.set || !d.get || !d.configurable) return;
    Object.defineProperty(proto, name, {
      configurable: true,
      enumerable: d.enumerable,
      get: d.get,
      set(v) {
        if (!same(this, v)) d.set.call(this, v);
      },
    });
  };
  // textContent: only when the node holds exactly that one text (or nothing, for '')
  wrap(root.Node.prototype, 'textContent', (el, v) => {
    if (el.nodeType !== 1) return false;
    const s = v == null ? '' : String(v),
      first = el.firstChild;
    if (s === '') return !first;
    return !!first && first === el.lastChild && first.nodeType === 3 && first.data === s;
  });
  const E = root.Element && root.Element.prototype;
  if (E) {
    const setAttribute = E.setAttribute;
    E.setAttribute = function (name, value) {
      if (arguments.length === 2 && typeof this.getAttribute === 'function' && this.getAttribute(name) === String(value)) return;
      return setAttribute.apply(this, arguments);
    };
    wrap(E, 'className', (el, v) => el.className === String(v));
  }
  const H = root.HTMLElement && root.HTMLElement.prototype;
  if (H) {
    wrap(H, 'hidden', (el, v) => el.hidden === !!v);
    wrap(H, 'title', (el, v) => el.title === String(v));
    wrap(H, 'tabIndex', (el, v) => el.tabIndex === Math.trunc(Number(v)));
  }
  // classList.add/remove/toggle with nothing to change still rewrites the class attribute
  const T = root.DOMTokenList && root.DOMTokenList.prototype;
  if (T) {
    const add = T.add, remove = T.remove, toggle = T.toggle;
    T.add = function (...t) {
      if (t.every((x) => this.contains(x))) return;
      return add.apply(this, t);
    };
    T.remove = function (...t) {
      if (!t.some((x) => this.contains(x))) return;
      return remove.apply(this, t);
    };
    T.toggle = function (t, force) {
      if (force !== undefined && this.contains(t) === !!force) return !!force;
      return toggle.apply(this, arguments);
    };
  }
  for (const C of ['HTMLButtonElement', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLTextAreaElement'])
    if (root[C]) wrap(root[C].prototype, 'disabled', (el, v) => el.disabled === !!v);
  for (const C of ['HTMLInputElement', 'HTMLTextAreaElement'])
    if (root[C]) wrap(root[C].prototype, 'placeholder', (el, v) => el.placeholder === String(v));
})(typeof window !== 'undefined' ? window : undefined);
