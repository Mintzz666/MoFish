// 平面模式的水草、石头与沉木：按同一粒种子画成一张张小图，之后每帧只贴图。
// 造型思路与立体版一致（苦草是一丛细带、石头有切面、沉木自己分叉），只是换成画笔来画。不依赖 Three.js。
import { mulberry32 } from './model.js';
import { mixHex } from './fish-voxels.js';
import { STONE_TONES } from './aquarium/tank.js';

const TAU = Math.PI * 2;
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const LEAF_TONES = { blade: ['#7ba262', 0.5], rosette: ['#4c8155', 0.5], stem: ['#c9785c', 0.4], moss: ['#7d8f56', 0.62], fern: ['#5f9160', 0.5], carpet: ['#8aa869', 0.62] };

/** 一片细长的叶子，根在 (x, 0)，向 bend 的方向弯下去。画布已换成「y 向上、单位是鱼缸世界」。 */
function blade(g, x, height, bend, width, color, tip) {
  const STEPS = 8, left = [], right = [];
  for (let i = 0; i <= STEPS; i += 1) {
    const t = i / STEPS, half = width / 2 * Math.max(0.05, t < 0.2 ? 0.45 + t * 2.7 : Math.pow(1 - (t - 0.2) / 0.8, 0.62));
    const cx = x + bend * Math.pow(t, 1.7), cy = height * (t - 0.14 * Math.pow(t, 2.6) * clamp(Math.abs(bend) / Math.max(0.2, height), 0, 1.2));
    left.push([cx - half, cy]); right.push([cx + half, cy]);
  }
  const shade = g.createLinearGradient(0, 0, 0, Math.max(0.01, height));
  shade.addColorStop(0, color); shade.addColorStop(1, tip);
  g.fillStyle = shade;
  polygon(g, [...left, ...right.reverse()]);
}
function polygon(g, points) {
  g.beginPath();
  points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.closePath();
  g.fill();
}
/** 一片卵形叶：从 (x, y) 出发，朝 angle 伸出 length。上半片受光，下半片略暗。 */
function leaf(g, x, y, angle, length, width, color, light) {
  g.save();
  g.translate(x, y);
  g.rotate(angle);
  for (const [side, fill] of [[1, light], [-1, color]]) {
    g.fillStyle = fill;
    g.beginPath();
    g.moveTo(0, 0);
    g.bezierCurveTo(length * 0.22, width * 0.62 * side, length * 0.72, width * 0.5 * side, length, 0);
    g.closePath();
    g.fill();
  }
  g.restore();
}

