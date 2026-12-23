// 一条鱼的像素「底稿」：3D 体素、卡片插画和 2D 模式都读这一份，三处永远是同一条鱼。
//
// 纯数据、无 DOM、无 Three.js。颜色与花纹只由 model.fishAppearance() 给出的持久外观推导，
// 不读随机数，也不改动任何存档字段；这里只决定「怎么画」，不决定「是谁」。
//
// 坐标：x 从尾柄(0)到吻端(cols-1)，尾鳍在 x < 0；y 向上。每格约 1/cols 个体长。
import { FISH_TYPE_BY_ID, FISH_TYPES } from './catalog.js';

const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const EYE_DARK = '#16201f';
const EYE_GLINT = '#fffdf3';

// ------------------------------------------------------------------ 颜色
const channel = (hex, i) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
const hexOf = (rgb) => `#${rgb.map((n) => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, '0')).join('')}`;
export function mixHex(a, b, t) {
  const k = clamp(t, 0, 1);
  return hexOf([0, 1, 2].map((i) => channel(a, i) * (1 - k) + channel(b, i) * k));
}

/** 像素画的「移色」：暗部偏冷、亮部偏暖，比单纯加黑加白通透。 */
function shift(hex, { hue = 0, sat = 0, light = 0 }) {
  const [r, g, b] = [0, 1, 2].map((i) => channel(hex, i) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let l = (max + min) / 2, s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1)), h = 0;
  if (d) h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  // 朝目标色相走最短的一侧，避免橙色的暗部跳到绿色
  h = (h * 60 + hue + 360) % 360; s = clamp(s + sat, 0, 1); l = clamp(l + light, 0, 1);
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = l - c / 2;
  const [p, q, t] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return hexOf([(p + m) * 255, (q + m) * 255, (t + m) * 255]);
}

const hueOf = (hex) => {
  const [r, g, b] = [0, 1, 2].map((i) => channel(hex, i));
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  if (!d) return 0;
  return 60 * (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4);
};

function paletteOf(appearance) {
  const body = shift(appearance.body, { sat: 0.05, light: 0.005 });
  const [r, g, b] = [0, 1, 2].map((i) => channel(body, i) / 255);
  const vivid = Math.max(r, g, b) - Math.min(r, g, b); // 银白的鱼影子也要素，不能染成宝蓝
  const warm = hueOf(body) < 75 || hueOf(body) > 300;
  const cool = (warm ? -9 : 9) * Math.min(1, vivid * 2); // 暖色鱼的影子偏红，冷色鱼的影子偏蓝
  const sat = 0.06 * Math.min(1, vivid * 2) - (vivid < 0.3 ? 0.1 : 0);
  const accent = shift(appearance.accent, { sat: 0.09, light: -0.01 });
  const fin = shift(appearance.fin, { sat: 0.08, light: 0.06 });
  return {
    body,
    spine: shift(body, { hue: cool * 1.5, sat, light: -0.145 }),
    back: shift(body, { hue: cool, sat, light: -0.07 }),
    flank: shift(body, { hue: -cool * 0.4, light: 0.055 }),
    sheen: shift(body, { hue: -cool * 0.5, light: 0.095 }),
    belly: mixHex(appearance.belly, '#fff6e6', 0.56),
    low: mixHex(mixHex(appearance.belly, '#fff3e0', 0.4), body, 0.34),
    accent,
    accentDeep: shift(accent, { hue: cool * 0.5, light: -0.075 }),
    fin: mixHex(mixHex(fin, body, 0.34), '#fffaf0', 0.2),
    finRoot: mixHex(fin, body, 0.66),
    finTip: mixHex(mixHex(fin, body, 0.3), '#fffaf0', 0.62),
    finRib: mixHex(mixHex(fin, body, 0.4), accent, 0.2),
    ring: mixHex(shift(body, { hue: -cool * 0.5, light: 0.1 }), '#fff4dc', 0.4),
    cheek: mixHex(body, '#ffb3a4', 0.5)
  };
}

