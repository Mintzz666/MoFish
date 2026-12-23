// 六类水草。叶片做得又细又密：小鱼从中间穿过去，整缸水才显得大。
import * as THREE from 'three';
import { TAU, addBlade, addLeaf, addStone, addTube, clamp, createBuilder, mulberry32 } from './shape-kit.js';

// 种子给出的颜色偏蓝绿；这里朝真实水草的叶色靠一靠。只影响显示，不改动存档里的外观种子。
const LEAF_TONES = {
  blade: ['#7ba262', 0.5], rosette: ['#4c8155', 0.5], stem: ['#c9785c', 0.4],
  moss: ['#7d8f56', 0.62], fern: ['#5f9160', 0.5], carpet: ['#8aa869', 0.62]
};

export function buildPlantGeometry(appearance, quality = 'high') {
  const { shape, params } = appearance;
  const high = quality !== 'low';
  const rnd = mulberry32(appearance.seed), hue = mulberry32(appearance.seed ^ 0x5bd1e995); // 深浅另用一列随机数：面数变了，株形不变
  const builder = createBuilder({ sway: true });
  const [tone, pull] = LEAF_TONES[shape] || LEAF_TONES.blade;
  const natural = (hex, light = 0) => new THREE.Color(hex).lerp(new THREE.Color(tone), pull).offsetHSL(0, 0, light);
  const base = natural(appearance.color, 0.015), dark = natural(appearance.shade, -0.05), bright = natural(appearance.highlight, 0.05);
  const H = params.height || 0.6, spread = params.spread || 0.1;
  const vary = (color, amount = 0.2) => color.clone().multiplyScalar(1 - amount / 2 + hue() * amount);

  if (shape === 'blade') { // 细叶苦草：一丛细长的带子，顶端被水流带弯
    const blades = Math.round(clamp(params.blades || 18, 12, 24) * 1.45);
    for (let i = 0; i < blades; i += 1) {
      const angle = i * 2.399963 + rnd() * 0.5, r = Math.sqrt((i + 0.3) / blades) * spread * 1.15;
      const height = i === 0 ? H : H * (0.46 + rnd() * 0.52);
      addBlade(builder, {
        at: { x: Math.cos(angle) * r, z: Math.sin(angle) * r }, height, width: (params.width || 0.05) * (0.62 + rnd() * 0.3), angle: angle + (rnd() - 0.5) * 0.9,
        bend: Math.max(0.16, (params.bend || 0.25) * 1.25) * (0.5 + rnd() * 1.05) * (height / H), twist: (rnd() - 0.5) * 1.7,
        segments: high ? 9 : 4, folded: high, root: vary(dark.clone().lerp(base, 0.4)), tip: vary(bright), waist: 0.36
      });
    }
  } else if (shape === 'rosette') { // 小榕：贴地的根茎上举着一片片厚实的深绿圆叶
    const leaves = Math.round(clamp(params.leaves || 8, 5, 10) * 1.8), stem = dark.clone().lerp(new THREE.Color('#5a6b3a'), 0.35);
    const long = spread * 1.5;
    addTube(builder, [-0.5, -0.2, 0.1, 0.5].map((t, i) => new THREE.Vector3(t * long, 0.018 + (i % 2) * 0.008, Math.sin(t * 5) * 0.02)), [0.012, 0.016, 0.015, 0.01], high ? 6 : 4, () => stem);
    for (let i = 0; i < leaves; i += 1) {
      const angle = i * 2.399963 + rnd() * 0.5, height = i === 0 ? H * 0.82 : H * (0.34 + rnd() * 0.46), reach = spread * (0.35 + rnd() * 1.05);
      const x = ((i + 0.5) / leaves - 0.5) * long * 0.9, z = (rnd() - 0.5) * 0.03, points = [];
      for (let s = 0; s <= 4; s += 1) { const t = s / 4; points.push(new THREE.Vector3(x + Math.cos(angle) * reach * t ** 1.4, 0.02 + height * Math.sin(t * Math.PI * 0.5), z + Math.sin(angle) * reach * t ** 1.4)); }
      const kept = high ? points : points.filter((_, s) => s % 2 === 0);
      addTube(builder, kept, kept.map((_, s) => 0.0062 * (1 - s / kept.length * 0.35)), high ? 5 : 3, () => stem);
      const size = (params.width || 0.12) * (0.62 + rnd() * 0.3);
      addLeaf(builder, { at: points[4], dir: new THREE.Vector3(Math.cos(angle), 0.36 - rnd() * 0.42, Math.sin(angle)), length: size * 1.6, width: size, cup: 0.3, droop: 0.24, segments: high ? 7 : 4, folded: high, root: vary(dark.clone().lerp(base, 0.6)), tip: vary(base.clone().lerp(bright, 0.35)) });
    }
  } else if (shape === 'stem') { // 红松尾：一片细茎，下半截还是绿的，越靠近光越红
    const stems = Math.round(clamp(params.stems || 6, 4, 8) * 1.9), green = new THREE.Color('#64864a'), blush = base.clone().lerp(new THREE.Color('#d9826a'), 0.35), crown = bright.clone().lerp(new THREE.Color('#eda68c'), 0.4);
    const whorls = high ? 13 : 8, leaf = Math.max(0.034, (params.width || 0.04) * 1.12);
    for (let i = 0; i < stems; i += 1) {
      const angle = i * 2.399963 + rnd() * 0.6, r = Math.sqrt((i + 0.25) / stems) * spread * 1.5, height = i === 0 ? H : H * (0.52 + rnd() * 0.44);
      const lean = (params.bend || 0.14) * (0.5 + rnd() * 0.8), to = angle + (rnd() - 0.5) * 0.9;
      const at = (t) => new THREE.Vector3(Math.cos(angle) * r + Math.cos(to) * lean * t * t, t * height, Math.sin(angle) * r + Math.sin(to) * lean * t * t);
      const joints = Array.from({ length: high ? 7 : 4 }, (_, s) => at(s / (high ? 6 : 3)));
      const tint = (t) => green.clone().lerp(blush, clamp(t * 1.5 - 0.35, 0, 1)).lerp(crown, clamp(t * 2.4 - 1.5, 0, 1) * 0.7);
      addTube(builder, joints, joints.map((_, s) => 0.0046 * (1 - s / joints.length * 0.4)), high ? 4 : 3, (t) => tint(t).multiplyScalar(0.82));
      for (let k = 1; k <= whorls; k += 1) {
        const t = 0.1 + 0.9 * k / whorls, node = at(t), turn = k * 1.31 + i, near = t > 0.9 ? 0.62 : 1; // 顶芽的叶子还没展开
        const size = leaf * (0.72 + 0.46 * Math.sin(Math.PI * clamp(t, 0.12, 0.86))) * near, color = tint(t);
        for (let s = 0; s < 3; s += 1) {
          const around = turn + s / 3 * TAU;
          addLeaf(builder, { at: node, dir: new THREE.Vector3(Math.cos(around), t > 0.9 ? 1.1 : 0.3 + t * 0.35, Math.sin(around)), length: size * 1.55, width: size * 0.52, droop: 0.22, segments: 2, folded: false, root: vary(color.clone().multiplyScalar(0.86), 0.14), tip: vary(color, 0.14) });
        }
      }
    }
  } else if (shape === 'moss') { // 苔球：几团挨在一起的绒毛
    const blobs = clamp(Math.round(params.blobs || 5), 4, 7), size = Math.max(0.085, (params.width || 0.12) * 0.86);
    for (let i = 0; i < blobs; i += 1) {
      const angle = i * 2.399963 + rnd() * 0.5, r = i === 0 ? 0 : size * (0.75 + rnd() * 0.75), scale = i === 0 ? 1 : 0.5 + rnd() * 0.38, tilt = 0.86 + rnd() * 0.24;
      const tall = Math.max(0.05, H * (i === 0 ? 0.62 : 0.3 + rnd() * 0.24)), seed = rnd() * 20;
      addStone(builder, {
        at: { x: Math.cos(angle) * r, y: tall * 0.72, z: Math.sin(angle) * r }, radius: { x: size * scale, y: tall, z: size * scale * tilt }, detail: high ? 5 : 3, wear: 0.16, seed, sink: 0.28,
        colorAt: ({ up, hollow }) => dark.clone().lerp(base, clamp(up * 1.2, 0, 1)).lerp(bright, clamp(up - 0.45, 0, 1) * 0.8).multiplyScalar(1.12 - hollow * 0.3)
      });
    }
  } else if (shape === 'fern') { // 铁皇冠：一簇略带波浪的长叶，从中心向外舒展
    const fronds = Math.round(clamp(params.fronds || 9, 6, 12) * 1.7);
    for (let i = 0; i < fronds; i += 1) {
      const angle = i * 2.399963 + rnd() * 0.4, outer = Math.sqrt((i + 0.4) / fronds), height = i === 0 ? H : H * (0.96 - outer * 0.4) * (0.72 + rnd() * 0.28);
      addBlade(builder, {
        at: { x: Math.cos(angle) * spread * outer * 0.7, z: Math.sin(angle) * spread * outer * 0.7 }, height, width: (params.width || 0.075) * (0.72 + rnd() * 0.32), angle,
        bend: Math.max(0.2, params.bend || 0.42) * (0.34 + outer * 0.92) * (0.8 + rnd() * 0.4), twist: (rnd() - 0.5) * 0.7, ruffle: 0.2,
        segments: high ? 9 : 5, folded: high, root: vary(dark), tip: vary(base.clone().lerp(bright, 0.6)), waist: 0.3
      });
    }
  } else { // 牛毛毡：贴着沙面的一片矮草坪，边缘越来越稀
    const tufts = Math.round(clamp(params.needles || 60, 40, 76) * 1.5), radius = Math.max(0.2, spread * 0.84);
    for (let i = 0; i < tufts; i += 1) {
      const angle = i * 2.399963 + rnd() * 0.5, edge = Math.sqrt((i + 0.35) / tufts), r = edge * radius * (0.9 + rnd() * 0.18);
      const x = Math.cos(angle) * r, z = Math.sin(angle) * r * 0.78;
      for (let k = 0; k < 3; k += 1) {
        const height = i === 0 && k === 0 ? H * 0.92 : H * (0.86 - edge * 0.4) * (0.6 + rnd() * 0.36);
        addBlade(builder, {
          at: { x: x + (rnd() - 0.5) * 0.02, z: z + (rnd() - 0.5) * 0.02 }, height, width: Math.max(0.0065, (params.width || 0.012) * 0.66), angle: angle + k * 2.1 + rnd() * 0.8,
          bend: (0.02 + rnd() * 0.075) * (height / H), segments: high ? 3 : 2, folded: false, root: vary(dark.clone().lerp(base, 0.35)), tip: vary(base.clone().lerp(bright, 0.55)), waist: 0.8
        });
      }
    }
  }
  return builder.finalize();
}
