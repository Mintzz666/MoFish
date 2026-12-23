// 鱼的游动与日常：纯逻辑，不依赖渲染器，随机源可注入，便于在 Node 里长时间仿真。
//
// 旧实现的三个根本问题，这里从结构上消除：
//   1. 撞到边界直接改朝向 → 现在只有「角速度」能改变朝向，且角速度本身连续；
//   2. sin(时间 × 变化的频率) → 开得越久相位跳得越厉害；现在逐帧累积相位；
//   3. 上下漂移与头部朝向无关 → 现在先抬头/低头，再沿身体方向前进。
//
// 坐标：x 左右、y 向上、z 朝观众。yaw 是 XZ 平面朝向（0 = +x，π/2 = 朝观众）。
import { angleDelta, clamp, smoothstep } from './motion.js';
import { fishSizeFactor } from '../model.js';

const TAU = Math.PI * 2;
const ease = (rate, dt) => 1 - Math.exp(-rate * dt);

/**
 * 各鱼型的泳姿。beat 尾尖摆幅（体长比例）、wave 体内波数（弧度/体长）、hz 巡游摆尾频率、
 * stroke/coast 蹬水与滑行时长（秒）、glide 滑行时保留的速度比例、pitch 最大俯仰、curl 转弯时身体能弯多少。
 */
export const GAITS = Object.freeze({
  sunset: { beat: 0.105, wave: 5.0, hz: 0.95, stroke: [1.2, 2.6], coast: [0.5, 1.3], glide: 0.66, pitch: 0.3, curl: 0.62, flutter: 1 },
  mint: { beat: 0.085, wave: 5.4, hz: 1.9, stroke: [0.5, 1.3], coast: [0.5, 1.4], glide: 0.55, pitch: 0.38, curl: 0.8, flutter: 0.6 },
  moon: { beat: 0.062, wave: 4.0, hz: 0.75, stroke: [2, 4], coast: [0.8, 2], glide: 0.72, pitch: 0.2, curl: 0.42, flutter: 1.15 },
  coral: { beat: 0.095, wave: 4.8, hz: 1.15, stroke: [0.9, 2], coast: [0.6, 1.5], glide: 0.6, pitch: 0.3, curl: 0.58, flutter: 0.9 },
  ribbon: { beat: 0.115, wave: 8.2, hz: 0.95, stroke: [3, 6], coast: [0.4, 0.9], glide: 0.75, pitch: 0.34, curl: 1.05, flutter: 0.8, eel: 1 },
  puff: { beat: 0.05, wave: 3.4, hz: 1.5, stroke: [1.4, 3], coast: [0.8, 2], glide: 0.55, pitch: 0.16, curl: 0.3, flutter: 1, hover: 1 },
  fan: { beat: 0.052, wave: 3.8, hz: 0.62, stroke: [2.2, 4.4], coast: [1, 2.4], glide: 0.74, pitch: 0.18, curl: 0.4, flutter: 1.2 },
  dart: { beat: 0.08, wave: 5.6, hz: 2.2, stroke: [0.35, 0.9], coast: [0.5, 1.5], glide: 0.48, pitch: 0.42, curl: 0.8, flutter: 0.5 },
  whisker: { beat: 0.085, wave: 5.8, hz: 1.1, stroke: [1, 2.2], coast: [0.8, 2.4], glide: 0.42, pitch: 0.26, curl: 0.78, flutter: 0.7, bottom: 1, nocturnal: 1 }
});

const between = (rnd, [a, b]) => a + (b - a) * rnd();

/** 喂过的次数越多越熟：只由真实 meals 推导，不新增存档字段。 */
export function familiarity(meals) {
  const n = Number.isFinite(meals) ? Math.max(0, meals) : 0;
  return 1 - Math.exp(-n / 24);
}

/**
 * 一条鱼现在多长、游多快、尾巴摆多勤。立体和平面画面共用同一套比例。
 * 整个窗口就是鱼缸：成鱼身长多在缸宽的二十二分之一到十六分之一，鱼苗再小四成；高身的鱼再收一点，长大了也不会顶满水层。
 * 小鱼苗游得慢、尾巴摆得勤：摆一次尾巴前进半个到一个身长，看起来是在「游」，不是在「滑」。
 */
