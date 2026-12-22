import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalStore, keys } from '../web/storage.js';
import { initial, initial as _initial, validate } from '../web/model.js';
import { createMemoryStorage } from './helpers/memory-storage.mjs';

const AQUARIUM_A = 'aaaaaaaa-0000-4000-8000-000000000001';
const AQUARIUM_B = 'bbbbbbbb-0000-4000-8000-000000000002';
const ALICE = 'user-alice';
const BOB = 'user-bob';

function tankWith(name) {
  const state = validate(initial(1700000000000));
  state.fish[0].name = name;
  return state;
}

test('游客存档沿用 mofish.v1，读写往返一致', () => {
  const raw = createMemoryStorage();
  const store = createLocalStore(raw);
  assert.equal(store.readGuest(), null);
  assert.equal(store.hasGuest(), false);

  const state = tankWith('老鱼缸');
  store.writeGuest(state);
  assert.equal(store.hasGuest(), true);
  assert.deepEqual(raw.rawKeys(), ['mofish.v1'], '游客存档的键名不变，老用户直接复用');

  const loaded = store.readGuest();
  assert.equal(loaded.fish[0].name, '老鱼缸');
  assert.ok(Number.isFinite(loaded.savedAt));
});

test('坏掉的本地存档返回 null，不把脏数据交给渲染层', () => {
  const store = createLocalStore(createMemoryStorage({ 'mofish.v1': '{ not json' }));
  assert.equal(store.readGuest(), null);

  const wrongShape = createLocalStore(createMemoryStorage({ 'mofish.v1': JSON.stringify({ version: 9, fish: [] }) }));
  assert.equal(wrongShape.readGuest(), null);

  const missingFields = createLocalStore(createMemoryStorage({ 'mofish.v1': JSON.stringify({ version: 1, fish: [{ id: 'x' }] }) }));
  assert.equal(missingFields.readGuest(), null);
});

test('账号缓存按 userId + aquariumId 隔离，互相读不到', () => {
  const raw = createMemoryStorage();
  const store = createLocalStore(raw);

  store.writeAccountState(ALICE, AQUARIUM_A, tankWith('alice 的缸'));
  store.writeAccountState(BOB, AQUARIUM_B, tankWith('bob 的缸'));

  assert.equal(store.readAccountState(ALICE, AQUARIUM_A).fish[0].name, 'alice 的缸');
  assert.equal(store.readAccountState(BOB, AQUARIUM_B).fish[0].name, 'bob 的缸');
  assert.equal(store.readAccountState(ALICE, AQUARIUM_B), null, '换鱼缸 id 读不到别人的缓存');
  assert.equal(store.readAccountState(BOB, AQUARIUM_A), null);

  assert.deepEqual(raw.rawKeys(), [
    keys.accountState(ALICE, AQUARIUM_A),
    keys.accountState(BOB, AQUARIUM_B)
  ].sort());
});

test('未同步副本与元数据也按账号隔离', () => {
  const raw = createMemoryStorage();
  const store = createLocalStore(raw);

  store.writePending(ALICE, AQUARIUM_A, tankWith('待同步'));
  store.writeMeta(ALICE, AQUARIUM_A, { revision: 7, lastGrowthAt: 123 });
  store.writePending(BOB, AQUARIUM_B, tankWith('bob 待同步'));

  assert.equal(store.readPending(ALICE, AQUARIUM_A).state.fish[0].name, '待同步');
  assert.equal(store.readPending(BOB, AQUARIUM_B).state.fish[0].name, 'bob 待同步');
  assert.equal(store.readPending(ALICE, AQUARIUM_B), null);
  assert.deepEqual(store.readMeta(ALICE, AQUARIUM_A), { revision: 7, lastGrowthAt: 123 });

  store.clearPending(ALICE, AQUARIUM_A);
  assert.equal(store.readPending(ALICE, AQUARIUM_A), null);
  assert.equal(store.readPending(BOB, AQUARIUM_B).state.fish[0].name, 'bob 待同步', '清一个账号不影响另一个');
});

