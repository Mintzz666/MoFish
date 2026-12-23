// Ephemeral page immersion: no fullscreen requirement, timers, animation or saved preferences.
export function createObservationUI({ doc = document, canEnter = () => true, onChange = () => {} }) {
  const stage = doc.getElementById('aquarium'), button = doc.getElementById('focus-view');
  const label = button.querySelector('.button-label') || button;
  const allowed = new Set(['focus-view', 'take-photo', 'fullscreen', 'lens']);
  const ledger = new Map();
  let active = false, previousFocus = null;
  function quiet(node) {
    if (ledger.has(node)) return;
    ledger.set(node, node.inert);
    node.inert = true;
  }
  function setActive(next) {
    next = Boolean(next);
    if (next === active) return active;
    if (next && (!canEnter() || doc.querySelector('dialog[open]'))) return false;
    if (next) {
      previousFocus = doc.activeElement;
      // Only siblings on the ancestor path, not a parent that would inert the aquarium.
      for (let node = stage; node && node !== doc.body; node = node.parentElement) {
        for (const sibling of node.parentElement?.children || []) {
          if (sibling !== node && sibling.id !== 'context-menu' && !['DIALOG', 'SCRIPT', 'STYLE'].includes(sibling.tagName)
            && !['alert', 'status'].includes(sibling.getAttribute('role'))) quiet(sibling);
        }
      }
      for (const control of stage.querySelectorAll('button, a, input, select, summary')) {
        if (!allowed.has(control.id)) quiet(control);
      }
    }
    active = next;
    doc.body.classList.toggle('is-observing', active);
    button.setAttribute('aria-pressed', String(active));
    label.textContent = active ? '退出静静看' : '静静看';
    button.setAttribute('aria-label', active ? '退出静静看' : '静静看一会儿');
    if (active) button.focus({ preventScroll: true });
    else {
      for (const [node, inert] of ledger) node.inert = inert;
      ledger.clear();
      if (previousFocus?.isConnected && !previousFocus.disabled) previousFocus.focus({ preventScroll: true });
    }
    onChange(active);
    return active;
  }
  button.addEventListener('click', () => setActive(!active));
  doc.addEventListener('keydown', event => {
    if (!active || event.key !== 'Escape' || doc.querySelector('dialog[open]')) return;
    event.preventDefault();
    setActive(false);
  });
  return { setActive, get active() { return active; } };
}
