// 轻盈柔和的矢量鱼型插画：与 3D 观赏鱼共享目录形态与持久种子，无额外 WebGL 或外部素材。
import { FISH_TYPES, FISH_TYPE_BY_ID } from '../catalog.js';
import { fishAppearance, hashSeed } from '../model.js';

const tailNames = Object.freeze({ fan: '扇尾', fork: '叉尾', veil: '长裙尾', round: '圆尾', spade: '铲形尾', lance: '矛形尾' });
const n = value => Math.round(value * 10) / 10;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const PROFILE = {
  h: [0.18, 0.42, 0.72, 0.95, 1.0, 0.93, 0.72, 0.44, 0.16]
};

function sampleCurve(values, u) {
  const t = clamp(u, 0, 1) * (values.length - 1);
  const i = Math.min(values.length - 2, Math.floor(t));
  const f = t - i;
  const p0 = values[Math.max(0, i - 1)], p1 = values[i], p2 = values[i + 1], p3 = values[Math.min(values.length - 1, i + 2)];
  const m1 = (p2 - p0) / 2, m2 = (p3 - p1) / 2, f2 = f * f, f3 = f2 * f;
  return (2 * f3 - 3 * f2 + 1) * p1 + (f3 - 2 * f2 + f) * m1 + (-2 * f3 + 3 * f2) * p2 + (f3 - f2) * m2;
}

function mixHex(left, right, amount) {
  const a = left.replace('#', ''), b = right.replace('#', ''), t = clamp(amount, 0, 1);
  const channel = index => Math.round(parseInt(a.slice(index, index + 2), 16) * (1 - t) + parseInt(b.slice(index, index + 2), 16) * t).toString(16).padStart(2, '0');
  return `#${channel(0)}${channel(2)}${channel(4)}`;
}

function cellsPath(cells) {
  return cells.map(cell => `M${n(cell.x)} ${n(cell.y)}h${n(cell.size)}v${n(cell.size)}h-${n(cell.size)}Z`).join('');
}

function cellColorLayers(cells, baseColor) {
  const groups = new Map();
  for (const cell of cells) {
    if (cell.color.toLowerCase() === baseColor.toLowerCase()) continue;
    if (!groups.has(cell.color)) groups.set(cell.color, []);
    groups.get(cell.color).push(cell);
  }
  return [...groups].map(([color, group]) => `<path d="${cellsPath(group)}" fill="${color}"/>`).join('');
}

export function describeFishType(typeId) {
  const type = FISH_TYPE_BY_ID[typeId] || FISH_TYPES[0];
  const shape = type.body.width >= 0.6 ? '圆鼓身形' : type.body.depth >= 0.68 ? '高身轮廓' : type.body.depth < 0.24 ? '细长轮廓' : type.body.depth < 0.36 ? '流线身形' : '圆润身形';
  const pace = type.motion.speed <= 0.4 ? '缓缓滑行' : type.motion.speed <= 0.65 ? '舒缓巡游' : '轻快巡游';
  const layer = type.motion.depthBias <= 0.35 ? '较低水层' : type.motion.depthBias >= 0.65 ? '较高水层' : '中部水层';
  return { id: type.id, name: type.name, note: type.note, shape: `${shape} · ${tailNames[type.fins.tail] || '柔软尾鳍'}`, motion: `${pace} · 3D 中偏向${layer}` };
}