test('当前鱼缸指针：离线时用来找回本地缓存', () => {
  const store = createLocalStore(createMemoryStorage());
  assert.equal(store.readCurrent(ALICE), null);
  store.writeCurrent(ALICE, { aquariumId: AQUARIUM_A, revision: 3, lastGrowthAt: '2026-01-01T00:00:00.000Z' });
  assert.equal(store.readCurrent(ALICE).aquariumId, AQUARIUM_A);
  assert.equal(store.readCurrent(ALICE).revision, 3);
  assert.equal(store.readCurrent(BOB), null, '别的账号没有指针');
  store.clearCurrent(ALICE);
  assert.equal(store.readCurrent(ALICE), null);
});

test('会话存取只保存 Supabase 返回的会话，不碰密码', () => {
  const raw = createMemoryStorage();
  const store = createLocalStore(raw);
  store.writeSession({ access_token: 'a.b.c', refresh_token: 'r', expires_at: 1, user: { id: ALICE, email: 'a@x.com' } });
  assert.equal(store.readSession().user.id, ALICE);
  const serialized = JSON.stringify(raw.snapshot());
  assert.ok(!/password/i.test(serialized), '本地不保存任何密码字段');
  store.clearSession();
  assert.equal(store.readSession(), null);
});

test('forgetUser 只清除该账号派生键，游客存档与其它账号不受影响', () => {
  const raw = createMemoryStorage();
  const store = createLocalStore(raw);

  store.writeGuest(tankWith('游客缸'));
  store.writeAccountState(ALICE, AQUARIUM_A, tankWith('alice'));
  store.writePending(ALICE, AQUARIUM_A, tankWith('alice pending'));
  store.writeMeta(ALICE, AQUARIUM_A, { revision: 1 });
  store.writeCurrent(ALICE, { aquariumId: AQUARIUM_A, revision: 1 });
  store.writeAccountState(BOB, AQUARIUM_B, tankWith('bob'));

  const before = raw.rawKeys();
  assert.ok(before.some(k => k.includes(ALICE)));
  assert.deepEqual(store.listKeysForUser(ALICE), before.filter(k => k.includes(ALICE)));

  const removed = store.forgetUser(ALICE);
  assert.equal(removed, before.filter(k => k.includes(ALICE)).length);

  assert.equal(store.hasGuest(), true, '游客存档必须保留');
  assert.equal(store.readAccountState(BOB, AQUARIUM_B).fish[0].name, 'bob');
  assert.equal(store.readAccountState(ALICE, AQUARIUM_A), null);
  assert.equal(store.readPending(ALICE, AQUARIUM_A), null);
  assert.equal(store.readMeta(ALICE, AQUARIUM_A), null);
  assert.equal(store.readCurrent(ALICE), null);
});

test('未提交的进食事件按账号+鱼缸隔离，可反复落盘与清理', () => {
  const raw = createMemoryStorage();
  const store = createLocalStore(raw);
  assert.deepEqual(store.readFeeds(ALICE, AQUARIUM_A), []);

  const items = [
    { op: 'op-1', fishId: 'fish-a', bites: 1, at: 1000 },
    { op: 'op-2', fishId: 'fish-b', bites: 2, at: 2000 }
  ];
  assert.equal(store.writeFeeds(ALICE, AQUARIUM_A, items), true);
  assert.equal(store.readFeeds(ALICE, AQUARIUM_A).length, 2);
  assert.deepEqual(store.readFeeds(BOB, AQUARIUM_A), [], '别的账号读不到');
  assert.deepEqual(store.readFeeds(ALICE, AQUARIUM_B), [], '别的鱼缸读不到');

  // 坏数据不会让读取崩掉：只保留合法条目
  raw.setItem(keys.feeds(ALICE, AQUARIUM_A), JSON.stringify({ v: 1, items: [{ op: 1 }, items[0]] }));
  const tolerant = store.readFeeds(ALICE, AQUARIUM_A);
  assert.equal(tolerant.length, 1);
  assert.equal(tolerant[0].op, 'op-1');

  // 清空会删除键，而不是留一个空数组
  store.writeFeeds(ALICE, AQUARIUM_A, []);
  assert.equal(raw.getItem(keys.feeds(ALICE, AQUARIUM_A)), null);

  store.writeFeeds(ALICE, AQUARIUM_A, items);
  assert.ok(raw.rawKeys().includes(keys.feeds(ALICE, AQUARIUM_A)));
  store.forgetUser(ALICE);
  assert.ok(!raw.rawKeys().includes(keys.feeds(ALICE, AQUARIUM_A)), '清除本机该账号缓存时一并清掉进食队列');
});