// ------------------------------------------------------------------ 轮廓
// 每种鱼的背线与腹线（尾柄 → 吻端，1 = 半个体高）。成年剪影由此区分，不靠换色。
const OUTLINE = {
  sunset: [[0.26, 0.43, 0.66, 0.85, 0.97, 1, 0.91, 0.7, 0.38], [0.26, 0.47, 0.78, 0.97, 1, 0.95, 0.8, 0.58, 0.32]],
  mint: [[0.4, 0.46, 0.62, 0.82, 0.96, 1, 0.92, 0.74, 0.42], [0.4, 0.5, 0.7, 0.9, 1, 0.96, 0.84, 0.62, 0.36]],
  moon: [[0.17, 0.27, 0.52, 0.84, 1, 0.94, 0.7, 0.42, 0.19], [0.17, 0.29, 0.56, 0.87, 1, 0.9, 0.66, 0.4, 0.18]],
  coral: [[0.27, 0.48, 0.77, 0.96, 1, 0.95, 0.82, 0.6, 0.33], [0.27, 0.52, 0.83, 1, 1, 0.92, 0.78, 0.57, 0.31]],
  ribbon: [[0.5, 0.66, 0.84, 0.95, 1, 1, 0.98, 0.88, 0.56], [0.5, 0.66, 0.84, 0.95, 1, 1, 0.96, 0.82, 0.5]],
  puff: [[0.22, 0.54, 0.86, 1, 1, 0.97, 0.87, 0.68, 0.42], [0.22, 0.62, 0.94, 1, 1, 0.98, 0.9, 0.7, 0.42]],
  fan: [[0.17, 0.43, 0.75, 0.94, 1, 0.95, 0.8, 0.54, 0.25], [0.17, 0.45, 0.77, 0.95, 1, 0.93, 0.76, 0.5, 0.23]],
  dart: [[0.34, 0.42, 0.6, 0.8, 0.95, 1, 0.92, 0.7, 0.36], [0.34, 0.44, 0.64, 0.84, 0.97, 1, 0.88, 0.64, 0.32]],
  whisker: [[0.42, 0.48, 0.62, 0.8, 0.95, 1, 0.98, 0.84, 0.5], [0.42, 0.46, 0.54, 0.62, 0.68, 0.7, 0.7, 0.64, 0.46]]
};
const GIRTH = [0.2, 0.4, 0.68, 0.92, 1, 0.96, 0.84, 0.64, 0.38];
const STOUT = { whisker: 1.36, mint: 1.1, dart: 1.08, ribbon: 0.92 }; // 画面里的体高微调，不改动目录里的体型数据

function curve(values, u) {
  const t = clamp(u, 0, 1) * (values.length - 1);
  const i = Math.min(values.length - 2, Math.floor(t));
  const f = t - i, p1 = values[i], p2 = values[i + 1];
  const p0 = values[Math.max(0, i - 1)], p3 = values[Math.min(values.length - 1, i + 2)];
  const m1 = (p2 - p0) / 2, m2 = (p3 - p1) / 2, f2 = f * f, f3 = f2 * f;
  return (2 * f3 - 3 * f2 + 1) * p1 + (f3 - 2 * f2 + f) * m1 + (-2 * f3 + 3 * f2) * p2 + (f3 - f2) * m2;
}

