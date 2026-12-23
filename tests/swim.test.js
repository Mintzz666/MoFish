// 长时间仿真：把「看起来自然」拆成可以断言的事实。随机源固定，结果可复现。
import test from 'node:test';
import assert from 'node:assert/strict';
import { FISH_TYPES } from '../web/catalog.js';
import { fishAppearance, mulberry32 } from '../web/model.js';
import { GAITS, beckon, createSwimmer, familiarity, lureTo, physique, setMood, stepSwimmer } from '../web/aquarium/swim.js';
import { TANK, sandHeightAt } from '../web/aquarium/scene.js';

const DT = 1 / 30;
const OBSTACLES = [
  { id: 'rock', kind: 'rock', type: 'seiryu', solid: true, x: -0.3, z: -0.2, radius: 0.34, top: 0.6, height: 0.5 },
  { id: 'wood', kind: 'wood', type: 'branch', solid: true, x: 1.2, z: -0.4, radius: 0.3, top: 0.9, height: 0.75 },
  { id: 'grass', kind: 'plant', type: 'vallis', solid: false, x: -1.5, z: -0.5, radius: 0.25, top: 1.2, height: 1 }
];

function tank({ count = 9, night = 0, seed = 7, calm = false } = {}) {
  const rnd = mulberry32(seed);
  const env = { halfW: TANK.width / 2, halfD: TANK.depth / 2, waterY: TANK.waterY, floorAt: sandHeightAt, obstacles: OBSTACLES, foods: [], night, calm, lure: null, viewerX: 0 };
  const fish = Array.from({ length: count }, (_, i) => {
    const type = FISH_TYPES[i % FISH_TYPES.length], growth = [0.02, 0.3, 0.6, 1][i % 4], traits = { pace: rnd(), curiosity: rnd(), shoal: rnd() };
    const { size, ...pacing } = physique(type, fishAppearance({ species: type.id, growth, look: { seed: 100 + i, v: 1 } }), growth, { count, pace: traits.pace });
    const swimmer = createSwimmer({
      id: `f${String(i).padStart(2, '0')}`, type, traits, size,
      x: -1.8 + i * 3.6 / Math.max(1, count - 1), y: 1.1, z: (rnd() - 0.5) * 0.8, yaw: rnd() < 0.5 ? 0 : Math.PI, meals: i * 5
    }, rnd);
    return Object.assign(swimmer, pacing);
  });
  const step = (dt = DT) => fish.map((f) => stepSwimmer(f, fish, env, dt, rnd));
  return { env, fish, step, rnd };
}

test('ten minutes of swimming never snaps a heading, leaves the tank or produces an invalid pose', () => {
  const { fish, step, env } = tank();
  let sharpest = 0, right = 0, moving = 0;
  for (let f = 0; f < 600 / DT; f += 1) {
    const before = fish.map((a) => ({ yaw: a.yaw, y: a.y, rate: a.yawRate }));
    step();
    fish.forEach((a, i) => {
      for (const key of ['x', 'y', 'z', 'yaw', 'pitch', 'roll', 'speed', 'phase', 'beat', 'curl', 'pectoral']) assert.ok(Number.isFinite(a[key]), `${a.type.id}.${key}`);
      const turn = Math.abs(Math.atan2(Math.sin(a.yaw - before[i].yaw), Math.cos(a.yaw - before[i].yaw)));
      sharpest = Math.max(sharpest, turn);
      assert.ok(Math.abs(a.x) < env.halfW && Math.abs(a.z) < env.halfD && a.y > 0 && a.y < env.waterY, `${a.type.id} stays in the water`);
      const rise = (a.y - before[i].y) / DT;
      if (Math.abs(rise) > 0.04) { moving += 1; if (Math.sign(rise) === Math.sign(a.pitch)) right += 1; }
    });
  }
  assert.ok(sharpest < 0.2, `turning is always gradual, sharpest single frame was ${sharpest.toFixed(3)} rad`);
  assert.ok(right / moving > 0.85, `fish look where they climb or dive (${(100 * right / moving).toFixed(0)}%)`);
});