export function renderFishArtwork(fish) {
  const a = fishAppearance(fish), type = FISH_TYPE_BY_ID[a.typeId] || FISH_TYPES[0];
  const pixel = 3.6;
  const cols = clamp(Math.round(18 * (type.body.len / 0.55)), 14, 28);
  const rows = clamp(Math.round(type.body.depth * 19 * a.depthScale), 5, 19);
  const tailType = type.fins.tail || 'fork';
  const tailLen = Math.max(3, Math.round(({ veil: 7, fan: 5, round: 4, fork: 5, lance: 5, spade: 4 }[tailType] || 5) * (0.72 + (type.fins.tailSize || 0.34) * 0.48) * a.props.fin));
  const tailRows = Math.max(4, Math.round(rows * (0.58 + (type.fins.tailSize || 0.34) * 0.46) * a.props.fin));
  const tailStart = Math.max(2, Math.round(cols * 0.16));
  const totalWidth = (cols + Math.max(0, tailLen - tailStart)) * pixel;
  const snoutX = (160 - totalWidth) / 2;
  const midY = 50;
  const column = [];

  // 与 3D 鱼身共用列数、轮廓曲线、头部比例和尾柄收窄方式。
  for (let i = 0; i < cols; i += 1) {
    const u = i / (cols - 1);
    const h = Math.max(1, sampleCurve(PROFILE.h, u) * rows);
    const headTaper = u > 0.72 ? 1 - Math.pow((u - 0.72) / 0.28, 1.45) * (1 - (type.body.head ?? 0.62) * 0.82) : 1;
    const peduncle = i < tailStart ? 0.42 + (type.body.peduncle ?? 0.3) + (i / tailStart) * 0.26 : 1;
    const juvenileHead = u > 0.62 ? 1 + (a.props.head - 1) * 0.8 : 1;
    const height = Math.max(1, Math.round(h * headTaper * peduncle * juvenileHead));
    const center = (rows - 1) / 2 + Math.sin(Math.PI * u) * (type.body.arch ?? 0.1) * Math.min(2.2, rows * 0.14);
    column.push({ h: height, center, bot: Math.max(0, Math.ceil(center - height / 2)), top: Math.min(rows - 1, Math.floor(center + height / 2)) });
  }

  const bodyColor = a.body;
  const dorsalColor = mixHex(a.body, '#173238', 0.22);
  const highlightColor = mixHex(a.body, '#fff7df', 0.3);
  const finRibColor = mixHex(a.fin, a.accent, 0.42);
  const finTipColor = mixHex(a.fin, '#fff7e6', 0.34);
  const bodyCells = [];
  const cellByXY = new Map();
  const makeCell = (c, row, color, extra = {}) => ({
    c, row, x: snoutX + (cols - 1 - c) * pixel,
    y: midY - (row - rows / 2) * pixel,
    size: pixel, color, ...extra
  });

  const stride = Math.max(3, Math.round(3.2 / (a.patternScale || 1)));
  for (let c = 0; c < cols; c += 1) {
    const { top, bot } = column[c];
    const u = c / Math.max(1, cols - 1);
    for (let row = bot; row <= top; row += 1) {
      const t = clamp((row - bot) / Math.max(1, top - bot), 0, 1);
      let color;
      if (t < 0.24) color = mixHex(a.belly, a.body, (t / 0.24) * 0.82);
      else if (t > 0.78) color = mixHex(a.body, dorsalColor, (t - 0.78) / 0.22);
      else if (Math.abs(t - 0.57) < 0.12 && u > 0.16 && u < 0.78) color = highlightColor;
      else if (Math.abs(t - 0.38) < 0.06 && u > 0.2 && u < 0.72) color = mixHex(a.body, '#fff8e7', 0.1);
      else color = bodyColor;

      if (c === Math.round(cols * 0.67) && t > 0.22 && t < 0.72) color = mixHex(color, dorsalColor, 0.44);
      const pattern = a.pattern;
      if (pattern === 'stripe' && c > cols * 0.15 && c < cols * 0.78 && t > 0.24) {
        if (c % stride === 1) color = mixHex(color, a.accent, 0.7);
        else if (c % stride === 2) color = mixHex(color, highlightColor, 0.14);
      } else if (pattern === 'band' && (Math.abs(u - 0.44) < 0.085 || Math.abs(u - 0.66) < 0.065) && t > 0.18) {
        color = mixHex(color, a.accent, 0.68);
      } else if (pattern === 'spot') {
        const hash = ((c * 37 + row * 17) ^ (c * 7)) & 15;
        if (hash < 3 && u > 0.14 && u < 0.78 && t > 0.26) color = mixHex(color, a.accent, 0.72);
        else if (hash === 3 && u > 0.14 && u < 0.78 && t > 0.26) color = mixHex(color, highlightColor, 0.22);
      } else if (pattern === 'saddle' && t > 0.5 && u > 0.26 && u < 0.7) {
        color = mixHex(color, a.accent, 0.68);
      } else if (pattern === 'gradient') {
        color = mixHex(color, a.accent, Math.pow(1 - u, 1.15) * 0.56);
      }

      const cell = makeCell(c, row, color);
      bodyCells.push(cell);
      cellByXY.set(`${c},${row}`, cell);
    }
  }

  const setBodyCell = (c, row, color) => {
    const cell = cellByXY.get(`${c},${row}`);
    if (cell) cell.color = color;
  };
  const eyeCol = cols - Math.max(4, Math.round(cols * 0.21));
  const eyeRow = clamp(Math.round(column[eyeCol].center + column[eyeCol].h * 0.14), 1, rows - 2);
  const wideEye = rows >= 7 || a.props.eye > 1.1;
  setBodyCell(eyeCol, eyeRow, '#10191e');
  if (wideEye) {
    setBodyCell(eyeCol + 1, eyeRow, '#10191e');
    setBodyCell(eyeCol, eyeRow + 1, '#10191e');
    setBodyCell(eyeCol + 1, eyeRow + 1, '#fffdf3');
    setBodyCell(eyeCol - 1, eyeRow - 1, mixHex(a.accent, '#f7b9aa', 0.45));
    if (a.props.eye > 1.1) setBodyCell(eyeCol - 1, eyeRow, mixHex(bodyColor, '#f6e5b7', 0.34));
  } else {
    setBodyCell(eyeCol, eyeRow + 1, '#fffdf3');
  }
  const noseY = clamp(Math.round(column[cols - 1].center - 0.6), 0, rows - 1);
  setBodyCell(cols - 1, noseY, mixHex(a.accent, '#172428', 0.48));

  const tailCells = [];
  const midTail = Math.round(column[0].center);
  const tailRootX = snoutX + (cols - tailStart) * pixel;
  for (let i = 1; i <= tailLen; i += 1) {
    const spread = i / tailLen;
    let half = Math.max(1, Math.round((tailRows / 2) * (0.44 + spread * 0.6)));
    if (tailType === 'lance') half = Math.max(1, Math.round((tailRows / 2) * (1 - spread * 0.72)));
    else if (tailType === 'spade') half = Math.max(1, Math.round((tailRows / 2) * Math.sin(spread * Math.PI * 0.78)));
    for (let k = -half; k <= half; k += 1) {
      const row = midTail + k;
      if (row < -1 || row > rows) continue;
      if (tailType === 'fork' && i > 1 && Math.abs(k) <= Math.max(0, Math.round(half * spread * 0.85) - 1)) continue;
      if (tailType === 'veil' && i >= tailLen - 1 && Math.abs(k) < 1) continue;
      if (tailType === 'round' && i === tailLen && Math.abs(k) >= half) continue;
      const ray = Math.abs(k) > 0 && i % Math.max(2, Math.round(tailLen / 4)) === 0;
      tailCells.push({ x: tailRootX + (i - 1) * pixel, y: midY - (row - rows / 2) * pixel, size: pixel, row, i, color: ray ? finRibColor : spread > 0.72 ? finTipColor : a.fin });
    }
  }

  const finCells = [];
  if (type.fins.dorsal !== 'none') {
    const from = Math.round(cols * (type.fins.dorsal === 'long' ? 0.24 : type.fins.dorsal === 'ridge' ? 0.18 : 0.32));
    const to = Math.round(cols * (type.fins.dorsal === 'ridge' ? 0.78 : 0.72));
    const peakFactor = type.fins.dorsal === 'long' ? 0.7 : type.fins.dorsal === 'ridge' || type.fins.dorsal === 'small' ? 0.25 : 0.54;
    const finPeak = type.fins.dorsal === 'ridge' || type.fins.dorsal === 'small' ? 1 : Math.max(1, rows * (type.fins.dorsalSize || 0.28) * peakFactor * a.props.fin);
    for (let c = from; c <= to; c += 1) {
      const span = (c - from) / Math.max(1, to - from);
      const height = Math.max(1, Math.round(finPeak * Math.sin(Math.PI * Math.pow(span, 0.78))));
      for (let k = 1; k <= height; k += 1) {
        const cellC = c - Math.floor((k - 1) * 0.35);
        const ray = (c - from) % Math.max(3, Math.round((to - from) / 5)) === 0 && k === height;
        finCells.push(makeCell(cellC, column[c].top + k, ray ? finRibColor : k / height > 0.7 ? finTipColor : a.fin));
      }
    }
  }
  const analVal = type.fins.anal === 'ridge' ? (type.fins.analSize || 0.1) : Number(type.fins.anal) || 0;
  if (type.fins.anal !== 'none' && analVal > 0) {
    const from = Math.round(cols * 0.2), to = Math.round(cols * (type.fins.anal === 'ridge' ? 0.56 : 0.44));
    const maxH = Math.max(1, Math.round(rows * analVal * 0.48 * a.props.fin));
    for (let c = from; c <= to; c += 1) {
      const span = (c - from) / Math.max(1, to - from);
      const height = Math.max(1, Math.round(maxH * Math.sin(Math.PI * span)));
      for (let k = 1; k <= height; k += 1) {
        const cellC = c - Math.floor((k - 1) * 0.35);
        const ray = (c - from) % Math.max(3, Math.round((to - from) / 5)) === 0 && k === height;
        finCells.push(makeCell(cellC, column[c].bot - k, ray ? finRibColor : k / height > 0.7 ? finTipColor : a.fin));
      }
    }
  }

  const pectoralCells = [];
  const gillCol = Math.round(cols * 0.66);
  const pectoralRow = Math.round(column[gillCol].center - column[gillCol].h * 0.16);
  for (const [dc, dr, color] of [[0, 0, a.fin], [1, 0, mixHex(a.fin, finTipColor, 0.38)], [1, -1, finTipColor], [2, 0, finTipColor]]) {
    const cell = makeCell(gillCol + dc, pectoralRow + dr, color);
    pectoralCells.push(cell);
  }
  const whiskerCells = [];
  if ((Number(type.fins.barbels) || 0) >= 4) {
    const whisker = mixHex(a.fin, '#fff7df', 0.18);
    whiskerCells.push(makeCell(cols - 1, noseY - 1, whisker), makeCell(cols - 2, noseY - 2, whisker));
  }

  const bodyPath = cellsPath(bodyCells);
  const tailPath = cellsPath(tailCells);
  const finsPath = cellsPath(finCells);
  const tailRays = tailCells.filter(cell => cell.i > tailStart);
  return `<svg viewBox="0 0 160 100" aria-hidden="true" focusable="false" shape-rendering="crispEdges"><path d="${tailPath}" fill="${a.fin}"/><path d="${finsPath}" fill="${a.fin}"/><path d="${bodyPath}" fill="${a.body}"/>${cellColorLayers(bodyCells, a.body)}${cellColorLayers(tailRays, a.fin)}${cellColorLayers(finCells, a.fin)}<path d="${cellsPath(pectoralCells)}" fill="${a.fin}"/>${cellColorLayers(pectoralCells, a.fin)}<path d="${cellsPath(whiskerCells)}" fill="${a.fin}"/>${cellColorLayers(whiskerCells, a.fin)}</svg>`;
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
