// 应用图标：和窗口里同一个画面——上面一线空气，下面一方清水、一抹浅沙，中间游着那条「落日金」。
// 背景是平滑的光，主角保持像素底稿。不依赖浏览器或图片库；改了鱼的画法后重新运行即可：node scripts/make-icons.mjs
//
// 产物写进 web/：icon.svg（标签页）、icon-192/512.png（安装图标）、
// icon-maskable-512.png（系统会裁成圆形或圆角，四周留足安全区）、icon-180.png（iPhone/iPad 主屏幕）。
import { writeFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import { flattenFish, sketchFish } from '../web/fish-voxels.js';
import { fishAppearance, hashSeed } from '../web/model.js';

// ------------------------------------------------------------------ 空气、水、沙（坐标都是 0–1）
const AIR = '#eaf4f6', LINE = '#ffffff';
const WATER = [[0, '#c9e9ec'], [0.3, '#8fd0d8'], [0.72, '#4ba3b3'], [1, '#358da0']];
const SAND = [[0, '#f5ecd9'], [1, '#dfcfae']];
const SHADOW = { x: 0.5, y: 0.888, rx: 0.2, ry: 0.016, color: '#6b6a55', alpha: 0.24 };
const surface = (x) => 0.17 + Math.sin(x * 6.6 + 0.5) * 0.0105 + Math.sin(x * 13.4 + 2.1) * 0.0035;
const shore = (x) => 0.858 + Math.sin(x * 3.5 + 0.7) * 0.016;
const LINE_WIDTH = 0.013;

const rgb = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
const blend = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
function ramp(stops, at) {
  const t = Math.min(1, Math.max(0, at)), after = Math.max(1, stops.findIndex(([stop]) => stop >= t));
  const [from, a] = stops[after - 1], [to, b] = stops[after];
  return blend(rgb(a), rgb(b), (t - from) / (to - from));
}
function backdrop(x, y) {
  const top = surface(x), bed = shore(x);
  if (y < top) return rgb(AIR);
  if (y < top + LINE_WIDTH) return rgb(LINE);
  if (y < bed) return ramp(WATER, (y - 0.17) / 0.69);
  const sand = ramp(SAND, (y - bed) / (1 - bed)), d = Math.hypot((x - SHADOW.x) / SHADOW.rx, (y - SHADOW.y) / SHADOW.ry);
  return d < 1 ? blend(sand, rgb(SHADOW.color), SHADOW.alpha * (1 - d * d)) : sand;
}

// ------------------------------------------------------------------ 主角
const sketch = sketchFish(fishAppearance({ species: 'sunset', growth: 0.8, look: { seed: hashSeed('guide:sunset'), v: 1 } }));
const flat = flattenFish(sketch), cells = new Map();
const put = (c) => cells.set(`${Math.round(sketch.cols - c.x - 1)},${Math.round(sketch.rows - c.y - 1)}`, c.color); // 头朝左
for (const cell of [...flat.tail, ...flat.fins, ...flat.body, ...flat.pectoral, ...flat.glints]) put(cell);
const spots = [...cells].map(([key, color]) => [...key.split(',').map(Number), color]);
const xs = spots.map((c) => c[0]), ys = spots.map((c) => c[1]);
const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs) + 1, h: Math.max(...ys) - Math.min(...ys) + 1 };
const CELL = 0.6 / box.w, LEFT = 0.5 - (box.w * CELL) / 2, TOP = 0.515 - (box.h * CELL) / 2;
const fishAt = (x, y) => cells.get(`${Math.floor((x - LEFT) / CELL) + box.x},${Math.floor((y - TOP) / CELL) + box.y}`);

// ------------------------------------------------------------------ 输出
function toSvg() {
  const U = 100, n = (v) => +(v * U).toFixed(2);
  const edge = (f) => Array.from({ length: 21 }, (_, i) => `${n(i / 20)} ${n(f(i / 20))}`).join('L');
  const gradient = (id, stops) => `<linearGradient id="${id}" x2="0" y2="1">${stops.map(([at, color]) => `<stop offset="${at}" stop-color="${color}"/>`).join('')}</linearGradient>`;
  const runs = new Map();
  for (const [x, y, color] of spots.sort((a, b) => a[1] - b[1] || a[0] - b[0])) runs.set(color, `${runs.get(color) || ''}M${x - box.x} ${y - box.y}h1v1h-1z`);
  const fish = [...runs].map(([color, d]) => `<path fill="${color}" d="${d}"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${U} ${U}"><defs>${gradient('w', WATER)}${gradient('s', SAND)}<clipPath id="r"><rect width="${U}" height="${U}" rx="22"/></clipPath></defs><g clip-path="url(#r)"><path fill="${AIR}" d="M0 0h${U}v${U}H0z"/><path fill="${LINE}" d="M${edge(surface)}V${U}H0z"/><path fill="url(#w)" d="M${edge((x) => surface(x) + LINE_WIDTH)}V${U}H0z"/><path fill="url(#s)" d="M${edge(shore)}V${U}H0z"/><ellipse cx="${n(SHADOW.x)}" cy="${n(SHADOW.y)}" rx="${n(SHADOW.rx)}" ry="${n(SHADOW.ry)}" fill="${SHADOW.color}" opacity="${SHADOW.alpha * 0.6}"/><g shape-rendering="crispEdges" transform="translate(${n(LEFT)} ${n(TOP)}) scale(${n(CELL)})">${fish}</g></g></svg>\n`;
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]), out = Buffer.alloc(body.length + 8);
  let crc = 0xffffffff;
  for (const byte of body) crc = CRC[(crc ^ byte) & 255] ^ (crc >>> 8);
  out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 4);
  return out;
}

/** 每个像素取 5×5 个采样点求平均，水线、圆角和格子边缘都干净。 */
function toPng(size, { round = 0 } = {}) {
  const N = 5, rgba = Buffer.alloc((size * 4 + 1) * size);
  for (let py = 0; py < size; py += 1) for (let px = 0; px < size; px += 1) {
    let r = 0, g = 0, b = 0, hit = 0;
    for (let j = 0; j < N; j += 1) for (let i = 0; i < N; i += 1) {
      const x = (px + (i + 0.5) / N) / size, y = (py + (j + 0.5) / N) / size;
      const dx = Math.max(round - x, x - (1 - round), 0), dy = Math.max(round - y, y - (1 - round), 0);
      if (round && dx * dx + dy * dy > round * round) continue;
      const fish = fishAt(x, y), color = fish ? rgb(fish) : backdrop(x, y);
      r += color[0]; g += color[1]; b += color[2]; hit += 1;
    }
    const at = py * (size * 4 + 1) + 1 + px * 4;
    if (hit) { rgba[at] = Math.round(r / hit); rgba[at + 1] = Math.round(g / hit); rgba[at + 2] = Math.round(b / hit); }
    rgba[at + 3] = Math.round(hit / (N * N) * 255);
  }
  const head = Buffer.alloc(13); head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head[8] = 8; head[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(rgba, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const files = {
  'icon.svg': toSvg(),
  'icon-180.png': toPng(180), // iOS 自己加圆角，留直角、不留透明
  'icon-192.png': toPng(192, { round: 0.22 }),
  'icon-512.png': toPng(512, { round: 0.22 }),
  'icon-maskable-512.png': toPng(512)
};
for (const [name, data] of Object.entries(files)) {
  await writeFile(new URL(`../web/${name}`, import.meta.url), data);
  console.log(`${name} · ${data.length} bytes`);
}