function paintPlant(g, look, rnd, ink) {
  const { shape, params } = look, H = params.height || 0.6, spread = params.spread || 0.1;
  const { base, dark, bright } = ink, vary = (hex, k = 0.16) => mixHex(hex, rnd() < 0.5 ? '#0f2a20' : '#f4ffe8', rnd() * k);
  if (shape === 'blade' || shape === 'fern') {
    const fern = shape === 'fern', count = Math.round(clamp((fern ? params.fronds : params.blades) || 14, 6, 24) * (fern ? 1.5 : 1.2));
    for (let i = 0; i < count; i += 1) {
      const u = (i * 0.618) % 1 * 2 - 1, outer = Math.abs(u), height = i === 0 ? H : H * (fern ? (0.96 - outer * 0.42) * (0.72 + rnd() * 0.28) : 0.46 + rnd() * 0.52);
      const bend = fern ? u * Math.max(0.2, params.bend || 0.4) * 1.05 : (u * 0.55 + (rnd() - 0.5)) * Math.max(0.2, (params.bend || 0.25) * 1.5) * height / H;
      blade(g, u * spread * (fern ? 0.4 : 1.05), height, bend, (params.width || 0.05) * (fern ? 0.62 : 0.6) * (0.8 + rnd() * 0.4), vary(mixHex(dark, base, 0.4)), vary(bright));
    }
  } else if (shape === 'rosette') {
    const count = Math.round(clamp(params.leaves || 8, 5, 10) * 1.5), size = params.width || 0.12;
    g.lineCap = 'round';
    for (let i = 0; i < count; i += 1) {
      const u = (i * 0.618) % 1 * 2 - 1, height = H * (0.3 + rnd() * 0.5), x = u * spread * 1.35, from = u * spread * 0.4;
      g.strokeStyle = mixHex(dark, '#5a6b3a', 0.4);
      g.lineWidth = 0.01;
      g.beginPath(); g.moveTo(from, 0); g.quadraticCurveTo(from + (x - from) * 0.25, height * 0.8, x, height); g.stroke();
      const angle = u < 0 ? Math.PI - 0.1 + rnd() * 0.5 : 0.1 - rnd() * 0.5;
      leaf(g, x, height, angle, size * (1.1 + rnd() * 0.4), size * 0.8, vary(mixHex(dark, base, 0.6)), vary(base));
    }
  } else if (shape === 'stem') {
    const stems = Math.round(clamp(params.stems || 6, 4, 8) * 1.4), crown = mixHex(bright, '#eda68c', 0.4), size = Math.max(0.05, (params.width || 0.04) * 1.5);
    for (let i = 0; i < stems; i += 1) {
      const u = (i * 0.618) % 1 * 2 - 1, height = i === 0 ? H : H * (0.52 + rnd() * 0.44), lean = u * 0.12 + (rnd() - 0.5) * 0.12, x = u * spread * 1.4;
      const at = (t) => [x + lean * t * t, height * t], tint = (t) => mixHex(mixHex('#64864a', base, clamp(t * 1.5 - 0.3, 0, 1)), crown, clamp(t * 2 - 1.2, 0, 1) * 0.7);
      g.strokeStyle = tint(0.3); g.lineWidth = 0.008;
      g.beginPath(); g.moveTo(x, 0); g.quadraticCurveTo(x, height * 0.55, ...at(1)); g.stroke();
      for (let k = 1; k <= 11; k += 1) {
        const t = 0.1 + 0.9 * k / 11, [px, py] = at(t), long = size * (0.7 + 0.5 * Math.sin(Math.PI * clamp(t, 0.12, 0.86))) * (t > 0.92 ? 0.7 : 1);
        for (const side of [-1, 1]) leaf(g, px, py, side > 0 ? 0.35 + t * 0.4 : Math.PI - 0.35 - t * 0.4, long, long * 0.32, vary(mixHex(tint(t), '#203a2c', 0.12), 0.08), vary(tint(t), 0.08));
      }
    }
  } else if (shape === 'moss') {
    const size = Math.max(0.085, (params.width || 0.12) * 0.86), blobs = clamp(Math.round(params.blobs || 5), 4, 7);
    for (let i = blobs - 1; i >= 0; i -= 1) {
      const u = i ? (i * 0.618) % 1 * 2 - 1 : 0, r = size * (i ? 0.5 + rnd() * 0.38 : 1), x = u * size * 1.5, y = r * 0.62;
      const glow = g.createRadialGradient(x - r * 0.25, y + r * 0.45, r * 0.1, x, y, r * 1.05);
      glow.addColorStop(0, bright); glow.addColorStop(0.55, base); glow.addColorStop(1, dark);
      g.fillStyle = glow;
      g.beginPath(); g.ellipse(x, y, r, r * 0.78, 0, 0, TAU); g.fill();
      for (let k = 0; k < 60; k += 1) {
        const a = rnd() * TAU, d = Math.sqrt(rnd()) * r * 0.98;
        g.fillStyle = rnd() < 0.5 ? bright : dark;
        g.globalAlpha = 0.3;
        g.beginPath(); g.arc(x + Math.cos(a) * d, y + Math.sin(a) * d * 0.78, r * 0.05, 0, TAU); g.fill();
      }
      g.globalAlpha = 1;
    }
  } else { // 牛毛毡
    const radius = Math.max(0.2, spread * 0.84);
    for (let i = 0; i < 90; i += 1) {
      const u = rnd() * 2 - 1, height = H * (0.92 - Math.abs(u) * 0.42) * (0.55 + rnd() * 0.4);
      blade(g, u * radius, height, (rnd() - 0.5) * 0.09, 0.011, vary(mixHex(dark, base, 0.35)), vary(mixHex(base, bright, 0.55)));
    }
  }
}

