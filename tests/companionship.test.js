import test from 'node:test';
import assert from 'node:assert/strict';
import { dateStamp, dayPeriod, isLampOff, sceneCaption, solarTerm } from '../web/almanac.js';
import { FOOTPRINTS_KEY, anniversaries, createFootprints, describeBond } from '../web/milestones.js';
import { createNowLine, describeMoment, pickMoment } from '../web/ui/now-line.js';

const memory = (initial = {}) => {
  const map = new Map(Object.entries(initial));
  return { getItem: (k) => map.has(k) ? map.get(k) : null, setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k), map };
};

test('photos are stamped with the local date and its solar term', () => {
  assert.equal(dateStamp(new Date(2026, 11, 25, 9)), '2026.12.25 · 冬至');
  assert.equal(dateStamp(new Date(2027, 1, 6, 23, 59)), '2027.02.06 · 立春');
});

test('solar terms land on their real calendar days', () => {
  // 公布的交节日期（北京时间）。允许相差一天，因为测试机器可能在别的时区。
  for (const [y, m, d, name] of [[2024, 2, 4, '立春'], [2025, 3, 20, '春分'], [2025, 6, 21, '夏至'], [2025, 9, 23, '秋分'], [2025, 12, 21, '冬至'],
    [2026, 2, 4, '立春'], [2026, 4, 5, '清明'], [2026, 8, 7, '立秋'], [2026, 12, 22, '冬至'], [2027, 1, 5, '小寒']]) {
    const near = [-1, 0, 1].map((shift) => solarTerm(new Date(y, m - 1, d + shift, 12)));
    assert.ok(near.some((t) => t.first && t.name === name), `${name} ${y} starts within a day of ${m}/${d}`);
    assert.equal(solarTerm(new Date(y, m - 1, d + 5)).name, name, 'the term continues for the following days');
  }
});

test('captions follow the clock, stay fixed within a period and cover every hour', () => {
  for (let hour = 0; hour < 24; hour += 1) {
    const caption = sceneCaption(new Date(2026, 11, 25, hour, 10));
    assert.match(caption.title, /^冬至 · .+/);
    assert.deepEqual(caption, sceneCaption(new Date(2026, 11, 25, hour, 40)));
    assert.ok(caption.line.length > 3);
  }
  assert.equal(dayPeriod(new Date(2026, 0, 1, 23, 30)).name, '深夜');
  assert.equal(dayPeriod(new Date(2026, 0, 1, 2)).name, '深夜');
  assert.equal(isLampOff(new Date(2026, 0, 1, 12)), false);
  assert.equal(isLampOff(new Date(2026, 0, 1, 19, 1)), true);
  assert.equal(isLampOff(new Date(2026, 0, 1, 6, 0)), true);
});

test('growing up is celebrated once, never for fish first seen or restored from an older save', () => {
  const storage = memory();
  let now = 1000;
  const prints = createFootprints(storage, () => now);
  const fish = { id: 'a', name: '小满', growth: 0.5 };
  assert.deepEqual(prints.observe([fish]), [], 'an existing subadult is registered silently');
  now = 2000;
  assert.deepEqual(prints.observe([{ ...fish, growth: 0.71 }]).map((g) => g.stage.key), ['adult']);
  assert.deepEqual(prints.observe([{ ...fish, growth: 0.72 }]), []);
  assert.deepEqual(prints.datesOf('a'), { adult: 2000 });
  assert.deepEqual(prints.datesOf('unknown'), {}, 'unwitnessed dates are left blank, not guessed');
  assert.deepEqual(createFootprints(storage).datesOf('a'), { adult: 2000 }, 'survives a reload');
  prints.observe([{ ...fish, growth: 0.2 }]);
  assert.deepEqual(prints.datesOf('a'), {}, 'rolling back to an older save removes the later date');
  now = 3000;
  assert.equal(prints.observe([{ ...fish, growth: 0.45 }]).length, 1);
});

test('footprints survive broken or denied storage and stay bounded', () => {
  assert.deepEqual(createFootprints(memory({ [FOOTPRINTS_KEY]: '{oops' })).observe([{ id: 'a', growth: 0 }]), []);
  assert.deepEqual(createFootprints(memory({ [FOOTPRINTS_KEY]: '{"a":{"stage":"x"}}' })).observe([{ id: 'a', growth: 0.9 }]), []);
  const denied = { getItem() { throw Error('denied'); }, setItem() { throw Error('denied'); } };
  const prints = createFootprints(denied);
  prints.observe([{ id: 'a', growth: 0 }]);
  assert.equal(prints.observe([{ id: 'a', growth: 0.2 }]).length, 1, 'still works for this visit');
  const storage = memory();
  let now = 0;
  const many = createFootprints(storage, () => now += 1);
  for (let i = 0; i < 200; i += 1) many.observe([{ id: `f${i}`, growth: 0 }]);
  assert.ok(Object.keys(JSON.parse(storage.map.get(FOOTPRINTS_KEY))).length <= 80);
});

test('anniversaries and closeness come only from real dates and real meals', () => {
  const DAY = 86400000, now = 500 * DAY;
  const fish = (days) => ({ id: `d${days}`, name: `d${days}`, born: now - (days - 1) * DAY - 1000 });
  assert.deepEqual(anniversaries([fish(1), fish(7), fish(8), fish(100), fish(365), fish(366)], now).map((a) => a.day), [7, 100, 365]);
  assert.notEqual(describeBond(0), describeBond(200));
  assert.equal(describeBond(undefined), describeBond(0));
});

test('the live line reports real states, prefers the unusual and does not repeat itself', () => {
  const fish = [{ id: 'a', name: '小满', species: 'sunset' }, { id: 'b', name: '泡泡', species: 'mint' }, { id: 'c', name: '须须', species: 'whisker' }];
  const byId = new Map(fish.map((f) => [f.id, f]));
  assert.equal(describeMoment({ id: 'b', mood: 'follow', settled: true, buddyId: 'a' }, byId).text, '泡泡跟在小满身后游');
  assert.equal(describeMoment({ id: 'b', mood: 'follow', settled: true, buddyId: 'gone' }, byId), null);
  assert.equal(describeMoment({ id: 'a', mood: 'rest', settled: true, spot: { kind: 'plant', type: 'vallis' } }, byId, { night: true }).text, '小满挨着细叶苦草睡着了');
  assert.equal(describeMoment({ id: 'zzz', mood: 'cruise' }, byId), null);
  const moments = [{ id: 'a', mood: 'cruise', settled: false, speed: 0.2, height: 0.5 }, { id: 'b', mood: 'glance', settled: true, speed: 0, height: 0.5 }];
  const first = pickMoment(moments, fish, { random: () => 0 });
  assert.match(first.text, /泡泡游到玻璃前/);
  assert.match(pickMoment(moments, fish, { random: () => 0, recent: [first.key] }).text, /小满/);
  assert.equal(pickMoment([], fish), null);
});

test('the live line updates its node only when visible and only when the text changes', () => {
  const writes = [];
  let quiet = true;
  const node = { classList: { add() {}, remove() {} }, set textContent(v) { writes.push(v); } };
  const line = createNowLine({
    node, getMoments: () => [{ id: 'a', mood: 'rest', settled: true, spot: null }], getFish: () => [{ id: 'a', name: '小满', species: 'sunset' }],
    getNight: () => false, isQuiet: () => quiet, setTimer: () => 1, clearTimer() {}
  });
  line.tick();
  assert.equal(writes.length, 0);
  quiet = false;
  line.tick(); line.tick();
  assert.deepEqual(writes, ['小满停下来歇一会儿']);
});
