// 五类石头与两类沉木。石头是「裂」出来的，木头是「长」出来的，都不是捏出来的。
import * as THREE from 'three';
import { TAU, addStone, clamp, createBuilder, growLimb, mulberry32, ringCuts } from './shape-kit.js';
import { STONE_TONES } from './tank.js';

const between = (rnd, a, b) => a + (b - a) * rnd();

export function buildRockGeometry(appearance, quality = 'high') {
  const { shape, params } = appearance;
  const high = quality !== 'low';
  const rnd = mulberry32(appearance.seed);
  const builder = createBuilder();
  const [gray, tone] = STONE_TONES[shape] || [0.4, '#8f8f88'];
  const mineral = (hex) => new THREE.Color(hex).lerp(new THREE.Color(tone), gray);
  const base = mineral(appearance.color).multiplyScalar(1.1), dark = mineral(appearance.shade).multiplyScalar(0.62), light = mineral(appearance.highlight).multiplyScalar(1.22);
  const size = Math.max(0.2, (params.size || 0.38) * 1.02), tall = clamp(params.height || 0.9, 0.4, 1.4);
  const fine = high ? 8 : 5, small = high ? 6 : 4;
  // 石脚压暗、棱线磨亮、凹处积影：不靠贴图也能看出体积
  const paint = (lift = 0) => ({ up, hollow, edge }) => dark.clone().lerp(base, clamp(0.3 + up * 0.72 + lift, 0, 1)).lerp(light, edge * 0.2 * up + clamp(up - 0.55, 0, 1) * 0.3).multiplyScalar(1.1 - hollow * 0.24);

  if (shape === 'ridged') { // 青龙石：一座带肩的小山，竖向沟壑，棱线分明
    const ry = size * clamp(tall * 0.6, 0.46, 0.8), rx = size * 0.56, rz = size * between(rnd, 0.4, 0.52), lean = between(rnd, -0.22, 0.22), groove = rnd() * TAU;
    addStone(builder, {
      at: { x: 0, y: ry * 0.62, z: 0 }, radius: { x: rx, y: ry, z: rz }, lean, detail: fine, soften: 0.03, wear: 0.09, seed: rnd() * 30, sink: 0.36,
      cuts: [...ringCuts(rnd, 9, { tilt: [0.05, 0.5], distance: [0.56, 0.84] }), ...ringCuts(rnd, 4, { tilt: [0.7, 1.15], distance: [0.62, 0.9] })],
      shapeAt: (u) => 1 - Math.pow(1 - Math.abs(Math.sin(Math.atan2(u.z, u.x) * 3.5 + u.y * 2.2 + groove)), 5) * 0.09 * (1 - Math.abs(u.y)),
      colorAt: paint()
    });
    const side = rnd() < 0.5 ? 1 : -1;
    for (const [k, scale] of [[side, 0.58], [-side, 0.36]]) {
      const r = ry * scale * between(rnd, 0.72, 0.95);
      addStone(builder, {
        at: { x: k * rx * between(rnd, 0.68, 0.86), y: r * 0.58, z: rz * between(rnd, -0.1, 0.5) }, radius: { x: rx * scale, y: r, z: rz * scale * 1.1 }, lean: -k * 0.12, detail: small, soften: 0.035, wear: 0.09, seed: rnd() * 30, sink: 0.36,
        cuts: [...ringCuts(rnd, 7, { tilt: [0.1, 0.6], distance: [0.55, 0.85] }), ...ringCuts(rnd, 3, { tilt: [0.8, 1.2], distance: [0.6, 0.85] })], colorAt: paint(-0.08)
      });
    }
  } else if (shape === 'porous') { // 火山岩：粗砺、多孔，轮廓像凝住的泡沫
    const ry = size * clamp(tall * 0.56, 0.36, 0.64), rx = size * 0.54, rz = size * between(rnd, 0.42, 0.54), pit = rnd() * 30;
    const pits = (u) => 1 - Math.pow(Math.abs(Math.sin(u.x * 7.4 + pit) * Math.cos(u.y * 6.6 - u.z * 7.1 + pit)), 3) * 0.13;
    addStone(builder, { at: { x: 0, y: ry * 0.66, z: 0 }, radius: { x: rx, y: ry, z: rz }, lean: between(rnd, -0.14, 0.14), detail: fine, soften: 0.09, wear: 0.17, seed: rnd() * 30, sink: 0.32, cuts: ringCuts(rnd, 8, { tilt: [0, 0.8], distance: [0.72, 0.98] }), shapeAt: pits, colorAt: paint(-0.05) });
    const k = rnd() < 0.5 ? 1 : -1;
    addStone(builder, { at: { x: k * rx * 0.86, y: ry * 0.26, z: rz * 0.35 }, radius: { x: rx * 0.42, y: ry * 0.42, z: rz * 0.46 }, detail: small, soften: 0.09, wear: 0.18, seed: rnd() * 30, sink: 0.32, shapeAt: pits, colorAt: paint(-0.12) });
  } else if (shape === 'smooth') { // 溪卵石：被水磨圆的几颗，深浅各不相同
    const rx = size * 0.54, ry = size * clamp(tall * 0.46, 0.2, 0.36), rz = size * between(rnd, 0.4, 0.5);
    const stones = [[0, 0, 1, 0], [0.92, 0.62, 0.52, 0.12], [-0.86, 0.46, 0.42, -0.16], [0.36, 1.04, 0.3, 0.2]];
    for (const [i, [x, z, scale, shade]] of stones.entries()) {
      const tint = new THREE.Color(['#9a968c', '#b3a78f', '#7d7c78', '#c4bba9'][i]);
      addStone(builder, {
        at: { x: x * rx, y: ry * scale * 0.72, z: z * rz }, radius: { x: rx * scale * between(rnd, 0.92, 1.08), y: ry * scale * between(rnd, 0.92, 1.14), z: rz * scale }, detail: i ? small : fine, wear: 0.035, seed: rnd() * 30, sink: 0.26,
        colorAt: ({ up, hollow }) => dark.clone().lerp(base, 0.45 + up * 0.5).lerp(tint, 0.42).multiplyScalar(1.06 + shade - hollow * 0.12)
      });
    }
  } else if (shape === 'layered') { // 板岩：几片错开叠放的薄石板
    const layers = 6, thick = size * 0.062 * clamp(tall + 0.35, 0.85, 1.2);
    let y = 0, x = 0, z = 0;
    for (let i = 0; i < layers; i += 1) {
      const shrink = 1 - Math.pow(i / layers, 1.3) * 0.62, h = thick * between(rnd, 0.7, 1.35);
      x += between(rnd, -0.1, 0.1) * size; z += between(rnd, -0.06, 0.05) * size;
      addStone(builder, {
        at: { x, y: y + h * 0.9, z }, radius: { x: size * 0.78 * shrink * between(rnd, 0.88, 1.08), y: h * 1.7, z: size * 0.52 * shrink * between(rnd, 0.9, 1.06) },
        detail: high ? 5 : 4, soften: 0.03, wear: 0.05, seed: rnd() * 30, sink: 0.42,
        cuts: [{ normal: new THREE.Vector3(between(rnd, -0.03, 0.03), 1, between(rnd, -0.03, 0.03)).normalize(), distance: 0.58 }, { normal: new THREE.Vector3(0, -1, 0), distance: 0.58 }, ...ringCuts(rnd, 9, { tilt: [-0.4, 0.4], distance: [0.66, 0.96] })],
        colorAt: ({ up, hollow, edge }) => dark.clone().lerp(base, 0.4 + up * 0.5 + i * 0.05).lerp(light, edge * 0.24).multiplyScalar(1.08 - hollow * 0.2)
      });
      y += h * 1.72;
    }
  } else { // 砂岩：敦实的暖色块石，一层层沉积的纹路
    const ry = size * clamp(tall * 0.56, 0.36, 0.62), rx = size * 0.58, rz = size * between(rnd, 0.42, 0.54), strata = rnd() * TAU;
    const bands = ({ u, up, hollow, edge }) => paint(0.06)({ up, hollow, edge }).multiplyScalar(0.94 + 0.12 * Math.sin(u.y * 17 + Math.sin(u.x * 3 + strata) * 0.9 + strata));
    addStone(builder, {
      at: { x: 0, y: ry * 0.66, z: 0 }, radius: { x: rx, y: ry, z: rz }, lean: between(rnd, -0.12, 0.12), detail: fine, soften: 0.04, wear: 0.06, seed: rnd() * 30, sink: 0.34,
      cuts: [...ringCuts(rnd, 7, { tilt: [-0.05, 0.35], distance: [0.62, 0.86] }), ...ringCuts(rnd, 3, { tilt: [0.95, 1.4], distance: [0.62, 0.82] })],
      shapeAt: (u) => 1 + Math.sin(u.y * 13 + strata) * 0.014, colorAt: bands
    });
    const k = rnd() < 0.5 ? 1 : -1;
    addStone(builder, { at: { x: k * rx * 0.86, y: ry * 0.28, z: rz * 0.3 }, radius: { x: rx * 0.44, y: ry * 0.44, z: rz * 0.5 }, detail: small, soften: 0.045, wear: 0.06, seed: rnd() * 30, sink: 0.34, cuts: ringCuts(rnd, 7, { tilt: [0, 0.9], distance: [0.6, 0.86] }), colorAt: bands });
  }
  return builder.finalize();
}

