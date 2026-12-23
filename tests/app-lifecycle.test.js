import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { initial, catchUp, canonicalState, updateDecor, validate, MAX_FISH } from '../web/model.js';
import { DECOR_KINDS } from '../web/catalog.js';
import { createGuestGrowthClock } from '../web/guest-growth.js';
import { createLocalStore } from '../web/storage.js';
import { createCollaborationRouter } from '../web/cloud/collaboration-router.js';
import { createMemoryStorage } from './helpers/memory-storage.mjs';

const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
const between = (start, end) => app.slice(app.indexOf(start), app.indexOf(end, app.indexOf(start)));
const HOUR = 3600000;
const NOW = 1800000000000;

test('offline reopen checks the controlling build even when a fresh registration would stall', async () => {
  const scope = 'https://example.test/fish/', entry = scope + 'assets/app.js';
  for (const scenario of ['active', 'other scope', 'other script', 'unregistered', 'first visit']) {
    const sent = [], registered = [], handlers = {};
    const worker = {
      scriptURL: scope + (scenario === 'other script' ? 'old.js' : 'sw.js'),
      postMessage: message => sent.push(message.type)
    };
    let updates = 0;
    const current = {
      scope: scenario === 'other scope' ? 'https://example.test/' : scope,
      active: worker, waiting: {}, addEventListener() {},
      async update() { updates++; throw Error('offline'); }
    };
    const serviceWorker = {
      controller: scenario === 'first visit' ? null : worker,
      ready: Promise.resolve(current),
      async getRegistration() { return scenario === 'unregistered' ? undefined : current; },
      register(url) { registered.push(url); return new Promise(() => {}); },
      addEventListener(type, fn) { handlers[type] = fn; }
    };
    const nodes = {};
    const context = vm.createContext({
      URL, location: new URL(scope + '?local'), navigator: { serviceWorker, onLine: false },
      BUILD_ENTRY: entry, serviceWorkerRegistration: null, updateAvailable: false,
      rendererUsed3d: true, offlineCache: null, $: id => (nodes[id] ??= {})
    });
    vm.runInContext(between('function cacheUsedRenderer()', 'function markInteraction(')
      + between('function reportBuild()', "$('update-button')?.addEventListener"), context);
    await new Promise(resolve => setImmediate(resolve));
    if (scenario !== 'active') {
      assert.deepEqual(registered, ['./sw.js'], scenario);
      assert.deepEqual(sent, [], scenario);
      continue;
    }
    assert.deepEqual(registered, []);
    assert.equal(updates, 1, 'keep checking for new releases');
    assert.equal(context.updateAvailable, true, 'an installed update remains visible');
    assert.ok(sent.includes('MOFISH_BUILD_STATUS'));
    assert.ok(!sent.includes('MOFISH_CACHE_3D'), 'confirm this build before asking for 3D');
    const reply = (type, file = entry) => handlers.message({ source: worker, data: { type, entry: file } });
    reply('MOFISH_SHELL_CACHED', scope + 'assets/old.js');
    assert.match(nodes['offline-status'].textContent, /另一构建/);
    reply('MOFISH_SHELL_CACHED');
    assert.match(nodes['offline-status'].textContent, /离线 2D 资源已就绪/);
    assert.equal(sent.filter(type => type === 'MOFISH_CACHE_3D').length, 1);
    reply('MOFISH_3D_CACHED', scope + 'assets/old.js');
    handlers.message({ source: {}, data: { type: 'MOFISH_3D_CACHED', entry } });
    assert.doesNotMatch(nodes['offline-status'].textContent, /均已就绪/);
    reply('MOFISH_3D_CACHED');
    assert.match(nodes['offline-status'].textContent, /均已就绪/);
    reply('MOFISH_SHELL_CACHED');
    assert.match(nodes['offline-status'].textContent, /均已就绪/, 'a late shell reply cannot undo 3D confirmation');
    assert.equal(sent.filter(type => type === 'MOFISH_CACHE_3D').length, 1);
  }
});

