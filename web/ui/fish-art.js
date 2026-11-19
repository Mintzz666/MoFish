// 轻盈柔和的矢量鱼型插画：与 3D 观赏鱼共享目录形态与持久种子，无额外 WebGL 或外部素材。
import { FISH_TYPES, FISH_TYPE_BY_ID } from '../catalog.js';
import { fishAppearance, hashSeed } from '../model.js';

const tailNames = Object.freeze({ fan: '扇尾', fork: '叉尾', veil: '长裙尾', round: '圆尾', spade: '铲形尾', lance: '矛形尾' });
const n = value => Math.round(value * 10) / 10;

export function describeFishType(typeId) {
  const type = FISH_TYPE_BY_ID[typeId] || FISH_TYPES[0];
  const shape = type.body.width >= 0.6 ? '圆鼓身形' : type.body.depth >= 0.68 ? '高身轮廓' : type.body.depth < 0.24 ? '细长轮廓' : type.body.depth < 0.36 ? '流线身形' : '圆润身形';
  const pace = type.motion.speed <= 0.4 ? '缓缓滑行' : type.motion.speed <= 0.65 ? '舒缓巡游' : '轻快巡游';
  const layer = type.motion.depthBias <= 0.35 ? '较低水层' : type.motion.depthBias >= 0.65 ? '较高水层' : '中部水层';
  return { id: type.id, name: type.name, note: type.note, shape: `${shape} · ${tailNames[type.fins.tail] || '柔软尾鳍'}`, motion: `${pace} · 3D 中偏向${layer}` };
}