export function physique(type, appearance, growth, { count = 1, pace = 0.5 } = {}) {
  const grown = 0.16 + 0.33 * fishSizeFactor(growth), young = Math.sqrt(grown / 0.49);
  const crowd = 1 - 0.15 * clamp((count - 4) / 8, 0, 1), slim = 1 - 0.16 * clamp((type.body.depth - 0.55) / 0.4, 0, 1);
  return {
    size: type.body.len * appearance.lenScale * grown * crowd * slim,
    baseSpeed: type.motion.speed * (0.6 + 0.24 * pace) * appearance.tempo * 0.78 * young,
    beatRate: 1.25 / young
  };
}

export function createSwimmer({ id, type, traits, size, x, y, z, yaw, phase = 0, meals = 0 }, rnd = Math.random) {
  const gait = GAITS[type.id] || GAITS.sunset;
  return {
    id, type, traits, gait, size, meals,
    x, y, z, yaw,
    yawRate: 0, pitch: 0, roll: 0, speed: 0,
    phase, sway: rnd() * TAU, scull: rnd() * TAU,
    beat: 0.4, curl: 0, pectoral: 0,
    mood: 'cruise', settled: false, moodUntil: 2 + rnd() * 10,
    goal: null, goalUntil: 0, buddyId: null, spotId: null, turnSign: 0,
    stroking: rnd() < 0.7, strokeUntil: rnd() * 2,
    clock: 0, greetAt: -Infinity, callUntil: -Infinity, call: null, ateAt: -Infinity, foodSeen: 0,
    baseSpeed: 0.3, beatRate: 1
  };
}

/** 当前朝向下，身体在水平面上占的半长/半宽，以及能待的水层。 */
function reach(a, env) {
  const body = a.type.body;
  const half = a.size * body.depth * 0.5;
  const thick = a.size * (body.depth * body.width * 0.5 + 0.03);
  const c = Math.abs(Math.cos(a.yaw)), s = Math.abs(Math.sin(a.yaw));
  const long = a.size * 0.6;
  const x = env.halfW - 0.05 - (c * long + s * thick);
  const z = env.halfD - 0.06 - (s * long + c * thick);
  // 高背鳍的鱼需要更多上方空间；贴底的鱼允许几乎擦着沙面。
  const crest = half * (1 + Math.min(0.75, (a.type.fins?.dorsalSize || 0.2)));
  const low = env.floorAt(a.x, a.z) + half + (a.gait.bottom ? 0.02 : 0.07);
  return { x: Math.max(0.1, x), z: Math.max(0.05, z), low, high: Math.max(low + 0.05, env.waterY - crest - 0.05) };
}

function layerOf(a, room) {
  return room.low + (room.high - room.low) * clamp(a.type.motion.depthBias, 0, 1);
}

function clearOf(goal, a, env) {
  for (const o of env.obstacles) {
    if (!o.solid) continue;
    const keep = o.radius + a.size * 0.3 + 0.1;
    const dx = goal.x - o.x, dz = goal.z - o.z, d = Math.hypot(dx, dz);
    if (d >= keep || goal.y > o.top + a.size * a.type.body.depth * 0.5) continue;
    if (d < 0.01) { goal.z += keep; continue; }
    goal.x = o.x + dx / d * keep;
    goal.z = o.z + dz / d * keep;
  }
  return goal;
}

/** 竖屏、或者凑近看的时候，窗口里只有一段鱼缸。整缸都看得见时返回 null。 */
function inSight(env) {
  return env.stage && env.stage.half < env.halfW * 0.85 ? env.stage : null;
}

/** 巡游航点：多走横向长线（侧面最好看），前后只做小幅变化。只看得到一段鱼缸时，多半就在你眼前来回，偶尔才游出画面。 */
function pickCourse(a, env, rnd) {
  const room = reach(a, env);
  const span = env.halfW - a.size * 0.62;
  const view = inSight(env), near = view && rnd() < 0.82;
  const half = near ? Math.min(view.half, span) : span, middle = near ? clamp(view.x, half - span, span - half) : 0;
  const side = a.x >= middle ? -1 : 1;
  const x = rnd() < 0.8 ? middle + side * half * (0.4 + 0.52 * rnd()) : a.x + (rnd() - 0.5) * half;
  const depth = env.halfD - a.size * 0.28;
  const z = clamp(a.z * 0.3 + (rnd() - 0.5) * depth * 1.5, -depth * 0.82, depth * 0.82);
  const band = (room.high - room.low) * (a.gait.bottom ? 0.1 : 0.46);
  const y = clamp(layerOf(a, room) + (rnd() - 0.5) * band, room.low, room.high);
  a.goal = clearOf({ x: clamp(x, -span, span), y, z }, a, env);
  a.goalUntil = a.clock + 9 + rnd() * 8;
}

