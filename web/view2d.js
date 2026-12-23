// 2D 渲染器：与 3D 读取同一份存档、同一套游动逻辑和同一份像素底稿，再投影成平面。
//
// 用途：WebGL 不可用 / 上下文丢失 / 用户主动切到 2D / 低端设备省电。不下载 Three.js。
// 以前 2D 里的鱼是另一种画法、另一套游动；现在是同一条像素鱼，作息、结伴和好奇心也一样。
// 布景拖拽只在 3D 提供，2D 下会提示切回 3D 编辑（见 index.html 的提示）。
import { FISH_TYPE_BY_ID } from './catalog.js';
import { fishAppearance, decorAppearance, fishSizeFactor, mulberry32, stageOf, temperament } from './model.js';
import { uprightFishPose } from './aquarium/sprite-motion.js';
import { advanceMotion, clamp, damp } from './aquarium/motion.js';
import { beckon, createSwimmer, familiarity, setMood, stepSwimmer } from './aquarium/swim.js';
import { STONE_TONES, TANK } from './aquarium/tank.js';
import { WATER_TINTS, paintDistantGarden } from './aquarium/scene-palette.js';
import { paintWaterTexture } from './aquarium/water-texture.js';
import { drawCoverImage, isDefaultBackdrop, normalizeBackdrop, paintPresetBackdrop } from './aquarium/backdrop.js';
import { flattenFish, mixHex, sketchFish } from './fish-voxels.js';
import { createRenderPolicy } from './render-policy.js';
import { copyCanvasFrame } from './capture-frame.js';

