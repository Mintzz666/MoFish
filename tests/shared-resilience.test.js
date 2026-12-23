// 共养与断线场景里最容易「卡死」或「悄悄丢改动」的情况。规则与服务端一致：超出上限返回 invalid_state。
import test from 'node:test';
import assert from 'node:assert/strict';
import { cloneState, initial, makeFish, validate } from '../web/model.js';
import { applySharedOperations } from '../web/cloud/shared-operations.js';
import { createSharedSyncEngine } from '../web/cloud/shared-sync.js';
import { STATUS } from '../web/cloud/sync.js';
import { createLocalStore } from '../web/storage.js';
import { createMemoryStorage } from './helpers/memory-storage.mjs';

const ROOM = 'room-1';
const settle = async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); };

function server(state = initial()) {
  const room = { state: validate(cloneState(state)), revision: 1, role: 'editor' };
  const done = new Map();
  const calls = { apply: [], feed: [], settle: 0 };
  let fail = null;
  const data = () => ({ state_json: cloneState(room.state), revision: room.revision, role: room.role });
  return {
    room, calls, done,
    failWith(next) { fail = next; },
    api: {
      async probe() { return fail?.('probe') || { ok: true, data: { role: room.role, revision: room.revision } }; },
      async get() { return fail?.('get') || { ok: true, data: data() }; },
      async apply(_id, op, ops, options = {}) {
        calls.apply.push({ op, ops: cloneState(ops), options });
        const failed = fail?.('apply');
        if (failed) return failed;
        if (done.has(op)) return done.get(op) === JSON.stringify(ops) ? { ok: true, data: data() } : { ok: false, code: 'operation_mismatch' };
        const next = applySharedOperations(room.state, ops);
        if (!next.ok) return { ok: false, code: 'conflict', error: 'conflict' };
        try { validate(next.state); } catch { return { ok: false, code: 'invalid_state', error: '这份改动暂时无法保存，请保留备份。' }; }
        room.state = cloneState(next.state); room.revision += 1; done.set(op, JSON.stringify(ops));
        return { ok: true, data: data() };
      },
      async feed(_id, op, fishId, bites) { calls.feed.push({ op, fishId, bites }); return fail?.('feed') || { ok: true, data: { status: 'ok' } }; },
      async settle() { calls.settle += 1; return fail?.('settle') || { ok: true, data: { status: 'ok' } }; },
      async subscribe() {}, async stopRealtime() {}
    }
  };
}

function client(cloud, { storage = createMemoryStorage(), online = () => true, user = 'me' } = {}) {
  let state = initial();
  const seen = { statuses: [], notices: [], revoked: 0 };
  const store = createLocalStore(storage);
  const engine = createSharedSyncEngine({
    api: cloud.api, store, getState: () => state, setState: (next) => { state = cloneState(next); }, isOnline: online,
    onStatus: (s) => seen.statuses.push(s), onNotice: (n) => seen.notices.push(n), onRevoked: () => { seen.revoked += 1; },
    setTimeoutFn: () => 1, clearTimeoutFn() {}
  });
  return {
    engine, store, storage, seen,
    get state() { return state; },
    edit(change) { const next = cloneState(state); change(next); state = next; return engine.markDirty(); },
    open: () => engine.start({ user: { id: user } }, ROOM)
  };
}

const fishTank = (count) => {
  const state = initial();
  state.fish = Array.from({ length: count }, (_, i) => makeFish(i, 1000, { id: `fish-${i}`, seed: i + 1 }));
  return state;
};

test('two people filling the last place does not jam everything the second one does afterwards', async () => {
  const cloud = server(fishTank(11)), mine = client(cloud);
  await mine.open();
  cloud.room.state.fish.push(makeFish(0, 1000, { id: 'partner-fish', seed: 77 })); cloud.room.revision += 1; // 伙伴先放进第 12 条
  mine.edit((s) => s.fish.push(makeFish(1, 1000, { id: 'my-fish', seed: 88 })));
  await mine.engine.syncNow(); await settle();
  assert.ok(mine.engine.snapshot.conflict, 'the refused change is brought to the user instead of failing silently for ever');
  assert.ok(mine.state.fish.some((f) => f.id === 'my-fish'), 'their version is still on screen');

  const result = await mine.engine.resolveConflict('local'); await settle();
  assert.equal(result.ok, true, 'keeping my changes works even though this one no longer fits');
  assert.equal(mine.engine.snapshot.status, STATUS.SYNCED);
  assert.equal(mine.state.fish.length, 12);
  assert.ok(mine.state.fish.some((f) => f.id === 'partner-fish') && !mine.state.fish.some((f) => f.id === 'my-fish'));
  assert.ok(mine.store.listBackups('me', ROOM).some((b) => b.state.fish.some((f) => f.id === 'my-fish')), 'my version stays in a local backup');
  assert.ok(mine.seen.notices.some((n) => /满|没有放进/.test(n)));

  mine.edit((s) => { s.fish[0].name = '后来的改动'; });
  await mine.engine.syncNow(); await settle();
  assert.equal(cloud.room.state.fish[0].name, '后来的改动', 'later edits upload normally');
});

test('keeping my changes drops only what cannot fit and still applies the rest', async () => {
  const cloud = server(fishTank(11)), mine = client(cloud);
  await mine.open();
  cloud.room.state.fish.push(makeFish(0, 1000, { id: 'partner-fish', seed: 77 })); cloud.room.revision += 1;
  mine.edit((s) => { s.fish.push(makeFish(1, 1000, { id: 'my-fish', seed: 88 })); s.fish[2].name = '保留我'; s.decor[0].x = 0.42; });
  await mine.engine.syncNow(); await settle();
  await mine.engine.resolveConflict('local'); await settle();
  assert.equal(cloud.room.state.fish[2].name, '保留我');
  assert.equal(cloud.room.state.decor[0].x, 0.42);
  assert.equal(cloud.room.state.fish.length, 12);
});

