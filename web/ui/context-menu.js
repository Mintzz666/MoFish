// 右键菜单（触屏上是长按）。菜单里的每一项在别处都有入口，这里只是更顺手的近路。
export function createContextMenu({ doc = document, win = window } = {}) {
  const menu = doc.getElementById('context-menu');
  let returnFocus = null;

  function close({ restore = true } = {}) {
    if (menu.hidden) return;
    menu.hidden = true;
    menu.replaceChildren();
    if (restore && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    returnFocus = null;
  }

  /** items：{ label, hint, danger, disabled, run }，或字符串 '-' 表示分隔线。 */
  function open(x, y, items) {
    close({ restore: false });
    returnFocus = doc.activeElement;
    for (const item of items) {
      if (item === '-') { menu.append(doc.createElement('hr')); continue; }
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = `menu-item${item.danger ? ' danger' : ''}`;
      button.setAttribute('role', 'menuitem');
      button.disabled = Boolean(item.disabled);
      const label = doc.createElement('span');
      label.textContent = item.label;
      button.append(label);
      if (item.hint) { const hint = doc.createElement('kbd'); hint.textContent = item.hint; button.append(hint); }
      button.addEventListener('click', () => { close(); item.run?.(); });
      menu.append(button);
    }
    menu.hidden = false;
    // 贴着指针展开；快碰到窗口边缘时往里收
    const { offsetWidth: w, offsetHeight: h } = menu;
    menu.style.left = `${Math.max(8, Math.min(x, win.innerWidth - w - 8))}px`;
    menu.style.top = `${Math.max(8, y + h > win.innerHeight - 8 ? y - h : y)}px`;
    menu.style.transformOrigin = 'top left';
    menu.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
  }

  menu.addEventListener('keydown', (event) => {
    const choices = [...menu.querySelectorAll('button:not(:disabled)')], at = choices.indexOf(doc.activeElement);
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) { event.preventDefault(); choices[(at + step + choices.length) % choices.length]?.focus(); }
    else if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); event.stopPropagation(); close(); }
  });
  menu.addEventListener('contextmenu', (event) => event.preventDefault());
  doc.addEventListener('pointerdown', (event) => { if (!menu.hidden && !menu.contains(event.target)) close({ restore: false }); }, true);
  win.addEventListener('blur', () => close({ restore: false }));
  win.addEventListener('resize', () => close({ restore: false }));
  return { open, close, get isOpen() { return !menu.hidden; } };
}
