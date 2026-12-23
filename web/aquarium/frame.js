// 窗口就是鱼缸。
//
// 前玻璃永远正对着你、贴着窗口边缘，工具栏下面那条分隔线就是水面；窗口变高，水就跟着变深。
// 镜头像橱窗摄影用的移轴镜头：玻璃固定不动，动的是「眼睛」。竖线始终竖直，
// 转头看只会让前后景错开，不会把鱼缸看成一只歪斜的盒子。
//
// 纯计算，不依赖 Three.js，也不碰 DOM。
import { TANK } from './tank.js';
import { clamp, smoothstep } from './motion.js';

const EDGE = 0.04;            // 左右各让出一点，玻璃边刚好落在窗口外
const FLOOR = 0.07;           // 窗口下沿切在沙面上，不露出沙床剖面
const EYE = 6.6;              // 眼睛离玻璃多远：离得远，透视就平缓
const SHALLOWEST = 0.9;       // 极扁的窗口仍给沙坡和鱼鳍留出空间
const MAX_ZOOM = 3.4;
const lerp = (a, b, t) => a + (b - a) * t;

/** 这个窗口里放得下多大一块前玻璃（世界单位），水面又该在哪。air 是工具栏占掉的像素高度。 */
export function fitWindow(width, height, air = 52) {
  const w = Math.max(1, width), h = Math.max(1, height), aspect = clamp(w / h, 0.2, 6);
  const tallest = 3.5 + 0.75 * (1 - smoothstep((aspect - 0.46) / 0.74)); // 竖屏给更高的一柱水
  const tall = Math.min(tallest, (TANK.width - EDGE * 2) / aspect);
  const wide = tall * aspect;
  // tall 已限制了最大水深。常见的横屏和窄长窗口都按工具栏的实际高度确定水线。
  const level = Math.max(SHALLOWEST, FLOOR + tall * (1 - (air + 9) / h));
  // 横屏一眼就是整缸；竖屏默认只看其中一段，可以一直缩到整缸都在画面里
  const minZoom = wide >= TANK.width - EDGE * 2 - 0.01 ? 1 : wide / (TANK.width + 0.5);
  return { width: wide, height: tall, floor: FLOOR, level, aspect, minZoom };
}

/** 移轴投影的四条边（近平面上）：窗口四角永远对准前玻璃的同一块矩形，眼睛怎么动都不变。 */
export function frustum(frame, near) {
  const k = near / frame.distance, { eye } = frame;
  return { left: (frame.left - eye.x) * k, right: (frame.right - eye.x) * k, top: (frame.top - eye.y) * k, bottom: (frame.bottom - eye.y) * k };
}

/**
 * 镜头。want 是玩家给出的目标，shown 是缓动后的画面。
 * 三种取景：tank（自己拖、自己缩放）、close（近一点，极慢地飘）、fish（跟着一条鱼）。
 * onSurface(floating)：水面移到了窗口上沿之外、工具栏浮在水上时为 true，变化时才通知。
 */