// 鳍用多边形描述再栅格化：u 沿身体，v 是离开背线/腹线的高度（体高的倍数）。
// 相邻列错位造成的「破洞」从此不会出现。
const DORSAL = {
  sunset: [[0.7, 0], [0.6, 0.3], [0.5, 0.42], [0.36, 0.36], [0.2, 0.3], [0.16, 0.16], [0.24, 0]],
  mint: [[0.58, 0], [0.44, 0.46], [0.34, 0.5], [0.36, 0]],
  moon: [[0.7, 0], [0.52, 0.32], [0.34, 0.54], [0.17, 0.62], [0.18, 0.42], [0.21, 0.2], [0.24, 0]],
  coral: [[0.66, 0], [0.54, 0.26], [0.4, 0.34], [0.26, 0.28], [0.22, 0]],
  ribbon: [[0.78, 0], [0.66, 0.16], [0.4, 0.2], [0.1, 0.18], [-0.02, 0]],
  puff: [[0.4, 0], [0.3, 0.2], [0.2, 0.2], [0.18, 0]],
  fan: [[0.76, 0], [0.62, 0.12], [0.42, 0.22], [0.2, 0.3], [0.08, 0.28], [0.12, 0.13], [0.14, 0]],
  dart: [[0.6, 0], [0.42, 0.56], [0.33, 0.6], [0.38, 0]],
  whisker: [[0.72, 0], [0.62, 0.78], [0.54, 0.8], [0.46, 0.3], [0.44, 0]]
};
const ANAL = {
  sunset: [[0.4, 0], [0.26, 0.26], [0.14, 0.3], [0.16, 0]],
  mint: [[0.38, 0], [0.24, 0.36], [0.18, 0.34], [0.2, 0]],
  moon: [[0.52, 0], [0.38, 0.26], [0.24, 0.44], [0.12, 0.52], [0.14, 0.32], [0.18, 0.14], [0.2, 0]],
  coral: [[0.42, 0], [0.32, 0.22], [0.2, 0.26], [0.18, 0]],
  ribbon: [[0.62, 0], [0.5, 0.13], [0.24, 0.17], [0.06, 0.15], [-0.02, 0]],
  puff: [[0.34, 0], [0.26, 0.15], [0.18, 0.15], [0.16, 0]],
  fan: [[0.56, 0], [0.42, 0.13], [0.22, 0.25], [0.08, 0.27], [0.12, 0.13], [0.14, 0]],
  dart: [[0.4, 0], [0.26, 0.42], [0.19, 0.42], [0.22, 0]],
  whisker: [[0.36, 0], [0.26, 0.42], [0.18, 0.42], [0.2, 0]]
};
const PELVIC = {
  sunset: [[0.62, 0], [0.54, 0.24], [0.46, 0.26], [0.52, 0]],
  mint: [[0.6, 0], [0.52, 0.28], [0.47, 0.26], [0.52, 0]],
  moon: [[0.66, 0], [0.59, 0.24], [0.49, 0.5], [0.45, 0.5], [0.54, 0.22], [0.6, 0]], // 神仙鱼般的长腹鳍
  coral: [[0.62, 0], [0.54, 0.18], [0.48, 0.18], [0.54, 0]],
  fan: [[0.66, 0], [0.58, 0.16], [0.49, 0.25], [0.52, 0.09], [0.59, 0]],
  dart: [[0.62, 0], [0.54, 0.3], [0.49, 0.28], [0.54, 0]],
  whisker: [[0.6, 0], [0.5, 0.34], [0.43, 0.34], [0.5, 0]]
};

