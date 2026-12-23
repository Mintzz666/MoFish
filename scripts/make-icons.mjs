// 应用图标：一格一格画出来的小鱼缸，主角就是缸里那条「落日金」的像素底稿。
// 不依赖浏览器或图片库；改了鱼的画法后重新运行即可：node scripts/make-icons.mjs
//
// 产物写进 web/：icon.svg（标签页）、icon-192/512.png（安装图标）、
// icon-maskable-512.png（安卓会裁成圆形或圆角，四周留足安全区）、icon-180.png（iPhone/iPad 主屏幕）。
import { writeFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import { flattenFish, mixHex, sketchFish } from '../web/fish-voxels.js';
import { fishAppearance, hashSeed } from '../web/model.js';

const GRID = 48;
const grid = Array.from({ length: GRID }, () => new Array(GRID));
const put = (x, y, color) => { if (x >= 0 && y >= 0 && x < GRID && y < GRID) grid[y][x] = color; };

// ------------------------------------------------------------------ 水、光与沙
const WATER = ['#8fc3b4', '#7ab3a7', '#66a299', '#54928b', '#44817d', '#37716f', '#2c6262', '#245656'];
for (let y = 0; y < GRID; y += 1) {
  for (let x = 0; x < GRID; x += 1) {
    const depth = y / GRID * (WATER.length + 0.6), step = Math.min(WATER.length - 1, Math.floor(depth));
    const next = Math.min(WATER.length - 1, step + 1);
    const edge = depth - step > 0.66 && (x + y) % 2 === 0; // 相邻两层用棋盘格过渡，像素画的老办法
    let color = WATER[edge ? next : step];
    const beam = (x - 6 + y * 0.42) % 17; // 斜射下来的几束光，越深越淡
    if (beam >= 0 && beam < 4.2 && y < 36) color = mixHex(color, '#e9f3cf', 0.2 * (1 - y / 36));
    put(x, y, color);
  }
}
const SAND = ['#d9c594', '#cdb683', '#c2a973'];
for (let x = 0; x < GRID; x += 1) {
  const top = 41 + Math.round(Math.sin(x / 7.5 + 0.9) * 1.2);
  for (let y = top; y < GRID; y += 1) put(x, y, y === top ? '#e8d8ab' : SAND[(x * 7 + y * 11) % 5 === 0 ? 2 : y - top < 3 ? 0 : 1]);
}
const blade = (x, base, tall, lean, colors) => {
  for (let i = 0; i < tall; i += 1) put(x + Math.round(Math.sin(i / 3.2 + lean) * 1.1), base - i, colors[Math.min(colors.length - 1, Math.floor(i / tall * colors.length))]);
};
const GREEN = ['#3f6f45', '#4f8450', '#66995a', '#86b36a'];
blade(38, 42, 15, 0.4, GREEN); blade(40, 42, 20, 1.6, GREEN); blade(42, 41, 13, 2.7, GREEN); blade(44, 41, 17, 0.2, GREEN);
blade(4, 42, 11, 1.1, GREEN); blade(6, 42, 8, 2.4, GREEN);
for (const [x, y, w, h] of [[28, 39, 6, 3], [29, 38, 4, 1]]) for (let i = 0; i < w; i += 1) for (let j = 0; j < h; j += 1) put(x + i, y + j, j === 0 ? '#a7a99c' : '#7f8479');
for (const [x, y, s] of [[7, 13, 2], [10, 8, 1], [6, 6, 1]]) for (let i = 0; i < s; i += 1) for (let j = 0; j < s; j += 1) put(x + i, y + j, '#dff0e3');

// ------------------------------------------------------------------ 主角
const sketch = sketchFish(fishAppearance({ species: 'sunset', growth: 0.8, look: { seed: hashSeed('guide:sunset'), v: 1 } }));
const flat = flattenFish(sketch);
const cells = [...flat.tail, ...flat.fins, ...flat.body, ...flat.pectoral];
const xs = cells.map((c) => sketch.cols - 1 - c.x), ys = cells.map((c) => sketch.rows - 1 - c.y);
const left = Math.min(...xs), top = Math.min(...ys);
const ox = Math.round((GRID - (Math.max(...xs) - left + 1)) / 2) - left, oy = Math.round((GRID - (Math.max(...ys) - top + 1)) / 2) - 2 - top;
for (const c of cells) put(sketch.cols - 1 - c.x + ox, sketch.rows - 1 - c.y + oy, c.color);
for (const g of flat.glints) put(Math.round(sketch.cols - g.x - 1) + ox, Math.round(sketch.rows - g.y - 1) + oy, g.color);

// ------------------------------------------------------------------ 输出
function toSvg() {
  const runs = new Map();
  for (let y = 0; y < GRID; y += 1) for (let x = 0; x < GRID;) {
    const color = grid[y][x]; let end = x + 1;
    while (end < GRID && grid[y][end] === color) end += 1;
    runs.set(color, `${runs.get(color) || ''}M${x} ${y}h${end - x}v1H${x}z`); x = end;
  }
  const paths = [...runs].map(([color, d]) => `<path fill="${color}" d="${d}"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${GRID} ${GRID}" shape-rendering="crispEdges"><clipPath id="r"><rect width="${GRID}" height="${GRID}" rx="10.5"/></clipPath><g clip-path="url(#r)">${paths}</g></svg>\n`;
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]), out = Buffer.alloc(body.length + 8);
  let crc = 0xffffffff;
  for (const byte of body) crc = CRC[(crc ^ byte) & 255] ^ (crc >>> 8);
  out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 4);
  return out;
}

/** 每个像素取 5×5 个采样点求平均，非整数倍缩放时格子边缘也干净。 */
function toPng(size, { round = 0 } = {}) {
  const N = 5, rgba = Buffer.alloc((size * 4 + 1) * size);
  for (let py = 0; py < size; py += 1) for (let px = 0; px < size; px += 1) {
    let r = 0, g = 0, b = 0, hit = 0;
    for (let j = 0; j < N; j += 1) for (let i = 0; i < N; i += 1) {
      const x = (px + (i + 0.5) / N) / size, y = (py + (j + 0.5) / N) / size;
      const dx = Math.max(round - x, x - (1 - round), 0), dy = Math.max(round - y, y - (1 - round), 0);
      if (round && dx * dx + dy * dy > round * round) continue;
      const value = parseInt(grid[Math.floor(y * GRID)][Math.floor(x * GRID)].slice(1), 16);
      r += value >> 16; g += value >> 8 & 255; b += value & 255; hit += 1;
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