export function createRig({ reduceMotion = false, onSurface = () => {} } = {}) {
  let fit = fitWindow(1440, 900), measured = false, airShare = 61 / 900, floating = null;
  let mode = 'tank', subject = null, subjectSize = 0.3, settle = 0;
  let raised = 0, level = fit.level;
  const want = { x: 0, y: 0, zoom: 1, lookX: 0, lookY: 0 };
  const side = { x: 0, zoom: 1 };             // 近看与跟随时的临时偏移，离开就忘掉
  let untouched = 0;                          // 多久没有人拖动或缩放了（秒）
  const hover = { x: 0, y: 0 };
  const cover = { share: 0, point: null };    // 手机抽屉盖住了画面下方多少；point 是要露出来的那条鱼
  const shown = { x: 0, y: fit.floor + fit.height / 2, zoom: 1, lookX: 0, lookY: 0, lift: 0 };
  const frame = { left: -1, right: 1, bottom: 0, top: 1, zoom: 1, level, distance: EYE, eye: { x: 0, y: 1, z: TANK.front + EYE } };

  function room(zoom) {
    const halfW = fit.width / zoom / 2, halfH = fit.height / zoom / 2;
    const x = Math.max(0, TANK.width / 2 - EDGE - halfW);
    let low = fit.floor + halfH, high = fit.floor + fit.height - halfH;
    if (low > high) { // 比整缸还远：上下没有可移动的余地，把缸放在画面中间
      const out = fit.minZoom < 1 ? (1 - zoom) / (1 - fit.minZoom) : 0;
      low = high = lerp(fit.floor + fit.height / 2, fit.level * 0.5 - 0.1, clamp(out, 0, 1));
    }
    return { x, low, high };
  }
  function hold() {
    want.zoom = clamp(want.zoom, fit.minZoom, MAX_ZOOM);
    const free = room(want.zoom);
    want.x = clamp(want.x, -free.x, free.x);
    want.y = clamp(want.y, free.low, free.high);
  }

  function aim(elapsed) {
    if (mode === 'fish' && subject) {
      const share = lerp(0.3, 0.15, smoothstep((fit.aspect - 0.5) / 0.9)); // 鱼身占画面多宽：竖屏三成，横屏一成半
      const zoom = clamp(fit.width / Math.max(0.2, subjectSize / share) * side.zoom, Math.max(1, fit.minZoom), MAX_ZOOM);
      const free = room(zoom);
      return { x: clamp(subject.x + side.x, -free.x, free.x), y: clamp(subject.y, free.low, free.high), zoom, lookX: 0, lookY: 0 };
    }
    if (mode === 'close') {
      const zoom = clamp((fit.aspect < 0.92 ? 1.34 : 1.62) * side.zoom, 1, MAX_ZOOM), free = room(zoom);
      const drift = reduceMotion ? 0 : 1;
      return {
        x: clamp(side.x + Math.sin(elapsed * 0.05) * 0.26 * drift, -free.x, free.x),
        y: clamp(lerp(free.low, free.high, 0.3) + Math.sin(elapsed * 0.037 + 1) * 0.05 * drift, free.low, free.high),
        zoom, lookX: Math.sin(elapsed * 0.043 + 2) * 0.35 * drift, lookY: 0
      };
    }
    if (cover.share > 0) { // 抽屉盖着下半边：把缸往上托，让正在看的那条鱼（或造景）停在露出来的这一截中间
      const zoom = Math.max(want.zoom, 1), tall = fit.height / zoom, free = room(zoom);
      const low = free.low - cover.share * tall, middle = cover.point ? cover.point.y : fit.level * 0.36;
      return { ...want, zoom, x: cover.point ? clamp(cover.point.x, -free.x, free.x) : want.x, y: clamp(middle - cover.share * tall / 2, low, free.high) };
    }
    return want;
  }

  function step(dt, elapsed = 0) {
    const jump = reduceMotion || !(dt > 0);
    settle = Math.max(0, settle - (dt || 0) / 1.1);
    untouched += dt || 0;
    const e = jump ? 1 : 1 - Math.exp(-dt * lerp(11, 2.7, smoothstep(settle)));
    const to = aim(elapsed);
    shown.zoom = Math.exp(lerp(Math.log(shown.zoom), Math.log(to.zoom), e));
    shown.x += (to.x - shown.x) * e;
    shown.y += (to.y - shown.y) * e;
    const soft = jump ? 1 : 1 - Math.exp(-dt * 3.2);
    shown.lookX += (to.lookX + (reduceMotion ? 0 : hover.x * 0.3) - shown.lookX) * soft;
    shown.lookY += (to.lookY + (reduceMotion ? 0 : hover.y * 0.12) - shown.lookY) * soft;
    shown.lift += (raised - shown.lift) * soft;
    level += (fit.level - level) * (jump ? 1 : 1 - Math.exp(-dt * 5)); // 拉高窗口，水会自己涨上来

    const halfW = fit.width / shown.zoom / 2, halfH = fit.height / shown.zoom / 2;
    const near = smoothstep((shown.zoom - 1) / 1.5);
    frame.left = shown.x - halfW; frame.right = shown.x + halfW;
    frame.bottom = shown.y - halfH; frame.top = shown.y + halfH;
    frame.zoom = shown.zoom; frame.level = level;
    frame.distance = EYE / Math.sqrt(Math.max(1, shown.zoom));
    frame.eye.x = shown.x + shown.lookX;
    frame.eye.y = lerp(fit.floor + fit.height * 0.6, shown.y + 0.16, near) + shown.lookY + shown.lift;
    frame.eye.z = TANK.front + frame.distance;
    const over = (frame.top - level) / (frame.top - frame.bottom) < airShare * 0.55;
    if (over !== floating) onSurface(floating = over);
    return frame;
  }

  return {
    step,
    get fit() { return fit; },
    get mode() { return mode; },
    get want() { return want; },
    /** 窗口尺寸变了：默认视角跟着重新铺满，自己拖过的位置尽量保留。 */
    resize(width, height, air) {
      const wasDefault = !measured || (Math.abs(want.zoom - 1) < 0.001 && Math.abs(want.x) < 0.001);
      fit = fitWindow(width, height, air);
      airShare = ((air ?? 52) + 9) / Math.max(1, height);
      if (!measured) level = fit.level;
      if (wasDefault) { want.zoom = 1; want.y = fit.floor + fit.height / 2; }
      hold();
      if (!measured) { shown.zoom = want.zoom; shown.x = want.x; shown.y = want.y; measured = true; }
    },
    setMode(next, point = null, size = 0.3) {
      if (next !== mode || point !== subject) settle = 1;
      mode = next; subject = point; subjectSize = Math.max(0.05, size || 0.3);
      side.x = 0; side.zoom = 1;
    },
    /** share：窗口下方被抽屉盖住的比例；point：希望留在视野里的鱼，没有就露出造景。 */
    setCover(share = 0, point = null) {
      const next = clamp(share || 0, 0, 0.8);
      if (next !== cover.share || point !== cover.point) settle = 1;
      cover.share = next; cover.point = next ? point : null;
    },
    /** 布景时把眼睛抬高：沙面在画面里展开，前后位置才看得清。 */
    raise(on) { raised = on ? 1.35 : 0; },
    /** dx、dy 是拖动距离占窗口宽高的比例。先沿着鱼缸走，走到头再转头看。 */
    pan(dx, dy) {
      untouched = 0;
      if (mode !== 'tank') { side.x = clamp(side.x - dx * fit.width / shown.zoom, -TANK.width / 2, TANK.width / 2); return; }
      const free = room(want.zoom);
      const x = want.x - dx * fit.width / want.zoom, y = want.y + dy * fit.height / want.zoom;
      want.x = clamp(x, -free.x, free.x); want.y = clamp(y, free.low, free.high);
      want.lookX = clamp(want.lookX - (x - want.x) * 0.9, -2.3, 2.3);
      want.lookY = clamp(want.lookY + (y - want.y) * 0.7, -1, 1.5);
    },
    /** factor < 1 是拉近。u、v 是指针在窗口里的位置，缩放时它底下的东西不动。 */
    zoom(factor, u = 0.5, v = 0.5) {
      if (!(factor > 0)) return;
      untouched = 0;
      if (mode !== 'tank') { side.zoom = clamp(side.zoom / factor, 0.6, 1.8); return; }
      const before = want.zoom, next = clamp(before / factor, fit.minZoom, MAX_ZOOM);
      want.x += (u - 0.5) * fit.width * (1 / before - 1 / next);
      want.y += (0.5 - v) * fit.height * (1 / before - 1 / next);
      want.zoom = next;
      hold();
    },
    /** 竖屏只看得到一段鱼缸：没人碰的时候，镜头慢慢陪着 x 处的那条鱼走；它还在画面中间一带就不动。 */
    accompany(x, dt) {
      if (mode !== 'tank' || untouched < 9 || reduceMotion || fit.width / want.zoom > TANK.width * 0.8) return;
      const free = room(want.zoom), slack = fit.width / want.zoom * 0.16, gap = x - want.x;
      if (Math.abs(gap) <= slack) return;
      want.x = clamp(want.x + clamp((gap - Math.sign(gap) * slack) * 0.5, -0.16, 0.16) * dt, -free.x, free.x);
    },
    /** 鱼游的那一层水里，窗口现在看得见哪一段。 */
    get stage() {
      const k = 1 + TANK.front / frame.distance;
      return { x: frame.eye.x + (shown.x - frame.eye.x) * k, half: fit.width / shown.zoom / 2 * k };
    },
    hover(x, y) { hover.x = clamp(x, -1, 1); hover.y = clamp(y, -1, 1); },
    reset() { want.x = 0; want.y = fit.floor + fit.height / 2; want.zoom = 1; want.lookX = want.lookY = 0; settle = 1; hold(); },
    get isDefault() { return Math.abs(want.zoom - 1) < 0.01 && Math.abs(want.x) < 0.02 && Math.abs(want.lookX) < 0.05 && Math.abs(want.lookY) < 0.05; }
  };
}
