// 侧栏与抽屉、右键菜单、布景素材：界面里自己有状态的三个小模块。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPanel } from '../web/ui/panel.js';
import { createContextMenu } from '../web/ui/context-menu.js';
import { createDecorLibrary } from '../web/ui/decor-library.js';
import { DECOR_KINDS } from '../web/catalog.js';
import { miniDom } from './helpers/mini-dom.mjs';

const button = (id, data = {}, name = '') => ({ tag: 'button', id, data, class: name });
function panelHarness(options) {
  const page = (name, children = []) => ({ tag: 'section', class: 'page', data: { panel: name }, hidden: name !== 'list', children: [{ tag: 'header', class: 'page-head', children: [button(`${name}-close`, { panelClose: '' })] }, ...children] });
  const { doc, win } = miniDom([
    { id: 'tank', tag: 'canvas' }, button('panel-button'), button('panel-button-phone'), button('decor-library-button'),
    { id: 'panel', tag: 'aside', hidden: true, children: [{ id: 'panel-grip' }, page('list'), page('fish', [button('follow')]), page('decor')] }
  ], options);
  const changes = [];
  const panel = createPanel({ doc, win, onChange: (state) => changes.push(state) });
  return { doc, win, panel, changes, node: doc.getElementById('panel'), $: (id) => doc.getElementById(id) };
}
const shown = (h) => h.node.querySelectorAll('[data-panel]').filter((page) => !page.hidden).map((page) => page.dataset.panel);

test('the side panel shows exactly one page, keeps its toggles honest and hands focus back', () => {
  const h = panelHarness();
  assert.equal(h.node.hidden, true);
  h.$('panel-button').focus();
  h.panel.show('list');
  assert.deepEqual(shown(h), ['list']);
  assert.equal(h.$('panel-button').getAttribute('aria-expanded'), 'true');
  h.panel.show('fish');
  assert.deepEqual(shown(h), ['fish']);
  assert.equal(h.node.getAttribute('aria-label'), '小鱼的近况');
  assert.deepEqual(h.changes.at(-1), { open: true, page: 'fish', phone: false });
  h.$('follow').focus();
  h.$('fish-close').click();
  assert.equal(h.panel.open, false);
  assert.equal(h.node.hidden, true);
  assert.equal(h.doc.activeElement, h.$('panel-button'), 'the keyboard returns to where it came from');
  h.panel.toggle('list'); h.panel.toggle('list');
  assert.equal(h.panel.open, false);
});

test('the phone drawer follows the finger and closes on a long or a quick pull, not on a nudge', () => {
  const h = panelHarness({ phone: true });
  h.node.offsetHeight = 500;
  const grip = h.$('panel-grip');
  const pull = (distance, ms, end = 'pointerup') => {
    h.panel.show('list');
    grip.emit('pointerdown', { pointerId: 3, clientY: 400, timeStamp: 0 });
    grip.emit('pointermove', { pointerId: 3, clientY: 400 + distance / 2, timeStamp: ms / 2 });
    grip.emit('pointermove', { pointerId: 3, clientY: 400 + distance, timeStamp: ms });
    const during = h.node.style.transform;
    grip.emit(end, { pointerId: 3, clientY: 400 + distance, timeStamp: ms });
    return { during, open: h.panel.open };
  };
  assert.deepEqual(pull(60, 900), { during: 'translateY(60px)', open: true });
  assert.equal(h.node.style.transform, '', 'a nudge springs back');
  assert.equal(pull(220, 900).open, false, 'pulled past a third');
  assert.equal(pull(70, 60).open, false, 'a flick');
  assert.equal(pull(300, 900, 'pointercancel').open, true, 'an interrupted gesture never closes it');
  const desktop = panelHarness();
  desktop.panel.show('list');
  desktop.$('panel-grip').emit('pointerdown', { pointerId: 1, clientY: 0 });
  desktop.$('panel-grip').emit('pointermove', { pointerId: 1, clientY: 300 });
  assert.equal(desktop.node.style.transform, undefined, 'on a desktop the panel is not draggable');
});

