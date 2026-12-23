// 长期保存：浏览器会不会清掉存档、怎样提醒；以及伙伴更新时手上的造景不丢。
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { describeDurability, isAppleBrowser, readDurability } from '../web/durability.js';
import { DECOR_KINDS as KIND_META } from '../web/catalog.js';
import { DECOR_MAX, addDecor, initial } from '../web/model.js';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Mobile/15E148 Safari/604.1';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Safari/605.1.15';
const MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36';
const browser = ({ ua = MAC_CHROME, persisted = false, grant = false, touch = 0, ...rest } = {}) => {
  const asked = { count: 0 };
  return { asked, nav: { userAgent: ua, maxTouchPoints: touch, ...rest, storage: { persisted: async () => persisted, persist: async () => { asked.count += 1; return grant; } } } };
};
const installed = (yes) => () => ({ matches: yes });

test('Apple browsers are recognised, including iPads that call themselves a Mac', () => {
  assert.equal(isAppleBrowser({ userAgent: IPHONE }), true);
  assert.equal(isAppleBrowser({ userAgent: MAC }), true);
  assert.equal(isAppleBrowser({ userAgent: MAC, maxTouchPoints: 5 }), true);
  assert.equal(isAppleBrowser({ userAgent: MAC_CHROME }), false);
  assert.equal(isAppleBrowser({}), false);
});

test('the browser is only asked to keep the save when the user opens the storage panel', async () => {
  const quiet = browser({ grant: true });
  assert.equal((await readDurability({ nav: quiet.nav, media: installed(false) })).safe, false);
  assert.equal(quiet.asked.count, 0, 'some browsers show a permission prompt, so never ask in the background');
  const opened = await readDurability({ nav: quiet.nav, media: installed(false), request: true });
  assert.equal(quiet.asked.count, 1);
  assert.equal(opened.safe, true);
});

test('Safari is never called safe unless the tank lives on the home screen', async () => {
  const phone = browser({ ua: IPHONE, persisted: true });
  assert.equal((await readDurability({ nav: phone.nav, media: installed(false) })).safe, false);
  const home = browser({ ua: IPHONE, standalone: true });
  assert.equal((await readDurability({ nav: home.nav, media: installed(false) })).safe, true);
  const missing = await readDurability({ nav: { userAgent: MAC_CHROME }, media: undefined, request: true });
  assert.deepEqual(missing, { persisted: false, apple: false, standalone: false, safe: false }, 'old browsers simply count as no promise');
});

test('advice for Apple devices says to export first, because the home screen copy starts empty', () => {
  const text = describeDurability({ apple: true });
  assert.match(text, /先导出存档.*主屏幕.*导入/);
  assert.match(text, /分开保存/);
  assert.match(describeDurability({ cloud: true, apple: true }), /云端也有一份/);
  assert.match(describeDurability({ persisted: true }), /长期保留/);
  assert.match(describeDurability({}), /登录账号|导出/);
});

// ------------------------------------------------------------------ 伙伴更新时，手上的造景留在手上
const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
const source = app.slice(app.indexOf('function carryPendingDecor(next) {'), app.indexOf('function persistLocal() {'));
function holding(state, { canEdit = true, scope = 7, generation = 7 } = {}) {
  const { state: withItem, object } = addDecor(state, 'plant', 'vallis');
  const notices = [], discarded = [];
  const context = vm.createContext({
    state: withItem, pendingDecorId: object.id, selectedDecorId: object.id, pendingScope: scope, dragOrigin: null, guestStateActive: false,
    engine: { generation, isCloud: true, isShared: true }, canEditAquarium: () => canEdit, DECOR_MAX, KIND_META,
    undoStack: { discardObject: (id) => discarded.push(id) }, toast: (text) => notices.push(text),
    lens: 'tank', recentlyAdded: null, activeFishId: null, view: null, lampOff: () => false, refreshAll() {}
  });
  vm.runInContext(source, context);
  return { context, held: object, notices, discarded };
}

test('a partner update keeps the piece you are still placing', () => {
  const base = initial();
  const h = holding(base);
  const update = structuredClone(base);
  update.fish[0].name = '伙伴改的名字';
  h.context.applyState(update);
  assert.equal(h.context.state.fish[0].name, '伙伴改的名字');
  assert.equal(h.context.state.decor.at(-1).id, h.held.id, 'the held piece stays in hand');
  assert.equal(h.context.pendingDecorId, h.held.id);
  assert.equal(update.decor.length, base.decor.length, 'the incoming state itself is not modified');
  assert.equal(h.notices.length, 0);
});

test('the held piece is dropped when the tank is full, belongs to another tank, or became read-only', () => {
  const full = initial();
  while (full.decor.filter((d) => d.kind === 'plant').length < KIND_META.plant.max) full.decor.push({ ...full.decor.find((d) => d.kind === 'plant'), id: `p${full.decor.length}` });
  for (const [label, h, next] of [
    ['full', holding(initial()), full],
    ['another tank', holding(initial(), { generation: 8 }), initial()],
    ['read-only', holding(initial(), { canEdit: false }), initial()]
  ]) {
    h.context.applyState(next);
    assert.equal(h.context.pendingDecorId, null, label);
    assert.equal(h.context.state.decor.some((d) => d.id === h.held.id), false, label);
    assert.deepEqual(h.discarded, [h.held.id], label);
    assert.match(h.notices[0], /已取消/, label);
  }
});
