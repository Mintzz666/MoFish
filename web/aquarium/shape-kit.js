// 造景的造型工具：叶片、枝干、石头。只负责「怎么长」，颜色与材质由 plants / rocks / wood 决定。
//
// 约束：同一粒种子在任何设备与画质下长成同一个样子；低画质只减少面数，不改变外形尺寸。
import * as THREE from 'three';

export const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
export const TAU = Math.PI * 2;
const smooth = (t) => { const k = clamp(t, 0, 1); return k * k * (3 - 2 * k); };

/** 确定性伪随机（同一 seed 永远同一株草/同一块石头）。 */
export function mulberry32(seed) {
  let a = (seed >>> 0) || 1;
  return function random() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 平滑的三维波纹噪声，约 -1…1。没有高频跳变，高低画质采样到同一个形态。 */
export function field(x, y, z, seed = 0) {
  const a = Math.sin(x * 2.7 + seed) * Math.cos(y * 2.3 - z * 2.1 + seed * 0.7);
  const b = Math.sin((x + z) * 4.9 - y * 3.8 + seed * 1.3) * 0.5;
  const c = Math.cos((x - y) * 7.4 + z * 6.2 - seed * 0.9) * 0.25;
  return (a + b + c) / 1.75;
}

/**
 * 收集顶点与面。grain 为真时每个顶点多带一组纹理方向（沿枝干的距离、绕枝干的角度），
 * 木纹就能顺着枝条走，而不是像贴纸一样平铺。
 */
export function createBuilder({ sway = false, grain = false } = {}) {
  const positions = [], colors = [], indices = [], grains = [];
  return {
    push(x, y, z, color, along = 0, turn = 0) {
      positions.push(x, y, z);
      colors.push(color.r, color.g, color.b);
      if (grain) grains.push(along, Math.cos(turn), Math.sin(turn));
      return positions.length / 3 - 1;
    },
    tri(a, b, c) { indices.push(a, b, c); },
    quad(a, b, c, d) { indices.push(a, b, c, a, c, d); },
    finalize() {
      let low = Infinity, high = -Infinity;
      for (let i = 1; i < positions.length; i += 3) { low = Math.min(low, positions[i]); high = Math.max(high, positions[i]); }
      if (!Number.isFinite(low)) { low = 0; high = 1; }
      const span = Math.max(0.05, high - low);
      for (let i = 1; i < positions.length; i += 3) positions[i] -= low; // 底部严格落在 y = 0
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
      if (grain) geometry.setAttribute('aGrain', new THREE.Float32BufferAttribute(grains, 3));
      if (sway) geometry.setAttribute('aSway', new THREE.Float32BufferAttribute(Float32Array.from({ length: positions.length / 3 }, (_, i) => clamp(positions[i * 3 + 1] / span, 0, 1)), 1));
      geometry.setIndex(indices);
      geometry.computeVertexNormals();
      return geometry;
    }
  };
}

/** 细长的叶：从根部长出、慢慢弯下去，中脉略微下凹，光才会顺着叶面走。 */
export function addBlade(builder, { at, height, width, angle, bend, twist = 0, ruffle = 0, segments, folded, root, tip, waist = 0.5 }) {
  const dirX = Math.cos(angle), dirZ = Math.sin(angle), color = new THREE.Color();
  let previous = null;
  for (let i = 0; i <= segments; i += 1) {
    const t = i / segments;
    const arch = Math.pow(t, 1.7) * bend;
    const x = at.x + dirX * arch, z = at.z + dirZ * arch;
    const y = (at.y || 0) + height * (t - 0.16 * Math.pow(t, 2.6) * clamp(bend / Math.max(0.2, height), 0, 1.2));
    const turn = angle + twist * t, sideX = -Math.sin(turn), sideZ = Math.cos(turn);
    const half = width * 0.5 * Math.max(0.05, t < 0.22 ? waist + (1 - waist) * smooth(t / 0.22) : Math.pow(1 - (t - 0.22) / 0.78, 0.62));
    const fold = folded ? half * 0.3 : 0, wave = ruffle ? Math.sin(t * Math.PI * 5) * ruffle * half : 0;
    color.copy(root).lerp(tip, smooth(t * 1.08));
    const row = folded
      ? [builder.push(x - sideX * half, y + fold + wave, z - sideZ * half, color), builder.push(x, y - fold * 0.4, z, color.clone().multiplyScalar(0.9)), builder.push(x + sideX * half, y + fold - wave, z + sideZ * half, color)]
      : [builder.push(x - sideX * half, y + wave, z - sideZ * half, color), builder.push(x + sideX * half, y - wave, z + sideZ * half, color)];
    if (previous) for (let j = 0; j < row.length - 1; j += 1) builder.quad(previous[j], previous[j + 1], row[j + 1], row[j]);
    previous = row;
  }
}

const SIDE = new THREE.Vector3(), NORMAL = new THREE.Vector3(), FORWARD = new THREE.Vector3(), POINT = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
/** 宽叶：卵形，叶缘微微上翘，叶尖自然下垂。 */
export function addLeaf(builder, { at, dir, length, width, cup = 0.2, droop = 0.2, segments, folded, root, tip }) {
  FORWARD.copy(dir).normalize();
  SIDE.crossVectors(FORWARD, UP);
  if (SIDE.lengthSq() < 1e-6) SIDE.set(1, 0, 0);
  SIDE.normalize();
  NORMAL.crossVectors(SIDE, FORWARD).normalize();
  const color = new THREE.Color();
  let previous = null;
  for (let i = 0; i <= segments; i += 1) {
    const t = i / segments;
    const half = width * 0.5 * Math.max(0.04, Math.sin(Math.pow(t, 0.68) * Math.PI));
    const lift = Math.sin(t * Math.PI * 0.75) * length * 0.12 - t * t * length * droop;
    POINT.copy(at).addScaledVector(FORWARD, t * length).addScaledVector(NORMAL, lift);
    color.copy(root).lerp(tip, t);
    const rim = half * cup;
    const put = (s, up, c) => builder.push(POINT.x + SIDE.x * s + NORMAL.x * up, POINT.y + SIDE.y * s + NORMAL.y * up, POINT.z + SIDE.z * s + NORMAL.z * up, c);
    const row = folded ? [put(-half, rim, color), put(0, -rim * 0.4, color.clone().multiplyScalar(0.88)), put(half, rim, color)] : [put(-half, 0, color), put(half, 0, color)];
    if (previous) for (let j = 0; j < row.length - 1; j += 1) builder.quad(previous[j], previous[j + 1], row[j + 1], row[j]);
    previous = row;
  }
}

/** 一根粗细渐变的管子：草茎、树枝、根。lobes 让截面不是正圆，像真的木头那样有棱。 */
export function addTube(builder, points, radii, sides, colorAt, { lobes = 0, seed = 0 } = {}) {
  const tangent = new THREE.Vector3(), side = new THREE.Vector3(1, 0, 0), other = new THREE.Vector3();
  let previous = null, along = 0;
  points.forEach((point, i) => {
    tangent.subVectors(points[Math.min(points.length - 1, i + 1)], points[Math.max(0, i - 1)]);
    if (tangent.lengthSq() < 1e-10) tangent.set(0, 1, 0);
    tangent.normalize();
    // 沿曲线搬运同一个朝向，截面不会在弯处突然打转
    side.addScaledVector(tangent, -side.dot(tangent));
    if (side.lengthSq() < 1e-4) side.set(0, 0, 1).addScaledVector(tangent, -tangent.z);
    side.normalize();
    other.crossVectors(tangent, side);
    if (i) along += point.distanceTo(points[i - 1]);
    const t = points.length > 1 ? i / (points.length - 1) : 0, ring = [];
    for (let s = 0; s < sides; s += 1) {
      const turn = s / sides * TAU;
      const r = radii[i] * (1 + (lobes ? (Math.sin(turn * 2 + seed + along * 3) * 0.6 + Math.sin(turn * 3 - seed * 1.7 + along * 5) * 0.4) * lobes : 0));
      const c = Math.cos(turn) * r, d = Math.sin(turn) * r;
      ring.push(builder.push(point.x + side.x * c + other.x * d, point.y + side.y * c + other.y * d, point.z + side.z * c + other.z * d, colorAt(t, turn, along), along, turn));
    }
    if (previous) for (let s = 0; s < sides; s += 1) { const n = (s + 1) % sides; builder.quad(previous[s], previous[n], ring[n], ring[s]); }
    previous = ring;
  });
  const end = points[points.length - 1], cap = builder.push(end.x, end.y, end.z, colorAt(1, 0, along), along, 0);
  for (let s = 0; s < sides; s += 1) builder.tri(previous[s], previous[(s + 1) % sides], cap);
}

/**
 * 一块石头或一团苔藓：从球面出发，每个方向取最近的那道切面，棱线略微磨圆，再叠上风化的起伏。
 * 真石头是裂开的，不是捏出来的——有平面、有棱，才不像橡皮泥。
 * shapeAt(u) 返回额外的缩放；colorAt({ u, up, hollow, edge }) 决定颜色：hollow 越大越凹，edge 越接近棱线越大。
 */
export function addStone(builder, { at, radius, cuts = [], soften = 0.045, detail, wear = 0.05, seed = 0, lean = 0, sink = 0.3, shapeAt = null, colorAt }) {
  const sphere = new THREE.IcosahedronGeometry(1, detail), source = sphere.getAttribute('position');
  const seen = new Map(), remap = [], u = new THREE.Vector3();
  for (let i = 0; i < source.count; i += 1) {
    u.fromBufferAttribute(source, i).normalize();
    const key = `${Math.round(u.x * 2e4)},${Math.round(u.y * 2e4)},${Math.round(u.z * 2e4)}`;
    let index = seen.get(key);
    if (index === undefined) {
      let sum = Math.exp(-1 / soften), first = 1, second = 9;
      for (const cut of cuts) {
        const facing = u.dot(cut.normal);
        if (facing < 0.05) continue;
        const reach = cut.distance / facing;
        sum += Math.exp(-reach / soften);
        if (reach < first) { second = first; first = reach; } else if (reach < second) second = reach;
      }
      let r = -soften * Math.log(sum);
      const hollow = field(u.x * 1.9, u.y * 1.9, u.z * 1.9, seed) * 0.6 + field(u.x * 4.3, u.y * 4.3, u.z * 4.3, seed * 1.7) * 0.4;
      r *= 1 - hollow * wear;
      if (shapeAt) r *= shapeAt(u);
      let y = u.y * r * radius.y;
      const floor = -radius.y * (1 - sink);
      if (y < floor) y = floor + (y - floor) * 0.12; // 坐进沙里的那一面是平的
      const tall = (y - floor) / Math.max(0.01, radius.y - floor);
      const color = colorAt({ u, up: clamp(tall, 0, 1), hollow: clamp(hollow * 0.5 + 0.5, 0, 1), edge: cuts.length ? clamp(1 - (second - first) * 7, 0, 1) : 0 });
      index = builder.push(at.x + u.x * r * radius.x + lean * tall * radius.y, at.y + y, at.z + u.z * r * radius.z, color);
      seen.set(key, index);
    }
    remap.push(index);
  }
  for (let i = 0; i < remap.length; i += 3) builder.tri(remap[i], remap[i + 1], remap[i + 2]);
  sphere.dispose();
}

/** 随机但均匀的一圈切面。tilt 是切面朝上或朝下的倾角范围，distance 是离中心多远。 */
export function ringCuts(rnd, count, { tilt = [0, 0.5], distance = [0.65, 0.9], spin = rnd() * TAU } = {}) {
  return Array.from({ length: count }, (_, i) => {
    const turn = spin + (i + (rnd() - 0.5) * 0.75) / count * TAU, up = tilt[0] + (tilt[1] - tilt[0]) * rnd();
    return { normal: new THREE.Vector3(Math.cos(turn) * Math.cos(up), Math.sin(up), Math.sin(turn) * Math.cos(up)), distance: distance[0] + (distance[1] - distance[0]) * rnd() };
  });
}

/**
 * 让一根枝自己长：每走一小步就偏一点，越来越细，路上再分出小枝。
 * 先用固定步数长出骨架，画质只决定取几个点、几条棱，所以高低画质是同一根木头。
 */
export function growLimb(builder, rnd, { from, dir, length, radius, tip = 0.14, curl = 1, rise = 0, twigs = 0, level = 0, sides, stride = 1, colorAt, lobes = 0.14, flare = 0, spread = [0.5, 0.95], ground = 0.012 }) {
  const STEPS = 8, heading = dir.clone().normalize(), axis = new THREE.Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize();
  const points = [from.clone()], headings = [heading.clone()], radii = [radius * (1 + flare)];
  for (let i = 1; i <= STEPS; i += 1) {
    const t = i / STEPS;
    if (i === 4) axis.set(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize(); // 半路换个方向弯，才有流木的曲折
    heading.applyAxisAngle(axis, curl * (0.09 + rnd() * 0.16));
    heading.y += rise / STEPS;
    heading.normalize();
    const point = points[i - 1].clone().addScaledVector(heading, length / STEPS);
    if (point.y < ground) { point.y = ground; heading.y = Math.max(0, heading.y); heading.normalize(); }
    points.push(point); headings.push(heading.clone());
    radii.push(radius * (tip + (1 - tip) * Math.pow(1 - t, 0.85) + flare * Math.pow(1 - t, 4)));
  }
  const pick = points.map((_, i) => i).filter((i) => i % stride === 0 || i === STEPS);
  addTube(builder, pick.map((i) => points[i]), pick.map((i) => radii[i]), sides, colorAt, { lobes, seed: rnd() * TAU });
  for (let k = 0; k < twigs; k += 1) {
    const step = clamp(Math.round((0.34 + 0.56 * (k + rnd() * 0.7) / twigs) * STEPS), 2, STEPS - 1);
    const branch = headings[step].clone(), turn = new THREE.Vector3(rnd() - 0.5, rnd() * 0.5, rnd() - 0.5).normalize();
    branch.applyAxisAngle(turn, (rnd() < 0.5 ? -1 : 1) * (spread[0] + (spread[1] - spread[0]) * rnd()));
    if (branch.y < -0.1 && rise >= 0) branch.y *= -0.6;
    growLimb(builder, rnd, {
      from: points[step], dir: branch, length: length * (0.36 + rnd() * 0.26), radius: radii[step] * 0.66, tip, curl: curl * 1.15, rise: rise * 0.7,
      twigs: level > 0 ? 1 + Math.round(rnd()) : 0, level: level - 1, sides: Math.max(3, sides - 1), stride, colorAt, lobes, spread, ground
    });
  }
}