test('fish swim instead of sliding: one tail beat carries them about a body length, young or grown', () => {
  for (const type of FISH_TYPES) for (const growth of [0.02, 0.5, 1]) {
    const { size, baseSpeed, beatRate } = physique(type, { lenScale: 1, tempo: 1 }, growth);
    const stride = baseSpeed / (GAITS[type.id].hz * beatRate * 1.2) / size, pace = baseSpeed / size;
    assert.ok(stride > 0.3 && stride < 1.05, `${type.id} at ${growth} covers ${stride.toFixed(2)} body lengths per beat`);
    assert.ok(pace > 0.4 && pace < 4.4, `${type.id} at ${growth} cruises at ${pace.toFixed(2)} body lengths per second`);
    assert.ok(size > 0.07 && size < 0.5, `${type.id} at ${growth} stays a small part of a ${TANK.width} wide window`);
  }
});

test('the tail beat stays smooth no matter how long the page has been open', () => {
  const { fish, step } = tank();
  const jitter = () => {
    let worst = 0;
    for (let f = 0; f < 300; f += 1) {
      const before = fish.map((a) => a.phase);
      step();
      fish.forEach((a, i) => { worst = Math.max(worst, (a.phase - before[i] + Math.PI * 2) % (Math.PI * 2)); });
    }
    return worst;
  };
  const early = jitter();
  for (const a of fish) a.clock += 6 * 3600;
  for (const a of fish) { a.moodUntil += 6 * 3600; a.strokeUntil += 6 * 3600; a.goalUntil += 6 * 3600; }
  const late = jitter();
  const limit = Math.PI * 2 * Math.max(...Object.values(GAITS).map((g) => g.hz)) * 2.2 * DT;
  assert.ok(early < limit && late < limit, `phase advances evenly: ${early.toFixed(2)} then ${late.toFixed(2)} rad per frame`);
});

test('bodies rarely overlap even in a full tank of twelve', () => {
  const { fish, step } = tank({ count: 12, seed: 21 });
  let overlapping = 0, pairs = 0;
  for (let f = 0; f < 240 / DT; f += 1) {
    step();
    for (let i = 0; i < fish.length; i += 1) for (let j = i + 1; j < fish.length; j += 1) {
      const a = fish[i], b = fish[j];
      pairs += 1;
      if (Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 0.4 * (a.size + b.size) / 2) overlapping += 1;
    }
  }
  assert.ok(overlapping / pairs < 0.03, `${(100 * overlapping / pairs).toFixed(2)}% of pair-frames overlap`);
});

test('every scattered pellet is found, each one is eaten once, and more than one fish gets some', () => {
  const { fish, step, env, rnd } = tank();
  for (let f = 0; f < 60; f += 1) step();
  for (let i = 0; i < 6; i += 1) env.foods.push({ x: -0.3 + rnd() * 0.6, y: env.waterY - 0.04, z: (rnd() - 0.5) * 0.5, age: 0 });
  const eaters = new Set();
  let eaten = 0;
  for (let f = 0; f < 28 / DT && env.foods.length; f += 1) {
    for (const food of env.foods) { food.age += DT; food.y = Math.max(sandHeightAt(food.x, food.z) + 0.02, food.y - 0.05 * DT); }
    for (const a of fish) {
      const got = stepSwimmer(a, fish, env, DT, rnd);
      if (!got) continue;
      env.foods.splice(env.foods.indexOf(got), 1); eaten += 1; eaters.add(a.id);
    }
  }
  assert.equal(eaten, 6);
  assert.ok(eaters.size >= 2, 'pellets are shared around');
  for (let f = 0; f < 60; f += 1) step();
  assert.ok(fish.every((a) => a.mood !== 'chase'), 'feeding time ends when the food is gone');
});

test('night is genuinely quieter, while the nocturnal bottom dweller stays up', () => {
  const activity = (night) => {
    const { fish, step } = tank({ night, seed: 5 });
    const travelled = new Map(fish.map((a) => [a.type.id, 0]));
    for (let f = 0; f < 420 / DT; f += 1) { step(); if (f * DT > 60) for (const a of fish) travelled.set(a.type.id, travelled.get(a.type.id) + a.speed * DT); }
    return travelled;
  };
  const day = activity(0), dark = activity(1);
  const total = (map) => [...map].filter(([id]) => id !== 'whisker').reduce((sum, [, d]) => sum + d, 0);
  assert.ok(total(dark) < total(day) * 0.62, 'day fish settle down after lights out');
  assert.ok(dark.get('whisker') > day.get('whisker') * 0.8, 'the whisker keeps patrolling');
});