function saveHarness() {
  let now = NOW;
  const state = initial(now);
  const store = createLocalStore(createMemoryStorage());
  const context = vm.createContext({
    state, store, committedState:()=>context.state, canonicalState, catchUp, persistedCanonical: canonicalState(state), guestStateActive: true,
    guestGrowthClock: createGuestGrowthClock(state),
    Date: { now: () => now },
    engine: { isCloud: false, markDirty() { throw Error('guest must not upload'); } },
    $: () => ({ hidden: true, textContent: '' }),
    view: null, observationUI: null, refreshAll() {}
  });
  vm.runInContext(between('function persistLocal()', '// ------------------------------------------------------------------ 喂食与进食'), context);
  return { context, advance(ms) { now += ms; }, save() { return context.save(); } };
}

test('guest saves settle time before changing the persistence timestamp', () => {
  const h = saveHarness();
  for (let i = 0; i < 4; i++) { h.advance(HOUR); assert.equal(h.save(), true); }
  assert.ok(Math.abs(h.context.state.fish[0].growth - 0.05 * 4 / 24) < 1e-12);
  h.save();
  assert.ok(Math.abs(h.context.state.fish[0].growth - 0.05 * 4 / 24) < 1e-12, 'same instant is not credited twice');
});

test('decor edit timestamps do not discard guest time, and cloud saves never settle locally', () => {
  const h = saveHarness();
  h.advance(HOUR);
  h.context.state = updateDecor(h.context.state, h.context.state.decor[0].id, { x: 0.7 }, NOW + HOUR).state;
  h.save();
  assert.ok(Math.abs(h.context.state.fish[0].growth - 0.05 / 24) < 1e-12);
  const growth = h.context.state.fish[0].growth;
  h.context.engine = { isCloud: true, persistLocal: () => true, markDirty() {} };
  h.advance(HOUR); h.save();
  assert.equal(h.context.state.fish[0].growth, growth);
});

test('delayed shared sign-out cannot persist an account aquarium into the guest slot', async () => {
  const h = saveHarness();
  h.context.store.writeGuest(h.context.state);
  const guestName = h.context.state.fish[0].name;
  let finishStop;
  let delayedStop = false;
  const legacy = { generation: 0, isCloud: false, isDirty: false, pendingFeeds: 0, snapshot: {},
    async setSession(session) { this.isCloud = Boolean(session); this.generation++; return { ok: true }; } };
  const shared = { generation: 0, isCloud: false, isDirty: false, pendingFeeds: 0, canEdit: true, snapshot: {},
    async start() { this.isCloud = true; return { ok: true }; },
    async stop() { this.isCloud = false; this.generation++; if (delayedStop) await new Promise(resolve => { finishStop = resolve; }); } };
  const router = createCollaborationRouter({ legacy, shared, store: h.context.store });
  await router.engine.setSession({ user: { id: 'test-account' } });
  await router.openAquarium('test-room');
  h.context.engine = router.engine;
  h.context.state = initial(NOW);
  h.context.state.fish[0].name = '不得写入游客槽的账号鱼';
  h.context.guestStateActive = false; // applyState marks account/shared snapshots as non-guest
  delayedStop = true;
  const signout = router.engine.setSession(null);
  assert.equal(router.engine.isCloud, false);
  assert.equal(router.engine.isShared, true);
  h.advance(HOUR);
  assert.equal(h.context.persistLocal(), false, 'timer/pagehide must not save during stopRealtime');
  assert.equal(h.context.store.readGuest().fish[0].name, guestName);
  assert.equal(h.context.state.fish[0].growth, 0, 'account growth must not be credited locally');
  finishStop(); await signout;
  assert.equal(h.context.persistLocal(), false, 'wait until the actual guest snapshot is restored');
  h.context.state = h.context.store.readGuest();
  h.context.guestGrowthClock.reset(h.context.state);
  h.context.guestStateActive = true;
  assert.equal(h.context.persistLocal(), true);
  assert.equal(h.context.store.readGuest().fish[0].name, guestName);
});

test('guest growth clock caps absence, respects new fish birth and resets for imported saves', () => {
  const state = initial(NOW);
  state.fish[1].born = NOW + 2 * HOUR;
  const clock = createGuestGrowthClock(state);
  state.savedAt = NOW + 3 * HOUR; // edits/storage may already have changed it
  clock.settle(state, NOW + 3 * HOUR);
  assert.ok(Math.abs(state.fish[0].growth - 0.05 * 3 / 24) < 1e-12);
  assert.ok(Math.abs(state.fish[1].growth - 0.05 / 24) < 1e-12);
  const imported = initial(NOW);
  clock.reset(imported);
  clock.settle(imported, NOW + 72 * HOUR);
  assert.equal(imported.fish[0].growth, 0.05);
  clock.settle(imported, NOW + 72 * HOUR);
  assert.equal(imported.fish[0].growth, 0.05);
});