test('storage 抛异常（隐私模式配额）时返回 false 而不是崩掉', () => {
  const hostile = {
    getItem() { throw new Error('blocked'); },
    setItem() { throw new Error('quota'); },
    removeItem() { throw new Error('blocked'); },
    key() { throw new Error('blocked'); },
    length: 0
  };
  const store = createLocalStore(hostile);
  assert.equal(store.readGuest(), null);
  assert.equal(store.writeGuest(tankWith('x')), false);
  assert.equal(store.hasGuest(), false);
  assert.deepEqual(store.listKeysForUser(ALICE), []);
  assert.equal(store.forgetUser(ALICE), 0);
});

test('另一页保存后，旧页即使在登录时读过新内容也不能自动覆盖', () => {
  const raw = createMemoryStorage();
  const first = createLocalStore(raw), second = createLocalStore(raw);
  first.writeGuest(tankWith('开场'));
  const old = second.openGuest();
  assert.equal(first.writeGuest(tankWith('新进度')), true);
  assert.equal(second.readGuest().fish[0].name, '新进度');
  assert.equal(second.writeGuest(old), false);
  assert.equal(second.writeGuest(old, {replace:true}), false);
  assert.equal(second.guestIssue, 'changed');
  assert.equal(second.openGuest().fish[0].name, '新进度');
  assert.equal(second.writeGuest(tankWith('继续')), true);
});

test('不可读的档只允许明确恢复，先逐字保留原件，空间不足时原档不动', () => {
  const raw = createMemoryStorage({[keys.guest()]:'{"fish":[损坏\n'});
  const before = raw.getItem(keys.guest());
  const store = createLocalStore(raw);
  assert.equal(store.openGuest(), null);
  assert.equal(store.guestIssue,'unreadable');
  assert.equal(store.writeGuest(initial()),false);
  const orig=raw.setItem;
  raw.setItem=()=>{throw Error('空间不足');};
  assert.equal(store.writeGuest(initial(),{replace:true}),false);
  assert.equal(raw.getItem(keys.guest()),before);
  raw.setItem=orig;
  assert.equal(store.writeGuest(tankWith('恢复'),{replace:true}),true);
  assert.equal(store.guestBackups()[0].raw,before);
  assert.equal(store.openGuest().fish[0].name,'恢复');
  assert.equal(store.guestIssue,'');
});

test('首次读取被拒后突然恢复，不能用空白鱼缸覆盖原有内容',()=>{
  const raw=createMemoryStorage({[keys.guest()]:JSON.stringify(tankWith('原来的鱼'))});
  const get=raw.getItem;
  raw.getItem=()=>{throw Error('denied');};
  const store=createLocalStore(raw);
  assert.equal(store.openGuest(),null);
  raw.getItem=get;
  assert.equal(store.writeGuest(initial()),false);
  assert.equal(store.guestIssue,'changed');
  assert.equal(store.openGuest().fish[0].name,'原来的鱼');
});

test('导入备份已成功但存新档失败，自动保存仍受保护且重试不会产生重复备份',()=>{
  const raw=createMemoryStorage({[keys.guest()]:'未识别原件'});
  const store=createLocalStore(raw);
  store.openGuest();
  const write=raw.setItem;
  raw.setItem=(k,v)=>{if(k===keys.guest())throw Error('full');write(k,v);};
  assert.equal(store.writeGuest(initial(),{replace:true}),false);
  raw.setItem=write;
  assert.equal(store.writeGuest(initial()),false);
  assert.equal(store.writeGuest(initial(),{replace:true}),true);
  assert.equal(store.guestBackups().length,1);
  const [backup]=store.guestBackups();
  assert.equal(store.removeGuestBackup(keys.guest(),raw.getItem(keys.guest())),false);
  assert.equal(store.removeGuestBackup(backup.key,'other'),false);
  assert.equal(store.removeGuestBackup(backup.key,backup.raw),true);
  assert.ok(store.readGuest());
});
