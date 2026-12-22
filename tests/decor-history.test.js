import test from 'node:test';
import assert from 'node:assert/strict';
import { createDecorHistory } from '../web/decor-history.js';
import { initial, cloneState } from '../web/model.js';

test('撤销只恢复造景，保留之后的鱼名、成长、进食和夜间设置', () => {
  const history = createDecorHistory({ getScope: () => 1 });
  const before = initial();
  const live = cloneState(before);
  live.decor[0].rot += 0.4;
  history.record(before,live,live.decor[0].id);
  live.fish[0].name = '新的名字';
  live.fish[0].growth = 0.8;
  live.fish[0].meals = 42;
  live.night = true;
  const restored = history.restore(live);
  assert.ok(Math.abs(restored.decor[0].rot - before.decor[0].rot) < 1e-9);
  assert.deepEqual(restored.fish, live.fish);
  assert.equal(restored.night, true);
});

test('退出、换号或重新对账后不能撤销上一身份的布局', () => {
  let scope = 1;
  const history = createDecorHistory({ getScope: () => scope });
  const state=initial();
  history.record(state,{...state,decor:[]},state.decor[0].id);
  scope++;
  assert.equal(history.length, 0);
  assert.equal(history.restore(initial()), null);
});

test('取消新物件会从撤销历史移除它，并保留更早的布局撤销',()=>{
  const history=createDecorHistory({getScope:()=>1});
  const before=initial(),placed=cloneState(before);
  placed.decor[0].rot+=0.4;
  history.record(before,placed,placed.decor[0].id);
  const pending=cloneState(placed);
  pending.decor.push({...pending.decor[0],id:'pending-fixture'});
  history.record(placed,pending,'pending-fixture');
  pending.decor.at(-1).rot+=0.7;
  history.discardObject('pending-fixture',placed);
  assert.equal(history.length,1);
  const restored=history.restore(placed);
  assert.deepEqual(restored.decor,before.decor);
  assert.ok(!restored.decor.some(d=>d.id==='pending-fixture'));
});

test('共享撤销保留新石头和伙伴改动，同物件发生变化时拒绝',()=>{
  const history=createDecorHistory({getScope:()=>1});
  const first=initial(), mine=cloneState(first);
  mine.decor[0].x=.5;
  const id=mine.decor[0].id;
  history.record(first,mine,id);
  const live=cloneState(mine);
  live.decor[1].z=.61;
  live.decor.push({...live.decor[1],id:'partner'});
  const undone=history.restore(live);
  assert.deepEqual(undone.decor.slice(1),live.decor.slice(1));
  assert.deepEqual(undone.decor[0],first.decor[0]);
  history.record(first,mine,id);
  live.decor[0].x=.71;
  assert.throws(()=>history.restore(live),/新变化/);
  assert.equal(live.decor[0].x,.71);
});
