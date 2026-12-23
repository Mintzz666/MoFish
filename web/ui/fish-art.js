// 像素鱼插画：与 3D、2D 视图共用 fish-voxels.js 的底稿，无额外 WebGL 或外部素材。
import { FISH_TYPES, FISH_TYPE_BY_ID } from '../catalog.js';
import { fishAppearance, fishSizeFactor, hashSeed } from '../model.js';
import { flattenFish, sketchFish } from '../fish-voxels.js';
import { GAITS } from '../aquarium/swim.js';

const tailNames = Object.freeze({ fan: '扇尾', fork: '叉尾', veil: '长裙尾', round: '圆尾', spade: '铲形尾', lance: '矛形尾' });
const n = value => Math.round(value * 100) / 100;
const PIXEL = 3.6;

function cellsPath(cells) {
  return cells.map(cell => `M${n(cell.px)} ${n(cell.py)}h${PIXEL}v${PIXEL}h-${PIXEL}Z`).join('');
}

/** 同色的格子合成一条路径；底色先整片铺一遍，相邻色块之间不会透出细缝。 */
function layers(cells, base) {
  const groups = new Map();
  for (const cell of cells) {
    if (cell.color === base) continue;
    if (!groups.has(cell.color)) groups.set(cell.color, []);
    groups.get(cell.color).push(cell);
  }
  return [...groups].map(([color, group]) => `<path d="${cellsPath(group)}" fill="${color}"/>`).join('');
}

export function describeFishType(typeId) {
  const type = FISH_TYPE_BY_ID[typeId] || FISH_TYPES[0];
  const shape = type.body.width >= 0.6 ? '圆鼓身形' : type.body.depth >= 0.68 ? '高身轮廓' : type.body.depth < 0.24 ? '细长轮廓' : type.body.depth < 0.36 ? '流线身形' : '圆润身形';
  const pace = type.motion.speed <= 0.4 ? '缓缓滑行' : type.motion.speed <= 0.65 ? '舒缓巡游' : '轻快巡游';
  const layer = type.motion.depthBias <= 0.35 ? '贴近沙面的水层' : type.motion.depthBias >= 0.62 ? '靠近水面的水层' : '中间的水层';
  return { id: type.id, name: type.name, note: type.note, shape: `${shape} · ${tailNames[type.fins.tail] || '柔软尾鳍'}`, motion: `${pace} · 喜欢${layer}${GAITS[type.id]?.nocturnal ? ' · 夜里更精神' : ''}` };
}

/**
 * 卡片与图鉴里的鱼：直接压平 3D 用的同一份像素底稿，所以卡片上看到的就是缸里那一条。
 * 画幅按鱼的外形取景，成年鱼占满画面，小鱼苗显得小一点。
 */
export function renderFishArtwork(fish) {
  const appearance = fishAppearance(fish);
  const sketch = sketchFish(appearance), flat = flattenFish(sketch);
  const place = cell => ({ ...cell, px: (sketch.cols - 1 - cell.x) * PIXEL, py: (sketch.rows - 1 - cell.y) * PIXEL });
  const [tail, fins, body, pectoral] = [flat.tail, flat.fins, flat.body, flat.pectoral].map(cells => cells.map(place));
  const all = [...tail, ...fins, ...body];
  const left = Math.min(...all.map(c => c.px)), right = Math.max(...all.map(c => c.px)) + PIXEL;
  const top = Math.min(...all.map(c => c.py)), bottom = Math.max(...all.map(c => c.py)) + PIXEL;
  const young = 1 + (1 - Math.min(1, fishSizeFactor(fish?.growth ?? 0))) * 0.85;
  const width = Math.max((right - left) * 1.1, (bottom - top) * 1.1 * 1.6) * young, height = width / 1.6;
  const view = [(left + right - width) / 2, (top + bottom - height) / 2, width, height].map(n).join(' ');
  const { fin, body: skin } = sketch.palette;
  const glints = flat.glints.map(g => {
    const size = g.size * PIXEL, x = (sketch.cols - g.x) * PIXEL - size / 2, y = (sketch.rows - g.y) * PIXEL - size / 2;
    return `<path d="M${n(x)} ${n(y)}h${n(size)}v${n(size)}h-${n(size)}Z" fill="${g.color}"/>`;
  }).join('');
  return `<svg viewBox="${view}" aria-hidden="true" focusable="false" shape-rendering="crispEdges"><path d="${cellsPath(tail)}" fill="${fin}"/><path d="${cellsPath(fins)}" fill="${fin}"/><path d="${cellsPath(body)}" fill="${skin}"/>${layers(body, skin)}${layers(tail, fin)}${layers(fins, fin)}${layers(pectoral, '')}${glints}</svg>`;
}

export function renderSpeciesPreview(typeId) {
  return renderFishArtwork({ species: typeId, growth: 1, look: { seed: hashSeed(`guide:${typeId}`), v: 1 } });
}

export function renderFieldGuide(doc) {
  const grid = doc.getElementById('guide-grid');
  if (grid.childElementCount) return;
  for (const type of FISH_TYPES) {
    const info = describeFishType(type.id);
    const card = doc.createElement('article'); card.className = 'guide-card';
    const art = doc.createElement('div'); art.className = 'guide-art';
    art.innerHTML = renderSpeciesPreview(type.id);
    const name = doc.createElement('h3'); name.textContent = info.name;
    const note = doc.createElement('p'); note.className = 'guide-note'; note.textContent = info.note;
    const shape = doc.createElement('p'); shape.className = 'guide-meta'; shape.textContent = info.shape;
    const motion = doc.createElement('p'); motion.className = 'guide-meta'; motion.textContent = info.motion;
    card.append(art, name, note, shape, motion); grid.append(card);
  }
}