function inside(points, x, y) {
  let hit = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const [xi, yi] = points[i], [xj, yj] = points[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

/** 尾鳍：从尾柄同宽处长出来再展开，不再是「插在棍子上的扇子」。返回每列的 [下, 上] 与缺口。 */
function tailShape(kind, t, H, root) {
  const grow = (p) => root + (H - root) * p;
  switch (kind) {
    case 'veil': { // 长裙尾：上叶舒展、下叶更长更垂，末端分两片
      const up = grow(Math.pow(Math.sin(Math.min(1, t * 1.12) * Math.PI * 0.5), 0.8) * (1 - 0.2 * Math.pow(t, 3)));
      const down = grow(Math.pow(t, 0.72) * 1.22);
      return { up, down, gap: t > 0.62 ? (t - 0.62) / 0.38 * H * 0.46 : -1, bias: -t * 0.6 };
    }
    case 'fork': {
      const edge = grow(Math.pow(t, 0.82));
      return { up: edge, down: edge, gap: t > 0.3 ? Math.pow((t - 0.3) / 0.7, 0.86) * H * 0.76 : -1, bias: 0 };
    }
    case 'fan': {
      const edge = grow(Math.pow(Math.sin(t * Math.PI * 0.5), 0.78));
      return { up: edge, down: edge, gap: -1, round: 0.42, bias: 0 };
    }
    case 'round': {
      const edge = grow(Math.sin(Math.min(1, t * 1.25) * Math.PI * 0.5));
      return { up: edge, down: edge, gap: -1, round: 0.62, bias: 0 };
    }
    case 'lance': {
      const edge = Math.max(0.35, H * (1 - Math.pow(t, 1.5) * 0.94));
      return { up: edge, down: edge, gap: -1, bias: 0 };
    }
    default: {
      const edge = grow(Math.sin(t * Math.PI * 0.78));
      return { up: edge, down: edge, gap: -1, bias: 0 };
    }
  }
}
const TAIL_LENGTH = { veil: 0.47, fan: 0.36, round: 0.34, fork: 0.34, lance: 0.2, spade: 0.26 };
const TAIL_SPAN = { sunset: 0.72, mint: 0.92, moon: 0.44, coral: 0.62, ribbon: 0.62, puff: 0.42, fan: 0.36, dart: 1.08, whisker: 0.86 };

// ------------------------------------------------------------------ 花纹
function patternTint(kind, appearance, palette, { u, t, x, y, bend }) {
  if (kind === 'stripe') {
    const stride = Math.max(3, Math.round(3.4 / (appearance.patternScale || 1)));
    const at = x + Math.round(bend * 1.6);
    if (u > 0.12 && u < 0.76 && t > 0.2 && ((at % stride) + stride) % stride === 1) return [t > 0.72 ? palette.accentDeep : palette.accent, t < 0.34 ? 0.42 : 0.8];
  } else if (kind === 'band') {
    const at = u + bend * 0.05;
    if ((Math.abs(at - 0.36) < 0.075 || Math.abs(at - 0.64) < 0.055) && t > 0.1) return [t > 0.7 ? palette.accentDeep : palette.accent, t < 0.26 ? 0.4 : 0.74];
  } else if (kind === 'spot') {
    const hash = ((x * 37 + y * 17) ^ (x * 7)) & 15;
    if (u > 0.1 && u < 0.76 && t > 0.3 && hash < 3) return [palette.accentDeep, 0.72];
    if (u > 0.1 && u < 0.76 && t > 0.3 && hash === 3) return [palette.sheen, 0.5];
  } else if (kind === 'saddle') {
    if (t > 0.52 && ((u > 0.2 && u < 0.38) || (u > 0.5 && u < 0.7))) return [palette.accentDeep, 0.7];
  } else if (kind === 'gradient') {
    const k = clamp((0.62 - u) / 0.62, 0, 1);
    const step = Math.round(k * 4) / 4; // 分级过渡，保留像素画的色阶感
    if (step > 0) return [palette.accent, step * 0.78];
  }
  return null;
}

/**
 * 生成底稿。detail 只影响格子密度（低画质用），剪影比例不变。
 * 返回 body（实体，含厚度）、fins（薄片，weight = 离鳍根多远）、surface（眼睛等贴在最外层的颜色）。
 */
export function sketchFish(appearance, { detail = 1 } = {}) {
  const type = FISH_TYPE_BY_ID[appearance.typeId] || FISH_TYPES[0];
  const props = appearance.props || { head: 1, fin: 1, eye: 1 };
  const palette = paletteOf(appearance);
  const cols = clamp(Math.round(19 * (type.body.len / 0.55) * detail), 11, 30);
  const rows = clamp(Math.round(cols * type.body.depth * (STOUT[type.id] || 1) * (appearance.depthScale || 1)), 4, 20);
  const depth = clamp(Math.round((rows * type.body.width * 1.12 - 1) / 2) * 2 + 1, 3, 9);
  const [upper, lower] = OUTLINE[type.id] || OUTLINE.sunset;
  const mid = (rows - 1) / 2;
  const arch = (type.body.arch ?? 0.1) * Math.min(1.6, rows * 0.1);

  const column = [];
  for (let x = 0; x < cols; x += 1) {
    const u = x / (cols - 1);
    // 幼鱼头部相对更大，随成长平滑回到成年比例
    const baby = u > 0.55 ? 1 + (props.head - 1) * clamp((u - 0.55) / 0.2, 0, 1) * 1.5 : 1;
    const centre = mid + Math.sin(Math.PI * u) * arch;
    const up = Math.max(0.42, curve(upper, u) * rows / 2 * baby), down = Math.max(0.42, curve(lower, u) * rows / 2 * baby);
    const top = Math.round(centre + up - 0.5), bot = Math.min(top, Math.round(centre - down + 0.5));
    column.push({ top, bot, centre: (top + bot) / 2, h: top - bot + 1 });
  }

  const body = [];
  const byCell = new Map();
  const gill = Math.round((cols - 1) * 0.66);
  for (let x = 0; x < cols; x += 1) {
    const { top, bot, centre, h } = column[x];
    const u = x / (cols - 1);
    const girth = Math.max(1, depth * curve(GIRTH, u));
    for (let y = bot; y <= top; y += 1) {
      const t = h === 1 ? 0.55 : (y - bot) / (h - 1);
      const off = (y - centre) / Math.max(0.5, h / 2);
      const bend = Math.abs(off);
      const thick = clamp(Math.round((girth * Math.sqrt(Math.max(0.04, 1 - off * off * 0.92)) - 1) / 2) * 2 + 1, 1, depth);
      let color = t > 0.9 && h > 5 ? palette.spine : t > 0.72 ? palette.back : t < 0.13 && h > 4 ? palette.belly : t < 0.3 ? palette.low : palette.body;
      const lit = h > 4 && t >= 0.5 && t <= 0.7 && u > 0.14 && u < 0.8;
      if (lit) color = (x + y) % 3 === 0 ? palette.sheen : palette.flank; // 一行隐约的鳞光
      const tint = patternTint(appearance.pattern, appearance, palette, { u, t, x, y, bend: off * off });
      if (tint) color = mixHex(color, tint[0], tint[1]);
      // 鳃盖是一道小弧线，不是贯穿身体的竖线
      if (h > 5 && t > 0.2 && t < 0.78 && x === gill - Math.round(bend * bend * 1.6)) color = shift(color, { light: -0.085 });
      const cell = { x, y, thick, color, part: 'body' };
      body.push(cell); byCell.set(`${x},${y}`, cell);
    }
  }

  // ---- 眼睛：一整颗深色豆豆眼，加一粒比方格还小的高光。
  // 以前用整格白色当高光，正面看总像压着眉毛瞪人；现在从哪个角度看都是圆亮的眼睛。
  const surface = [];
  const paint = (x, y, color) => { if (byCell.has(`${x},${y}`)) surface.push({ x, y, color }); };
  const big = rows >= 12, wide = rows >= 7;
  const eyeX = Math.min(cols - 3, Math.round((cols - 1) * (type.id === 'whisker' || type.id === 'ribbon' ? 0.86 : 0.79)));
  const head = column[eyeX];
  const eyeY = clamp(Math.round(head.centre + (rows < 7 ? -0.4 : head.h * 0.06)), head.bot + (rows < 6 ? 0 : 1), Math.max(head.bot, head.top - (big ? 3 : 2)));
  const eye = wide ? [[0, 0], [1, 0], [0, 1], [1, 1]] : [[0, 0]];
  if (wide) for (const [dx, dy] of big ? [[-1, 0], [-1, 1], [0, 2], [1, 2], [2, 0], [2, 1], [0, -1], [1, -1]] : [[-1, 0], [-1, 1], [0, 2], [1, 2]]) paint(eyeX + dx, eyeY + dy, palette.ring);
  const eyeTop = eye.at(-1)[1];
  const eyeCells = eye.map(([dx, dy]) => ({ x: eyeX + dx, y: eyeY + dy })).filter((c) => byCell.has(`${c.x},${c.y}`));
  const glints = [{ x: eyeX + (wide ? 1.42 : 0.66), y: eyeY + eyeTop + (wide ? 0.5 : 0.66), size: wide ? 0.56 : 0.36, color: EYE_GLINT }];
  // 眼睛是一颗微微凸出的整块：所有格子齐平，不会被身体的阶梯切成 L 形
  const eyeZ = Math.max(...eyeCells.map((c) => byCell.get(`${c.x},${c.y}`).thick)) / 2 + 0.12;
  if (big) paint(eyeX - 1, eyeY - 2, palette.cheek);
  const nose = column[cols - 1];
  const mouthY = Math.max(nose.bot, Math.round(nose.centre - 0.6));
  const mouth = byCell.get(`${cols - 1},${mouthY}`);
  if (mouth) mouth.color = mixHex(mouth.color, '#7d3b34', nose.h > 1 ? 0.46 : 0.28); // 一抹嘴角，不外凸

  // ---- 鳍
  const fins = [];
  const taken = new Set(body.map((c) => `${c.x},${c.y}`));
  const reach = (props.fin ?? 1) * (appearance.finScale ?? 1);
  const addFin = (shape, sign, part) => {
    if (!shape) return;
    const points = shape.map(([u, v]) => [u * (cols - 1), v * rows * reach]);
    const tall = Math.max(...points.map((p) => p[1]), 1);
    const from = Math.floor(Math.min(...points.map((p) => p[0]))), to = Math.ceil(Math.max(...points.map((p) => p[0])));
    for (let x = from; x <= to; x += 1) {
      const at = column[clamp(x, 0, cols - 1)];
      const base = sign > 0 ? at.top : at.bot;
      let last = 0;
      for (let k = 1; k <= Math.ceil(tall); k += 1) if (inside(points, x, k - 0.5) || (k === 1 && inside(points, x, 0.12))) last = k;
      for (let k = 1; k <= last; k += 1) {
        const y = base + sign * k, key = `${x},${y}`;
        // 后掠的鳍尖允许悬空，但根部必须连着身体
        if (taken.has(key) || (x < 0 && k < 1)) continue;
        if (k < last - Math.ceil(tall * 0.62)) { if (!inside(points, x, k - 0.5) && x < from + 1) continue; }
        const weight = clamp(k / Math.max(2, tall), 0, 1);
        const rib = ((x - from) % 3 === 0) && k > 1;
        const color = k === last && last > 1 ? palette.finTip : k === 1 ? palette.finRoot : rib ? palette.finRib : palette.fin;
        taken.add(key); fins.push({ x, y, color, weight, part });
      }
    }
  };
  const tailKind = type.fins.tail || 'fork';
  const root = column[0].h / 2;
  const tailLen = Math.max(2, Math.round(cols * TAIL_LENGTH[tailKind] * (0.72 + (type.fins.tailSize || 0.34) * 0.8) * reach));
  const span = Math.max(root + 0.6, rows * (TAIL_SPAN[type.id] || 0.6) / 1.35 * (0.62 + 0.38 * reach) * (rows < 7 ? 1.25 : 1));
  for (let i = 1; i <= tailLen; i += 1) {
    const t = i / tailLen;
    const s = tailShape(tailKind, t, span, root);
    for (let y = Math.floor(column[0].centre - s.down - 1.5); y <= Math.ceil(column[0].centre + s.up + 1.5); y += 1) {
      const k = y - column[0].centre - s.bias;
      if (k > s.up || k < -s.down || (s.gap >= 0 && Math.abs(k + 0.01) < s.gap)) continue;
      if (s.round && Math.pow(Math.abs(k) / (span + 0.4), 2) * s.round + t > 1.04) continue;
      const key = `${-i},${y}`;
      if (taken.has(key)) continue;
      const rib = Math.abs(Math.round(k)) % 2 === 1;
      const color = t > 0.84 ? palette.finTip : i === 1 ? palette.finRoot : rib ? palette.finRib : palette.fin;
      taken.add(key); fins.push({ x: -i, y, color, weight: t, part: 'tail' });
    }
  }
  addFin(DORSAL[type.id], 1, 'dorsal');
  addFin(ANAL[type.id], -1, 'anal');
  addFin(PELVIC[type.id], -1, 'pelvic');

  // ---- 胸鳍（两侧各一片，独立划水）与细须
  const p = column[gill - 1];
  const size = clamp(Math.round(cols * (0.1 + (type.fins.pectoral || 0.2) * 0.32) * (0.7 + 0.3 * reach)), 2, 6);
  const pectoral = { x: gill - 1, y: p.centre - p.h * 0.14, z: 0, cells: [] };
  const pGirth = byCell.get(`${gill - 1},${Math.round(pectoral.y)}`);
  pectoral.z = (pGirth?.thick ?? 1) / 2;
  for (let i = 0; i < size; i += 1) {
    const w = i === 0 ? 1 : i === size - 1 && size > 2 ? Math.max(1, Math.ceil(size / 2) - 1) : Math.ceil(size / 2);
    for (let k = 0; k < w; k += 1) pectoral.cells.push({ x: i, y: -k + (w > 2 ? 1 : 0), color: i === size - 1 ? palette.finTip : i === 0 ? palette.finRoot : k === 1 ? palette.finRib : palette.fin });
  }
  const barbels = clamp(Math.round(type.fins.barbels || 0), 0, 4);
  return {
    type, palette, cols, rows, depth, column, body, surface, fins, pectoral, tailLen,
    eye: { cells: eyeCells, color: EYE_DARK, z: eyeZ, glints },
    barbels: barbels ? { count: barbels, x: cols - 1.5, y: nose.bot + 0.2, z: Math.max(0.5, (byCell.get(`${cols - 2},${column[cols - 2].bot}`)?.thick ?? 1) / 2), color: palette.finRib } : null
  };
}

/** 平面剪影（卡片插画与 2D 模式）：同一底稿压平，眼睛等表层颜色直接覆盖。 */
export function flattenFish(sketch) {
  const over = new Map(sketch.surface.map((c) => [`${c.x},${c.y}`, c.color]));
  for (const c of sketch.eye.cells) over.set(`${c.x},${c.y}`, sketch.eye.color);
  const body = sketch.body.map((c) => ({ x: c.x, y: c.y, color: over.get(`${c.x},${c.y}`) || c.color }));
  const tail = sketch.fins.filter((c) => c.part === 'tail').map(({ x, y, color, weight }) => ({ x, y, color, weight }));
  const fins = sketch.fins.filter((c) => c.part !== 'tail').map(({ x, y, color, weight }) => ({ x, y, color, weight }));
  const { x, y, cells } = sketch.pectoral;
  const pectoral = cells.map((c) => ({ x: x - c.x, y: Math.round(y) + c.y, color: c.color }));
  return { body, tail, fins, pectoral, glints: sketch.eye.glints, cols: sketch.cols, rows: sketch.rows, tailLen: sketch.tailLen };
}