function pickSpot(a, env, rnd, filter) {
  let choices = env.obstacles.filter(filter);
  if (!choices.length) return null;
  const view = inSight(env), seen = view ? choices.filter((o) => Math.abs(o.x - view.x) < view.half) : [];
  if (seen.length && rnd() < 0.8) choices = seen;
  choices.sort((p, q) => Math.hypot(p.x - a.x, p.z - a.z) - Math.hypot(q.x - a.x, q.z - a.z));
  return choices[Math.floor(rnd() * Math.min(3, choices.length))];
}

function pickBuddy(a, swimmers, rnd) {
  let best = null, score = Infinity;
  for (const other of swimmers) {
    if (other === a || other.buddyId === a.id || other.mood === 'rest') continue;
    const kin = other.type.id === a.type.id ? 0 : 0.9;
    const s = Math.hypot(other.x - a.x, other.z - a.z) * 0.5 + kin + Math.abs(other.size - a.size) + rnd() * 0.6;
    if (s < score) { score = s; best = other; }
  }
  return best;
}

/** 换一件事做。权重只由性格、鱼型、熟悉度和昼夜决定。 */
function changeMood(a, swimmers, env, rnd) {
  const night = clamp(env.night || 0, 0, 1);
  const awake = a.gait.nocturnal ? 0.4 + night * 0.9 : 1 - night * 0.62;
  const known = familiarity(a.meals);
  const glancing = swimmers.some(s => s !== a && s.mood === 'glance');
  const options = [
    ['cruise', 1.15 * awake],
    ['follow', a.traits.shoal > 0.5 ? (a.traits.shoal - 0.3) * 0.9 * awake : 0],
    ['graze', (a.gait.bottom ? 0.5 : 0.24) * awake],
    ['rest', ((1 - a.traits.pace) * 0.24 + (a.gait.hover ? 0.16 : 0)) * (a.gait.nocturnal ? 1.6 - night : 1) + night * (a.gait.nocturnal ? 0.1 : 2.4)],
    ['glance', glancing ? 0 : (0.05 + known * 0.17 + a.traits.curiosity * 0.08) * (1 - night * 0.75)]
  ];
  let roll = rnd() * options.reduce((sum, [, w]) => sum + w, 0);
  let next = 'cruise';
  for (const [name, w] of options) { roll -= w; if (roll <= 0) { next = name; break; } }
  setMood(a, next, swimmers, env, rnd);
}

export function setMood(a, mood, swimmers, env, rnd = Math.random) {
  const night = clamp(env.night || 0, 0, 1);
  a.mood = mood; a.settled = false; a.buddyId = null; a.spotId = null; a.goal = null;
  const room = reach(a, env);
  if (mood === 'follow') {
    const buddy = pickBuddy(a, swimmers, rnd);
    if (buddy) { a.buddyId = buddy.id; a.moodUntil = a.clock + 7 + rnd() * 9; return; }
  } else if (mood === 'graze' || mood === 'rest') {
    const spot = pickSpot(a, env, rnd, o => mood === 'graze' ? o.kind !== 'wood' || a.gait.bottom : o.kind !== 'rock');
    const height = a.size * a.type.body.depth;
    if (spot) {
      const angle = Math.atan2(a.z - spot.z, a.x - spot.x) + (rnd() - 0.5) * 1.2;
      const gap = spot.radius * (spot.solid ? 1 : 0.62) + a.size * (mood === 'graze' ? 0.52 : 0.34) + 0.05;
      const span = env.halfW - a.size * 0.62, depth = env.halfD - a.size * 0.34;
      const y = mood === 'graze'
        ? clamp(env.floorAt(spot.x, spot.z) + spot.height * (0.35 + rnd() * 0.4), room.low, room.high)
        : clamp(room.low + (a.gait.bottom ? 0 : height * 0.25 + 0.08 + rnd() * 0.25), room.low, room.high);
      a.goal = { x: clamp(spot.x + Math.cos(angle) * gap, -span, span), y, z: clamp(spot.z + Math.sin(angle) * gap, -depth, depth) };
      a.spotId = spot.id;
      a.face = mood === 'graze' ? { x: spot.x, z: spot.z } : null;
      a.moodUntil = a.clock + (mood === 'graze' ? 16 : night > 0.5 ? 70 : 34);
      return;
    }
    if (mood === 'rest') {
      a.goal = { x: a.x + Math.cos(a.yaw) * 0.4, y: room.low + (a.gait.bottom ? 0 : 0.12), z: a.z * 0.8 };
      a.face = null; a.moodUntil = a.clock + 30; return;
    }
  } else if (mood === 'glance') {
    const span = env.halfW - a.size * 0.7;
    const view = inSight(env);
    const x = clamp(view ? view.x + (rnd() - 0.5) * view.half * 1.5 : (env.viewerX || 0) * 0.4 + (rnd() - 0.5) * 2.4, -span, span);
    a.goal = { x, y: clamp(0.95 + rnd() * 0.55, room.low, room.high), z: env.halfD - a.size * 0.62 - 0.12 };
    a.face = { x: x + (rnd() < 0.5 ? -1 : 1) * 1.6, z: env.halfD + 3.4 };
    a.moodUntil = a.clock + 15;
    return;
  }
  a.mood = 'cruise';
  a.moodUntil = a.clock + 12 + rnd() * 15;
  pickCourse(a, env, rnd);
}

