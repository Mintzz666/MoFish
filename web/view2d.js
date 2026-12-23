// 2D 渲染器：与 3D 读取同一份存档、同一套游动逻辑、同一份像素底稿，连取景都是同一个 frame.js。
//
// 用途：WebGL 不可用 / 上下文丢失 / 用户主动切到平面 / 低端设备省电。不下载 Three.js。
// 每个世界坐标都按 3D 默认镜头的透视投到画布上，所以切换前后水面、沙面、造景和鱼都在同一个位置、同样大小。
// 布景拖拽只在 3D 提供，2D 下会提示换回立体画面。
import { FISH_TYPE_BY_ID } from './catalog.js';
import { fishAppearance, decorAppearance, stageOf, temperament } from './model.js';
import { uprightFishPose } from './aquarium/sprite-motion.js';
import { advanceMotion, clamp, damp } from './aquarium/motion.js';
import { beckon, createSwimmer, familiarity, lureTo, physique, setMood, stepSwimmer } from './aquarium/swim.js';
import { listenForPinch } from './aquarium/pinch.js';
import { createRig } from './aquarium/frame.js';
import { TANK, sandHeightAt } from './aquarium/tank.js';
import { WATER_TINTS, paintDistantGarden } from './aquarium/scene-palette.js';
import { paintWaterTexture } from './aquarium/water-texture.js';
import { drawCoverImage, normalizeBackdrop, paintPresetBackdrop } from './aquarium/backdrop.js';
import { paintDecorSprite } from './decor-sprites.js';
import { flattenFish, mixHex, sketchFish } from './fish-voxels.js';
import { createRenderPolicy } from './render-policy.js';
import { copyCanvasFrame } from './capture-frame.js';

const TAU = Math.PI * 2;
const MAX_FOOD = 40;
const BACK = -TANK.depth / 2 - 0.06;
const HOLD_MS = 480;
const SLOP = { touch: 20, pen: 12, mouse: 6 };

/** 一条鱼的平面精灵：按设备像素画一次，之后每帧只贴图。 */
function paintSprite(appearance, cell) {
  const flat = flattenFish(sketchFish(appearance));
  const all = [...flat.tail, ...flat.fins, ...flat.body, ...flat.pectoral];
  const minX = Math.min(...all.map((c) => c.x)), maxX = Math.max(...all.map((c) => c.x));
  const minY = Math.min(...all.map((c) => c.y)), maxY = Math.max(...all.map((c) => c.y));
  const canvas = document.createElement('canvas');
  canvas.width = (maxX - minX + 1) * cell;
  canvas.height = (maxY - minY + 1) * cell;
  const ctx = canvas.getContext('2d');
  const draw = (cells, alpha) => {
    for (const c of cells) {
      ctx.globalAlpha = alpha(c);
      ctx.fillStyle = c.color;
      ctx.fillRect((c.x - minX) * cell, (maxY - c.y) * cell, cell, cell);
    }
  };
  draw(flat.tail, (c) => 0.94 - (c.weight || 0) * 0.3);
  draw(flat.fins, (c) => 0.94 - (c.weight || 0) * 0.3);
  draw(flat.body, () => 1);
  draw(flat.pectoral, () => 0.86);
  ctx.globalAlpha = 1;
  for (const g of flat.glints) {
    const s = g.size * cell;
    ctx.fillStyle = g.color;
    ctx.fillRect((g.x - minX) * cell - s / 2, (maxY + 1 - g.y) * cell - s / 2, s, s);
  }
  return { canvas, cell, minX, maxY, columns: maxX - minX + 1, height: canvas.height, cols: flat.cols, rows: flat.rows };
}