/** 石头的侧影：每个方向取最近的切面，和立体版同一个道理。 */
function boulder(g, x, base, rx, ry, rnd, ink, { cuts = 8, smooth = false } = {}) {
  const faces = Array.from({ length: smooth ? 0 : cuts }, (_, i) => [(i + (rnd() - 0.5) * 0.7) / cuts * TAU, 0.6 + rnd() * 0.3]), points = [];
  for (let i = 0; i < 44; i += 1) {
    const a = i / 44 * TAU;
    let r = 1;
    for (const [turn, distance] of faces) { const facing = Math.cos(a - turn); if (facing > 0.05) r = Math.min(r, distance / facing); }
    points.push([x + Math.cos(a) * rx * r, Math.max(base, base + ry * 0.62 + Math.sin(a) * ry * r)]);
  }
  const top = Math.max(...points.map((p) => p[1])), light = g.createLinearGradient(x - rx * 0.5, top, x + rx * 0.35, base);
  light.addColorStop(0, ink.bright); light.addColorStop(0.45, ink.base); light.addColorStop(1, ink.dark);
  g.save();
  g.fillStyle = light;
  polygon(g, points);
  g.clip();
  for (let i = 0; i < (smooth ? 2 : 7); i += 1) { // 几块明暗不同的石面
    const cx = x + (rnd() - 0.5) * rx * 1.6, cy = base + rnd() * (top - base), size = rx * (0.25 + rnd() * 0.4);
    g.globalAlpha = 0.12;
    g.fillStyle = rnd() < 0.55 ? ink.dark : ink.bright;
    polygon(g, Array.from({ length: 5 }, (_, k) => { const a = k / 5 * TAU + rnd(); return [cx + Math.cos(a) * size, cy + Math.sin(a) * size * 0.9]; }));
  }
  for (let i = 0; i < 70; i += 1) {
    g.globalAlpha = 0.16;
    g.fillStyle = rnd() < 0.6 ? ink.dark : ink.bright;
    g.beginPath(); g.arc(x + (rnd() - 0.5) * rx * 2, base + rnd() * (top - base), 0.003 + rnd() * 0.006, 0, TAU); g.fill();
  }
  g.restore();
}

function paintRock(g, look, rnd, ink) {
  const { shape, params } = look, size = Math.max(0.2, (params.size || 0.38) * 1.02), tall = clamp(params.height || 0.9, 0.4, 1.4);
  if (shape === 'layered') {
    let y = 0, x = 0;
    for (let i = 0; i < 6; i += 1) {
      const shrink = 1 - Math.pow(i / 6, 1.3) * 0.62, h = size * 0.13 * (0.75 + rnd() * 0.5);
      x += (rnd() - 0.5) * size * 0.16;
      boulder(g, x, y, size * 0.76 * shrink, h, rnd, ink, { cuts: 6 });
      y += h * 0.92;
    }
    return;
  }
  const ry = size * (shape === 'smooth' ? clamp(tall * 0.46, 0.2, 0.36) : clamp(tall * 0.6, 0.4, 0.78)), rx = size * 0.58, side = rnd() < 0.5 ? 1 : -1, smooth = shape === 'smooth';
  boulder(g, 0, 0, rx, ry, rnd, ink, { smooth, cuts: shape === 'porous' ? 11 : 8 });
  boulder(g, side * rx * 0.86, 0, rx * 0.5, ry * 0.46, rnd, ink, { smooth });
  if (shape !== 'porous') boulder(g, -side * rx * 0.8, 0, rx * 0.34, ry * 0.3, rnd, ink, { smooth });
}

