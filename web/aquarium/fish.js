// 3D 程序化观赏鱼：柔和流线体态、珠光渐变体色、半透明飘逸鳍尾与灵动眼神。
//
// 保留 meshVoxels 导出以兼容测试与外部引用；createFishMesh 生成平滑有机曲面网格，
// 由 catalog.js 中的体长/体高/体厚/尾形/背鳍/胡须参数与持久 seed 共同决定外观，
// 同一条鱼在任何设备与画质下保持稳定轮廓与花纹。
import * as THREE from 'three';

const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const TAU = Math.PI * 2;

export const VOXEL = 0.045;

// 单方块六个面的法向与四角（逆时针朝外），供 meshVoxels 通用工具保留
const FACES = [
  { dir: [1, 0, 0], shade: 0.95, corners: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]] },
  { dir: [-1, 0, 0], shade: 0.9, corners: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },
  { dir: [0, 1, 0], shade: 1.0, corners: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]] },
  { dir: [0, -1, 0], shade: 0.78, corners: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
  { dir: [0, 0, 1], shade: 0.9, corners: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
  { dir: [0, 0, -1], shade: 0.86, corners: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]] }
];

/** 把一组 {x,y,z,color} 体素网格化成只含暴露面的几何（保留通用工具）。 */
export function meshVoxels(voxels, origin = { x: 0, y: 0, z: 0 }, { voxel = VOXEL, sway = null } = {}) {
  const key = (x, y, z) => `${x},${y},${z}`;
  const filled = new Map();
  for (const v of voxels) filled.set(key(v.x, v.y, v.z), v);

  const positions = [];
  const normals = [];
  const colors = [];
  const indices = [];
  const shade = new THREE.Color();

  for (const v of filled.values()) {
    for (const face of FACES) {
      const [dx, dy, dz] = face.dir;
      if (filled.has(key(v.x + dx, v.y + dy, v.z + dz))) continue;
      const base = positions.length / 3;
      for (const [cx, cy, cz] of face.corners) {
        positions.push(
          (v.x + cx - origin.x) * voxel,
          (v.y + cy - origin.y) * voxel,
          (v.z + cz - origin.z) * voxel
        );
        normals.push(dx, dy, dz);
        shade.set(v.color).multiplyScalar(face.shade);
        colors.push(shade.r, shade.g, shade.b);
      }
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  if (sway) {
    const swayAttr = [];
    for (let i = 0; i < positions.length; i += 3) {
      swayAttr.push(sway(positions[i], positions[i + 1], positions[i + 2]));
    }
    geo.setAttribute('aSway', new THREE.Float32BufferAttribute(swayAttr, 1));
  }
  geo.setIndex(indices);
  return geo;
}

// ------------------------------------------------------------------ 有机曲面构造器

function createMeshBuilder() {
  const positions = [];
  const colors = [];
  const indices = [];
  return {
    push(x, y, z, color) {
      const idx = positions.length / 3;
      positions.push(x, y, z);
      colors.push(color.r, color.g, color.b);
      return idx;
    },
    tri(a, b, c) { indices.push(a, b, c); },
    quad(a, b, c, d) { indices.push(a, b, c, a, c, d); },
    build() {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      return geo;
    }
  };
}

function addEllipsoid(builder, cx, cy, cz, rx, ry, rz, latSegs, lonSegs, colorFn) {
  const rings = [];
  for (let lat = 0; lat <= latSegs; lat += 1) {
    const phi = (lat / latSegs) * Math.PI;
    const sinP = Math.sin(phi);
    const cosP = Math.cos(phi);
    const ring = [];
    for (let lon = 0; lon <= lonSegs; lon += 1) {
      const theta = (lon / lonSegs) * TAU;
      const nx = sinP * Math.cos(theta);
      const ny = cosP;
      const nz = sinP * Math.sin(theta);
      ring.push(builder.push(cx + nx * rx, cy + ny * ry, cz + nz * rz, colorFn(nx, ny, nz)));
    }
    rings.push(ring);
  }
  for (let lat = 0; lat < latSegs; lat += 1) {
    for (let lon = 0; lon < lonSegs; lon += 1) {
      const a = rings[lat][lon];
      const b = rings[lat + 1][lon];
      const c = rings[lat + 1][lon + 1];
      const d = rings[lat][lon + 1];
      builder.quad(a, b, c, d);
    }
  }
}

function addTubeSegment(builder, points, radii, radialSegs, colorFn) {
  const rings = [];
  const up = new THREE.Vector3(0, 1, 0);
  const altUp = new THREE.Vector3(0, 0, 1);
  const tangent = new THREE.Vector3();
  const side = new THREE.Vector3();
  const binorm = new THREE.Vector3();
  for (let i = 0; i < points.length; i += 1) {
    const p = points[i];
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(points.length - 1, i + 1)];
    tangent.subVectors(next, prev).normalize();
    const ref = Math.abs(tangent.dot(up)) > 0.92 ? altUp : up;
    side.crossVectors(tangent, ref).normalize();
    binorm.crossVectors(tangent, side).normalize();
    const r = radii[i];
    const t = points.length <= 1 ? 0 : i / (points.length - 1);
    const c = colorFn(t);
    const ring = [];
    for (let s = 0; s <= radialSegs; s += 1) {
      const ang = (s / radialSegs) * TAU;
      const ca = Math.cos(ang) * r;
      const sa = Math.sin(ang) * r;
      ring.push(builder.push(
        p.x + side.x * ca + binorm.x * sa,
        p.y + side.y * ca + binorm.y * sa,
        p.z + side.z * ca + binorm.z * sa,
        c
      ));
    }
    rings.push(ring);
  }
  for (let i = 0; i < rings.length - 1; i += 1) {
    for (let s = 0; s < radialSegs; s += 1) {
      builder.quad(rings[i][s], rings[i][s + 1], rings[i + 1][s + 1], rings[i + 1][s]);
    }
  }
}

// ------------------------------------------------------------------ 轮廓与体色

function fishProfile(type, appearance) {
  const b = type.body;
  const props = appearance.props || { head: 1, fin: 1, eye: 1 };
  const tailX = -0.34;
  const snoutX = 0.50;
  const maxH = clamp(b.depth * 0.42 * (appearance.depthScale || 1), 0.085, 0.44);
  const maxW = clamp(maxH * (b.width || 0.42) * 0.92, 0.048, 0.24);
  const ped = clamp(0.16 + (b.peduncle ?? 0.3) * 0.36, 0.18, 0.42);
  const headRound = clamp(b.head ?? 0.62, 0.42, 0.92);
  const bellyFull = clamp(b.belly ?? 0.52, 0.38, 0.68);
  const arch = (b.arch ?? 0.1) * 0.14;

  function sample(u) {
    const t = clamp(u, 0, 1);
    // 流畅圆润的纺锤鱼身：尾柄纤细、中段饱满、吻部优雅收圆
    const front = Math.pow(Math.max(0, 1 - t), 0.56 + (1 - headRound) * 0.22);
    const back = Math.pow(Math.max(0.0001, t), 0.58);
    const hull = Math.pow(Math.sin(Math.PI * Math.pow(t, 0.84)), 0.86);
    const baseEnv = clamp(hull * 0.84 + front * back * 1.52, 0, 1);
    const pedBlend = Math.pow(1 - t, 3.4) * ped;
    const juvenileBoost = t > 0.55 ? 1 + (props.head - 1) * Math.sin(((t - 0.55) / 0.45) * Math.PI) * 0.55 : 1;
    const snoutRound = t > 0.84 ? Math.sqrt(Math.max(0.02, 1 - Math.pow((t - 0.84) / 0.16, 2))) : 1;
    const h = maxH * clamp((baseEnv * (1 - ped * 0.35) + pedBlend) * juvenileBoost * (0.28 + 0.72 * snoutRound), 0.035, 1.08);
    const wEnv = Math.pow(Math.sin(Math.PI * Math.pow(t, 0.74)), 0.84);
    const w = maxW * clamp((wEnv * 0.9 + Math.pow(1 - t, 3.5) * ped * 0.42) * juvenileBoost * (0.25 + 0.75 * snoutRound), 0.025, 1.06);
    const midY = Math.sin(Math.PI * t) * arch - (t > 0.74 ? (t - 0.74) * 0.035 : 0);
    const topY = midY + h * (1.05 - bellyFull * 0.15);
    const botY = midY - h * (0.95 + bellyFull * 0.15);
    const x = tailX + (snoutX - tailX) * t;
    return { x, h, w, midY, topY, botY };
  }

  return { tailX, snoutX, maxH, maxW, props, sample };
}

function makeBodyColorFn(appearance) {
  const base = new THREE.Color(appearance.body).offsetHSL(0, 0.08, 0.05);
  const dorsal = base.clone().multiplyScalar(0.86);
  const belly = new THREE.Color(appearance.belly).offsetHSL(0, 0.02, 0.04);
  const accent = new THREE.Color(appearance.accent).offsetHSL(0, 0.06, 0.04);
  const pearl = new THREE.Color('#f7fcf8');
  const gillTint = accent.clone().multiplyScalar(0.75);
  const pattern = appearance.pattern;
  const pScale = appearance.patternScale || 1;
  const out = new THREE.Color();

  return (u, theta) => {
    // theta = 0 为背脊，PI 为腹部
    const dorsalT = (Math.cos(theta) + 1) * 0.5;
    // 自然反荫蔽：腹部奶白微暖，体侧饱和通透，背部微沉
    if (dorsalT < 0.45) {
      out.copy(belly).lerp(base, Math.pow(dorsalT / 0.45, 0.85));
    } else {
      out.copy(base).lerp(dorsal, Math.pow((dorsalT - 0.45) / 0.55, 1.45) * 0.65);
    }
    // 柔润珠光侧线提亮
    const lateralSheen = Math.exp(-Math.pow((dorsalT - 0.52) * 4.2, 2)) * Math.sin(Math.PI * clamp(u, 0, 1)) * 0.16;
    out.lerp(pearl, lateralSheen);

    // 鳃盖淡淡弧线轮廓，让头身过渡更自然
    const gillDist = Math.abs(u - 0.70 + Math.cos(theta) * 0.025);
    if (gillDist < 0.028 && dorsalT > 0.22 && dorsalT < 0.78) {
      out.lerp(gillTint, (1 - gillDist / 0.028) * 0.18);
    }

    // 有机花纹
    if (pattern === 'stripe') {
      const wave = Math.sin((u * 14 * pScale + 0.4) * Math.PI);
      if (wave > 0.35 && u > 0.08 && u < 0.86) {
        out.lerp(accent, ((wave - 0.35) / 0.65) * 0.46 * (0.35 + dorsalT * 0.65));
      }
    } else if (pattern === 'band') {
      const b1 = Math.exp(-Math.pow((u - 0.46) / 0.07, 2));
      const b2 = Math.exp(-Math.pow((u - 0.72) / 0.055, 2));
      out.lerp(accent, clamp((b1 * 0.48 + b2 * 0.34) * (0.4 + dorsalT * 0.6), 0, 0.58));
    } else if (pattern === 'spot') {
      const s = Math.sin(u * 26 * pScale) * Math.sin(theta * 5 + u * 6);
      if (s > 0.42 && u > 0.08 && u < 0.84) {
        out.lerp(accent, ((s - 0.42) / 0.58) * 0.48 * (0.35 + dorsalT * 0.65));
      }
    } else if (pattern === 'saddle') {
      const archMask = Math.exp(-Math.pow((u - 0.5) / 0.24, 2));
      const topMask = clamp((dorsalT - 0.52) / 0.48, 0, 1);
      out.lerp(accent, archMask * topMask * 0.46);
    } else if (pattern === 'gradient') {
      out.lerp(accent, Math.pow(1 - clamp(u, 0, 1), 1.25) * 0.42);
    }
    return out;
  };
}

// ------------------------------------------------------------------ 身体 / 眼 / 鳍

function buildBodyGeometry(profile, appearance, quality) {
  const ringsCount = quality === 'low' ? 11 : 20;
  const segs = quality === 'low' ? 10 : 18;
  const colorAt = makeBodyColorFn(appearance);
  const builder = createMeshBuilder();
  const rings = [];

  for (let i = 0; i <= ringsCount; i += 1) {
    const u = i / ringsCount;
    const s = profile.sample(u);
    const ring = [];
    const halfH = (s.topY - s.botY) * 0.5;
    const centerY = (s.topY + s.botY) * 0.5;
    for (let j = 0; j < segs; j += 1) {
      const theta = (j / segs) * TAU;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      // 柔和的鱼身水滴截面：肩部微丰、腹脊略收
      const y = centerY + cosT * halfH;
      const z = sinT * s.w * (1 + 0.08 * cosT - 0.06 * sinT * sinT);
      ring.push(builder.push(s.x, y, z, colorAt(u, theta)));
    }
    rings.push(ring);
  }

  for (let i = 0; i < ringsCount; i += 1) {
    for (let j = 0; j < segs; j += 1) {
      const jNext = (j + 1) % segs;
      builder.quad(rings[i][j], rings[i + 1][j], rings[i + 1][jNext], rings[i][jNext]);
    }
  }

  // 吻端与尾柄平滑封口
  const snoutSample = profile.sample(1);
  const snoutTip = builder.push(
    snoutSample.x + 0.018,
    (snoutSample.topY + snoutSample.botY) * 0.5 - 0.004,
    0,
    colorAt(1, Math.PI * 0.5)
  );
  const lastRing = rings[ringsCount];
  for (let j = 0; j < segs; j += 1) {
    builder.tri(lastRing[j], snoutTip, lastRing[(j + 1) % segs]);
  }

  const tailSample = profile.sample(0);
  const tailCap = builder.push(
    tailSample.x - 0.006,
    (tailSample.topY + tailSample.botY) * 0.5,
    0,
    colorAt(0, Math.PI * 0.5)
  );
  const firstRing = rings[0];
  for (let j = 0; j < segs; j += 1) {
    builder.tri(firstRing[(j + 1) % segs], tailCap, firstRing[j]);
  }

  return builder.build();
}

function buildEyeGeometry(profile, appearance, quality) {
  const builder = createMeshBuilder();
  const s = profile.sample(0.77);
  const latSegs = quality === 'low' ? 4 : 7;
  const lonSegs = quality === 'low' ? 6 : 10;
  const halfH = (s.topY - s.botY) * 0.5;
  const eyeRadius = clamp(Math.min(halfH * 0.27, 0.042) * (0.85 + (profile.props.eye || 1) * 0.18), 0.019, 0.042);
  const eyeY = (s.topY + s.botY) * 0.5 + halfH * 0.18;
  const eyeZ = Math.max(0.018, s.w * 0.74);

  const iris = new THREE.Color('#e2f0ea');
  const pupil = new THREE.Color('#0f1a1e');
  const glint = new THREE.Color('#ffffff');
  const out = new THREE.Color();

  for (const side of [1, -1]) {
    addEllipsoid(
      builder, s.x, eyeY, side * eyeZ,
      eyeRadius, eyeRadius, eyeRadius * 0.48,
      latSegs, lonSegs,
      (nx, ny, nz) => {
        const outward = nz * side;
        if (outward > 0.74 && nx > 0.14 && ny > 0.2) return glint;
        if (outward > 0.36) return pupil;
        return out.copy(iris).lerp(pupil, clamp((outward + 0.2) * 0.55, 0, 0.3));
      }
    );
  }
  return builder.build();
}

function buildTailGeometry(type, appearance, profile, quality) {
  const builder = createMeshBuilder();
  const tailKind = type.fins.tail || 'fork';
  const tailSize = type.fins.tailSize || 0.34;
  const finScale = (appearance.finScale || 1) * (0.72 + (profile.props.fin || 1) * 0.34);
  const uSteps = quality === 'low' ? 4 : 8;
  const vSteps = quality === 'low' ? 6 : 12;

  const baseLen = ({ veil: 0.44, fork: 0.33, fan: 0.35, round: 0.27, spade: 0.31, lance: 0.33 }[tailKind] || 0.31);
  const len = clamp(baseLen * (0.72 + tailSize * 0.72) * finScale, 0.18, 0.54);
  const ped = profile.sample(0);
  const baseHalfH = Math.max(0.028, (ped.topY - ped.botY) * 0.44);
  const maxSpread = clamp(profile.maxH * (0.62 + tailSize * 0.95) * finScale, 0.09, 0.46);
  const baseY = (ped.topY + ped.botY) * 0.5;

  const finBase = new THREE.Color(appearance.fin);
  const finEdge = finBase.clone().lerp(new THREE.Color('#f7fbf8'), 0.38);
  const c = new THREE.Color();

  const grid = [];
  for (let iu = 0; iu <= uSteps; iu += 1) {
    const u = iu / uSteps;
    const row = [];
    for (let iv = 0; iv <= vSteps; iv += 1) {
      const v = (iv / vSteps) * 2 - 1; // -1 (下叶) .. +1 (上叶)
      const av = Math.abs(v);
      let reach = 1;
      let spread = baseHalfH + (maxSpread - baseHalfH) * Math.pow(u, 0.78);

      if (tailKind === 'fork') {
        reach = 0.58 + 0.46 * Math.pow(av, 1.35);
        spread = baseHalfH + (maxSpread * 1.12 - baseHalfH) * Math.pow(u, 0.85);
      } else if (tailKind === 'veil') {
        reach = 0.84 + 0.22 * Math.sin(av * Math.PI * 0.85) - 0.14 * Math.exp(-av * av * 10);
        spread = baseHalfH + (maxSpread * 1.18 - baseHalfH) * Math.pow(u, 0.72);
      } else if (tailKind === 'fan') {
        reach = 0.88 + 0.14 * Math.cos(v * Math.PI * 0.5);
        spread = baseHalfH + (maxSpread * 1.06 - baseHalfH) * Math.sin(u * Math.PI * 0.5);
      } else if (tailKind === 'round') {
        reach = 0.72 + 0.3 * Math.sqrt(Math.max(0, 1 - v * v * 0.85));
        spread = baseHalfH + (maxSpread * 0.86 - baseHalfH) * Math.sin(u * Math.PI * 0.55);
      } else if (tailKind === 'spade') {
        reach = 0.55 + 0.48 * Math.pow(1 - av, 0.85);
        spread = baseHalfH + (maxSpread * 0.92 - baseHalfH) * Math.sin(u * Math.PI * 0.62);
      } else if (tailKind === 'lance') {
        reach = 0.45 + 0.62 * Math.pow(1 - av, 1.25);
        spread = baseHalfH + (maxSpread * 0.52 - baseHalfH) * Math.sin(u * Math.PI * 0.65);
      }

      // 稍微嵌入尾柄 +0.025，摆尾时不出现接缝
      const x = 0.025 - u * len * reach;
      const y = baseY + v * spread;
      // 柔和的薄膜波浪起伏，让尾鳍在光下更有灵动体积感
      const flutter = tailKind === 'veil' ? 0.022 : 0.011;
      const z = Math.sin(v * Math.PI * 1.5) * u * u * flutter;
      const ray = 0.92 + 0.08 * Math.cos(iv * Math.PI * 1.6);
      c.copy(finBase).lerp(finEdge, Math.pow(u, 0.9) * 0.72).multiplyScalar(ray);
      row.push(builder.push(x, y, z, c));
    }
    grid.push(row);
  }

  for (let iu = 0; iu < uSteps; iu += 1) {
    for (let iv = 0; iv < vSteps; iv += 1) {
      builder.quad(grid[iu][iv], grid[iu][iv + 1], grid[iu + 1][iv + 1], grid[iu + 1][iv]);
    }
  }
  return builder.build();
}

function buildBodyFinsGeometry(type, appearance, profile, quality) {
  const builder = createMeshBuilder();
  const finScale = (appearance.finScale || 1) * (0.72 + (profile.props.fin || 1) * 0.34);
  const finBase = new THREE.Color(appearance.fin);
  const finEdge = finBase.clone().lerp(new THREE.Color('#f7fbf8'), 0.34);
  const c = new THREE.Color();

  // 背鳍：紧贴背脊曲面并向后柔和扬起
  const dorsalKind = type.fins.dorsal || 'tri';
  if (dorsalKind !== 'none') {
    const segs = quality === 'low' ? 6 : 12;
    const rows = quality === 'low' ? 2 : 3;
    const uFrom = dorsalKind === 'ridge' ? 0.14 : dorsalKind === 'long' ? 0.22 : 0.34;
    const uTo = dorsalKind === 'ridge' ? 0.78 : dorsalKind === 'long' ? 0.72 : 0.68;
    const baseHeight = clamp((type.fins.dorsalSize || 0.28) * profile.maxH * 0.92 * finScale, 0.035, 0.26);

    const grid = [];
    for (let ir = 0; ir <= rows; ir += 1) {
      const r = ir / rows;
      const line = [];
      for (let is = 0; is <= segs; is += 1) {
        const s = is / segs;
        const u = uFrom + (uTo - uFrom) * s;
        const sample = profile.sample(u);
        let shape;
        if (dorsalKind === 'long') shape = Math.sin(Math.PI * Math.pow(s, 0.72)) * (0.75 + 0.35 * (1 - s));
        else if (dorsalKind === 'ridge') shape = Math.sin(Math.PI * s) * 0.45;
        else if (dorsalKind === 'small') shape = Math.sin(Math.PI * s) * 0.55;
        else shape = Math.pow(Math.sin(Math.PI * Math.pow(s, 0.65)), 1.1);

        const h = baseHeight * shape;
        const sweepBack = r * h * (dorsalKind === 'long' ? 0.65 : 0.42);
        const x = sample.x - sweepBack;
        const y = sample.topY - 0.012 + r * h;
        const z = Math.sin(s * Math.PI * 1.4) * r * r * 0.01;
        c.copy(finBase).lerp(finEdge, r * 0.68).multiplyScalar(0.94 + 0.06 * Math.cos(is * 2.1));
        line.push(builder.push(x, y, z, c));
      }
      grid.push(line);
    }
    for (let ir = 0; ir < rows; ir += 1) {
      for (let is = 0; is < segs; is += 1) {
        builder.quad(grid[ir][is], grid[ir + 1][is], grid[ir + 1][is + 1], grid[ir][is + 1]);
      }
    }
  }

  // 臀鳍：腹后柔和弧片
  const analVal = type.fins.anal === 'ridge' ? (type.fins.analSize || 0.1) : Number(type.fins.anal) || 0;
  if (type.fins.anal !== 'none' && analVal > 0) {
    const segs = quality === 'low' ? 4 : 8;
    const uFrom = type.fins.anal === 'ridge' ? 0.14 : 0.18;
    const uTo = type.fins.anal === 'ridge' ? 0.56 : 0.44;
    const hMax = clamp(analVal * profile.maxH * 0.85 * finScale, 0.028, 0.2);
    const rootLine = [];
    const tipLine = [];
    for (let is = 0; is <= segs; is += 1) {
      const s = is / segs;
      const u = uFrom + (uTo - uFrom) * s;
      const sample = profile.sample(u);
      const h = hMax * Math.sin(Math.PI * Math.pow(s, 0.75));
      rootLine.push(builder.push(sample.x, sample.botY + 0.01, 0, finBase));
      tipLine.push(builder.push(sample.x - h * 0.48, sample.botY - h, 0, finEdge));
    }
    for (let is = 0; is < segs; is += 1) {
      builder.quad(rootLine[is], rootLine[is + 1], tipLine[is + 1], tipLine[is]);
    }
  }

  // 腹鳍：一对精致小翅
  const pelvicSize = Number(type.fins.pelvic) || 0;
  if (pelvicSize > 0.02) {
    const pLen = clamp(pelvicSize * 0.45 * finScale, 0.04, 0.14);
    const anchor = profile.sample(0.54);
    for (const side of [1, -1]) {
      const a = builder.push(anchor.x + 0.02, anchor.botY + 0.012, side * 0.014, finBase);
      const b = builder.push(anchor.x - 0.03, anchor.botY + 0.012, side * 0.014, finBase);
      const tip1 = builder.push(anchor.x - pLen * 0.85, anchor.botY - pLen * 0.62, side * (0.025 + pLen * 0.42), finEdge);
      const tip2 = builder.push(anchor.x - pLen * 1.15, anchor.botY - pLen * 0.45, side * (0.018 + pLen * 0.25), finEdge);
      builder.quad(a, b, tip2, tip1);
    }
  }

  // 细须（须影、缎带青、薄荷青、月光银等）
  const barbels = Number(type.fins.barbels) || 0;
  if (barbels > 0) {
    const nose = profile.sample(0.92);
    const whiskerColor = finBase.clone().multiplyScalar(0.82);
    const pairs = barbels >= 4 ? [1, 0.65] : [0.8];
    const radial = quality === 'low' ? 3 : 5;
    for (const scale of pairs) {
      for (const side of [1, -1]) {
        const start = new THREE.Vector3(nose.x + 0.01, nose.botY + 0.014, side * nose.w * 0.42);
        const mid = new THREE.Vector3(nose.x + 0.03 * scale, nose.botY - 0.025 * scale, side * (nose.w * 0.68 + 0.025 * scale));
        const end = new THREE.Vector3(nose.x - 0.01 * scale, nose.botY - 0.055 * scale, side * (nose.w * 0.72 + 0.055 * scale));
        addTubeSegment(builder, [start, mid, end], [0.006, 0.004, 0.0018], radial, () => whiskerColor);
      }
    }
  }

  return builder.build();
}

function buildPectoralGeometry(type, appearance, profile, quality) {
  const builder = createMeshBuilder();
  const finScale = (appearance.finScale || 1) * (0.72 + (profile.props.fin || 1) * 0.34);
  const pecSize = Number(type.fins.pectoral) || 0.22;
  const len = clamp(pecSize * 0.56 * finScale, 0.075, 0.22);
  const wide = len * 0.56;
  const segs = quality === 'low' ? 4 : 7;

  const finBase = new THREE.Color(appearance.fin);
  const finEdge = finBase.clone().lerp(new THREE.Color('#f7fbf8'), 0.45);
  const root = builder.push(0, 0, 0, finBase);
  const rim = [];
  for (let i = 0; i <= segs; i += 1) {
    const t = i / segs;
    const ang = -0.35 + t * 1.45;
    const r = len * (0.68 + 0.36 * Math.sin(t * Math.PI));
    const x = -Math.cos(ang) * r;
    const y = -Math.sin(ang) * wide * 0.85 + 0.015;
    const z = Math.sin(t * Math.PI) * 0.012;
    rim.push(builder.push(x, y, z, finEdge));
  }
  for (let i = 0; i < segs; i += 1) {
    builder.tri(root, rim[i], rim[i + 1]);
  }
  return builder.build();
}

/**
 * 生成一条平滑雕塑感 3D 观赏鱼。
 * 返回 group，userData 含 tailPivot / pectoralL / pectoralR 供视图层做自然摆动。
 */
export function createFishMesh(type, appearance, growth, quality = 'high') {
  const profile = fishProfile(type, appearance);
  const group = new THREE.Group();

  const bodyGeo = buildBodyGeometry(profile, appearance, quality);
  const eyeGeo = buildEyeGeometry(profile, appearance, quality);
  const bodyFinGeo = buildBodyFinsGeometry(type, appearance, profile, quality);
  const tailGeo = buildTailGeometry(type, appearance, profile, quality);
  const pectoralGeo = buildPectoralGeometry(type, appearance, profile, quality);

  const bodyMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.34,
    metalness: 0.06
  });
  const eyeMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.12,
    metalness: 0.16
  });
  const finMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.28,
    metalness: 0.04,
    transparent: true,
    opacity: 0.86,
    side: THREE.DoubleSide
  });

  // children[0] 保持为鱼身主网格（与几何测试与阴影设置一致）
  const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
  bodyMesh.castShadow = quality === 'high';
  group.add(bodyMesh);

  const eyeMesh = new THREE.Mesh(eyeGeo, eyeMat);
  group.add(eyeMesh);

  const bodyFinMesh = new THREE.Mesh(bodyFinGeo, finMat);
  group.add(bodyFinMesh);

  const tailPivot = new THREE.Group();
  tailPivot.position.set(profile.tailX, 0, 0);
  const tailMesh = new THREE.Mesh(tailGeo, finMat);
  tailPivot.add(tailMesh);
  group.add(tailPivot);

  const pectoralL = new THREE.Mesh(pectoralGeo, finMat);
  const pectoralR = new THREE.Mesh(pectoralGeo, finMat);
  bodyGeo.computeBoundingBox();
  const gill = profile.sample(0.67);
  const gillY = clamp(
    (gill.topY + gill.botY) * 0.5 - (gill.topY - gill.botY) * 0.18,
    bodyGeo.boundingBox.min.y * 0.72,
    bodyGeo.boundingBox.max.y * 0.4
  );
  const gillZ = Math.max(0.025, gill.w * 0.86);
  pectoralL.position.set(gill.x, gillY, gillZ);
  pectoralL.rotation.set(0.18, -0.42, -0.14);
  pectoralR.position.set(gill.x, gillY, -gillZ);
  pectoralR.rotation.set(-0.18, Math.PI + 0.42, 0.14);
  group.add(pectoralL, pectoralR);

  group.userData = {
    type,
    appearance,
    growth,
    tailPivot,
    pectoralL,
    pectoralR,
    wagAmp: 0.36 + (type.fins.tail === 'veil' ? 0.1 : 0),
    wagFreq: type.id === 'dart' ? 6.8 : type.id === 'puff' ? 2.6 : 4.2,
    wagPhase: appearance.phase ?? Math.random() * TAU,
    materials: [bodyMat, eyeMat, finMat],
    geometries: [bodyGeo, eyeGeo, bodyFinGeo, tailGeo, pectoralGeo]
  };
  return group;
}

/** 释放一条鱼占用的 GPU 资源。 */
export function disposeFish(group) {
  if (!group) return;
  const data = group.userData || {};
  (data.geometries || []).forEach((g) => g.dispose?.());
  (data.materials || []).forEach((m) => m.dispose?.());
  group.clear();
}