function importHarness({ sessionAtBoot = false } = {}) {
  let resolveFile;
  const file = { size: 1000, text: () => new Promise(resolve => { resolveFile = resolve; }) };
  const target = { files: [file], value: 'selected.json' };
  const input = {};
  let applied = null;
  let confirmations = 0;
  const notices = [];
  const context = vm.createContext({
    store: createLocalStore(createMemoryStorage()), $: () => input, engine: { isShared: false, isCloud: false, generation: 1 },
    hasSession: sessionAtBoot, validate, catchUp, Date: { now: () => NOW + HOUR },
    guestGrowthClock: { reset() {} },
    toast: text => notices.push(text), confirm: () => { confirmations++; return true; },
    undoStack: { clear() {} }, audioCtx: null, photoUI: { clear() {} }, clearNewFish() {}, activeFishId:null,
    applyState: state => { applied = state; }, save: () => true,
    selectedDecorId: null, pendingDecorId: null
  });
  vm.runInContext(between("$('import-file').onchange =", '// ------------------------------------------------------------------ 账号界面'), context);
  return { context, target, notices, get applied() { return applied; }, get confirmations() { return confirmations; },
    start: () => input.onchange({ target }), finish: state => resolveFile(JSON.stringify(state)) };
}

test('an import started as guest cannot cross an account/aquarium switch while file reading', async () => {
  const h = importHarness();
  const pending = h.start();
  h.context.engine.isShared = true;
  h.context.engine.isCloud = true;
  h.context.engine.generation++;
  h.finish(initial(NOW));
  await pending;
  assert.equal(h.applied, null);
  assert.equal(h.confirmations, 0, 'do not ask to overwrite a different identity');
  assert.ok(h.notices.some(text => /变化|切换/.test(text)));
  assert.equal(h.target.value, '');
});

test('an import cannot cross an identity switch while audio suspension is pending', async () => {
  const h = importHarness();
  let resume;
  h.context.audioCtx = { suspend: () => new Promise(resolve => { resume = resolve; }) };
  const pending = h.start();
  h.finish(initial(NOW));
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.equal(h.applied, null, 'do not replace state before the last asynchronous step');
  h.context.engine.generation++;
  resume();
  await pending;
  assert.equal(h.applied, null);
});

test('a guest import after logout uses current mode rather than the boot session flag', async () => {
  const h = importHarness({ sessionAtBoot: true });
  const pending = h.start();
  h.finish(initial(Date.now() - HOUR));
  await pending;
  assert.ok(h.applied?.fish[0].growth > 0, 'logged-out guest receives offline growth');
});

test('fish card artwork follows persisted look seed even when id/species/growth are unchanged', () => {
  const state = initial(NOW);
  state.fish = [state.fish[0]];
  const fish = state.fish[0];
  const card = { setAttribute() {}, nextElementSibling: null };
  const art = { innerHTML: '' };
  const record = { card, art, name: {}, detail: {}, bar: { style: { setProperty() {} } }, artKey: '' };
  const list = { firstElementChild: card };
  let renders = 0;
  const context = vm.createContext({ state, fishCards: new Map([[fish.id, record]]),
    $: () => list, Date: { now: () => NOW }, activeFishId: null,
    describeStage: () => ({ name: '鱼苗期' }), ageDays: () => 0,
    fishSVG: f => { renders++; return String(f.look.seed); }
  });
  vm.runInContext(between('function refreshFishList()', 'function refreshPanels()'), context);
  context.refreshFishList();
  const original = art.innerHTML;
  context.refreshFishList();
  assert.equal(renders, 1, 'unchanged appearance retains its artwork');
  fish.look.seed = (fish.look.seed ^ 12345) >>> 0;
  context.refreshFishList();
  assert.notEqual(art.innerHTML, original);
  assert.equal(renders, 2);
});