function limb(g, x, y, angle, length, radius, level, rnd, ink) {
  const STEPS = 9, points = [[x, y, radius]];
  let turn = (rnd() - 0.5) * 0.16;
  for (let i = 1; i <= STEPS; i += 1) {
    if (i === 5) turn = (rnd() - 0.5) * 0.22;
    angle += turn;
    x += Math.cos(angle) * length / STEPS;
    y = Math.max(0.004, y + Math.sin(angle) * length / STEPS);
    points.push([x, y, radius * (0.16 + 0.84 * Math.pow(1 - i / STEPS, 0.85))]);
  }
  const edge = (side) => points.map(([px, py, r], i) => { const [nx, ny] = points[Math.min(STEPS, i + 1)], [qx, qy] = points[Math.max(0, i - 1)], d = Math.hypot(nx - qx, ny - qy) || 1; return [px - (ny - qy) / d * r * side, py + (nx - qx) / d * r * side]; });
  g.fillStyle = mixHex(ink.base, ink.dark, 0.35);
  polygon(g, [...edge(1), ...edge(-1).reverse()]);
  g.fillStyle = ink.bright; g.globalAlpha = 0.42; // 朝上的一侧受光
  polygon(g, [...edge(1), ...points.map(([px, py]) => [px, py]).reverse()]);
  g.globalAlpha = 1;
  if (level <= 0) return;
  for (let k = 0; k < 3; k += 1) {
    const at = points[4 + k * 2];
    limb(g, at[0], at[1], angle + (rnd() < 0.5 ? -1 : 1) * (0.45 + rnd() * 0.45), length * (0.36 + rnd() * 0.24), at[2] * 0.7, level - 1, rnd, ink);
  }
}
function paintWood(g, look, rnd, ink) {
  const { shape, params } = look, side = rnd() < 0.5 ? 1 : -1;
  if (shape === 'stump') {
    const H = Math.max(0.34, params.height || 0.4), girth = Math.max(0.05, (params.girth || 0.1) * 0.62);
    for (let i = 0; i < 5; i += 1) { const out = i % 2 ? 1 : -1; limb(g, out * girth * 0.4, girth * 0.9, out > 0 ? -0.22 - rnd() * 0.2 : Math.PI + 0.22 + rnd() * 0.2, girth * (4 + rnd() * 3.4), girth * 0.5, 0, rnd, ink); }
    limb(g, 0, 0, Math.PI / 2 - side * 0.32, H, girth * 1.3, 1, rnd, ink);
    return;
  }
  const length = Math.max(0.6, (params.length || 0.7) * 1.18), rise = clamp((params.height || 0.46) / length, 0.35, 0.9), girth = Math.max(0.026, (params.girth || 0.045) * 0.74), x = -side * length * 0.36;
  limb(g, x, 0.03, side > 0 ? rise : Math.PI - rise, length * 1.05, girth, 2, rnd, ink);
  limb(g, x, 0.02, Math.PI / 2 + side * 0.4, length * 0.6, girth * 0.72, 1, rnd, ink);
  limb(g, x, 0.04, side > 0 ? Math.PI + 0.3 : -0.3, length * 0.26, girth * 0.66, 0, rnd, ink);
}

/**
 * 画一张造景小图。scale 是每个世界单位多少像素；fog 把颜色朝水色 tint 推远（后排更淡）。
 * 返回 { canvas, x, y }：(x, y) 是根部在图里的位置。
 */
export function paintDecorSprite(look, scale, { fog = 0, tint = '#a9d0d6', doc = document } = {}) {
  const { kind, params } = look;
  // 画布要装得下伸得最远的叶尖和枝梢，裁掉一点就看得出来
  const reach = kind === 'rock' ? (params.size || 0.4) * 1.05 + 0.05 : kind === 'wood' ? (params.length || 0.5) * 1.3 + 0.3
    : Math.max((params.height || 0.5) * 0.7 + (params.spread || 0.1) * 1.4 + 0.12, look.shape === 'fern' ? (params.bend || 0.4) * 1.05 + (params.spread || 0.1) * 0.4 + (params.width || 0.05) + 0.04 : 0);
  const tall = kind === 'rock' ? (params.size || 0.4) * 1.5 + 0.05 : kind === 'wood' ? (look.shape === 'branch' ? Math.max(0.6, (params.length || 0.7) * 1.18) * 1.52 + 0.12 : Math.max(params.height || 0.4, 0.4) * 1.7 + 0.2) : (params.height || 0.5) * 1.12 + 0.12;
  const canvas = doc.createElement('canvas');
  canvas.width = Math.max(2, Math.ceil(reach * 2 * scale));
  canvas.height = Math.max(2, Math.ceil((tall + 0.03) * scale));
  const g = canvas.getContext('2d'), x = canvas.width / 2, y = tall * scale;
  const [tone, pull] = kind === 'plant' ? LEAF_TONES[look.shape] || LEAF_TONES.blade : kind === 'rock' ? [STONE_TONES[look.shape]?.[1] || '#8f8f88', STONE_TONES[look.shape]?.[0] || 0.4] : ['#7b5c43', 0.42];
  const ink = Object.fromEntries([['base', look.color, 0], ['dark', look.shade, -0.18], ['bright', look.highlight, 0.12]].map(([name, hex, lift]) => {
    const natural = mixHex(mixHex(hex, tone, pull), lift < 0 ? '#101a18' : '#ffffff', Math.abs(lift));
    return [name, mixHex(natural, tint, fog)];
  }));
  g.save();
  g.translate(x, y);
  g.scale(scale, -scale);
  (kind === 'plant' ? paintPlant : kind === 'rock' ? paintRock : paintWood)(g, look, mulberry32(look.seed), ink);
  g.restore();
  return { canvas, x, y };
}
