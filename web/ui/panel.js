// 侧栏与底部抽屉：同一块面板、三页内容（小鱼、一条鱼、布景）。
// 电脑上贴在玻璃左侧，手机上从底部升起，可以按住往下拖走。只管显示，不读写存档。
const LABELS = { list: '小鱼', fish: '小鱼的近况', decor: '布景' };

export function createPanel({ doc = document, win = window, onChange = () => {} } = {}) {
  const panel = doc.getElementById('panel'), grip = doc.getElementById('panel-grip');
  const pages = [...panel.querySelectorAll('[data-panel]')];
  const toggles = ['panel-button', 'panel-button-phone', 'decor-library-button'].map((id) => doc.getElementById(id)).filter(Boolean);
  const phone = win.matchMedia('(max-width: 699px)');
  let page = 'list', open = false, returnFocus = null;

  function sync() {
    for (const node of pages) node.hidden = node.dataset.panel !== page;
    panel.dataset.page = page;
    panel.setAttribute('aria-label', LABELS[page]);
    panel.hidden = !open;
    for (const node of toggles) node.setAttribute('aria-expanded', String(open));
    onChange({ open, page, phone: phone.matches });
  }

  /** 打开到某一页。focus：由键盘或列表触发时，把焦点带进来。 */
  function show(next = page, { focus = false } = {}) {
    if (!open && !panel.contains(doc.activeElement)) returnFocus = doc.activeElement;
    const moved = page !== next;
    page = next;
    open = true;
    sync();
    if (moved) for (const body of panel.querySelectorAll('.page-body')) body.scrollTop = 0;
    if (focus) panel.querySelector('.page:not([hidden]) :is(.back-button, .fish-card, button):not([hidden]):not(:disabled)')?.focus({ preventScroll: true });
  }

  function close({ restore = true } = {}) {
    if (!open) return;
    const inside = panel.contains(doc.activeElement);
    open = false;
    panel.style.transform = '';
    sync();
    if (!inside || !restore) return;
    const target = returnFocus?.isConnected && !returnFocus.disabled && returnFocus.getClientRects().length ? returnFocus : doc.getElementById('tank');
    target?.focus({ preventScroll: true });
  }

  // 抽屉：抓着顶上那一条往下拖。拖过三成，或者甩得够快，就收起来。
  let drag = null;
  function start(event) {
    if (!phone.matches || !open || (event.target.closest('button, input, select') && event.currentTarget !== grip)) return;
    drag = { id: event.pointerId, y: event.clientY, at: event.timeStamp, moved: 0, speed: 0 };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    panel.classList.add('is-dragging');
  }
  function move(event) {
    if (!drag || drag.id !== event.pointerId) return;
    const moved = Math.max(0, event.clientY - drag.y);
    drag.speed = (moved - drag.moved) / Math.max(1, event.timeStamp - drag.at);
    drag.moved = moved; drag.at = event.timeStamp;
    panel.style.transform = `translateY(${moved}px)`;
  }
  function end(event) {
    if (!drag || drag.id !== event.pointerId) return;
    const { moved, speed } = drag;
    drag = null;
    panel.classList.remove('is-dragging');
    if (event.type !== 'pointercancel' && (moved > panel.offsetHeight * 0.3 || (speed > 0.6 && moved > 24))) close({ restore: false });
    else panel.style.transform = '';
  }
  for (const handle of [grip, ...panel.querySelectorAll('.page-head')]) {
    handle.addEventListener('pointerdown', start);
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  }
  for (const button of panel.querySelectorAll('[data-panel-close]')) button.addEventListener('click', () => close());

  return {
    show, close,
    toggle(next = 'list') { if (open && page === next) close(); else show(next, { focus: true }); },
    get open() { return open; },
    get page() { return page; },
    get isPhone() { return phone.matches; }
  };
}