test('fish context menu leaves quiet observation before focusing the inline rename field', () => {
  const state = initial(NOW), id = state.fish[0].id;
  const steps = [];
  let items;
  const context = vm.createContext({
    state, switchingRenderer: false, document: { querySelector: () => null }, closeSettings() {},
    canEditAquarium: () => true, editMode: 'view', lampOff: () => false,
    contextMenu: { open(x, y, choices) { items = choices; } },
    observationUI: { active: true, setActive(value) { this.active = value; steps.push(['observe', value]); } },
    followFish(value) { steps.push(['follow', value]); },
    selectFish(value) { steps.push(['open', value]); },
    openFishDialog(value) { steps.push(['rename', value]); }
  });
  vm.runInContext(between('function openContextMenu(', '// ------------------------------------------------------------------ 同步引擎'), context);
  context.openContextMenu({ kind: 'fish', id, x: 40, y: 100 });
  assert.deepEqual(steps, [], 'opening the menu alone keeps the current view');
  items.find(item => item.label === '改名').run();
  assert.deepEqual(steps, [['observe', false], ['open', id], ['rename', id]]);
  steps.length = 0;
  context.observationUI.active = true;
  context.openContextMenu({ kind: 'fish', id, x: 40, y: 100 });
  items.find(item => item.label === '跟着它').run();
  assert.deepEqual(steps, [['follow', id]], 'following keeps the controls tucked away');
  steps.length = 0;
  context.openContextMenu({ kind: 'fish', id, x: 40, y: 100 });
  items.find(item => item.label === '看看' + state.fish[0].name).run();
  assert.deepEqual(steps, [['observe', false], ['open', id]], 'the explicit details action must reveal the panel');
});

function renameHarness({ canEdit = true } = {}) {
  const state = initial(NOW);
  const listeners = new Map();
  let focused = 0, selected = 0, applied = 0, saved = 0;
  const notices = [];
  const input = {
    value: '',
    focus() { focused++; this.before = this.value; },
    select() { selected++; },
    // 浏览器的规矩：先 change（内容变过才有），再 blur
    blur() { if (this.value !== this.before) this.emit('change', {}); this.emit('blur', {}); },
    addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) || []), fn]); },
    emit(type, event) { for (const fn of listeners.get(type) || []) fn(event); }
  };
  const nodes = { 'fish-name': input };
  const context = vm.createContext({
    state, activeFishId: null,
    $: id => nodes[id],
    canEditAquarium: () => canEdit,
    selectedFish: () => state.fish.find((f) => f.id === context.activeFishId),
    applyState() { applied++; },
    save() { saved++; return true; },
    toast: msg => notices.push(msg)
  });
  vm.runInContext(between('function openFishDialog(', '// ------------------------------------------------------------------ 存档面板'), context);
  return {
    context, state, input, nodes, notices,
    get focused() { return focused; },
    get selected() { return selected; },
    get applied() { return applied; },
    get saved() { return saved; }
  };
}