/** 逗鱼：离指尖最近、最好奇的几条会跟过来。没有指尖或没有鱼时返回 null。 */
export function lureTo(swimmers, point, limit = 4) {
  if (!point || !swimmers.length) return null;
  const near = swimmers.map((s) => ({ s, far: Math.hypot(s.x - point.x, s.y - point.y, s.z - point.z) - s.traits.curiosity * 1.2 })).sort((a, b) => a.far - b.far);
  return { ids: new Set(near.slice(0, limit).map(({ s }) => s.id)), x: point.x, y: point.y, z: point.z };
}

/** 有人回来了 / 轻触水面：叫一声，好奇的鱼会凑过来看看。 */
export function beckon(a, point, seconds = 2.6) {
  a.call = point; a.callUntil = a.clock + seconds;
}

function nearestFood(a, env) {
  let pick = null, best = 34;
  const reaction = 0.12 + (1 - a.traits.pace) * 0.5;
  for (const food of env.foods) {
    const dx = food.x - a.x, dy = food.y - a.y, dz = food.z - a.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (food.age < reaction + Math.sqrt(d2) * 0.07) continue; // 离得远的反应慢一点，不会齐刷刷转头
    const crowd = food.claim && food.claim !== a.id ? 1.4 : 0; // 已经有鱼盯上的，尽量让一让
    if (d2 + crowd < best) { best = d2 + crowd; pick = food; }
  }
  return pick;
}

/**
 * 推进一条鱼。返回被吃掉的食物对象（没有则 null），由调用方移除并记账。
 * swimmers 是全部同伴；env 见 view3d.js 的 swimEnvironment()。
 */