export function createView2D({
  canvas,
  night = false,
  backdrop = null,
  reduceMotion = false,
  air = () => 52,
  onPickFish = () => {},
  onEat = () => {},
  onContext = () => {},
  onTag = () => {}, onSurface = () => {},
  placeFood = () => false,
  onFeed = () => {},
  canFeed = () => true,
  quality = 'high'
}) {
  const ctx = canvas.getContext('2d');
  let state = null;
  let W = 900, H = 460, dpr = 1;
  let raf = null, last = 0, clock = 0;
  let paused = false, disposed = false, contextLost = false, hasRenderedFrame = false;
  let frameWidth = 0, frameHeight = 0;
  let isNight = night, nightMix = night ? 1 : 0;
  const renderPolicy = createRenderPolicy();
  renderPolicy.setQualityPolicy(quality);
  const listenerController = new AbortController();
  const rig = createRig({ reduceMotion, onSurface });
  let frame = rig.step(0, 0);
  const agents = new Map();
  let swimmers = [], obstacles = [];
  const drawList = [];                 // 造景与鱼按前后混排，鱼会游到水草后面
  const sprites = new Map();           // 造景小图：换款式、换清晰度时才重画
  const foods = [], ripples = [];
  let requestedVisible = true, appliedEffectsLevel = -1;
  let wall = null, backdropSerial = 0, presetId = 'default';
  let caustics = null, beam = null;
  let hovered = null, spotlit = null, spotUntil = 0, tagged = false, lead = null, leadUntil = 0;
  let playing = false, playPoint = null; // 逗鱼：指尖在水里的位置

  const now = () => globalThis.performance?.now?.() ?? Date.now();

  // ---------------------------------------------------------------- 世界坐标 → 画布像素（和 3D 默认镜头同一套透视）
  const near = (z) => frame.distance / (frame.distance + TANK.front - z);
  const unit = (z = 0) => H / (frame.top - frame.bottom) * near(z);
  const toX = (x, z = 0) => (frame.eye.x + (x - frame.eye.x) * near(z) - frame.left) / (frame.right - frame.left) * W;
  const toY = (y, z = 0) => (frame.top - (frame.eye.y + (y - frame.eye.y) * near(z))) / (frame.top - frame.bottom) * H;
  const fromX = (px, z = 0) => clamp(frame.eye.x + (frame.left + px / W * (frame.right - frame.left) - frame.eye.x) / near(z), -TANK.width / 2 + 0.2, TANK.width / 2 - 0.2);
  const fromY = (py, z = 0) => clamp(frame.eye.y + (frame.top - py / H * (frame.top - frame.bottom) - frame.eye.y) / near(z), 0.1, frame.level - 0.12);

  function resize() {
    hasRenderedFrame = false; // Assigning the backing size clears even an unchanged canvas.
    const rect = canvas.getBoundingClientRect();
    W = Math.max(2, rect.width);
    H = Math.max(2, rect.height);
    const cap = [1, 1.5, 2][renderPolicy.effectsLevel] ?? 2;
    dpr = Math.min(window.devicePixelRatio || 1, cap);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    rig.resize(W, H, air());
    frame = rig.step(0, clock);
    placeFish();
  }

  function setState(next) {
    hasRenderedFrame = false; // Never capture pixels belonging to a previous aquarium/state.
    state = next;
    const seen = new Set();
    next.fish.forEach((fish, index) => {
      seen.add(fish.id);
      const type = FISH_TYPE_BY_ID[fish.species] || FISH_TYPE_BY_ID.sunset;
      const appearance = fishAppearance(fish);
      const traits = temperament(fish), { size, baseSpeed, beatRate } = physique(type, appearance, fish.growth, { count: next.fish.length, pace: traits.pace });
      let agent = agents.get(fish.id);
      if (!agent) {
        const slot = next.fish.length < 2 ? 0.5 : index / (next.fish.length - 1);
        const view = rig.stage, spread = Math.min(TANK.width * 0.74, view.half * 1.5);
        const x = clamp(view.x, (spread - TANK.width * 0.9) / 2, (TANK.width * 0.9 - spread) / 2) + (slot - 0.5) * spread;
        agent = {
          id: fish.id, x: 0, y: 0, spriteKey: '', sprite: null,
          swimmer: createSwimmer({
            id: fish.id, type, traits, size, x, z: ((index * 0.618) % 1 - 0.5) * 1.2,
            y: 0.4 + type.motion.depthBias * (frame.level - 0.9) + ((index % 3) - 1) * 0.12,
            yaw: (x > view.x ? Math.PI : 0) + (Math.random() - 0.5) * 0.4, phase: appearance.phase, meals: fish.meals
          })
        };
        agents.set(fish.id, agent);
      }
      agent.fish = fish;
      agent.appearance = appearance;
      agent.targetSize = size;
      agent.spriteKey = `${type.id}:${fish.look?.seed}:${stageOf(fish.growth).index}:${Math.round(fish.growth * 25)}`;
      const { swimmer } = agent;
      Object.assign(swimmer, { type, traits, meals: fish.meals, baseSpeed, beatRate });
    });
    for (const [id] of agents) if (!seen.has(id)) agents.delete(id);
    swimmers = [...agents.values()].map((agent) => agent.swimmer);
    const decor = (next.decor || []).map((item) => {
      const look = decorAppearance(item.kind, item.type, item.seed);
      return { item, look, x: (item.x - 0.5) * TANK.width * 0.9, z: (item.z - 0.5) * TANK.depth * 0.82, scale: item.scale * (look?.scaleJitter ?? 1) };
    }).filter((d) => d.look);
    obstacles = decor.map(({ item, look, x, z, scale }) => {
      const height = (item.kind === 'rock' ? (look.params.size || 0.4) * 1.1 : (look.params.height || 0.5) * 0.95) * scale, floor = sandHeightAt(x, z);
      return { id: item.id, kind: item.kind, type: item.type, solid: item.kind !== 'plant', x, z, height, top: floor + height, radius: item.kind === 'rock' ? (look.params.size || 0.4) * 0.6 * scale : 0.2 * scale };
    });
    drawList.length = 0;
    drawList.push(...decor.map((entry) => ({ ...entry, floor: sandHeightAt(entry.x, entry.z) })), ...agents.values());
    const live = new Set(decor.map((d) => d.item.id));
    for (const id of sprites.keys()) if (!live.has(id)) sprites.delete(id);
    if (lead && !agents.has(lead)) lead = null;
    placeFish();
  }

  function setNight(on) { isNight = Boolean(on); }

  function setBackdrop(pref) {
    if (disposed) return;
    const next = normalizeBackdrop(pref), serial = ++backdropSerial;
    hasRenderedFrame = false;
    sprites.clear(); // 后排造景会融进水色，水色变了就要重画
    presetId = next.kind === 'preset' ? next.presetId : 'default';
    if (!wall) { wall = document.createElement('canvas'); wall.width = 960; wall.height = 480; }
    const brush = wall.getContext('2d');
    if (!brush) return;
    const paint = (id) => {
      paintPresetBackdrop(id, brush, wall.width, wall.height);
      if (id === 'default') paintDistantGarden(brush, wall.width, wall.height);
    };
    if (next.kind === 'preset') { paint(next.presetId); return; }
    paint('default');
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => { if (!disposed && serial === backdropSerial) { drawCoverImage(brush, img, wall.width, wall.height); hasRenderedFrame = false; } };
    img.src = next.dataUrl;
  }

  // ---------------------------------------------------------------- 食物与互动
  function addFood(x, z, count) {
    for (let i = 0; i < count; i += 1) {
      foods.push({
        x: clamp(x + (Math.random() - 0.5) * 0.34, -TANK.width / 2 + 0.2, TANK.width / 2 - 0.2), y: frame.level - 0.05,
        z: clamp(z + (Math.random() - 0.5) * 0.24, -TANK.depth / 2 + 0.12, TANK.depth / 2 - 0.12),
        vy: -(0.045 + Math.random() * 0.03), phase: Math.random() * TAU, age: 0
      });
    }
    if (foods.length > MAX_FOOD) foods.splice(0, foods.length - MAX_FOOD);
    addRipple(x, z);
  }
  function spawnFood(px, py, count = 5) {
    if (!canFeed()) return false;
    notifyInteraction();
    addFood(fromX(px), 0, count);
    return true;
  }
  /** 水面上的一圈涟漪，记世界坐标。 */
  function addRipple(x, z) {
    if (ripples.length >= 8) ripples.shift();
    ripples.push({ x, z, age: 0 });
  }
  function notifyInteraction() { renderPolicy.notifyInteraction(); }

  function applyEffectsLevel() {
    if (appliedEffectsLevel === renderPolicy.effectsLevel) return;
    appliedEffectsLevel = renderPolicy.effectsLevel;
    resize();
  }
  function setQualityPolicy(policy) { renderPolicy.setQualityPolicy(policy); applyEffectsLevel(); }
  function setActivity(activity = {}) {
    if (Object.hasOwn(activity, 'visible')) requestedVisible = Boolean(activity.visible);
    renderPolicy.setActivity({
      visible: requestedVisible && !paused && !disposed,
      ...(Object.hasOwn(activity, 'interacting') ? { interacting: activity.interacting } : {}),
      ...(Object.hasOwn(activity, 'watching') ? { watching: activity.watching } : {})
    });
    if (requestedVisible && !paused && !disposed) start();
    else stop();
  }

  // ---------------------------------------------------------------- 游动
  const environment = {
    halfW: TANK.width / 2, halfD: TANK.depth / 2, get waterY() { return frame.level; }, floorAt: sandHeightAt,
    foods, get obstacles() { return obstacles; }, get night() { return nightMix; }, calm: reduceMotion, lure: null, get viewerX() { return frame.eye.x; }, get stage() { return rig.stage; }
  };
  function placeFish() {
    for (const agent of agents.values()) { agent.x = toX(agent.swimmer.x, agent.swimmer.z); agent.y = toY(agent.swimmer.y, agent.swimmer.z); }
  }
  function update(dt) {
    environment.lure = playing ? lureTo(swimmers, playPoint) : null;
    for (const swimmer of swimmers) {
      const eaten = stepSwimmer(swimmer, swimmers, environment, dt);
      if (!eaten) continue;
      const index = foods.indexOf(eaten);
      if (index >= 0) foods.splice(index, 1);
      onEat(swimmer.id, { x: eaten.x, y: eaten.y });
    }
    for (const agent of agents.values()) agent.swimmer.size = damp(agent.swimmer.size, agent.targetSize, 1.2, dt);
    for (let i = foods.length - 1; i >= 0; i -= 1) {
      const food = foods[i];
      food.age += dt;
      food.y = Math.max(sandHeightAt(food.x, food.z) + 0.018, food.y + food.vy * dt);
      if (food.age > 30) foods.splice(i, 1);
    }
    for (let i = ripples.length - 1; i >= 0; i -= 1) {
      ripples[i].age += dt;
      if (ripples[i].age > 1.8) ripples.splice(i, 1);
    }
  }

  // ---------------------------------------------------------------- 绘制
  const tintOf = (index, mix = 0) => { const tint = WATER_TINTS[presetId] || WATER_TINTS.default; return mixHex(tint.day[index], tint.night[index], mix); };
  const swell = (x, t) => (Math.sin(x * 1.7 + t * 0.8) * 0.5 + Math.sin(x * 3.1 - t * 1.15 + 1.7) * 0.32 + Math.sin(x * 6.7 + t * 1.7) * 0.13) * 0.0095 * (reduceMotion ? 0.2 : 1);

  function drawWater() {
    // 背板按后墙的位置铺，左右各多出一截，镜头横移时有一点点错动
    const left = toX(-3.25, BACK), right = toX(3.25, BACK), top = toY(frame.level, BACK), bottom = toY(0, BACK);
    const width = right - left, lift = (bottom - top) * 0.5;
    if (wall) {
      for (const [x, flip] of [[left - width, true], [left, false], [right, true]]) {
        if (x > W || x + width < 0) continue;
        ctx.save();
        ctx.translate(flip ? x + width : x, 0);
        if (flip) ctx.scale(-1, 1);
        if (lift > 0) ctx.drawImage(wall, 0, 0, wall.width, 1, 0, top - lift, width + 1, lift + 1); // 水面以上仍是同一片亮光
        ctx.drawImage(wall, 0, 0, wall.width, wall.height, 0, top, width + 1, bottom - top);
        ctx.restore();
      }
    }
    const veil = ctx.createLinearGradient(0, top, 0, bottom); // 隔着两米水看过去的那层水色
    veil.addColorStop(0, tintOf(1)); veil.addColorStop(1, tintOf(0));
    ctx.globalAlpha = 0.26;
    ctx.fillStyle = veil;
    ctx.fillRect(0, 0, W, H);
    ctx.globalAlpha = 1;
  }

  const sandPath = () => {
    ctx.beginPath();
    for (let i = 0; i <= 24; i += 1) { const x = -4 + i / 3; ctx[i ? 'lineTo' : 'moveTo'](toX(x, BACK), toY(sandHeightAt(x, BACK), BACK)); }
    ctx.lineTo(W + 40, H + 2);
    ctx.lineTo(-40, H + 2);
    ctx.closePath();
  };
  function drawSand(t) {
    const top = toY(sandHeightAt(0, BACK), BACK), front = toY(0.02, TANK.front);
    const far = mixHex(tintOf(0), tintOf(1), 0.3), light = '#efe8da', shade = '#e4d8c2';
    const fill = ctx.createLinearGradient(0, top, 0, Math.max(top + 1, front));
    fill.addColorStop(0, mixHex(light, far, 0.72)); fill.addColorStop(0.3, mixHex(light, far, 0.2)); fill.addColorStop(1, shade);
    ctx.fillStyle = fill;
    sandPath();
    ctx.fill();
    const pattern = renderPolicy.effectsLevel > 0 ? causticPattern() : null;
    if (!pattern?.setTransform || typeof DOMMatrix !== 'function') return;
    const flow = t * (reduceMotion ? 0.2 : 1);
    ctx.save();
    sandPath();
    ctx.clip();
    ctx.globalAlpha = 0.3 * (1 - nightMix * 0.8);
    pattern.setTransform(new DOMMatrix([1.9, 0, 0, 0.6, flow * 4 + toX(0), flow * 1.2 + top]));
    ctx.fillStyle = pattern;
    ctx.fillRect(0, top, W, H - top);
    ctx.restore();
  }
  function causticPattern() {
    if (caustics || !ctx.createPattern || typeof document.createElement !== 'function') return caustics;
    const tile = document.createElement('canvas');
    tile.width = tile.height = 128;
    const g = tile.getContext('2d');
    if (!g?.createImageData) return null;
    const source = paintWaterTexture(128, 220), image = g.createImageData(128, 128);
    for (let i = 0; i < 128 * 128; i += 1) {
      image.data[i * 4] = 255; image.data[i * 4 + 1] = 252; image.data[i * 4 + 2] = 240;
      image.data[i * 4 + 3] = Math.max(0, source[i * 2] - 110) * 1.5;
    }
    g.putImageData(image, 0, 0);
    caustics = ctx.createPattern(tile, 'repeat');
    return caustics;
  }

  /** 一道柔光：横向两边化开，竖向从水面往下渐渐淡掉。只画一次，之后斜着贴。 */
  function beamSprite() {
    if (beam || typeof document.createElement !== 'function') return beam;
    const tile = document.createElement('canvas');
    tile.width = 64; tile.height = 128;
    const g = tile.getContext('2d');
    if (!g?.createImageData) return null;
    const image = g.createImageData(64, 128);
    for (let y = 0; y < 128; y += 1) for (let x = 0; x < 64; x += 1) {
      const u = (x - 31.5) / 32, v = y / 127, at = (y * 64 + x) * 4;
      image.data[at] = image.data[at + 1] = image.data[at + 2] = 255;
      image.data[at + 3] = 255 * Math.pow(Math.max(0, 1 - u * u), 2) * Math.min(1, v * 7) * Math.pow(1 - v, 1.4);
    }
    g.putImageData(image, 0, 0);
    return (beam = tile);
  }
  function drawLight(t) {
    const sprite = beamSprite();
    if (!sprite) return;
    const flow = t * (reduceMotion ? 0.2 : 1), from = toY(frame.level), tall = toY(0.2) - from, slant = 0.24;
    for (let i = 0; i < 6; i += 1) {
      const x = toX(-2.5 + i * 0.94 + Math.sin(flow * 0.07 + i * 1.9) * 0.12), wide = unit() * (0.3 + (i * 7 % 4) * 0.13);
      ctx.save();
      ctx.globalAlpha = (0.34 + Math.sin(flow * 0.17 + i * 2.3) * 0.1) * (1 - nightMix * 0.66);
      ctx.translate(x, from);
      ctx.transform?.(1, 0, slant, 1, 0, 0);
      ctx.drawImage(sprite, 0, 0, 64, 128, -wide / 2, 0, wide, tall);
      ctx.restore();
    }
  }

  /** 水面：望上去是一条越远越淡的亮带；水线以上是空气，和工具栏同色。 */
  function drawSurface(t) {
    const front = toY(frame.level, TANK.front), back = toY(frame.level, BACK);
    if (back > front) {
      const band = ctx.createLinearGradient(0, front, 0, back), sheen = mixHex('#ffffff', '#3f7f9c', nightMix);
      band.addColorStop(0, sheen); band.addColorStop(1, `${sheen}00`);
      ctx.globalAlpha = 0.78 - nightMix * 0.3;
      ctx.fillStyle = band;
      ctx.fillRect(0, front - 3, W, back - front + 3);
      ctx.globalAlpha = 1;
    }
    for (const ripple of ripples) { // 从水下看，水面上的涟漪压得很扁
      const x = toX(ripple.x, ripple.z), y = toY(frame.level, ripple.z), r = (0.05 + ripple.age * 0.3) * unit(ripple.z);
      ctx.strokeStyle = `rgba(255,255,255,${Math.max(0, 0.7 - ripple.age * 0.4).toFixed(3)})`;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.ellipse(x, y, r, Math.max(1, r * 0.14), 0, 0, TAU);
      ctx.stroke();
    }
    if (front < -4) return;
    const line = (path) => { for (let px = 0; px <= W + 12; px += 12) path(px, toY(frame.level + swell(frame.left + px / W * (frame.right - frame.left), t), TANK.front)); };
    const [day, dark] = (WATER_TINTS[presetId] || WATER_TINTS.default).room;
    // 水面以上承接工具栏，底色随文字立即切换，水下仍按 nightMix 渐变。
    ctx.fillStyle = isNight ? dark : day;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    line((x, y) => ctx.lineTo(x, y));
    ctx.lineTo(W + 12, 0);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = mixHex('#ffffff', '#a9cfe8', nightMix);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let started = false;
    line((x, y) => { if (started) ctx.lineTo(x, y); else { ctx.moveTo(x, y); started = true; } });
    ctx.stroke();
  }

  function drawDecor({ item, look, x, z, scale, floor }, t) {
    const size = unit(z) * scale, detail = size * dpr, key = `${item.kind}:${item.type}:${item.seed}`;
    let sprite = sprites.get(item.id);
    if (!sprite || sprite.key !== key || sprite.detail < detail * 0.8 || sprite.detail > detail * 1.7) {
      const depth = clamp((TANK.front - z) / (TANK.front - BACK), 0, 1);
      sprite = { key, detail, ...paintDecorSprite(look, detail, { fog: 0.04 + depth * 0.26, tint: mixHex(...(WATER_TINTS[presetId] || WATER_TINTS.default).day, 0.4) }) };
      sprites.set(item.id, sprite);
    }
    const k = size / sprite.detail, sway = item.kind === 'plant' && !reduceMotion ? Math.sin(t * 0.62 + x * 0.8 + item.seed % 7) * 0.035 : 0;
    ctx.save();
    ctx.translate(toX(x, z), toY(floor, z));
    const foot = size * (item.kind === 'rock' ? (look.params.size || 0.4) * 0.72 : item.kind === 'wood' ? 0.3 : (look.params.spread || 0.1) * 1.3 + 0.03);
    for (const [grow, alpha] of [[1.25, 0.05], [1, 0.07], [0.78, 0.08]]) { // 根脚压一小片影子，由外到内叠三层，边缘是软的
      ctx.globalAlpha = alpha;
      ctx.fillStyle = '#54492f';
      ctx.beginPath();
      ctx.ellipse(foot * 0.1, foot * 0.02, foot * grow, Math.max(1.2, foot * 0.2 * grow), 0, 0, TAU);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    if (sway) ctx.transform?.(1, 0, sway, 1, 0, 0);
    ctx.drawImage(sprite.canvas, 0, 0, sprite.canvas.width, sprite.canvas.height, -sprite.x * k, -sprite.y * k, sprite.canvas.width * k, sprite.canvas.height * k);
    ctx.restore();
  }

  function drawFish(agent) {
    const { swimmer: a } = agent, px = a.size * unit(a.z);
    const cell = Math.max(2, Math.ceil(px * dpr / 20));
    if (!agent.sprite || agent.sprite.key !== agent.spriteKey || Math.abs(agent.sprite.cell - cell) > 1) {
      agent.sprite = { ...paintSprite(agent.appearance, cell), key: agent.spriteKey };
    }
    const { sprite } = agent;
    const scale = px / (sprite.cols * sprite.cell);
    const facing = Math.cos(a.yaw), turn = (facing < 0 ? -1 : 1) * (0.34 + 0.66 * Math.abs(facing)); // 转身时先变窄再翻面
    const pose = uprightFishPose(facing < 0 ? Math.PI - a.pitch : a.pitch);
    const floor = sandHeightAt(a.x, a.z), near = clamp(1 - (a.y - floor) / 2.2, 0, 1);
    ctx.save();
    ctx.globalAlpha = 0.05 + near * 0.12;
    ctx.fillStyle = '#54492f';
    ctx.beginPath();
    ctx.ellipse(toX(a.x + (a.y - floor) * 0.24, a.z), toY(floor, a.z), px * 0.42 * Math.abs(turn), Math.max(1.5, px * 0.05), 0, 0, TAU);
    ctx.fill();
    ctx.restore();
    ctx.save();
    ctx.translate(agent.x, agent.y);
    ctx.rotate(pose.tilt);
    ctx.scale(turn * scale, scale);
    ctx.globalAlpha = 1 - (0.5 - a.z / TANK.depth) * 0.2; // 远处的鱼略融进水色
    // 摆尾：逐列贴图，越靠尾巴横向收缩越明显，看起来就是尾巴在朝里外摆
    const wave = a.gait.wave, beat = a.beat * a.gait.beat * 9 * (reduceMotion ? 0.5 : 1);
    const nose = sprite.cols / 2 * sprite.cell;
    let x = nose + (sprite.columns + sprite.minX - sprite.cols) * sprite.cell;
    const top = -(sprite.maxY + 1 - sprite.rows / 2) * sprite.cell;
    for (let c = sprite.columns - 1; c >= 0; c -= 1) {
      const along = 0.5 - (c + sprite.minX - sprite.cols / 2) / sprite.cols;
      const swing = beat * Math.max(0, along - 0.15) ** 1.4 * Math.sin(a.phase - along * wave) + a.curl * (along - 0.36) * 0.7;
      const w = sprite.cell * Math.cos(clamp(swing, -1.15, 1.15));
      x -= w;
      ctx.drawImage(sprite.canvas, c * sprite.cell, 0, sprite.cell, sprite.height, x, top + Math.sin(swing) * sprite.cell * 0.35, w + 0.7, sprite.height);
    }
    ctx.restore();
  }

  function render(ts) {
    if (disposed || paused || contextLost || !ctx || ctx.isContextLost?.()) return;
    if (!renderPolicy.shouldRender(ts)) { raf = requestAnimationFrame(render); return; }
    const workStartedAt = now();
    const dt = last ? Math.min((ts - last) / 1000, 0.25) : 0;
    last = ts;
    clock += dt;
    nightMix += ((isNight ? 1 : 0) - nightMix) * Math.min(1, dt * 1.6);
    if (Math.abs(nightMix - (isNight ? 1 : 0)) < 0.004) nightMix = isNight ? 1 : 0;
    advanceMotion(dt, clock, (step) => update(step));
    accompany(dt);
    frame = rig.step(dt, clock);
    placeFish();
    drawWater();
    drawSand(clock);
    drawList.sort((a, b) => (a.swimmer ? a.swimmer.z : a.z) - (b.swimmer ? b.swimmer.z : b.z));
    for (const entry of drawList) if (entry.swimmer) drawFish(entry); else drawDecor(entry, clock);
    ctx.fillStyle = '#d9a860';
    for (const food of foods) {
      ctx.beginPath();
      ctx.arc(toX(food.x, food.z), toY(food.y, food.z), Math.max(1.4, unit(food.z) * 0.012), 0, TAU);
      ctx.fill();
    }
    if (nightMix > 0.01) { // 关灯：整缸压进月色里，光柱和水面随后再亮起来
      ctx.save();
      ctx.globalCompositeOperation = 'multiply';
      ctx.globalAlpha = nightMix;
      ctx.fillStyle = '#5c86a2';
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'source-over';
      const depth = ctx.createLinearGradient(0, 0, 0, H);
      depth.addColorStop(0, tintOf(1, 1)); depth.addColorStop(1, tintOf(0, 1));
      ctx.globalAlpha = nightMix * 0.3;
      ctx.fillStyle = depth;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }
    drawLight(clock);
    drawSurface(clock);
    updateTag();
    hasRenderedFrame = Boolean(state);
    frameWidth = canvas.width;
    frameHeight = canvas.height;
    renderPolicy.recordWork(now() - workStartedAt, ts);
    applyEffectsLevel();
    raf = requestAnimationFrame(render);
  }

  function start() {
    if (raf || disposed || !requestedVisible || paused) return;
    last = 0;
    raf = requestAnimationFrame(render);
  }
  function stop() {
    if (raf) cancelAnimationFrame(raf);
    raf = null;
  }

  // ---------------------------------------------------------------- 名牌与陪伴（与 3D 一致）
  function spotlight(id, seconds = 4.5) {
    spotlit = id;
    spotUntil = id ? now() + seconds * 1000 : 0;
    if (agents.has(id)) { lead = id; leadUntil = clock + 24; }
  }
  function updateTag() {
    const id = agents.has(hovered) ? hovered : agents.has(spotlit) && now() < spotUntil ? spotlit : null;
    if (!id) { if (tagged) { tagged = false; onTag(null); } return; }
    const { x, y, swimmer } = agents.get(id);
    tagged = true;
    onTag(id, x, y - unit(swimmer.z) * swimmer.size * (swimmer.type.body.depth * 0.7 + 0.1) - 6);
  }
  function accompany(dt) {
    if (!swimmers.length || playing) return;
    if (!agents.has(lead) || clock > leadUntil) {
      const others = swimmers.filter((s) => s.id !== lead);
      lead = (others[Math.floor(Math.random() * others.length)] || swimmers[0]).id;
      leadUntil = clock + 22 + Math.random() * 14;
    }
    rig.accompany(agents.get(lead).swimmer.x, dt);
  }
  const place = {};
  function pointOf(id) { // 取景器只认一个会动的点，2D 没有场景节点，就把世界坐标包一层
    const agent = agents.get(id);
    if (!agent) return null;
    return place[id] ||= { get x() { return agents.get(id)?.swimmer.x ?? 0; }, get y() { return agents.get(id)?.swimmer.y ?? 1; } };
  }

  function greetFish(id) {
    const agent = agents.get(id);
    if (!agent) return false;
    agent.swimmer.greetAt = agent.swimmer.clock;
    return true;
  }
  function greetNearby(x, y) {
    const point = { x: fromX(x), y: fromY(y), z: 0 };
    [...agents.values()]
      .sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y))
      .slice(0, 3)
      .forEach(({ swimmer }, i) => {
        greetFish(swimmer.id);
        if (i === 0 || swimmer.traits.curiosity > 0.45) beckon(swimmer, point, 2 + swimmer.traits.curiosity * 1.6);
      });
  }
  function welcome(limit = 3) {
    if (!swimmers.length || nightMix > 0.6) return 0;
    const known = [...swimmers].sort((a, b) => familiarity(b.meals) - familiarity(a.meals)).slice(0, limit);
    known.forEach((swimmer) => setMood(swimmer, 'glance', swimmers, environment));
    return known.length;
  }
  function moments() {
    return swimmers.map((s) => {
      const spot = s.spotId ? obstacles.find((o) => o.id === s.spotId) : null;
      return { id: s.id, mood: s.mood, settled: s.settled, buddyId: s.buddyId, spot: spot ? { kind: spot.kind, type: spot.type } : null, speed: s.speed, height: s.y / frame.level };
    });
  }

  // ---------------------------------------------------------------- 指针：和立体画面同一套手势
  const pointers = new Map();
  let gesture = null, pinch = 0, holding = null;
  const local = (event) => { const rect = canvas.getBoundingClientRect(); return { x: event.clientX - rect.left, y: event.clientY - rect.top }; };
  function fishAt(px, py, slop) {
    let best = null, score = 1;
    for (const agent of agents.values()) {
      const { swimmer: s } = agent, size = s.size * unit(s.z), turn = Math.abs(Math.cos(s.yaw));
      const d = Math.hypot((agent.x - Math.cos(s.yaw) * 0.16 * size - px) / (size * (0.18 + 0.5 * turn) + slop), (agent.y - py) / (size * (s.type.body.depth * 0.5 + 0.08) + slop));
      if (d < score) { score = d; best = agent.id; }
    }
    return best;
  }
  const release = () => { clearTimeout(holding); holding = null; };
  function askContext(event, p, type) {
    const id = fishAt(p.x, p.y, SLOP[type] ?? SLOP.mouse);
    onContext({ kind: id ? 'fish' : 'water', id, u: p.x / W, v: p.y / H, x: event.clientX, y: event.clientY });
  }
  function onPointerDown(event) {
    if (event.button || (event.ctrlKey && event.pointerType === 'mouse')) return; // Mac 上 Control+点击就是右键
    notifyInteraction();
    const p = local(event);
    pointers.set(event.pointerId, p);
    canvas.setPointerCapture?.(event.pointerId);
    release();
    if (pointers.size > 1) { gesture = null; const [a, b] = [...pointers.values()]; pinch = Math.hypot(a.x - b.x, a.y - b.y); return; }
    gesture = { id: event.pointerId, from: p, last: p, far: 0, at: now(), type: event.pointerType, held: false };
    if (playing) playPoint = { x: fromX(p.x), y: fromY(p.y), z: 0 };
    else if (event.pointerType === 'touch') holding = setTimeout(() => { if (gesture && gesture.far <= 8) { gesture.held = true; askContext(event, p, 'touch'); } }, HOLD_MS);
  }
  function onPointerMove(event) {
    const p = local(event);
    if (playing && pointers.size < 2 && (event.pointerType === 'mouse' || pointers.has(event.pointerId))) { notifyInteraction(); playPoint = { x: fromX(p.x), y: fromY(p.y), z: 0 }; }
    if (event.pointerType === 'mouse' && !event.buttons) { hovered = playing ? null : fishAt(p.x, p.y, 4); return; }
    if (!pointers.has(event.pointerId)) return;
    notifyInteraction();
    pointers.set(event.pointerId, p);
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()], distance = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch > 0) rig.zoom(pinch / Math.max(1, distance), (a.x + b.x) / 2 / W, (a.y + b.y) / 2 / H);
      pinch = distance;
      return;
    }
    if (!gesture || gesture.id !== event.pointerId || gesture.held) return;
    gesture.far = Math.max(gesture.far, Math.hypot(p.x - gesture.from.x, p.y - gesture.from.y));
    if (gesture.far > 8 && !playing) { release(); hovered = null; rig.pan((p.x - gesture.last.x) / Math.max(220, W), (p.y - gesture.last.y) / Math.max(180, H)); }
    gesture.last = p;
  }
  function onPointerUp(event) {
    notifyInteraction();
    release();
    pointers.delete(event.pointerId);
    pinch = 0;
    if (event.pointerType === 'touch') playPoint = null;
    const done = gesture;
    gesture = null;
    if (!done || done.id !== event.pointerId || done.held || event.type === 'pointercancel') return;
    if (now() - done.at > 500 || done.far > 8) return;
    const p = local(event);
    if (placeFood(p.x / W, p.y / H)) return;
    const id = fishAt(p.x, p.y, SLOP[done.type] ?? SLOP.mouse);
    if (id) { greetFish(id); onPickFish(id); return; }
    addRipple(fromX(p.x), 0);
    greetNearby(p.x, p.y);
  }
  const listen = (name, handler, options = {}) => canvas.addEventListener(name, handler, { ...options, signal: listenerController.signal });
  listen('pointerdown', onPointerDown);
  listen('pointermove', onPointerMove);
  listen('pointerup', onPointerUp);
  listen('pointercancel', onPointerUp);
  listen('pointerleave', () => { hovered = playPoint = null; });
  listen('contextmenu', (event) => { event.preventDefault(); if (event.pointerType !== 'touch' && !gesture?.held) askContext(event, local(event), 'mouse'); });
  listen('wheel', (event) => {
    notifyInteraction();
    event.preventDefault();
    const p = local(event), unit = event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? 300 : 1;
    if (!event.ctrlKey && Math.abs(event.deltaX) > Math.abs(event.deltaY)) rig.pan(-event.deltaX * unit / Math.max(220, W), 0);
    else rig.zoom(Math.exp(clamp(event.deltaY * unit * (event.ctrlKey ? 0.008 : 0.0011), -0.14, 0.14)), p.x / W, p.y / H);
  }, { passive: false });
  listenForPinch(canvas, { signal: listenerController.signal, busy: () => pointers.size > 0, onZoom: (...step) => { notifyInteraction(); rig.zoom(...step); } });

  function feedRandom() {
    if (!canFeed()) return false;
    notifyInteraction();
    addFood((Math.random() - 0.5) * TANK.width * 0.5, (Math.random() - 0.5) * TANK.depth * 0.5, 6);
    onFeed({ source: 'button' });
    return true;
  }
  listen('keydown', (event) => {
    notifyInteraction();
    const step = { ArrowLeft: [0.08, 0], ArrowRight: [-0.08, 0], ArrowUp: [0, 0.06], ArrowDown: [0, -0.06] }[event.key];
    if (step) { event.preventDefault(); rig.pan(...step); return; }
    if (event.code !== 'Space' && event.key !== ' ') return;
    event.preventDefault();
    feedRandom();
  });

  function captureFrame() {
    if (disposed) throw new Error('鱼缸画面已关闭，请重新打开后再拍。');
    if (contextLost || !ctx || ctx.isContextLost?.()) throw new Error('2D 画面已中断，请恢复画面后再拍。');
    if (!hasRenderedFrame || canvas.width !== frameWidth || canvas.height !== frameHeight) {
      throw new Error('鱼缸画面尚未准备好，请稍后再拍。');
    }
    return copyCanvasFrame(canvas);
  }

  listen('contextlost', () => { contextLost = true; hasRenderedFrame = false; stop(); });
  listen('contextrestored', () => { contextLost = false; hasRenderedFrame = false; stop(); start(); });

  setBackdrop(backdrop);
  resize();
  start();

  return {
    setState, setNight, setBackdrop, resize, feedRandom, spawnFood, captureFrame, greetFish, celebrate: greetFish, welcome, spotlight,
    feedAt(u, v) { if (spawnFood(W * u, H * v, 6)) onFeed({ source: 'point' }); },
    frameView(mode, id) { const point = mode === 'fish' ? pointOf(id) : null; rig.setMode(point ? 'fish' : mode === 'close' ? 'close' : 'tank', point, agents.get(id)?.swimmer.size); notifyInteraction(); },
    makeRoom(share, id = null) { rig.setCover(share, pointOf(id)); notifyInteraction(); },
    resetCamera() { rig.reset(); notifyInteraction(); },
    get cameraInfo() { return { ...rig.want, framing: rig.mode, isDefault: rig.isDefault, shownZoom: frame.zoom, waterLevel: frame.level }; },
    get captureReady() { return !disposed && !contextLost && hasRenderedFrame && canvas.width === frameWidth && canvas.height === frameHeight; },
    get lightingMix() { return nightMix; },
    get moments() { return moments(); },
    setQualityPolicy, setActivity, notifyInteraction,
    setPlayMode(on) { playing = Boolean(on); playPoint = null; return playing; },
    get playMode() { return playing; },
    pause() { paused = true; setActivity({}); },
    resume() { paused = false; setActivity({}); },
    dispose() {
      if (disposed) return;
      disposed = true;
      backdropSerial += 1;
      release();
      if (wall) { wall.width = 0; wall.height = 0; }
      wall = caustics = beam = null;
      stop();
      listenerController.abort();
      renderPolicy.setActivity({ visible: false });
      agents.clear();
      sprites.clear();
      swimmers = [];
      obstacles = [];
      drawList.length = foods.length = ripples.length = 0;
      pointers.clear();
    },
    get kind() { return '2d'; },
    get performanceInfo() { return renderPolicy.performanceInfo; },
    get motionInfo() {
      return { foodCount: foods.length, lureActive: Boolean(environment.lure), waterTop: toY(frame.level), sandTop: toY(sandHeightAt(0, BACK), BACK), fish: [...agents.values()].map(a => ({ id: a.id, x: a.x, y: a.y, heading: a.swimmer.yaw, mood: a.swimmer.mood, ...uprightFishPose(Math.cos(a.swimmer.yaw) < 0 ? Math.PI - a.swimmer.pitch : a.swimmer.pitch) })) };
    }
  };
}