test('playing draws the few nearest, most curious fish to the fingertip and leaves the rest alone', () => {
  const { fish, step, env } = tank({ count: 9, seed: 5 });
  const point = { x: 1.2, y: 1.4, z: 0 }, gap = (a) => Math.hypot(a.x - point.x, a.y - point.y, a.z - point.z);
  assert.equal(lureTo(fish, null), null);
  assert.equal(lureTo([], point), null);
  const chosen = lureTo(fish, point).ids, before = new Map(fish.map((a) => [a.id, gap(a)]));
  assert.equal(chosen.size, 4);
  for (let f = 0; f < 8 / DT; f += 1) { env.lure = { ...lureTo(fish, point), ids: chosen }; step(); }
  const called = fish.filter((a) => chosen.has(a.id));
  assert.ok(called.every((a) => gap(a) < Math.max(0.9, before.get(a.id))), 'everyone called has come over');
  assert.ok(called.reduce((sum, a) => sum + gap(a), 0) / called.length < 0.8);
});

test('on a phone the fish keep to the part of the tank you can see, without being glued to it', () => {
  const share = (stage) => {
    const { fish, step, env } = tank({ count: 3, seed: 21 });
    env.stage = stage;
    let seen = 0, frames = 0;
    const left = new Set();
    for (let f = 0; f < 600 / DT; f += 1) {
      step();
      if (f * DT < 30) continue;
      for (const a of fish) { frames += 1; if (Math.abs(a.x - 0.4) < 1.14) seen += 1; else left.add(a.id); }
    }
    return { seen: seen / frames, left: left.size };
  };
  const phone = share({ x: 0.4, half: 1.14 }), wide = share({ x: 0, half: 2.8 });
  assert.ok(phone.seen > 0.72, `in sight ${(100 * phone.seen).toFixed(0)}% of the time`);
  assert.ok(phone.seen > wide.seen + 0.12, `more than when the whole tank is visible (${(100 * wide.seen).toFixed(0)}%)`);
  assert.ok(phone.left > 0, 'they still wander off now and then');
});

test('a greeting, a call and a visit to the glass are gentle, finite and temporary', () => {
  const { fish, step, env, rnd } = tank();
  const [a, b] = fish;
  assert.ok(Number.isFinite(a.roll), 'a fish that was never greeted still has a valid pose');
  a.greetAt = a.clock; beckon(a, { x: 0.4, y: 1.2, z: 0.2 });
  setMood(b, 'glance', fish, env, rnd);
  let closest = Infinity;
  for (let f = 0; f < 24 / DT; f += 1) {
    step();
    if (b.mood === 'glance') closest = Math.min(closest, env.halfD - b.z);
    assert.ok([a.roll, a.beat, b.pitch].every(Number.isFinite));
  }
  assert.ok(closest < 0.9, 'it really comes up to the front glass');
  for (let f = 0; f < 40 / DT; f += 1) step();
  assert.ok(Math.abs(a.roll) < 0.25);
  assert.equal(familiarity(0), 0);
  assert.ok(familiarity(10) < familiarity(60) && familiarity(1e6) <= 1);
  assert.equal(familiarity(undefined), 0);
});

test('identical seeds reproduce the same scene; a zero step changes nothing', () => {
  const run = () => { const t = tank({ seed: 99 }); for (let f = 0; f < 900; f += 1) t.step(); return t.fish.map((a) => [a.x, a.y, a.z, a.yaw]); };
  assert.deepEqual(run(), run());
  const { fish, step } = tank();
  const before = JSON.stringify(fish.map((a) => [a.x, a.y, a.z, a.clock]));
  step(0);
  assert.equal(JSON.stringify(fish.map((a) => [a.x, a.y, a.z, a.clock])), before);
});