export function stepSwimmer(a, swimmers, env, dt, rnd = Math.random) {
  if (!(dt > 0)) return null;
  a.clock += dt;
  const night = clamp(env.night || 0, 0, 1);
  const calm = env.calm ? 0.72 : 1;
  const base = a.baseSpeed * calm * (a.gait.nocturnal ? 0.85 + night * 0.2 : 1 - night * 0.34);
  const room = reach(a, env);

  // ---------------------------------------------------------------- 想去哪
  const food = nearestFood(a, env);
  let gx, gy, gz, want = base, urgency = 1, arrive = true, face = null;
  if (food) {
    food.claim = a.id;
    gx = food.x; gy = food.y; gz = food.z;
    want = (a.baseSpeed * 1.75 + 0.3) * calm; urgency = 1.9; arrive = false;
    if (a.mood !== 'chase') { a.mood = 'chase'; a.settled = false; a.buddyId = null; a.spotId = null; }
  } else {
    if (a.mood === 'chase') setMood(a, 'cruise', swimmers, env, rnd);
    if (a.clock >= a.moodUntil) changeMood(a, swimmers, env, rnd);
    const lured = env.lure && env.lure.ids.has(a.id);
    const called = a.call && a.clock < a.callUntil;
    if (lured || called) {
      const p = lured ? env.lure : a.call;
      // 围成一圈，不会全挤到同一个点上叠在一起
      const ring = 0.2 + a.size * 0.42;
      const slot = a.sway + a.clock * 0.35;
      gx = p.x + Math.cos(slot) * ring; gz = p.z + Math.sin(slot) * ring * 0.7;
      gy = Number.isFinite(p.y) ? p.y : a.y;
      want = base * (lured ? 1.5 : 1.25); urgency = 1.35;
      if (lured && Math.hypot(p.x - a.x, p.z - a.z) < ring * 1.5) face = p;
    } else if (a.mood === 'follow') {
      const buddy = swimmers.find(s => s.id === a.buddyId);
      if (!buddy || buddy.mood === 'rest') { setMood(a, 'cruise', swimmers, env, rnd); }
      if (a.mood === 'follow') {
        const gap = (a.size + buddy.size) * 0.62;
        const side = a.sway > Math.PI ? 1 : -1;
        gx = buddy.x - Math.cos(buddy.yaw) * gap - Math.sin(buddy.yaw) * side * 0.26;
        gz = buddy.z - Math.sin(buddy.yaw) * gap + Math.cos(buddy.yaw) * side * 0.26;
        gy = buddy.y + side * 0.12;
        const lag = Math.hypot(gx - a.x, gz - a.z);
        a.settled = lag < 0.6;
        want = clamp(buddy.speed + (lag - 0.2) * 0.4, base * 0.4, base * 1.5);
        arrive = false;
      }
    }
    if (gx === undefined) {
      if (!a.goal || (a.mood === 'cruise' && a.clock >= a.goalUntil)) pickCourse(a, env, rnd);
      gx = a.goal.x; gy = a.goal.y; gz = a.goal.z;
      const flat = Math.hypot(gx - a.x, gz - a.z);
      if (a.mood === 'cruise') {
        if (flat < 0.36 + a.size * 0.25) { pickCourse(a, env, rnd); gx = a.goal.x; gy = a.goal.y; gz = a.goal.z; }
        arrive = false;
      } else {
        if (!a.settled && flat < 0.16 + a.size * 0.16) {
          a.settled = true;
          a.moodUntil = a.clock + (a.mood === 'graze' ? 3 + rnd() * 5 : a.mood === 'glance' ? 3 + rnd() * 3.5 : (night > 0.5 ? 22 : 9) + rnd() * (night > 0.5 ? 40 : 14));
        }
        if (a.settled) face = a.face;
        want = a.mood === 'glance' ? base * 1.15 : base * 0.85;
      }
    }
  }

  // ---------------------------------------------------------------- 往哪转
  let dx = gx - a.x, dz = gz - a.z;
  const flat = Math.hypot(dx, dz);
  let sx = flat > 1e-4 ? dx / flat : Math.cos(a.yaw), sz = flat > 1e-4 ? dz / flat : Math.sin(a.yaw);
  let lift = gy - a.y;
  const hold = arrive && !food ? smoothstep(flat / (0.24 + a.size * 0.3)) : 1;
  if (face && hold < 0.6) {
    const fx = face.x - a.x, fz = face.z - a.z, f = Math.hypot(fx, fz) || 1;
    sx = sx * hold + fx / f * (1 - hold); sz = sz * hold + fz / f * (1 - hold);
  } else if (a.settled && !face) { // 歇着的时候几乎不调头，只随水轻轻晃
    sx = sx * hold + Math.cos(a.yaw + Math.sin(a.clock * 0.21 + a.sway) * 0.3) * (1 - hold);
    sz = sz * hold + Math.sin(a.yaw + Math.sin(a.clock * 0.21 + a.sway) * 0.3) * (1 - hold);
  }

  const cx = Math.cos(a.yaw), cz = Math.sin(a.yaw);
  const ahead = a.size * 0.3 + a.speed * 1.3;
  // 玻璃：看提前量，越界多少推多少；方向始终朝缸内，不会把沿玻璃游的鱼推向玻璃。
  const softX = room.x - 0.1, softZ = room.z - 0.06;
  const overX = Math.abs(a.x + cx * ahead) - softX, overZ = Math.abs(a.z + cz * ahead) - softZ;
  if (overX > 0) sx -= Math.sign(a.x + cx * ahead) * Math.min(2.6, overX / (ahead + 0.05) * 2.8);
  if (overZ > 0) sz -= Math.sign(a.z + cz * ahead) * Math.min(2.6, overZ / (ahead + 0.05) * 2.8);

  let slow = 1;
  for (const o of env.obstacles) {
    if (!o.solid || o.id === a.spotId) continue;
    const top = o.top + a.size * a.type.body.depth * 0.5 + 0.03;
    if (a.y > top) continue;
    const keep = o.radius + a.size * 0.24 + 0.08;
    const px = a.x + cx * ahead * 0.6 - o.x, pz = a.z + cz * ahead * 0.6 - o.z;
    const d = Math.hypot(px, pz) || 0.001;
    if (d >= keep) continue;
    const w = 1 - d / keep;
    // 沿着石头边缘绕过去，而不是一头撞上再弹开；矮的就从上面越过去。
    const side = Math.sign(-pz * sx + px * sz) || 1;
    sx += (px / d + -pz / d * side * 0.8) * w * 2.4;
    sz += (pz / d + px / d * side * 0.8) * w * 2.4;
    if (top < room.high) lift = Math.max(lift, (top - a.y) * smoothstep(w * 2.4));
    slow = Math.min(slow, 1 - w * 0.4);
  }

  for (const other of swimmers) {
    if (other === a) continue;
    // 用 0.5 秒后的相对位置提前让路；高度差更“值钱”，上下错开即可擦身而过。
    const ox = a.x - other.x + (cx * a.speed - Math.cos(other.yaw) * other.speed) * 0.5;
    const oy = (a.y - other.y) * 1.35;
    const oz = a.z - other.z + (cz * a.speed - Math.sin(other.yaw) * other.speed) * 0.5;
    const keep = (a.size + other.size) * 0.5 + 0.1;
    const d = Math.hypot(ox, oy, oz) || 0.001;
    if (d >= keep) continue;
    const w = (1 - d / keep) ** 1.4 * (food ? 0.7 : 1.9) * (other.size > a.size ? 1.15 : 0.85);
    sx += ox / d * w; sz += oz / d * w;
    const vertical = Math.abs(a.y - other.y) > 0.02 ? Math.sign(a.y - other.y) : (a.id < other.id ? -1 : 1);
    lift += vertical * w * 0.42;
  }

  let err = angleDelta(a.yaw, Math.atan2(sz, sx));
  // 近乎掉头时左右都一样远：选缸内空间大的一侧，并坚持转完，不会来回犹豫。
  if (Math.abs(err) > 2.3) {
    if (!a.turnSign) a.turnSign = (a.z * Math.cos(a.yaw) > 0 ? -1 : 1);
    if (Math.sign(err) !== a.turnSign) err += a.turnSign * TAU;
  } else if (Math.abs(err) < 1.7) a.turnSign = 0;
  const pace = a.speed / Math.max(0.08, base);
  const maxTurn = a.type.motion.turn * urgency * (0.58 + 0.42 * Math.min(1.3, pace)) * (env.calm ? 0.88 : 1);
  a.yawRate += (clamp(err * 2.3, -maxTurn, maxTurn) - a.yawRate) * ease(4.4 * urgency, dt);
  a.yaw += a.yawRate * dt;
  if (a.yaw > Math.PI) a.yaw -= TAU; else if (a.yaw < -Math.PI) a.yaw += TAU;

  // ---------------------------------------------------------------- 蹬水与滑行
  if (a.clock >= a.strokeUntil) {
    a.stroking = !a.stroking;
    a.strokeUntil = a.clock + between(rnd, a.stroking ? a.gait.stroke : a.gait.coast);
  }
  const stroking = food || env.calm || a.stroking;
  let target = want * hold * slow * (1 - 0.5 * smoothstep(Math.abs(err) / 2.6));
  if (!food) target *= stroking ? 1.14 : a.gait.glide;
  if (a.clock - a.ateAt < 0.5) target *= 0.55; // 吃到一口，顿一下
  a.speed += (target - a.speed) * ease(stroking ? 2.5 * Math.min(1.4, urgency) : 1, dt);

  // ---------------------------------------------------------------- 升降：先抬头，再沿身体方向走
  const wantY = clamp(a.y + lift, room.low, room.high);
  const climb = wantY - a.y;
  let nose = clamp(climb * 1.5 / Math.max(0.22, a.speed * 1.6 + 0.08), -a.gait.pitch, a.gait.pitch) * smoothstep(pace / 0.5);
  if (a.mood === 'graze' && a.settled) nose = -0.16 + Math.max(0, Math.sin(a.clock * 5.2 + a.sway)) * 0.09; // 一啄一啄
  a.pitch += (nose - a.pitch) * ease(2.6 * Math.min(1.5, urgency), dt);
  // 停着时靠鱼鳔缓慢升降，幅度很小，不需要抬头
  const drift = clamp(climb * 0.55, -0.1, 0.1) * (1 - 0.75 * smoothstep(pace / 0.7));
  const bob = Math.cos(a.clock * (a.gait.hover ? 1.15 : 0.62) + a.sway) * a.type.motion.bob * 0.42 * calm;
  a.y += (Math.sin(a.pitch) * a.speed + drift + bob * (a.gait.bottom && a.settled ? 0 : 1)) * dt;
  const forward = Math.cos(a.pitch) * a.speed;
  a.x += Math.cos(a.yaw) * forward * dt;
  a.z += Math.sin(a.yaw) * forward * dt;

  // 转身时身体横过来会占更多空间：平滑地挤回缸内，不突变位置，更不改朝向。
  const fit = reach(a, env), press = ease(7, dt);
  if (Math.abs(a.x) > fit.x) a.x += (Math.sign(a.x) * fit.x - a.x) * press;
  if (Math.abs(a.z) > fit.z) a.z += (Math.sign(a.z) * fit.z - a.z) * press;
  if (a.y < fit.low) a.y += (fit.low - a.y) * press; else if (a.y > fit.high) a.y += (fit.high - a.y) * press;
  a.x = clamp(a.x, -env.halfW + 0.12, env.halfW - 0.12);
  a.z = clamp(a.z, -env.halfD + 0.1, env.halfD - 0.1);

  // ---------------------------------------------------------------- 身体姿态
  // 没打过招呼时间隔是 Infinity，而 0 × sin(Infinity) 是 NaN，会让整条鱼从画面里消失。
  const greet = Number.isFinite(a.greetAt) ? a.clock - a.greetAt : -1;
  const hello = greet >= 0 && greet < 1.5 ? Math.sin(Math.PI * greet / 1.5) : 0;
  const power = (stroking ? 1 : 0.14) * (0.32 + 0.68 * Math.min(1.35, pace)) * (a.settled && !food ? 0.3 : 1);
  a.beat += (Math.max(a.settled ? 0.08 : 0.14, power, Math.abs(a.yawRate) / maxTurn * 0.55) + hello * 0.5 - a.beat) * ease(stroking ? 6 : 2.6, dt);
  const hz = a.gait.hz * a.beatRate * (0.5 + 0.7 * Math.min(1.9, pace)) * (1 + hello * 0.9);
  a.phase = (a.phase + TAU * hz * dt) % TAU;
  a.curl += (clamp(a.yawRate / Math.max(0.7, a.type.motion.turn), -1.25, 1.25) * a.gait.curl - a.curl) * ease(5, dt);
  a.roll += (clamp(a.yawRate * 0.11 * Math.min(1.2, pace), -0.2, 0.2) + hello * Math.sin(greet * 9) * 0.09 - a.roll) * ease(4, dt);
  // 胸鳍：慢下来就张开划水稳住身体，滑行时收拢贴身
  const hovering = 1 - smoothstep(pace / 0.9);
  a.scull = (a.scull + TAU * (0.9 + hovering * 0.8 + (a.gait.hover ? 0.7 : 0)) * dt) % TAU;
  a.pectoral = 0.34 + hovering * 0.42 + Math.sin(a.scull) * (0.13 + hovering * 0.3) + hello * 0.2;

  if (!food) return null;
  const mouth = a.size * 0.5;
  const mx = a.x + Math.cos(a.yaw) * mouth - food.x, my = a.y + Math.sin(a.pitch) * mouth - food.y, mz = a.z + Math.sin(a.yaw) * mouth - food.z;
  const near = Math.hypot(mx, my, mz) < 0.09 + a.size * 0.15
    || Math.hypot(a.x - food.x, a.y - food.y, a.z - food.z) < 0.12 + a.size * 0.26;
  if (!near) return null;
  a.ateAt = a.clock;
  return food;
}