test('the shortcut menu stays inside the window, works from the keyboard and runs one thing', () => {
  const { doc, win } = miniDom([button('opener'), { id: 'context-menu', hidden: true }], { width: 400, height: 300 });
  const node = doc.getElementById('context-menu'), menu = createContextMenu({ doc, win }), done = [];
  doc.getElementById('opener').focus();
  const items = [{ label: '看看小满', run: () => done.push('look') }, '-', { label: '改名', disabled: true, run: () => done.push('rename') }, { label: '移走', danger: true, hint: 'X', run: () => done.push('remove') }];
  menu.open(390, 290, items);
  assert.ok(menu.isOpen && node.style.left === '212px' && node.style.top === '170px', `${node.style.left} ${node.style.top}`);
  assert.deepEqual(node.children.map((c) => c.tagName), ['BUTTON', 'HR', 'BUTTON', 'BUTTON']);
  assert.equal(doc.activeElement.textContent, '看看小满');
  doc.activeElement.emit('keydown', { key: 'ArrowDown' });
  assert.match(doc.activeElement.textContent, /^移走/, 'the arrow skips what is disabled');
  doc.activeElement.click();
  assert.deepEqual(done, ['remove']);
  assert.equal(menu.isOpen, false);
  assert.equal(doc.activeElement.id, 'opener');
  menu.open(20, 20, items);
  const escape = doc.activeElement.emit('keydown', { key: 'Escape' });
  assert.ok(!menu.isOpen && escape.defaultPrevented && escape.stopped, 'Escape closes only the menu');
  menu.open(20, 20, items);
  doc.body.emit('pointerdown');
  assert.equal(menu.isOpen, false, 'a click elsewhere dismisses it');
  assert.deepEqual(done, ['remove']);
});

test('the scenery library offers every type, respects the limits and switches the selected piece', () => {
  const kinds = Object.keys(DECOR_KINDS);
  const { doc } = miniDom([{ id: 'decor-kinds', children: kinds.map((kind) => button(`kind-${kind}`, { decorKind: kind })) }, { id: 'decor-library' }, { id: 'decor-types' }, { id: 'decor-counter', tag: 'p' }]);
  const added = [], switched = [];
  const library = createDecorLibrary({ doc, onAdd: (...args) => added.push(args), onSwitch: (type) => switched.push(type) });
  const tiles = () => doc.getElementById('decor-library').children, counter = () => doc.getElementById('decor-counter').textContent;
  const refresh = (state) => library.refresh({ counts: {}, full: false, editable: true, selected: null, ...state });
  for (const kind of kinds) {
    doc.getElementById(`kind-${kind}`).click();
    assert.deepEqual(tiles().map((t) => t.dataset.decorType), DECOR_KINDS[kind].types.map((t) => t.id));
    assert.equal(doc.querySelectorAll('[aria-pressed="true"]').filter((b) => b.dataset.decorKind).length, 1);
  }
  library.setKind('rock');
  refresh({ counts: { rock: 3 } });
  assert.match(counter(), /石头 3 \/ 10/);
  tiles()[2].click();
  assert.deepEqual(added, [['rock', 'pebble']]);
  refresh({ counts: { rock: 10 } });
  assert.ok(tiles().every((t) => t.disabled) && /摆满 10 件/.test(counter()));
  refresh({ full: true });
  assert.match(counter(), /移走几件/);
  refresh({ editable: false });
  tiles()[0].click();
  assert.equal(added.length, 1, 'a viewer cannot add anything');
  refresh({ selected: { kind: 'wood', type: 'stump' } });
  const types = doc.getElementById('decor-types').children;
  assert.deepEqual(types.map((t) => t.getAttribute('aria-pressed')), DECOR_KINDS.wood.types.map((t) => String(t.id === 'stump')));
  types[0].click();
  assert.deepEqual(switched, ['branch']);
  assert.equal(library.hasThumbnails, false);
  library.setThumbnails({ branch: 'data:image/webp;base64,AA', seiryu: 'data:image/webp;base64,BB' });
  assert.equal(types[0].firstElementChild.firstElementChild.src, 'data:image/webp;base64,AA', 'pictures arrive after the names');
  library.setThumbnails({ branch: 'data:image/webp;base64,CC' });
  assert.equal(types[0].firstElementChild.childElementCount, 1);
});