test('both people touching the light switch is not a conflict worth a dialog', async () => {
  const cloud = server(), mine = client(cloud);
  await mine.open();
  cloud.room.state.night = true; cloud.room.revision += 1;
  mine.edit((s) => { s.night = true; s.decor[0].x = 0.31; });
  await mine.engine.syncNow(); await settle();
  assert.equal(mine.engine.snapshot.conflict, null);
  assert.equal(cloud.room.state.night, true);
  assert.equal(cloud.room.state.decor[0].x, 0.31, 'the real edit in the same gesture still arrives');
  assert.equal(mine.engine.snapshot.status, STATUS.SYNCED);
});

test('an expired login is not announced as losing access to your own tank', async () => {
  const cloud = server(), mine = client(cloud);
  cloud.room.role = 'owner';
  await mine.open();
  mine.edit((s) => { s.fish[0].name = '还没传上去'; });
  cloud.failWith(() => ({ ok: false, code: 'not_authenticated', error: '请先登录' }));
  await mine.engine.syncNow(); await settle();
  const last = mine.seen.statuses.at(-1);
  assert.equal(last.status, STATUS.SIGNED_OUT);
  assert.ok(!mine.seen.statuses.some((s) => /撤销/.test(s.message || '')), 'nobody revoked anything');
  assert.equal(mine.seen.revoked, 0, 'the tank stays on screen');
  assert.equal(mine.state.fish[0].name, '还没传上去');
  cloud.failWith(null);
  const again = client(cloud, { storage: mine.storage });
  await again.open(); await settle();
  assert.equal(cloud.room.state.fish[0].name, '还没传上去', 'signing in again uploads the kept change');
});

test('real revocation still leaves the shared room', async () => {
  const cloud = server(), mine = client(cloud);
  await mine.open();
  cloud.failWith(() => ({ ok: false, code: 'forbidden' }));
  await mine.engine.syncNow(); await settle();
  assert.equal(mine.seen.revoked, 1);
});

test('a second tab cannot erase the first tab\'s unsent edit', async () => {
  let connected = true;
  const storage = createMemoryStorage(), cloud = server(), online = () => connected;
  const first = client(cloud, { storage, online }), second = client(cloud, { storage, online });
  await first.open(); await second.open();
  connected = false;
  first.edit((s) => { s.fish[0].name = '第一页离线改的'; });
  second.edit((s) => { s.decor[0].x = 0.77; });
  second.engine.persistLocal();
  connected = true;
  // 两个页面都关掉了，之后重新打开
  const later = client(cloud, { storage });
  await later.open(); await settle();
  await later.engine.syncNow(); await settle();
  assert.equal(cloud.room.state.fish[0].name, '第一页离线改的');
  assert.equal(cloud.room.state.decor[0].x, 0.77);
  assert.equal(later.engine.isDirty, false);
  const stored = later.store.readMeta('me', ROOM);
  assert.equal(stored.queue.length, 0, 'delivered edits do not linger for the next visit');
});

test('leaving the page sends the change itself, not a permission question first', async () => {
  const cloud = server(), mine = client(cloud);
  await mine.open();
  cloud.calls.apply.length = 0;
  mine.edit((s) => { s.fish[1].name = '锁屏前'; });
  let release; const never = new Promise((r) => { release = r; });
  const probe = cloud.api.probe; cloud.api.probe = () => never; // 页面随时会被系统冻结，等不到往返
  mine.engine.flush({ reason: 'hidden', keepalive: true });
  await settle();
  assert.equal(cloud.calls.apply.length, 1);
  assert.equal(cloud.calls.apply[0].options.keepalive, true);
  assert.equal(cloud.room.state.fish[1].name, '锁屏前');
  cloud.api.probe = probe; release({ ok: false, code: 'network_error' });
  await settle();
  await mine.engine.syncNow(); await settle();
  assert.equal(cloud.room.state.fish.filter((f) => f.name === '锁屏前').length, 1, 'the normal pass recognises it by its id');
  assert.equal(mine.engine.isDirty, false);
});

test('a burst of feeding is sent compactly and a daily limit never blocks syncing', async () => {
  const cloud = server(), mine = client(cloud);
  await mine.open();
  const [a, b] = mine.state.fish.map((f) => f.id);
  for (let i = 0; i < 6; i += 1) mine.engine.queueFeed(a);
  for (let i = 0; i < 10; i += 1) mine.engine.queueFeed(b);
  assert.equal(mine.engine.pendingFeeds, 16, 'the count shown to people is still in bites');
  await mine.engine.syncNow(); await settle();
  assert.equal(cloud.calls.feed.reduce((n, f) => n + f.bites, 0), 16);
  assert.ok(cloud.calls.feed.length <= 4, `16 bites took ${cloud.calls.feed.length} requests`);
  assert.ok(cloud.calls.feed.every((f) => f.bites >= 1 && f.bites <= 8));

  mine.engine.queueFeed(a);
  mine.edit((s) => { s.fish[0].name = '照常同步'; });
  cloud.failWith((kind) => kind === 'feed' ? { ok: false, code: 'rate_limited', error: '今天的操作较多' } : null);
  await mine.engine.syncNow(); await settle();
  assert.equal(cloud.room.state.fish[0].name, '照常同步');
  assert.equal(mine.engine.snapshot.status, STATUS.SYNCED, 'over-feeding does not leave the tank in an error state for a day');
  assert.equal(mine.engine.pendingFeeds, 0);
});