const TAU = Math.PI * 2;
const MAX_FOOD = 40;
// 水面、沙面在画布上的高度比例；鱼只在中间的水层活动。
const SURFACE = 0.1, SAND = 0.84, LAYER = { top: 0.22, bottom: 0.82 };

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
  draw(flat.tail, (c) => 0.94 - (c.weight || 0) * 0.32);
  draw(flat.fins, (c) => 0.94 - (c.weight || 0) * 0.32);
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
  onPickFish = () => {},
  onEat = () => {},
  placeFood = () => false,
  onFeed = () => {},
  canFeed = () => true,
  quality = 'high'
}) {
  const ctx = canvas.getContext('2d');
  let state = null;
  let W = 900;
  let H = 460;
  let dpr = 1;
  let raf = null;
  let last = 0;
  let clock = 0;
  let paused = false;
  let disposed = false;
  let contextLost = false;
  let hasRenderedFrame = false;
  let frameWidth = 0;
  let frameHeight = 0;
  let isNight = night;
  let nightMix = night ? 1 : 0;
  const renderPolicy = createRenderPolicy();
  renderPolicy.setQualityPolicy(quality);
  const listenerController = new AbortController();
  const agents = new Map();
  let swimmers = [];
  let obstacles = [];
  const fishDrawList = [];
  const decorDrawList = [];
  const decorCache = new Map();
  const pointerGestures = new Map();
  const foods = [];
  const ripples = [];
  let requestedVisible = true;
  let appliedEffectsLevel = -1;
  let backdropCanvas = null;
  let backdropReady = false;
  let backdropSerial = 0;
  let presetId = 'default';
  let scenery = null, sceneryKey = '';
  let caustics = null;

  const now = () => globalThis.performance?.now?.() ?? Date.now();
  const unit = () => Math.min(W / TANK.width, H * (SAND - SURFACE) / TANK.waterY * 1.12);

  // ---------------------------------------------------------------- 水里的坐标 ↔ 画布像素
  const toX = (x, z = 0) => W / 2 + x / (TANK.width / 2) * (W / 2 - 18) * (1 + z * 0.03);
  const toY = (y, z = 0) => H * (SAND - y / TANK.waterY * (SAND - SURFACE) + z * 0.012);
  const fromX = (px) => clamp((px - W / 2) / (W / 2 - 18), -0.96, 0.96) * TANK.width / 2;
  const fromY = (py) => clamp((SAND - py / H) / (SAND - SURFACE), 0.05, 0.97) * TANK.waterY;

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
    placeFish();
  }

  function setState(next) {
    hasRenderedFrame = false; // Never capture pixels belonging to a previous aquarium/state.
    state = next;
    const seen = new Set();
    const crowd = 1 - 0.15 * clamp((next.fish.length - 4) / 8, 0, 1);
    next.fish.forEach((fish, index) => {
      seen.add(fish.id);
      const type = FISH_TYPE_BY_ID[fish.species] || FISH_TYPE_BY_ID.sunset;
      const appearance = fishAppearance(fish);
      const size = type.body.len * appearance.lenScale * (0.27 + 1.27 * fishSizeFactor(fish.growth)) * crowd * (1 - 0.16 * clamp((type.body.depth - 0.55) / 0.4, 0, 1));
      let agent = agents.get(fish.id);
      if (!agent) {
        const slot = next.fish.length < 2 ? 0.5 : index / (next.fish.length - 1);
        const x = (slot - 0.5) * TANK.width * 0.74;
        agent = {
          id: fish.id, x: 0, y: 0, spriteKey: '', sprite: null,
          swimmer: createSwimmer({
            id: fish.id, type, traits: temperament(fish), size, x, z: ((index * 0.618) % 1 - 0.5) * 1.2,
            y: 0.5 + type.motion.depthBias * (TANK.waterY - 1.1) + ((index % 3) - 1) * 0.12,
            yaw: (x > 0 ? Math.PI : 0) + (Math.random() - 0.5) * 0.4, phase: appearance.phase, meals: fish.meals
          })
        };
        agents.set(fish.id, agent);
      }
      agent.fish = fish;
      agent.appearance = appearance;
      agent.targetSize = size;
      agent.spriteKey = `${type.id}:${fish.look?.seed}:${stageOf(fish.growth).index}:${Math.round(fish.growth * 25)}`;
      const { swimmer } = agent;
      swimmer.type = type;
      swimmer.traits = temperament(fish);
      swimmer.meals = fish.meals;
      swimmer.baseSpeed = type.motion.speed * (0.6 + 0.24 * swimmer.traits.pace) * appearance.tempo;
    });
    for (const [id] of agents) if (!seen.has(id)) agents.delete(id);
    swimmers = [...agents.values()].map((agent) => agent.swimmer);
    fishDrawList.length = 0;
    fishDrawList.push(...agents.values());
    decorDrawList.length = 0;
    decorDrawList.push(...(next.decor || []));
    decorDrawList.sort((a, b) => a.z - b.z);
    obstacles = decorDrawList.map((item) => {
      const a = decorAppearance(item.kind, item.type, item.seed);
      const height = (a?.params.height || 0.5) * item.scale * (item.kind === 'rock' ? 0.5 : 0.9);
      return {
        id: item.id, kind: item.kind, type: item.type, solid: item.kind !== 'plant', x: (item.x - 0.5) * TANK.width * 0.9, z: (item.z - 0.5) * TANK.depth * 0.82,
        radius: item.kind === 'rock' ? (a?.params.size || 0.4) * 0.6 * item.scale : 0.24 * item.scale, height, top: height + 0.05
      };
    });
    const liveDecor = new Set(decorDrawList.filter((item) => item.kind === 'rock' || item.kind === 'wood').map((item) => item.id));
    for (const [id, entry] of decorCache) if (!liveDecor.has(id)) decorCache.delete(id);
    for (const item of decorDrawList) {
      const entry = decorCache.get(item.id);
      if (entry && entry.signature !== `${item.kind}:${item.type}:${item.seed}`) decorCache.delete(item.id);
    }
    placeFish();
  }

  function setNight(on) {
    isNight = Boolean(on);
  }

  function ensureBackdropCanvas() {
    if (!backdropCanvas) {
      backdropCanvas = document.createElement('canvas');
      backdropCanvas.width = 512;
      backdropCanvas.height = 270;
    }
    return backdropCanvas;
  }

  function setBackdrop(pref) {
    if (disposed) return;
    const next = normalizeBackdrop(pref);
    const serial = ++backdropSerial;
    hasRenderedFrame = false;
    sceneryKey = '';
    presetId = next.kind === 'preset' ? next.presetId : 'default';
    if (isDefaultBackdrop(next)) {
      backdropReady = false;
      return;
    }
    const surface = ensureBackdropCanvas();
    const bctx = surface.getContext('2d');
    if (!bctx) return;
    if (next.kind === 'preset') {
      paintPresetBackdrop(next.presetId, bctx, surface.width, surface.height);
      backdropReady = true;
      return;
    }
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (disposed || serial !== backdropSerial) return;
      backdropReady = drawCoverImage(bctx, img, surface.width, surface.height);
      hasRenderedFrame = false;
      sceneryKey = '';
    };
    img.onerror = () => {
      if (disposed || serial !== backdropSerial) return;
      backdropReady = false;
      hasRenderedFrame = false;
      sceneryKey = '';
    };
    img.src = next.dataUrl;
  }

  function spawnFood(px, py, count = 5) {
    if (!canFeed()) return false;
    notifyInteraction();
    const x = fromX(px), y = Math.min(fromY(py), TANK.waterY - 0.1);
    for (let i = 0; i < count; i += 1) {
      foods.push({
        x: clamp(x + (Math.random() - 0.5) * 0.34, -TANK.width / 2 + 0.2, TANK.width / 2 - 0.2),
        y: y + (Math.random() - 0.5) * 0.06, z: (Math.random() - 0.5) * 0.7,
        vy: -(0.045 + Math.random() * 0.03), phase: Math.random() * TAU, age: 0
      });
    }
    if (foods.length > MAX_FOOD) foods.splice(0, foods.length - MAX_FOOD);
    addRipple(px, H * SURFACE);
    return true;
  }

  function addRipple(x, y) {
    if (ripples.length >= 8) ripples.shift();
    ripples.push({ x: x / W, y: y / H, age: 0 });
  }

  function notifyInteraction() {
    renderPolicy.notifyInteraction();
  }

  function applyEffectsLevel() {
    if (appliedEffectsLevel === renderPolicy.effectsLevel) return;
    appliedEffectsLevel = renderPolicy.effectsLevel;
    resize();
  }

  function setQualityPolicy(policy) {
    renderPolicy.setQualityPolicy(policy);
    applyEffectsLevel();
  }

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
    halfW: TANK.width / 2, halfD: TANK.depth / 2, waterY: TANK.waterY, floorAt: () => 0.1,
    foods, get obstacles() { return obstacles; }, get night() { return nightMix; }, calm: reduceMotion, lure: null, viewerX: 0
  };

  function placeFish() {
    for (const agent of agents.values()) {
      agent.x = clamp(toX(agent.swimmer.x, agent.swimmer.z), 18, W - 18);
      agent.y = clamp(toY(agent.swimmer.y, agent.swimmer.z), H * LAYER.top, H * LAYER.bottom);
    }
  }

  function update(dt) {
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
      food.y = Math.max(0.05, food.y + food.vy * dt);
      if (food.age > 30) foods.splice(i, 1);
    }
    for (let i = ripples.length - 1; i >= 0; i -= 1) {
      ripples[i].age += dt;
      if (ripples[i].age > 1.6) ripples.splice(i, 1);
    }
  }

  // ---------------------------------------------------------------- 绘制
  function sandEdge(g, offset = 0) {
    const y = H * SAND + offset;
    g.moveTo(0, y);
    g.bezierCurveTo(W * 0.3, y - 14, W * 0.66, y + 8, W, y - 6);
  }

  /** 不动的部分（水色、远景、沙地）画进离屏画布，尺寸、昼夜或背景变化时才重画。 */
  function paintScenery() {
    const key = `${canvas.width}x${canvas.height}:${nightMix.toFixed(2)}:${presetId}:${backdropReady}`;
    if (scenery && sceneryKey === key) return;
    scenery ||= document.createElement('canvas');
    scenery.width = canvas.width;
    scenery.height = canvas.height;
    const g = scenery.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const tint = WATER_TINTS[presetId] || WATER_TINTS.default;
    const deep = mixHex(tint.day[0], tint.night[0], nightMix), shallow = mixHex(tint.day[1], tint.night[1], nightMix);
    if (backdropReady && backdropCanvas) {
      drawCoverImage(g, backdropCanvas, W, H);
      g.globalAlpha = 0.18 + nightMix * 0.5;
      g.fillStyle = deep;
      g.fillRect(0, 0, W, H);
      g.globalAlpha = 1;
    } else {
      const water = g.createLinearGradient(0, 0, 0, H);
      water.addColorStop(0, shallow);
      water.addColorStop(0.45, mixHex(shallow, deep, 0.5));
      water.addColorStop(1, deep);
      g.fillStyle = water;
      g.fillRect(0, 0, W, H);
      g.globalAlpha = 1 - nightMix * 0.6;
      paintDistantGarden(g, W, H * SAND);
      g.globalAlpha = 1;
    }
    const sand = g.createLinearGradient(0, H * SAND - 16, 0, H);
    sand.addColorStop(0, mixHex('#e6d6b8', '#566a75', nightMix));
    sand.addColorStop(1, mixHex('#bfa987', '#33454f', nightMix));
    g.fillStyle = sand;
    g.beginPath();
    sandEdge(g);
    g.lineTo(W, H);
    g.lineTo(0, H);
    g.fill();
    const grain = mulberry32(2481);
    g.fillStyle = mixHex('#8f7c5c', '#22323a', nightMix);
    for (let i = 0; i < 90; i += 1) {
      const x = grain() * W, y = H * SAND + 8 + grain() * Math.max(1, H * (1 - SAND) - 10), size = 0.5 + grain() * 1.1;
      g.globalAlpha = 0.12 + grain() * 0.2;
      g.beginPath();
      g.arc(x, y, size, 0, TAU);
      g.fill();
    }
    g.globalAlpha = 1;
    sceneryKey = key;
  }

  function causticPattern() {
    if (caustics || !ctx.createPattern || typeof document.createElement !== 'function') return caustics;
    const tile = document.createElement('canvas');
    tile.width = tile.height = 128;
    const g = tile.getContext('2d');
    if (!g?.createImageData) return null;
    const source = paintWaterTexture(128, 220), image = g.createImageData(128, 128);
    for (let i = 0; i < 128 * 128; i += 1) {
      image.data[i * 4] = 255; image.data[i * 4 + 1] = 250; image.data[i * 4 + 2] = 222;
      image.data[i * 4 + 3] = Math.max(0, source[i * 2] - 96) * 1.5;
    }
    g.putImageData(image, 0, 0);
    caustics = ctx.createPattern(tile, 'repeat');
    return caustics;
  }

  function drawLight(t) {
    const flow = t * (reduceMotion ? 0.2 : 1);
    for (let i = 0; i < 4; i += 1) {
      const x = W * (0.12 + i * 0.24) + Math.sin(flow * 0.09 + i * 1.9) * W * 0.03, spread = W * (0.03 + (i % 2) * 0.02);
      const from = H * SURFACE * 0.62;
      const g = ctx.createLinearGradient(0, from, 0, H * SAND);
      g.addColorStop(0, 'rgba(255,252,232,0)');
      g.addColorStop(0.14, `rgba(255,252,232,${(0.13 + Math.sin(flow * 0.21 + i * 2.3) * 0.04) * (1 - nightMix * 0.55)})`);
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(x - spread * 0.4, from);
      ctx.lineTo(x + spread * 0.4, from);
      ctx.lineTo(x - W * 0.07 + spread, H * SAND);
      ctx.lineTo(x - W * 0.07 - spread, H * SAND);
      ctx.fill();
    }
    const pattern = renderPolicy.effectsLevel > 0 ? causticPattern() : null;
    if (pattern?.setTransform && typeof DOMMatrix === 'function') {
      ctx.save();
      ctx.beginPath();
      sandEdge(ctx, 4);
      ctx.lineTo(W, H);
      ctx.lineTo(0, H);
      ctx.clip();
      ctx.globalAlpha = 0.22 * (1 - nightMix * 0.5);
      pattern.setTransform(new DOMMatrix([2.4, 0, 0, 0.62, flow * 5, flow * 1.4]));
      ctx.fillStyle = pattern;
      ctx.fillRect(0, H * SAND - 16, W, H * (1 - SAND) + 16);
      ctx.restore();
    }
  }

  function drawSurface(t) {
    const flow = t * (reduceMotion ? 0.2 : 1), y = H * SURFACE * 0.62;
    const line = (offset, alpha, width, speed) => {
      ctx.strokeStyle = `rgba(255,255,255,${alpha * (1 - nightMix * 0.45)})`;
      ctx.lineWidth = width;
      ctx.beginPath();
      for (let x = 0; x <= W + 12; x += 12) {
        const at = y + offset + Math.sin(x * 0.016 + flow * speed) * 1.8 + Math.sin(x * 0.041 - flow * speed * 1.4) * 0.9;
        if (x === 0) ctx.moveTo(x, at); else ctx.lineTo(x, at);
      }
      ctx.stroke();
    };
    line(0, 0.5, 1.6, 0.8);
    line(6, 0.18, 1, 0.62);
  }

  // Project each root onto the same curved sand edge used by the scenery.
  function substrateY(item) {
    const x = clamp(item.x, 0, 1);
    const t = x + .1 * x * (1 - x) * (1 - 2 * x);
    const wave = -42 * (1-t)**2 * t + 24 * (1-t) * t*t - 6 * t**3;
    return H * SAND + wave + 3 + item.z * Math.min(24, H * .075);
  }

  function drawPlant(item, t) {
    const a = decorAppearance('plant', item.type, item.seed);
    if (!a) return;
    const baseX = item.x * W;
    const baseY = substrateY(item);
    const scale = clamp(H / 440, 0.46, 1.45) * item.scale * (0.95 + item.z * 0.3) * 1.25;
    const rnd = mulberry32(item.seed);
    const swayScale = reduceMotion ? 0.25 : 1;
    const sway = Math.sin(t * 0.55 + item.seed % 11) * 3 * scale * swayScale;
    const highlight = a.highlight || a.color;
    ctx.save();
    ctx.translate(baseX, baseY);
    const drawLeaf = (length, width, color, alpha = 1) => {
      ctx.save();
      ctx.globalAlpha *= alpha;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(width * 0.72, -length * 0.24, width * 0.82, -length * 0.72, 0, -length);
      ctx.bezierCurveTo(-width * 0.82, -length * 0.72, -width * 0.72, -length * 0.24, 0, 0);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(230, 246, 221, 0.34)';
      ctx.lineWidth = Math.max(0.55, scale * 0.75);
      ctx.beginPath();
      ctx.moveTo(0, -length * 0.08);
      ctx.quadraticCurveTo(width * 0.04, -length * 0.48, 0, -length * 0.9);
      ctx.stroke();
      ctx.restore();
    };

    // Root clumps tie each plant into the sand instead of leaving floating stems.
    ctx.globalAlpha = 0.22;
    ctx.fillStyle = '#284d42';
    ctx.beginPath();
    ctx.ellipse(0, 0, 28 * scale, 5 * scale, 0, 0, TAU);
    ctx.fill();
    ctx.globalAlpha = 1;

    if (a.shape === 'carpet' || a.shape === 'moss') {
      const count = a.shape === 'carpet' ? 18 : 11;
      const spread = (a.shape === 'carpet' ? 74 : 60) * scale;
      for (let i = 0; i < count; i += 1) {
        const u = count === 1 ? 0 : i / (count - 1) - 0.5;
        const x = u * spread;
        const length = (a.shape === 'carpet' ? 22 : 30) * scale * (0.72 + rnd() * 0.46);
        const lean = u * 0.95 + (rnd() - 0.5) * 0.24 + sway * 0.012;
        ctx.save();
        ctx.translate(x, 0);
        ctx.rotate(lean);
        drawLeaf(length, length * 0.34, i % 3 === 0 ? highlight : a.color, 0.84 + rnd() * 0.16);
        ctx.restore();
      }
    } else if (a.shape === 'blade') {
      const blades = Math.max(9, Math.min(16, Math.round((a.params.blades || 16) * 0.7)));
      for (let i = 0; i < blades; i += 1) {
        const u = blades === 1 ? 0 : i / (blades - 1) - 0.5;
        const height = (a.params.height || 1) * 118 * scale * (0.6 + rnd() * 0.44);
        const lean = u * 62 * scale + (rnd() - 0.5) * 22 * scale + sway * (0.8 + rnd() * 0.7);
        const width = (3.4 + rnd() * 2) * scale;
        ctx.globalAlpha = 0.94;
        ctx.fillStyle = i % 3 === 0 ? highlight : i % 3 === 1 ? a.color : a.shade;
        ctx.beginPath();
        ctx.moveTo(u * 22 * scale - width / 2, 0);
        ctx.bezierCurveTo(u * 26 * scale - width / 2, -height * 0.42, lean * 0.55 - width / 2, -height * 0.78, lean, -height);
        ctx.bezierCurveTo(lean * 0.55 + width / 2, -height * 0.76, u * 26 * scale + width / 2, -height * 0.4, u * 22 * scale + width / 2, 0);
        ctx.closePath();
        ctx.fill();
      }
    } else if (a.shape === 'rosette') {
      const leaves = Math.max(8, Math.min(14, Math.round(a.params.leaves || 10)));
      for (let i = 0; i < leaves; i += 1) {
        const angle = -0.88 + (i / Math.max(1, leaves - 1)) * 1.76;
        const length = (48 + (1 - Math.abs(angle) / 0.9) * 20) * scale;
        ctx.save();
        ctx.translate(sway * 0.4, 0);
        ctx.rotate(angle);
        drawLeaf(length, length * 0.24, i % 3 === 0 ? highlight : a.color, 0.9);
        ctx.restore();
      }
      ctx.fillStyle = highlight;
      ctx.globalAlpha = 0.72;
      ctx.beginPath();
      ctx.ellipse(0, -8 * scale, 8 * scale, 13 * scale, 0, 0, TAU);
      ctx.fill();
    } else if (a.shape === 'fern') {
      const fronds = Math.max(2, Math.min(5, Math.round(a.params.fronds || 3)));
      for (let f = 0; f < fronds; f += 1) {
        const offset = (f - (fronds - 1) / 2) * 10 * scale;
        const height = (78 + rnd() * 18) * scale;
        const lean = (f - (fronds - 1) / 2) * 17 * scale;
        ctx.strokeStyle = a.color;
        ctx.lineWidth = Math.max(1.2, 1.8 * scale);
        ctx.beginPath();
        ctx.moveTo(offset, 0);
        ctx.bezierCurveTo(offset + lean * 0.4, -height * 0.4, offset + lean + sway, -height * 0.72, offset + lean + sway, -height);
        ctx.stroke();
        for (let j = 1; j <= 5; j += 1) {
          const u = j / 6;
          const x = offset + lean * u + sway * u;
          const y = -height * u;
          const size = (22 * scale) * (1 - u * 0.46);
          for (const side of [-1, 1]) {
            ctx.save();
            ctx.translate(x, y);
            ctx.rotate(side * (0.72 - u * 0.12));
            drawLeaf(size, size * 0.34, side < 0 ? a.color : highlight, 0.92);
            ctx.restore();
          }
        }
      }
    } else {
      const stems = Math.max(2, Math.min(6, Math.round(a.params.stems || a.params.leaves || 4)));
      for (let s = 0; s < stems; s += 1) {
        const offset = (s - (stems - 1) / 2) * 9 * scale;
        const height = (a.params.height || 0.5) * 138 * scale * (0.78 + rnd() * 0.34);
        const lean = (rnd() - 0.5) * 36 * scale;
        const tipX = offset + lean + sway;
        ctx.strokeStyle = a.color;
        ctx.lineWidth = Math.max(1.2, (a.params.width || 0.02) * 110 * scale);
        ctx.beginPath();
        ctx.moveTo(offset, 0);
        ctx.bezierCurveTo(offset + lean * 0.2, -height * 0.32, offset + lean * 0.8 + sway, -height * 0.72, tipX, -height);
        ctx.stroke();
        const pairs = Math.max(3, Math.min(6, Math.round((a.params.leaves || 7) / 2)));
        for (let j = 1; j <= pairs; j += 1) {
          const u = j / (pairs + 1);
          const x = offset + lean * u + sway * u;
          const y = -height * u;
          const length = 24 * scale * (1 - u * 0.28);
          for (const side of [-1, 1]) {
            if (s % 2 && j % 2 && side > 0) continue;
            ctx.save();
            ctx.translate(x, y);
            ctx.rotate(side * (0.78 - u * 0.12));
            drawLeaf(length, length * 0.31, side < 0 ? a.color : highlight, 0.88);
            ctx.restore();
          }
        }
        ctx.save();
        ctx.translate(tipX, -height);
        drawLeaf(22 * scale, 7 * scale, highlight, 0.9);
        ctx.restore();
      }
    }
    ctx.restore();
  }

  function getDecorCache(item) {
    const signature = `${item.kind}:${item.type}:${item.seed}`;
    let entry = decorCache.get(item.id);
    if (entry?.signature === signature) {
      decorCache.delete(item.id);
      decorCache.set(item.id, entry);
      return entry;
    }
    decorCache.delete(item.id);
    const source = decorAppearance(item.kind, item.type, item.seed);
    if (!source) return null;
    // 与 3D 相同的石色：偏灰、不塑料
    const [gray, tone] = item.kind === 'rock' ? STONE_TONES[source.shape] || [0, '#8f8f88'] : [0, '#8f8f88'];
    const a = { ...source, color: mixHex(source.color, tone, gray), highlight: mixHex(source.highlight, tone, gray * 0.7) };
    if (item.kind === 'rock') {
      const path = new Path2D();
      if (a.shape === 'layered') {
        for (let i = 0; i < 3; i += 1) {
          const w = 1 - i * 0.16;
          const h = 0.22;
          path.rect(-w / 2 + (i % 2 ? 0.025 : -0.025), -h * (i + 1) * 1.15, w, h);
        }
      } else if (a.shape === 'ridged' || a.shape === 'blocky') {
        for (let i = 0; i < 7; i += 1) {
          const angle = (i / 7) * TAU;
          const r = 0.36 + ((i * 37 + item.seed) % 10) * 0.022;
          const px = Math.cos(angle) * r;
          const py = Math.sin(angle) * r * 0.62;
          if (i === 0) path.moveTo(px, py); else path.lineTo(px, py);
        }
        path.closePath();
      } else path.ellipse(0, 0, 0.44, 0.26, 0, 0, TAU);
      const highlight = new Path2D();
      highlight.moveTo(-0.34, -0.08);
      highlight.lineTo(-0.12, -0.27);
      highlight.lineTo(0.1, -0.2);
      highlight.lineTo(0.01, -0.05);
      highlight.closePath();
      const shade = new Path2D();
      shade.moveTo(-0.28, 0.08);
      shade.lineTo(0.3, 0.04);
      shade.lineTo(0.16, 0.2);
      shade.lineTo(-0.08, 0.21);
      shade.closePath();
      entry = { signature, appearance: a, path, highlight, shade };
    } else {
      const trunk = new Path2D();
      trunk.moveTo(-0.4, 0);
      trunk.bezierCurveTo(-0.1, -0.3, 0.1, -0.2, 0.4, -0.42);
      const branches = new Path2D();
      for (let i = 0; i < 3; i += 1) {
        const u = 0.3 + i * 0.2;
        branches.moveTo(-0.4 + 0.8 * u, -0.28 * u);
        branches.lineTo(-0.4 + 0.8 * u + 0.2, -(0.45 + i * 0.06));
      }
      entry = { signature, appearance: a, trunk, branches };
    }
    decorCache.set(item.id, entry);
    while (decorCache.size > 32) decorCache.delete(decorCache.keys().next().value);
    return entry;
  }

  function drawRock(item) {
    const cached = getDecorCache(item);
    if (!cached) return;
    const { appearance: a } = cached;
    const x = item.x * W;
    const y = substrateY(item);
    const s = (a.params.size || 0.24) * Math.min(H * .78, 280) * item.scale * (0.8 + item.z * 0.4);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(s, s);
    ctx.fillStyle = 'rgba(35, 49, 42, 0.16)';
    ctx.beginPath();
    ctx.ellipse(3 / s, 0.12, 0.48, 0.16, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = a.color;
    ctx.fill(cached.path);
    ctx.globalAlpha = 0.32;
    ctx.fillStyle = a.highlight;
    ctx.fill(cached.highlight);
    ctx.globalAlpha = 0.15;
    ctx.fillStyle = '#203a33';
    ctx.fill(cached.shade);
    ctx.restore();
  }

  function drawWood(item) {
    const cached = getDecorCache(item);
    if (!cached) return;
    const { appearance: a } = cached;
    const x = item.x * W;
    const y = substrateY(item);
    const s = (a.params.length || 0.6) * 175 * item.scale;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(s, s);
    ctx.lineCap = 'round';
    const trunkWidth = Math.max(2, (a.params.girth || 0.04) * 130 * item.scale);
    const normalizedWidth = trunkWidth / s;
    ctx.strokeStyle = 'rgba(31, 44, 36, 0.18)';
    ctx.lineWidth = normalizedWidth * 1.12;
    ctx.save(); ctx.translate(0, 3 / s); ctx.stroke(cached.trunk); ctx.restore();
    ctx.strokeStyle = a.color;
    ctx.lineWidth = normalizedWidth;
    ctx.stroke(cached.trunk);
    ctx.strokeStyle = a.highlight || '#d6c59a';
    ctx.globalAlpha = 0.5;
    ctx.lineWidth = Math.max(1, trunkWidth * 0.24) / s;
    ctx.save(); ctx.translate(0, -trunkWidth * 0.16 / s); ctx.stroke(cached.trunk); ctx.restore();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = 'rgba(31, 44, 36, 0.16)';
    ctx.lineWidth = Math.max(1, trunkWidth * 0.42) / s;
    ctx.save(); ctx.translate(0, 2 / s); ctx.stroke(cached.branches); ctx.restore();
    ctx.strokeStyle = a.color;
    ctx.lineWidth = Math.max(1.4, trunkWidth * 0.5) / s;
    ctx.stroke(cached.branches);
    ctx.strokeStyle = a.highlight || '#d6c59a';
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = Math.max(0.7, trunkWidth * 0.15) / s;
    ctx.save(); ctx.translate(0, -0.6 / s); ctx.stroke(cached.branches); ctx.restore();
    ctx.globalAlpha = 1;
    ctx.restore();
  }

  function drawFish(agent) {
    const { swimmer: a } = agent;
    const cell = Math.max(2, Math.ceil(a.size * unit() * dpr / 20));
    if (!agent.sprite || agent.sprite.key !== agent.spriteKey || Math.abs(agent.sprite.cell - cell) > 1) {
      agent.sprite = { ...paintSprite(agent.appearance, cell), key: agent.spriteKey };
    }
    const { sprite } = agent;
    const depth = 1 + a.z * 0.1; // 近大远小
    const scale = a.size * unit() * depth / (sprite.cols * sprite.cell);
    const facing = Math.cos(a.yaw), turn = (facing < 0 ? -1 : 1) * (0.34 + 0.66 * Math.abs(facing)); // 转身时先变窄再翻面
    const pose = uprightFishPose(facing < 0 ? Math.PI - a.pitch : a.pitch);
    const shade = clamp((agent.y / H - 0.2) / 0.62, 0, 1);
    ctx.save();
    ctx.globalAlpha = 0.1 * (0.35 + shade * 0.65);
    ctx.fillStyle = '#1c3a34';
    ctx.beginPath();
    ctx.ellipse(agent.x + (1 - shade) * 14, H * (SAND + 0.035) + a.z * H * 0.03, a.size * unit() * 0.42 * Math.abs(turn), Math.max(2, a.size * unit() * 0.06), 0, 0, TAU);
    ctx.fill();
    ctx.restore();
    ctx.save();
    ctx.translate(agent.x, agent.y);
    ctx.rotate(pose.tilt);
    ctx.scale(turn * scale, scale);
    ctx.globalAlpha = 1 - (0.5 - a.z / TANK.depth) * 0.16; // 远处的鱼略融进水色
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
    if (!renderPolicy.shouldRender(ts)) {
      raf = requestAnimationFrame(render);
      return;
    }
    const workStartedAt = now();
    const dt = last ? Math.min((ts - last) / 1000, 0.25) : 0;
    last = ts;
    clock += dt;
    nightMix += ((isNight ? 1 : 0) - nightMix) * Math.min(1, dt * 1.6);
    if (Math.abs(nightMix - (isNight ? 1 : 0)) < 0.004) nightMix = isNight ? 1 : 0;
    advanceMotion(dt, clock, (step) => update(step));
    placeFish();
    paintScenery();
    ctx.drawImage(scenery, 0, 0, W, H);
    drawLight(clock);
    // Both draw lists are refreshed by setState; sorting in place avoids a per-frame array copy.
    fishDrawList.sort((a, b) => a.swimmer.z - b.swimmer.z);
    let next = 0;
    const plantsFirst = (limit) => {
      while (next < decorDrawList.length && (decorDrawList[next].z - 0.5) * TANK.depth * 0.82 <= limit) {
        const item = decorDrawList[next];
        if (item.kind === 'plant') drawPlant(item, clock);
        else if (item.kind === 'rock') drawRock(item);
        else drawWood(item);
        next += 1;
      }
    };
    for (const agent of fishDrawList) { plantsFirst(agent.swimmer.z); drawFish(agent); } // 按前后层次穿插，鱼会游到水草后面
    plantsFirst(Infinity);
    for (const food of foods) {
      ctx.fillStyle = '#eec27a';
      ctx.beginPath();
      ctx.arc(toX(food.x, food.z), toY(food.y, food.z), 2.6, 0, TAU);
      ctx.fill();
    }
    drawSurface(clock);
    for (const ripple of ripples) {
      ctx.strokeStyle = `rgba(236,250,242,${Math.max(0, 0.5 - ripple.age * 0.31)})`;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.ellipse(ripple.x * W, ripple.y * H, 8 + ripple.age * 40, 3 + ripple.age * 14, 0, 0, TAU);
      ctx.stroke();
    }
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

  function pointerToLocal(event) {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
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
      return { id: s.id, mood: s.mood, settled: s.settled, buddyId: s.buddyId, spot: spot ? { kind: spot.kind, type: spot.type } : null, speed: s.speed, height: s.y / TANK.waterY };
    });
  }

  function onPointerDown(event) {
    notifyInteraction();
    pointerGestures.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
      maxDistance: 0,
      downAt: now(),
      pointerType: event.pointerType,
      multi: false
    });
    if (pointerGestures.size > 1) {
      for (const gesture of pointerGestures.values()) gesture.multi = true;
    }
    canvas.setPointerCapture?.(event.pointerId);
  }

  function onPointerMove(event) {
    const gesture = pointerGestures.get(event.pointerId);
    if (!gesture) return;
    notifyInteraction();
    gesture.maxDistance = Math.max(gesture.maxDistance, Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y));
  }

  function onPointerUp(event) {
    notifyInteraction();
    const gesture = pointerGestures.get(event.pointerId);
    pointerGestures.delete(event.pointerId);
    if (!gesture || gesture.multi || event.type === 'pointercancel') return;
    if (now() - gesture.downAt > 500 || gesture.maxDistance > 8) return;
    const p = pointerToLocal(event);
    if(placeFood(p.x/W,p.y/H))return;
    let picked = null;
    let best = Infinity;
    for (const agent of agents.values()) {
      const reach = Math.max(gesture.pointerType === 'touch' ? 30 : 16, agent.swimmer.size * unit() * 0.42);
      const d = Math.hypot(agent.x - p.x, agent.y - p.y);
      if (d < reach && d < best) { best = d; picked = agent; }
    }
    if (picked) {
      greetFish(picked.id);
      onPickFish(picked.id);
      return;
    }
    addRipple(p.x, p.y);
    greetNearby(p.x, p.y);
  }

  canvas.addEventListener('pointerdown', onPointerDown, { signal: listenerController.signal });
  canvas.addEventListener('pointermove', onPointerMove, { signal: listenerController.signal });
  canvas.addEventListener('pointerup', onPointerUp, { signal: listenerController.signal });
  canvas.addEventListener('pointercancel', onPointerUp, { signal: listenerController.signal });

  function feedRandom() {
    notifyInteraction();
    if (spawnFood(W * (0.3 + Math.random() * 0.4), H * SURFACE, 6)) onFeed({ source: 'button' });
  }

  const onKeyDown = event => {
    notifyInteraction();
    if (event.code !== 'Space' && event.key !== ' ') return;
    event.preventDefault();
    feedRandom();
  };
  canvas.addEventListener('keydown', onKeyDown, { signal: listenerController.signal });

  function captureFrame() {
    if (disposed) throw new Error('鱼缸画面已关闭，请重新打开后再拍。');
    if (contextLost || !ctx || ctx.isContextLost?.()) throw new Error('2D 画面已中断，请恢复画面后再拍。');
    if (!hasRenderedFrame || canvas.width !== frameWidth || canvas.height !== frameHeight) {
      throw new Error('鱼缸画面尚未准备好，请稍后再拍。');
    }
    return copyCanvasFrame(canvas);
  }

  canvas.addEventListener('contextlost', () => {
    contextLost = true;
    hasRenderedFrame = false;
    stop();
  }, { signal: listenerController.signal });
  canvas.addEventListener('contextrestored', () => {
    contextLost = false;
    hasRenderedFrame = false;
    stop();
    start();
  }, { signal: listenerController.signal });

  if (backdrop) setBackdrop(backdrop);
  resize();
  start();

  return {
    setState, setNight, setBackdrop, resize, feedRandom, spawnFood, captureFrame, greetFish, celebrate: greetFish, welcome,
    feedAt(u,v){ if(spawnFood(W*u,H*Math.min(.64,v),6))onFeed({source:'point'}); },
    get captureReady() { return !disposed && !contextLost && hasRenderedFrame && canvas.width === frameWidth && canvas.height === frameHeight; },
    get lightingMix() { return nightMix; },
    get moments() { return moments(); },
    setQualityPolicy,
    setActivity,
    notifyInteraction,
    pause() { paused = true; setActivity({}); },
    resume() { paused = false; setActivity({}); },
    dispose() {
      if (disposed) return;
      disposed = true;
      backdropSerial += 1;
      backdropReady = false;
      for (const surface of [backdropCanvas, scenery]) if (surface) { surface.width = 0; surface.height = 0; }
      backdropCanvas = scenery = caustics = null;
      stop();
      listenerController.abort();
      renderPolicy.setActivity({ visible: false });
      agents.clear();
      swimmers = [];
      obstacles = [];
      fishDrawList.length = 0;
      decorDrawList.length = 0;
      decorCache.clear();
      pointerGestures.clear();
      foods.length = 0;
      ripples.length = 0;
    },
    get kind() { return '2d'; },
    get performanceInfo() { return renderPolicy.performanceInfo; },
    get motionInfo() {
      return {foodCount:foods.length,fish:[...agents.values()].map(a=>({id:a.id,x:a.x,y:a.y,heading:a.swimmer.yaw,mood:a.swimmer.mood,...uprightFishPose(Math.cos(a.swimmer.yaw)<0?Math.PI-a.swimmer.pitch:a.swimmer.pitch)}))};
    }
  };
}