export function buildWoodGeometry(appearance, quality = 'high') {
  const { shape, params } = appearance;
  const high = quality !== 'low';
  const rnd = mulberry32(appearance.seed);
  const builder = createBuilder({ grain: true });
  const base = new THREE.Color(appearance.color).lerp(new THREE.Color('#7b5c43'), 0.42), dark = new THREE.Color(appearance.shade).lerp(new THREE.Color('#3d2c22'), 0.45), light = new THREE.Color(appearance.highlight).lerp(new THREE.Color('#b08d6c'), 0.45);
  const colorAt = (t, turn, along) => dark.clone().lerp(base, 0.42 + 0.34 * Math.sin(turn + along * 2) + t * 0.2).lerp(light, clamp(t - 0.45, 0, 1) * 0.7);
  const sides = high ? 8 : 5, stride = high ? 1 : 2, side = rnd() < 0.5 ? 1 : -1;

  if (shape === 'stump') { // 沉木桩：一段歪着的老干，根须抓着沙地，顶上还留着几根细枝
    const H = Math.max(0.34, (params.height || 0.4) * 1.02), girth = Math.max(0.05, (params.girth || 0.1) * 0.62);
    growLimb(builder, rnd, { from: new THREE.Vector3(0, 0.01, 0), dir: new THREE.Vector3(side * 0.42, 1, between(rnd, -0.16, 0.16)), length: H * 1.06, radius: girth, tip: 0.42, curl: 0.75, rise: 0.25, twigs: 4, level: 1, sides, stride, colorAt, lobes: 0.2, flare: 0.75, spread: [0.45, 0.85] });
    const roots = 6;
    for (let i = 0; i < roots; i += 1) {
      const turn = (i + (rnd() - 0.5) * 0.5) / roots * TAU;
      growLimb(builder, rnd, { from: new THREE.Vector3(Math.cos(turn) * girth * 0.5, girth * between(rnd, 0.75, 1.3), Math.sin(turn) * girth * 0.5), dir: new THREE.Vector3(Math.cos(turn), -0.3, Math.sin(turn)), length: girth * between(rnd, 4.4, 7.4), radius: girth * between(rnd, 0.42, 0.6), tip: 0.1, curl: 1, rise: -0.14, twigs: i % 2, level: 0, sides: Math.max(4, sides - 2), stride, colorAt, lobes: 0.16, spread: [0.35, 0.7], ground: 0.004 });
    }
  } else { // 沉木枝：杜鹃根一样的枝杈，从一头扬起，越分越细
    const length = Math.max(0.6, (params.length || 0.7) * 1.18), H = Math.max(0.36, (params.height || 0.46) * 1.02), girth = Math.max(0.026, (params.girth || 0.045) * 0.72);
    const from = new THREE.Vector3(-side * length * 0.36, 0.02, between(rnd, -0.04, 0.04));
    growLimb(builder, rnd, { from, dir: new THREE.Vector3(side, clamp(H / length, 0.4, 0.95), between(rnd, -0.3, 0.3)), length: length * 1.08, radius: girth, tip: 0.16, curl: 0.9, rise: 0.1, twigs: 4, level: 1, sides, stride, colorAt, lobes: 0.16, flare: 0.5, spread: [0.4, 0.85] });
    growLimb(builder, rnd, { from: from.clone().add(new THREE.Vector3(side * 0.03, 0.02, 0)), dir: new THREE.Vector3(-side * 0.25, clamp(H / length, 0.5, 1.1), between(rnd, -0.6, 0.6)), length: length * between(rnd, 0.58, 0.76), radius: girth * 0.72, tip: 0.16, curl: 1.1, rise: 0.2, twigs: 3, level: 0, sides: Math.max(4, sides - 1), stride, colorAt, lobes: 0.16, spread: [0.4, 0.8] });
    for (const z of [-1, 1]) growLimb(builder, rnd, { from: from.clone().add(new THREE.Vector3(0, 0.03, 0)), dir: new THREE.Vector3(between(rnd, -0.9, 0.5), -0.25, z), length: length * between(rnd, 0.22, 0.34), radius: girth * 0.62, tip: 0.12, curl: 0.8, rise: -0.12, sides: Math.max(4, sides - 2), stride, colorAt, lobes: 0.12, ground: 0.004 });
  }
  return builder.finalize();
}