test('a fish is renamed in place: the field takes focus, Enter saves, an IME Enter does not', () => {
  const h = renameHarness();
  const fish = h.state.fish[0];
  h.context.openFishDialog(fish.id);
  assert.equal(h.input.value, fish.name);
  assert.equal(h.focused, 1);
  assert.equal(h.selected, 1);

  h.input.value = '小橙子';
  let prevented = false;
  h.input.emit('keydown', { key: 'Enter', isComposing: true, preventDefault() { prevented = true; } });
  assert.equal(prevented, false);
  assert.equal(h.saved, 0);

  h.input.emit('keydown', { key: 'Enter', isComposing: false, keyCode: 229, preventDefault() { prevented = true; } });
  assert.equal(prevented, false);
  assert.equal(h.saved, 0);

  h.input.emit('keydown', { key: 'Enter', isComposing: false, keyCode: 13, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(fish.name, '小橙子');
  assert.equal(h.applied, 1);
  assert.equal(h.saved, 1);
  assert.equal(h.input.value, '小橙子');
  assert.equal(h.notices.at(-1), '名字记住啦。');
});

test('fish rename avoids redundant save on unchanged or blank input and respects read-only mode', () => {
  const h = renameHarness();
  const fish = h.state.fish[0];
  const originalName = fish.name;
  h.context.openFishDialog(fish.id);

  // Leaving the field with the name unchanged neither saves nor dirties cloud sync.
  h.input.blur();
  assert.equal(h.applied, 0);
  assert.equal(h.saved, 0);
  assert.equal(h.notices.length, 0);

  // A blank name, or Escape halfway through typing, quietly restores the old one.
  for (const leave of [() => h.input.blur(), () => h.input.emit('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {} })]) {
    h.context.openFishDialog(fish.id);
    h.input.value = '   ';
    leave();
    assert.equal(fish.name, originalName);
    assert.equal(h.input.value, originalName);
    assert.equal(h.saved, 0);
  }

  // Read-only shared viewer cannot rename at all.
  const ro = renameHarness({ canEdit: false });
  const roFish = ro.state.fish[0];
  const roOriginal = roFish.name;
  ro.context.openFishDialog(roFish.id);
  assert.equal(ro.focused, 0);
  ro.context.activeFishId = roFish.id;
  ro.input.value = '越权改名';
  ro.input.emit('change', {});
  assert.equal(roFish.name, roOriginal);
  assert.equal(ro.saved, 0);
});

test('an open species picker follows role and capacity changes without replacing its candidate', () => {
  const state = initial(NOW), engine = { generation: 7 };
  const adoption = { scope: engine.generation, fish: { id: 'candidate' } };
  const nodes = { 'species-dialog': { open: true }, aquarium: { dataset: {} }, adopt: { disabled: false } };
  let role = 'editor';
  const context = vm.createContext({
    state, engine, adoption, MAX_FISH, updateInProgress: false, collaborationEnabled: true,
    collaboration: { context: () => ({ isShared: true, role }) },
    sharedSignature: '', sharingUI: null, feedPoint: false, editMode: 'view',
    $: id => (nodes[id] ??= {}), canEditAquarium: () => role === 'editor', refreshDecorAccess() {}
  });
  vm.runInContext(between('function refreshSharedAccess()', '// 未登录（游客）'), context);
  const check = (disabled, label) => {
    context.refreshSharedAccess();
    assert.equal(nodes.adopt.disabled, disabled, role);
    assert.equal(nodes.adopt.textContent, label);
    assert.ok(nodes['species-dialog'].open);
    assert.equal(context.adoption, adoption);
  };

  role = 'viewer';
  check(true, '请它入缸');
  role = 'editor';
  check(false, '请它入缸');
  state.fish.length = MAX_FISH;
  check(true, '鱼缸住满了');
  state.fish.length--;
  check(false, '请它入缸');
  engine.generation++;
  check(true, '请它入缸');
});

test('decor undo button disabled state tracks history length, renderer mode, and edit access', () => {
  const state = initial(NOW);
  const undoBtn = { disabled: false, title: '' };
  const floatBar = { hidden: false, querySelector: (sel) => (sel === '[data-decor-action="undo"]' ? undoBtn : null) };
  const nodes = new Proxy({}, { get: (all, id) => (all[id] ||= { hidden: false, disabled: false, textContent: '', value: '', firstElementChild: { textContent: '' }, replaceChildren() {}, add() {} }) });
  const library = [];
  let canEdit = true, viewMode = '3d', stackLen = 0;
  const context = vm.createContext({
    state, floatBar, selectedDecorId: null, pendingDecorId: null, editMode: 'decor',
    decorPickerSignature: '', KIND_META: DECOR_KINDS, DECOR_MAX: 24, Option: function Option() {}, decorCounts: () => ({}), decorLibrary: null,
    createDecorLibrary: () => ({ refresh: (next) => library.push(next) }),
    undoStack: { get length() { return stackLen; } },
    get viewMode() { return viewMode; },
    canEditAquarium: () => canEdit,
    $: id => nodes[id]
  });
  vm.runInContext(between('function refreshDecorPanel()', '// ------------------------------------------------------------------ 声音'), context);

  context.refreshDecorPanel();
  assert.equal(undoBtn.disabled, true);
  assert.match(undoBtn.title, /还没有/);
  assert.equal(nodes['decor-transform'].hidden, true, 'nothing to nudge until a piece is selected');

  stackLen = 2;
  context.refreshDecorPanel();
  assert.equal(undoBtn.disabled, false);
  assert.match(undoBtn.title, /撤销/);

  viewMode = '2d';
  context.refreshDecorPanel();
  assert.equal(undoBtn.disabled, true);

  viewMode = '3d';
  canEdit = false;
  context.refreshDecorPanel();
  assert.equal(undoBtn.disabled, true);
  assert.equal(library.at(-1).editable, false, 'a viewer cannot add pieces either');
});