export function renderFishArtwork(fish) {
  const a = fishAppearance(fish), type = FISH_TYPE_BY_ID[a.typeId] || FISH_TYPES[0];
  const len = Math.min(96, 46 + type.body.len * 44);
  const halfH = Math.max(5.5, Math.min(31, len * type.body.depth * 0.37 * a.depthScale));
  const snoutX = 72 - len * 0.48;
  const tailX = snoutX + len;
  const midY = 50;
  const arch = (type.body.arch || 0.1) * 10;
  const topPeakY = midY - halfH - arch * 0.35;
  const botPeakY = midY + halfH * 0.96 - arch * 0.1;
  const pedH = Math.max(2.6, halfH * (0.18 + (type.body.peduncle ?? 0.3) * 0.34));
  const headBulge = 0.26 + (1 - (type.body.head ?? 0.6)) * 0.12;
  const peakX = snoutX + len * 0.42;

  // Path #0: 柔美曲面尾鳍（6 种尾形各自有流畅贝塞尔轮廓）
  const tailLen = Math.min(34, 13 + (type.fins.tailSize || 0.32) * 38);
  const tailH = Math.max(8, Math.min(30, (type.fins.tailSize || 0.32) * 44 + halfH * 0.38));
  const tailPaths = {
    fork: `M${n(tailX - 2)} ${n(midY - pedH * 0.8)} C${n(tailX + tailLen * 0.42)} ${n(midY - tailH * 0.72)}, ${n(tailX + tailLen * 0.78)} ${n(midY - tailH)}, ${n(tailX + tailLen)} ${n(midY - tailH)} Q${n(tailX + tailLen * 0.56)} ${n(midY - tailH * 0.15)}, ${n(tailX + tailLen * 0.46)} ${midY} Q${n(tailX + tailLen * 0.56)} ${n(midY + tailH * 0.15)}, ${n(tailX + tailLen)} ${n(midY + tailH)} C${n(tailX + tailLen * 0.78)} ${n(midY + tailH)}, ${n(tailX + tailLen * 0.42)} ${n(midY + tailH * 0.72)}, ${n(tailX - 2)} ${n(midY + pedH * 0.8)} Z`,
    veil: `M${n(tailX - 2)} ${n(midY - pedH * 0.85)} C${n(tailX + tailLen * 0.35)} ${n(midY - tailH * 0.95)}, ${n(tailX + tailLen * 0.88)} ${n(midY - tailH * 1.12)}, ${n(tailX + tailLen * 1.08)} ${n(midY - tailH * 0.78)} Q${n(tailX + tailLen * 0.82)} ${n(midY - tailH * 0.25)}, ${n(tailX + tailLen * 0.74)} ${midY} Q${n(tailX + tailLen * 0.82)} ${n(midY + tailH * 0.25)}, ${n(tailX + tailLen * 1.08)} ${n(midY + tailH * 0.78)} C${n(tailX + tailLen * 0.88)} ${n(midY + tailH * 1.12)}, ${n(tailX + tailLen * 0.35)} ${n(midY + tailH * 0.95)}, ${n(tailX - 2)} ${n(midY + pedH * 0.85)} Z`,
    fan: `M${n(tailX - 2)} ${n(midY - pedH * 0.85)} C${n(tailX + tailLen * 0.4)} ${n(midY - tailH * 0.9)}, ${n(tailX + tailLen * 0.85)} ${n(midY - tailH * 0.95)}, ${n(tailX + tailLen)} ${n(midY - tailH * 0.65)} Q${n(tailX + tailLen * 1.12)} ${midY}, ${n(tailX + tailLen)} ${n(midY + tailH * 0.65)} C${n(tailX + tailLen * 0.85)} ${n(midY + tailH * 0.95)}, ${n(tailX + tailLen * 0.4)} ${n(midY + tailH * 0.9)}, ${n(tailX - 2)} ${n(midY + pedH * 0.85)} Z`,
    round: `M${n(tailX - 2)} ${n(midY - pedH * 0.9)} C${n(tailX + tailLen * 0.45)} ${n(midY - tailH * 0.85)}, ${n(tailX + tailLen * 1.08)} ${n(midY - tailH * 0.55)}, ${n(tailX + tailLen * 1.05)} ${midY} C${n(tailX + tailLen * 1.08)} ${n(midY + tailH * 0.55)}, ${n(tailX + tailLen * 0.45)} ${n(midY + tailH * 0.85)}, ${n(tailX - 2)} ${n(midY + pedH * 0.9)} Z`,
    spade: `M${n(tailX - 2)} ${n(midY - pedH * 0.85)} Q${n(tailX + tailLen * 0.55)} ${n(midY - tailH * 0.9)}, ${n(tailX + tailLen * 1.05)} ${midY} Q${n(tailX + tailLen * 0.55)} ${n(midY + tailH * 0.9)}, ${n(tailX - 2)} ${n(midY + pedH * 0.85)} Z`,
    lance: `M${n(tailX - 2)} ${n(midY - pedH * 0.85)} Q${n(tailX + tailLen * 0.48)} ${n(midY - tailH * 0.42)}, ${n(tailX + tailLen * 1.12)} ${midY} Q${n(tailX + tailLen * 0.48)} ${n(midY + tailH * 0.42)}, ${n(tailX - 2)} ${n(midY + pedH * 0.85)} Z`
  };
  const tailPath = tailPaths[type.fins.tail] || tailPaths.fan;

  // Path #1: 流畅背鳍与臀鳍
  const dorsalH = Math.max(4, Math.min(22, (type.fins.dorsalSize || 0.24) * 26));
  const analVal = Number(type.fins.anal) || type.fins.analSize || 0.14;
  const analH = Math.max(3, Math.min(18, analVal * 22));
  const dStartX = snoutX + len * (type.fins.dorsal === 'long' ? 0.28 : 0.34);
  const dEndX = snoutX + len * (type.fins.dorsal === 'ridge' ? 0.84 : 0.76);
  const dPeakY = Math.max(4, topPeakY - dorsalH);
  const aStartX = snoutX + len * 0.50;
  const aEndX = snoutX + len * 0.82;
  const aPeakY = Math.min(96, botPeakY + analH);
  const finsPath = `M${n(dStartX)} ${n(topPeakY + 3.5)} C${n(dStartX + (dEndX - dStartX) * 0.28)} ${n(dPeakY)}, ${n(dEndX + 4)} ${n(dPeakY + 2)}, ${n(dEndX)} ${n(topPeakY + halfH * 0.38)} Z M${n(aStartX)} ${n(botPeakY - 3)} C${n(aStartX + (aEndX - aStartX) * 0.35)} ${n(aPeakY)}, ${n(aEndX + 3)} ${n(aPeakY - 1)}, ${n(aEndX)} ${n(botPeakY - halfH * 0.32)} Z`;

  // Path #2: 柔和流线身体主轮廓（9 种鱼型唯一，保留第 3 条 path 位置以契合结构校验）
  const bodyPath = `M${n(snoutX)} ${n(midY + 0.5)} C${n(snoutX + len * headBulge * 0.45)} ${n(topPeakY + halfH * 0.18)}, ${n(peakX - len * 0.12)} ${n(topPeakY)}, ${n(peakX + len * 0.04)} ${n(topPeakY)} C${n(snoutX + len * 0.72)} ${n(topPeakY + halfH * 0.14)}, ${n(tailX - len * 0.12)} ${n(midY - pedH * 1.15)}, ${n(tailX)} ${n(midY - pedH)} L${n(tailX)} ${n(midY + pedH)} C${n(tailX - len * 0.12)} ${n(midY + pedH * 1.15)}, ${n(snoutX + len * 0.72)} ${n(botPeakY - halfH * 0.14)}, ${n(peakX + len * 0.04)} ${n(botPeakY)} C${n(peakX - len * 0.12)} ${n(botPeakY)}, ${n(snoutX + len * headBulge * 0.45)} ${n(botPeakY - halfH * 0.18)}, ${n(snoutX)} ${n(midY + 0.5)} Z`;

  // 腹部柔和浅光晕
  const bellyPath = `M${n(snoutX + len * 0.14)} ${n(midY + halfH * 0.25)} Q${n(peakX + len * 0.06)} ${n(botPeakY - 1.2)}, ${n(snoutX + len * 0.78)} ${n(midY + pedH * 0.7)} Q${n(peakX + len * 0.04)} ${n(midY + halfH * 0.52)}, ${n(snoutX + len * 0.14)} ${n(midY + halfH * 0.25)} Z`;

  // 有机花纹（严格落在鱼身内部安全区间，不添加任何 id）
  let marks = '';
  if (a.pattern === 'stripe') {
    for (let k = 0; k < 4; k += 1) {
      const mx = snoutX + len * (0.34 + k * 0.13);
      const span = halfH * (0.64 - Math.abs(k - 1.3) * 0.09);
      marks += `<path d="M${n(mx)} ${n(midY - span)} Q${n(mx + 3.2)} ${midY}, ${n(mx - 0.8)} ${n(midY + span * 0.78)}" fill="none" stroke="${a.accent}" stroke-width="2.8" stroke-linecap="round" opacity=".46"/>`;
    }
  } else if (a.pattern === 'band') {
    for (const ratio of [0.34, 0.56]) {
      const mx = snoutX + len * ratio;
      const span = halfH * 0.72;
      marks += `<path d="M${n(mx)} ${n(midY - span)} Q${n(mx + 3.5)} ${midY}, ${n(mx)} ${n(midY + span * 0.82)}" fill="none" stroke="${a.accent}" stroke-width="4.4" stroke-linecap="round" opacity=".44"/>`;
    }
  } else if (a.pattern === 'spot') {
    const dots = [[0.36, -0.22], [0.48, 0.08], [0.58, -0.26], [0.68, 0.02], [0.43, 0.26]];
    for (const [rx, ry] of dots) {
      marks += `<circle cx="${n(snoutX + len * rx)}" cy="${n(midY + halfH * ry)}" r="${n(Math.max(1.7, halfH * 0.12))}" fill="${a.accent}" opacity=".55"/>`;
    }
  } else if (a.pattern === 'saddle') {
    marks += `<path d="M${n(snoutX + len * 0.34)} ${n(topPeakY + halfH * 0.18)} Q${n(snoutX + len * 0.52)} ${n(midY - halfH * 0.1)}, ${n(snoutX + len * 0.68)} ${n(topPeakY + halfH * 0.28)} Q${n(snoutX + len * 0.52)} ${n(topPeakY + halfH * 0.04)}, ${n(snoutX + len * 0.34)} ${n(topPeakY + halfH * 0.18)} Z" fill="${a.accent}" opacity=".48"/>`;
  } else if (a.pattern === 'gradient') {
    marks += `<path d="M${n(snoutX + len * 0.54)} ${n(topPeakY + halfH * 0.22)} Q${n(snoutX + len * 0.82)} ${n(midY - pedH * 0.8)}, ${n(tailX - 1)} ${n(midY - pedH * 0.7)} L${n(tailX - 1)} ${n(midY + pedH * 0.7)} Q${n(snoutX + len * 0.82)} ${n(midY + pedH * 0.8)}, ${n(snoutX + len * 0.54)} ${n(botPeakY - halfH * 0.22)} Z" fill="${a.accent}" opacity=".34"/>`;
  }

  // 胸鳍与淡淡鳃弧
  const pecX = snoutX + len * 0.34;
  const pecY = midY + halfH * 0.2;
  const pecLen = Math.max(7, Math.min(18, len * 0.18));
  const pectoral = `<path d="M${n(pecX)} ${n(pecY)} Q${n(pecX + pecLen * 0.9)} ${n(pecY + pecLen * 0.18)}, ${n(pecX + pecLen)} ${n(pecY + pecLen * 0.62)} Q${n(pecX + pecLen * 0.3)} ${n(pecY + pecLen * 0.56)}, ${n(pecX)} ${n(pecY)} Z" fill="${a.fin}" opacity=".76"/>`;
  const gill = `<path d="M${n(snoutX + len * 0.28)} ${n(midY - halfH * 0.32)} Q${n(snoutX + len * 0.32)} ${midY}, ${n(snoutX + len * 0.28)} ${n(midY + halfH * 0.32)}" fill="none" stroke="${a.eye}" stroke-width="1.1" stroke-linecap="round" opacity=".2"/>`;

  // 灵动眼睛与细须
  const eyeX = snoutX + len * 0.18;
  const eyeY = midY - halfH * 0.14;
  const eyeR = Math.max(2.1, Math.min(4.0, halfH * 0.2));
  const barbels = type.fins.barbels
    ? `<path d="M${n(snoutX + 3)} ${n(midY + 2.5)} Q${n(snoutX - 3)} ${n(midY + 6.5)}, ${n(snoutX - 7)} ${n(midY + 9.5)} M${n(snoutX + 5)} ${n(midY + 3.5)} Q${n(snoutX + 1)} ${n(midY + 8)}, ${n(snoutX - 2.5)} ${n(midY + 11)}" fill="none" stroke="${a.fin}" stroke-width="1.35" stroke-linecap="round" opacity=".88"/>`
    : '';

  return `<svg viewBox="0 0 160 100" aria-hidden="true" focusable="false"><path d="${tailPath}" fill="${a.fin}" opacity=".84"/><path d="${finsPath}" fill="${a.fin}" opacity=".82"/><path d="${bodyPath}" fill="${a.body}"/><path d="${bellyPath}" fill="${a.belly}" opacity=".62"/>${marks}${gill}${pectoral}<circle cx="${n(eyeX)}" cy="${n(eyeY)}" r="${n(eyeR + 1)}" fill="#eff7f2" opacity=".78"/><circle cx="${n(eyeX)}" cy="${n(eyeY)}" r="${n(eyeR)}" fill="${a.eye}"/><circle cx="${n(eyeX - eyeR * 0.32)}" cy="${n(eyeY - eyeR * 0.32)}" r="${n(eyeR * 0.38)}" fill="#ffffff"/>${barbels}</svg>`;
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
