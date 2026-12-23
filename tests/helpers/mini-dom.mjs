// 够用就好的假 DOM：给界面小模块做单元测试，不引入新的依赖。
// 只支持这些模块真正用到的部分：增删节点、属性、事件、简单选择器（标签、#id、.class、[属性]、:not()、逗号）。

function matchesOne(node, selector) {
  let rest = selector.trim();
  const not = [];
  rest = rest.replace(/:not\(([^()]*)\)/g, (_, inner) => { not.push(inner); return ''; });
  if (not.some((inner) => matchesOne(node, inner))) return false;
  if (rest === ':disabled') return Boolean(node.disabled);
  const parts = rest.match(/^[a-z][a-z0-9-]*|#[\w-]+|\.[\w-]+|\[[^\]]+\]/gi) || [];
  return parts.length > 0 && parts.every((part) => {
    if (part[0] === '#') return node.id === part.slice(1);
    if (part[0] === '.') return node.classList.contains(part.slice(1));
    if (part[0] === '[') {
      const [, name, value] = part.match(/^\[([\w-]+)(?:="?([^"\]]*)"?)?\]$/);
      const actual = node.getAttribute(name);
      return actual !== null && (value === undefined || actual === value);
    }
    return node.tagName === part.toUpperCase();
  });
}
const matches = (node, selector) => selector.split(',').some((one) => matchesOne(node, one));

class MiniNode {
  constructor(doc, tag) {
    Object.assign(this, { ownerDocument: doc, tagName: tag.toUpperCase(), children: [], parentElement: null, attributes: new Map(), listeners: new Map(), style: { setProperty(name, value) { this[name] = value; } }, disabled: false, hidden: false, id: '', offsetWidth: 180, offsetHeight: 120, scrollTop: 0 });
    this.own = '';
    const node = this, classes = new Set();
    this.classList = { add: (...n) => n.forEach((c) => classes.add(c)), remove: (...n) => n.forEach((c) => classes.delete(c)), contains: (c) => classes.has(c), toggle(c, on = !classes.has(c)) { if (on) classes.add(c); else classes.delete(c); return on; } };
    Object.defineProperty(this, 'className', { get: () => [...classes].join(' '), set(value) { classes.clear(); String(value).split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); } });
    this.dataset = new Proxy({}, {
      get: (_, key) => node.getAttribute(`data-${String(key).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`) ?? undefined,
      set: (_, key, value) => { node.setAttribute(`data-${String(key).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, value); return true; }
    });
  }
  get textContent() { return this.children.length ? this.children.map((c) => c.textContent).join('') : this.own; }
  set textContent(value) { this.children = []; this.own = String(value); }
  get firstElementChild() { return this.children[0] || null; }
  get childElementCount() { return this.children.length; }
  get isConnected() { return this === this.ownerDocument.body || Boolean(this.parentElement?.isConnected); }
  getAttribute(name) { if (name === 'hidden') return this.hidden ? '' : null; if (name === 'id') return this.id || null; return this.attributes.has(name) ? this.attributes.get(name) : null; }
  setAttribute(name, value) { if (name === 'id') this.id = String(value); this.attributes.set(name, String(value)); }
  append(...nodes) { for (const node of nodes) { node.parentElement = this; this.children.push(node); } }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  contains(node) { for (let at = node; at; at = at.parentElement) if (at === this) return true; return false; }
  closest(selector) { for (let at = this; at; at = at.parentElement) if (matches(at, selector)) return at; return null; }
  *walk() { for (const child of this.children) { yield child; yield* child.walk(); } }
  querySelectorAll(selector) { return [...this.walk()].filter((node) => matches(node, selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  getClientRects() { for (let at = this; at; at = at.parentElement) if (at.hidden) return []; return [{}]; }
  focus() { this.ownerDocument.activeElement = this; }
  addEventListener(type, run) { this.listeners.set(type, [...(this.listeners.get(type) || []), run]); }
  /** 派发事件：先自己，再一路冒泡到 document。 */
  emit(type, event = {}) {
    const full = { type, target: this, currentTarget: this, defaultPrevented: false, stopped: false, timeStamp: 0, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, ...event };
    for (let at = this; at && !full.stopped; at = at.parentElement) { full.currentTarget = at; for (const run of at.listeners.get(type) || []) run(full); if (type === 'click' && at === this && !this.disabled) this.onclick?.(full); }
    if (!full.stopped) for (const run of this.ownerDocument.listeners.get(type) || []) run(full);
    return full;
  }
  click() { if (!this.disabled) this.emit('click'); }
}

/** tree：{ tag, id, class, hidden, data: {}, children: [] } 的嵌套描述。返回 { doc, win }。 */
export function miniDom(tree, { phone = false, width = 1440, height = 900 } = {}) {
  const doc = { listeners: new Map(), activeElement: null, addEventListener(type, run) { doc.listeners.set(type, [...(doc.listeners.get(type) || []), run]); } };
  doc.createElement = (tag) => new MiniNode(doc, tag);
  doc.body = doc.createElement('body');
  doc.activeElement = doc.body;
  const build = ({ tag = 'div', id, class: name, hidden = false, data = {}, children = [] }) => {
    const node = doc.createElement(tag);
    if (id) node.id = id;
    if (name) node.className = name;
    node.hidden = hidden;
    for (const [key, value] of Object.entries(data)) node.dataset[key] = value;
    node.append(...children.map(build));
    return node;
  };
  doc.body.append(...tree.map(build));
  doc.getElementById = (id) => [...doc.body.walk()].find((node) => node.id === id) || null;
  doc.querySelectorAll = (selector) => doc.body.querySelectorAll(selector);
  doc.querySelector = (selector) => doc.body.querySelector(selector);
  const listeners = new Map();
  const win = { innerWidth: width, innerHeight: height, matchMedia: () => ({ matches: phone }), addEventListener: (type, run) => listeners.set(type, [...(listeners.get(type) || []), run]), emit: (type) => (listeners.get(type) || []).forEach((run) => run({ type })) };
  return { doc, win };
}
