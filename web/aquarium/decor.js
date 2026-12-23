// 3D 程序化水景造景：自然植物叶片、雕塑感原生石材与流线沉木。
//
// 约束：
//   * 同一 (kind, type, seed) 在任何设备与画质下完全确定性复现；
//   * 几何底部严格落在 y = 0，由视图层按沙面高度贴合放置；
//   * 低画质保持相同轮廓与尺寸边界，仅降低细分面数以减轻渲染负担；
//   * 水草与沉木携带 aSway 顶点属性，随水流柔和摆动（根部始终固定在沙中）。
import * as THREE from 'three';
import { submerge } from './underwater.js';
import { SAND_HEIGHT_GLSL, STONE_TONES } from './tank.js';

export const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const TAU = Math.PI * 2;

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

export function noise3(x, y, z) {
  const s = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453;
  return s - Math.floor(s);
}

/** 平滑确定性三轴波纹噪声（无高频跳变，高/低画质采样同一形态）。 */
function smoothField(x, y, z, seedOffset = 0) {
  const a = Math.sin(x * 2.7 + seedOffset) * Math.cos(y * 2.3 - z * 2.1 + seedOffset * 0.7);
  const b = Math.sin((x + z) * 4.9 - y * 3.8 + seedOffset * 1.3) * 0.5;
  const c = Math.cos((x - y) * 7.4 + z * 6.2 - seedOffset * 0.9) * 0.25;
  return (a + b + c) / 1.75;
}

function createDecorBuilder({ withSway = false } = {}) {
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
    finalize({ swayMax = 1 } = {}) {
      let minY = Infinity;
      let maxY = -Infinity;
      for (let i = 1; i < positions.length; i += 3) {
        if (positions[i] < minY) minY = positions[i];
        if (positions[i] > maxY) maxY = positions[i];
      }
      if (!Number.isFinite(minY)) minY = 0;
      if (!Number.isFinite(maxY)) maxY = 1;
      const spanY = Math.max(0.05, maxY - minY);
      for (let i = 1; i < positions.length; i += 3) {
        positions[i] -= minY;
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
      if (withSway) {
        const swayAttr = new Float32Array(positions.length / 3);
        for (let i = 0; i < swayAttr.length; i += 1) {
          const yNorm = clamp(positions[i * 3 + 1] / spanY, 0, 1);
          swayAttr[i] = yNorm * swayMax;
        }
        geo.setAttribute('aSway', new THREE.BufferAttribute(swayAttr, 1));
      }
      geo.setIndex(indices);
      geo.computeVertexNormals();
      return geo;
    }
  };
}

/** 构造细长自然叶片（带叶脉折痕与弧度，高画质3列宽、低画质2列宽，边界一致）。 */
function addBlade(builder, {
  baseX, baseY = 0, baseZ, height, width, angle, bend, twist = 0, ruffle = 0,
  segs, hasMidrib, rootColor, tipColor, highlightColor
}) {
  const dirX = Math.cos(angle);
  const dirZ = Math.sin(angle);
  const cols = hasMidrib ? 3 : 2;
  const rows = [];
  const c = new THREE.Color();

  for (let i = 0; i <= segs; i += 1) {
    const t = i / segs;
    const arch = Math.pow(t, 1.55) * bend;
    const cx = baseX + dirX * arch;
    const cy = baseY + height * (t - 0.14 * Math.pow(t, 2.6) * clamp(bend / Math.max(0.2, height), 0, 1.2));
    const cz = baseZ + dirZ * arch;

    const curAngle = angle + twist * t;
    const sideX = -Math.sin(curAngle);
    const sideZ = Math.cos(curAngle);
    // 叶宽：叶基略收、中段舒展、叶尖渐收
    const profile = t < 0.15 ? 0.55 + (t / 0.15) * 0.45 : Math.pow(Math.max(0, 1 - (t - 0.15) / 0.85), 0.72);
    const halfW = width * 0.5 * Math.max(0.06, profile);
    const fold = hasMidrib ? halfW * 0.24 : 0;
    const wave = ruffle ? Math.sin(t * Math.PI * 5) * ruffle * halfW : 0;

    c.copy(rootColor).lerp(tipColor, Math.pow(t, 0.85));
    const row = [];
    if (cols === 3) {
      const leftC = c.clone().multiplyScalar(0.95);
      const midC = c.clone().lerp(highlightColor, 0.14);
      const rightC = c.clone().multiplyScalar(1.04);
      row.push(builder.push(cx - sideX * halfW, cy + fold + wave, cz - sideZ * halfW, leftC));
      row.push(builder.push(cx, cy - fold * 0.4, cz, midC));
      row.push(builder.push(cx + sideX * halfW, cy + fold - wave, cz + sideZ * halfW, rightC));
    } else {
      row.push(builder.push(cx - sideX * halfW, cy + wave, cz - sideZ * halfW, c));
      row.push(builder.push(cx + sideX * halfW, cy - wave, cz + sideZ * halfW, c));
    }
    rows.push(row);
  }

  for (let i = 0; i < segs; i += 1) {
    for (let j = 0; j < cols - 1; j += 1) {
      builder.quad(rows[i][j], rows[i][j + 1], rows[i + 1][j + 1], rows[i + 1][j]);
    }
  }
}

/** 构造宽叶/心形叶（用于小榕、红松尾小叶）。 */
function addBroadLeaf(builder, {
  origin, dir, up, length, width, cup = 0.18, droop = 0.2,
  lenSegs, hasMidrib, baseColor, tipColor, veinColor
}) {
  const fwd = dir.clone().normalize();
  const side = new THREE.Vector3().crossVectors(fwd, up);
  if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
  side.normalize();
  const normal = new THREE.Vector3().crossVectors(side, fwd).normalize();

  const cols = hasMidrib ? 3 : 2;
  const rows = [];
  const c = new THREE.Color();
  const p = new THREE.Vector3();

  for (let i = 0; i <= lenSegs; i += 1) {
    const t = i / lenSegs;
    // 卵形/心形宽叶包络
    const widthProfile = Math.sin(Math.pow(t, 0.72) * Math.PI);
    const halfW = width * 0.5 * Math.max(0.05, widthProfile);
    const archY = Math.sin(t * Math.PI * 0.75) * length * 0.12 - t * t * length * droop;
    const dist = t * length;
    p.copy(origin).addScaledVector(fwd, dist).addScaledVector(normal, archY);

    c.copy(baseColor).lerp(tipColor, Math.pow(t, 0.9));
    const lift = halfW * cup;
    const row = [];
    if (cols === 3) {
      row.push(builder.push(
        p.x - side.x * halfW + normal.x * lift,
        p.y - side.y * halfW + normal.y * lift,
        p.z - side.z * halfW + normal.z * lift,
        c.clone().multiplyScalar(0.95)
      ));
      row.push(builder.push(
        p.x - normal.x * lift * 0.3,
        p.y - normal.y * lift * 0.3,
        p.z - normal.z * lift * 0.3,
        c.clone().lerp(veinColor, 0.26)
      ));
      row.push(builder.push(
        p.x + side.x * halfW + normal.x * lift,
        p.y + side.y * halfW + normal.y * lift,
        p.z + side.z * halfW + normal.z * lift,
        c.clone().multiplyScalar(1.04)
      ));
    } else {
      row.push(builder.push(p.x - side.x * halfW, p.y - side.y * halfW, p.z - side.z * halfW, c));
      row.push(builder.push(p.x + side.x * halfW, p.y + side.y * halfW, p.z + side.z * halfW, c));
    }
    rows.push(row);
  }

  for (let i = 0; i < lenSegs; i += 1) {
    for (let j = 0; j < cols - 1; j += 1) {
      builder.quad(rows[i][j], rows[i][j + 1], rows[i + 1][j + 1], rows[i + 1][j]);
    }
  }
}

/** 构造平滑渐变圆管（用于水草茎干、沉木枝干与根系）。 */
function addTaperedTube(builder, points, radii, radialSegs, colorFn, barkAmp = 0, seedOffset = 0) {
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
    tangent.subVectors(next, prev);
    if (tangent.lengthSq() < 1e-8) tangent.set(0, 1, 0);
    else tangent.normalize();
    const ref = Math.abs(tangent.dot(up)) > 0.92 ? altUp : up;
    side.crossVectors(tangent, ref).normalize();
    binorm.crossVectors(tangent, side).normalize();

    const t = points.length <= 1 ? 0 : i / (points.length - 1);
    const rBase = radii[i];
    const ring = [];
    for (let s = 0; s < radialSegs; s += 1) {
      const ang = (s / radialSegs) * TAU;
      const ridge = barkAmp ? 1 + Math.sin(ang * 3 + t * 5 + seedOffset) * barkAmp : 1;
      const r = rBase * ridge;
      const ca = Math.cos(ang) * r;
      const sa = Math.sin(ang) * r;
      const vx = p.x + side.x * ca + binorm.x * sa;
      const vy = p.y + side.y * ca + binorm.y * sa;
      const vz = p.z + side.z * ca + binorm.z * sa;
      ring.push(builder.push(vx, vy, vz, colorFn(t, ang)));
    }
    rings.push(ring);
  }

  for (let i = 0; i < rings.length - 1; i += 1) {
    for (let s = 0; s < radialSegs; s += 1) {
      const sNext = (s + 1) % radialSegs;
      builder.quad(rings[i][s], rings[i][sNext], rings[i + 1][sNext], rings[i + 1][s]);
    }
  }

  // 末端柔和封顶
  const tip = points[points.length - 1];
  const tipIdx = builder.push(tip.x, tip.y, tip.z, colorFn(1, 0));
  const last = rings[rings.length - 1];
  for (let s = 0; s < radialSegs; s += 1) {
    builder.tri(last[s], last[(s + 1) % radialSegs], tipIdx);
  }
}

/** 从细分二十面体生成有机雕塑块（用于苔球与五类自然石材）。 */
function addDisplacedRockBlob(builder, {
  center, rx, ry, rz, detail, deformFn, colorFn, flattenBottom = 0.25
}) {
  const baseGeo = new THREE.IcosahedronGeometry(1, detail);
  const pos = baseGeo.getAttribute('position');
  // 去重共享顶点以保持索引紧凑与法线平滑
  const map = new Map();
  const remap = [];
  const tmpColor = new THREE.Color();

  for (let i = 0; i < pos.count; i += 1) {
    const ux = pos.getX(i);
    const uy = pos.getY(i);
    const uz = pos.getZ(i);
    const key = `${Math.round(ux * 1e4)},${Math.round(uy * 1e4)},${Math.round(uz * 1e4)}`;
    let idx = map.get(key);
    if (idx === undefined) {
      const disp = deformFn(ux, uy, uz);
      let px = ux * rx * disp;
      let py = uy * ry * disp;
      let pz = uz * rz * disp;
      // 底部微微压平，自然坐落于沙面
      if (py < -ry * (1 - flattenBottom)) {
        py = -ry * (1 - flattenBottom) + (py + ry * (1 - flattenBottom)) * 0.22;
      }
      const mineralGrain = smoothField(ux * 3.6 + disp, uy * 3.6 - disp, uz * 3.6, disp * 9.1);
      tmpColor.copy(colorFn(ux, uy, uz, disp)).multiplyScalar(0.985 + mineralGrain * 0.03);
      idx = builder.push(center.x + px, center.y + py, center.z + pz, tmpColor);
      map.set(key, idx);
    }
    remap.push(idx);
  }
  for (let i = 0; i < remap.length; i += 3) {
    builder.tri(remap[i], remap[i + 1], remap[i + 2]);
  }
  baseGeo.dispose();
}

// ------------------------------------------------------------------ 水草（6 类）

export function buildPlantGeometry(appearance, quality = 'high') {
  const { typeId, params, color, highlight, shade: dark } = appearance;
  const high = quality !== 'low';
  const rnd = mulberry32(appearance.seed);
  const builder = createDecorBuilder({ withSway: true });

  const baseCol = new THREE.Color(color);
  const darkCol = new THREE.Color(dark);
  const hiCol = new THREE.Color(highlight);
  const H = params.height || 0.6;
  const spread = params.spread || 0.1;

  switch (typeId) {
    case 'vallis': {
      // 细叶苦草：成丛柔韧飘逸长带叶，根深尖亮，自然微弯舒展
      const blades = Math.max(14, Math.round(params.blades || 18));
      const baseW = Math.max(0.044, (params.width || 0.052) * 1.28);
      const bendBase = Math.max(0.24, (params.bend || 0.28) * 1.35);
      const segs = high ? 9 : 4;
      for (let b = 0; b < blades; b += 1) {
        const ang = (b / blades) * TAU + (rnd() - 0.5) * 0.45;
        const r = (b === 0 ? 0.12 : 0.18 + rnd() * 0.9) * spread * 1.05;
        const h = b === 0 ? H : H * (0.56 + rnd() * 0.42);
        const w = baseW * (0.8 + rnd() * 0.38);
        const bend = bendBase * (0.68 + rnd() * 0.85) * (h / H);
        const twist = (rnd() - 0.5) * 1.35;
        const tone = 0.92 + rnd() * 0.22;
        addBlade(builder, {
          baseX: Math.cos(ang) * r,
          baseZ: Math.sin(ang) * r,
          height: h,
          width: w,
          angle: ang + (rnd() - 0.5) * 0.55,
          bend,
          twist,
          segs,
          hasMidrib: high,
          rootColor: darkCol.clone().multiplyScalar(tone * 0.95),
          tipColor: baseCol.clone().lerp(hiCol, 0.62).multiplyScalar(tone),
          highlightColor: hiCol
        });
      }
      break;
    }

    case 'anubias': {
      // 小榕：贴沙匍匐根茎 + 舒展弧形叶柄 + 饱满厚实心形阔叶
      const leaves = Math.max(6, Math.round(params.leaves || 8));
      const leafW = Math.max(0.11, (params.width || 0.125) * 1.25);
      const leafLen = leafW * 1.48;
      const stemSegs = high ? 5 : 3;
      const radialSegs = high ? 5 : 3;
      const lenSegs = high ? 5 : 3;
      const stemCol = darkCol.clone().multiplyScalar(0.84);
      const up = new THREE.Vector3(0, 1, 0);

      // 根茎贴地微弯
      const rhizoLen = spread * 1.1;
      const rhizoPts = [
        new THREE.Vector3(-rhizoLen * 0.5, 0.025, 0),
        new THREE.Vector3(0, 0.032, 0.015),
        new THREE.Vector3(rhizoLen * 0.5, 0.025, -0.01)
      ];
      addTaperedTube(builder, rhizoPts, [0.022, 0.026, 0.018], radialSegs, () => stemCol);

      for (let l = 0; l < leaves; l += 1) {
        const ang = (l / leaves) * TAU + (rnd() - 0.5) * 0.35;
        const tStem = (l / Math.max(1, leaves - 1)) - 0.5;
        const bx = tStem * rhizoLen * 0.72 + (rnd() - 0.5) * 0.03;
        const bz = (rnd() - 0.5) * 0.04;
        const h = l === 0 ? H * 0.92 : H * (0.58 + rnd() * 0.38);
        const reach = spread * (0.95 + rnd() * 0.65);
        const pts = [];
        for (let s = 0; s <= stemSegs; s += 1) {
          const u = s / stemSegs;
          pts.push(new THREE.Vector3(
            bx + Math.cos(ang) * reach * Math.pow(u, 1.25),
            0.025 + h * Math.sin(u * Math.PI * 0.5),
            bz + Math.sin(ang) * reach * Math.pow(u, 1.25)
          ));
        }
        addTaperedTube(builder, pts, pts.map((_, idx) => 0.011 - idx * 0.001), radialSegs, () => stemCol);

        const tip = pts[pts.length - 1];
        const dir = new THREE.Vector3(Math.cos(ang), 0.32 - rnd() * 0.24, Math.sin(ang)).normalize();
        const scale = 0.82 + rnd() * 0.34;
        const tone = 0.9 + rnd() * 0.18;
        addBroadLeaf(builder, {
          origin: tip,
          dir,
          up,
          length: leafLen * scale,
          width: leafW * scale,
          cup: 0.24,
          droop: 0.22,
          lenSegs,
          hasMidrib: high,
          baseColor: darkCol.clone().lerp(baseCol, 0.55).multiplyScalar(tone),
          tipColor: baseCol.clone().lerp(hiCol, 0.45).multiplyScalar(tone),
          veinColor: hiCol
        });
      }
      break;
    }

    case 'rotala': {
      // 红松尾：纤细摇曳群生细茎，下部翠绿、顶梢染上暖绯红/琥珀粉晕
      const stems = Math.max(5, Math.round(params.stems || 6));
      const pairsPerStem = Math.max(5, Math.round((params.leaves || 16) * 0.45));
      const leafLen = Math.max(0.065, (params.width || 0.042) * 1.9);
      const leafW = leafLen * 0.48;
      const stemSteps = high ? 7 : 4;
      const radial = high ? 5 : 3;
      const leafSegs = high ? 3 : 2;
      const oliveBase = new THREE.Color('#4f7c54');
      const warmCrown = baseCol.clone().lerp(new THREE.Color('#de7c68'), 0.45);
      const warmTip = hiCol.clone().lerp(new THREE.Color('#f4a88a'), 0.42);
      const up = new THREE.Vector3(0, 1, 0);

      for (let s = 0; s < stems; s += 1) {
        const ang = (s / stems) * TAU + rnd() * 0.4;
        const r = (s === 0 ? 0.15 : 0.3 + rnd() * 0.75) * spread * 1.15;
        const bx = Math.cos(ang) * r;
        const bz = Math.sin(ang) * r;
        const h = s === 0 ? H : H * (0.68 + rnd() * 0.30);
        const lean = (params.bend || 0.14) * (0.7 + rnd() * 0.8);
        const leanAng = ang + (rnd() - 0.5) * 0.7;

        const pts = [];
        for (let k = 0; k <= stemSteps; k += 1) {
          const t = k / stemSteps;
          const swayX = Math.cos(leanAng) * lean * Math.sin(t * Math.PI * 0.65);
          const swayZ = Math.sin(leanAng) * lean * Math.sin(t * Math.PI * 0.65);
          pts.push(new THREE.Vector3(bx + swayX, t * h, bz + swayZ));
        }
        addTaperedTube(
          builder, pts,
          pts.map((_, idx) => 0.0095 * (1 - (idx / stemSteps) * 0.35)),
          radial,
          (t) => oliveBase.clone().lerp(warmCrown, Math.pow(t, 1.1))
        );

        for (let pIdx = 1; pIdx <= pairsPerStem; pIdx += 1) {
          const t = (pIdx + 0.1) / (pairsPerStem + 0.6);
          const swayX = Math.cos(leanAng) * lean * Math.sin(t * Math.PI * 0.65);
          const swayZ = Math.sin(leanAng) * lean * Math.sin(t * Math.PI * 0.65);
          const node = new THREE.Vector3(bx + swayX, t * h, bz + swayZ);
          const whorl = pIdx * 1.15 + s * 0.7;
          const leafScale = 0.72 + Math.sin(t * Math.PI * 0.85) * 0.38;
          const cBase = oliveBase.clone().lerp(warmCrown, Math.pow(t, 1.15));
          const cTip = oliveBase.clone().lerp(warmTip, Math.pow(t, 0.95));
          for (const side of [0, Math.PI, Math.PI * 0.5]) {
            const dir = new THREE.Vector3(
              Math.cos(whorl + side),
              0.22 + t * 0.25,
              Math.sin(whorl + side)
            ).normalize();
            addBroadLeaf(builder, {
              origin: node,
              dir,
              up,
              length: leafLen * leafScale,
              width: leafW * leafScale,
              cup: 0.14,
              droop: 0.18,
              lenSegs: leafSegs,
              hasMidrib: false,
              baseColor: cBase,
              tipColor: cTip,
              veinColor: cTip
            });
          }
        }
      }
      break;
    }

    case 'moss': {
      // 苔球：柔润丝绒质感的自然青苔簇团
      const blobs = Math.max(4, Math.round(params.blobs || 5));
      const baseR = Math.max(0.11, (params.width || 0.12) * 1.15);
      const detail = high ? 2 : 1;
      for (let b = 0; b < blobs; b += 1) {
        const ang = (b / blobs) * TAU + rnd() * 0.5;
        const dist = b === 0 ? 0 : (0.35 + rnd() * 0.55) * baseR * 1.45;
        const rx = baseR * (b === 0 ? 1.05 : 0.62 + rnd() * 0.38);
        const ry = (b === 0 ? H * 0.62 : H * (0.42 + rnd() * 0.26));
        const rz = rx * (0.85 + rnd() * 0.28);
        const seedOff = rnd() * 20;
        const tone = 0.9 + rnd() * 0.18;
        addDisplacedRockBlob(builder, {
          center: new THREE.Vector3(Math.cos(ang) * dist, ry * 0.72, Math.sin(ang) * dist),
          rx, ry, rz,
          detail,
          flattenBottom: 0.35,
          deformFn: (ux, uy, uz) => 0.92 + smoothField(ux * 1.9, uy * 1.9, uz * 1.9, seedOff) * 0.16,
          colorFn: (ux, uy, uz, disp) => {
            const top = clamp((uy + 0.55) / 1.55, 0, 1);
            const c = darkCol.clone().lerp(baseCol, top).lerp(hiCol, clamp((disp - 0.92) * 3.2, 0, 0.55));
            return c.multiplyScalar(tone);
          }
        });
      }
      break;
    }

    case 'fern': {
      // 铁皇冠：深森翠绿的拱形波浪宽叶簇，像真实的爪哇铁皇冠
      const fronds = Math.max(7, Math.round(params.fronds || 9));
      const frondW = Math.max(0.085, (params.width || 0.075) * 1.45);
      const bendBase = Math.max(0.22, params.bend || 0.42);
      const segs = high ? 8 : 4;
      for (let f = 0; f < fronds; f += 1) {
        const ang = (f / fronds) * TAU + (rnd() - 0.5) * 0.35;
        const r = (f === 0 ? 0.1 : 0.18 + rnd() * 0.65) * spread * 0.85;
        const h = f === 0 ? H : H * (0.64 + rnd() * 0.34);
        const w = frondW * (0.8 + rnd() * 0.36);
        const bend = bendBase * (0.72 + rnd() * 0.62) * (h / H);
        const tone = 0.88 + rnd() * 0.2;
        addBlade(builder, {
          baseX: Math.cos(ang) * r,
          baseZ: Math.sin(ang) * r,
          height: h,
          width: w,
          angle: ang,
          bend,
          twist: (rnd() - 0.5) * 0.55,
          ruffle: 0.24,
          segs,
          hasMidrib: high,
          rootColor: darkCol.clone().multiplyScalar(tone * 0.88),
          tipColor: baseCol.clone().lerp(hiCol, 0.36).multiplyScalar(tone),
          highlightColor: hiCol
        });
      }
      break;
    }

    case 'carpet':
    default: {
      // 牛毛毡：一簇三四根从同一处长出，越靠边缘越矮越疏，像真的一片矮草坪
      const tufts = Math.max(40, Math.round((params.needles || 60) * 0.95));
      const bladeW = Math.max(0.017, (params.width || 0.013) * 1.5);
      const radius = Math.max(0.22, spread * 0.84);
      const segs = high ? 3 : 2;
      const freshBase = baseCol.clone().offsetHSL(0, 0.05, 0.03);
      const freshTip = hiCol.clone().offsetHSL(-0.02, 0.06, 0.06);
      for (let n = 0; n < tufts; n += 1) {
        const ang = n * 2.399963 + rnd() * 0.5;
        const edge = Math.sqrt((n + 0.35) / tufts);
        const r = edge * radius * (0.9 + rnd() * 0.18);
        const rootX = Math.cos(ang) * r, rootZ = Math.sin(ang) * r * 0.78;
        const tone = 0.9 + rnd() * 0.2;
        for (let k = 0; k < 3; k += 1) {
          const h = n === 0 && k === 0 ? H : H * (0.98 - edge * 0.36) * (0.66 + rnd() * 0.32);
          addBlade(builder, {
            baseX: rootX + (rnd() - 0.5) * 0.014,
            baseZ: rootZ + (rnd() - 0.5) * 0.014,
            height: h,
            width: bladeW * (0.85 + rnd() * 0.3),
            angle: ang + (k - 1) * 2.1 + (rnd() - 0.5) * 0.8,
            bend: (0.03 + rnd() * 0.075) * (h / H),
            segs,
            hasMidrib: false,
            rootColor: freshBase.clone().multiplyScalar(tone * 0.72),
            tipColor: freshBase.clone().lerp(freshTip, 0.7).multiplyScalar(tone),
            highlightColor: freshTip
          });
        }
      }
      break;
    }
  }

  return builder.finalize({ swayMax: 1 });
}

// ------------------------------------------------------------------ 石头（5 类）

export function buildRockGeometry(appearance, quality = 'high') {
  const { shape, params, color, highlight, shade: dark } = appearance;
  const high = quality !== 'low';
  const rnd = mulberry32(appearance.seed);
  const builder = createDecorBuilder({ withSway: false });

  const [gray, tone] = STONE_TONES[shape] || [0.4, '#8f8f88'];
  const mineral = (hex) => new THREE.Color(hex).lerp(new THREE.Color(tone), gray);
  const baseCol = mineral(color).multiplyScalar(1.12);
  const darkCol = mineral(dark).multiplyScalar(0.7);
  const hiCol = mineral(highlight).multiplyScalar(1.25);
  const size = Math.max(0.24, (params.size || 0.38) * 1.12);
  const heightRatio = params.height || 0.9;
  const detail = high ? 6 : 3;

  if (shape === 'ridged') {
    // 青龙石：ADA 细腻山峰主石 + 舒缓侧肩副石 + 克制淡灰石英细纹
    const mainRx = size * 0.64;
    const mainRy = size * clamp(heightRatio * 0.48, 0.38, 0.66);
    const mainRz = size * (0.42 + rnd() * 0.14);
    const seed1 = rnd() * 30;
    const veinAngle = rnd() * Math.PI;
    const stoneBase = baseCol.clone().offsetHSL(0, -0.06, 0.05);
    const stoneDark = darkCol.clone().offsetHSL(0, -0.05, 0.03);
    const veinColor = stoneBase.clone().lerp(new THREE.Color('#dce3df'), 0.42);

    addDisplacedRockBlob(builder, {
      center: new THREE.Vector3(0, mainRy * 0.68, 0),
      rx: mainRx, ry: mainRy, rz: mainRz,
      detail,
      flattenBottom: 0.32,
      deformFn: (ux, uy, uz) => {
        const slope = uy > 0 ? 1 + uy * 0.24 - Math.abs(ux - 0.18) * 0.28 : 1.08;
        const strata = Math.abs(Math.sin(ux * 3.4 + uy * 2.2 + uz * 1.9 + seed1)) * 0.12;
        const crag = smoothField(ux * 1.6, uy * 1.7, uz * 1.6, seed1) * 0.17;
        return clamp(slope - strata + crag, 0.62, 1.24);
      },
      colorFn: (ux, uy, uz, disp) => {
        const up = clamp((uy + 0.55) / 1.55, 0, 1);
        const c = stoneDark.clone().lerp(stoneBase, 0.38 + up * 0.58);
        const vein = Math.abs(Math.sin((ux * Math.cos(veinAngle) + uz * Math.sin(veinAngle)) * 6.5 + uy * 3.6 + seed1));
        if (vein > 0.93 && uy > -0.1) c.lerp(veinColor, (vein - 0.93) * 4.2);
        if (disp > 1.05) c.lerp(hiCol, 0.14);
        return c;
      }
    });

    // 侧翼低矮副石，贴沙自然过渡
    const sideDir = rnd() < 0.5 ? 1 : -1;
    const seed2 = rnd() * 30;
    addDisplacedRockBlob(builder, {
      center: new THREE.Vector3(sideDir * mainRx * 0.68, mainRy * 0.32, (rnd() - 0.5) * mainRz * 0.45),
      rx: mainRx * 0.52, ry: mainRy * 0.44, rz: mainRz * 0.62,
      detail: Math.max(1, detail - 1),
      flattenBottom: 0.34,
      deformFn: (ux, uy, uz) => clamp(0.95 + smoothField(ux * 1.8, uy * 1.8, uz * 1.8, seed2) * 0.18, 0.68, 1.2),
      colorFn: (ux, uy) => stoneDark.clone().lerp(stoneBase, clamp((uy + 0.7) / 1.7, 0.25, 0.95))
    });
  } else if (shape === 'porous') {
    // 火山岩：深沉粗砺多孔岩块，深缝暗红棕褐
    const rx = size * 0.58;
    const ry = size * clamp(heightRatio * 0.52, 0.38, 0.68);
    const rz = size * (0.48 + rnd() * 0.16);
    const seed1 = rnd() * 30;
    const rust = new THREE.Color('#6f4a3c');
    addDisplacedRockBlob(builder, {
      center: new THREE.Vector3(0, ry * 0.74, 0),
      rx, ry, rz,
      detail,
      flattenBottom: 0.28,
      deformFn: (ux, uy, uz) => {
        const rough = smoothField(ux * 2.4, uy * 2.4, uz * 2.4, seed1) * 0.26;
        const pit = Math.abs(Math.sin(ux * 6.2 + seed1) * Math.cos(uy * 5.8 - uz * 6.4)) * 0.14;
        return clamp(1.0 + rough - pit, 0.62, 1.24);
      },
      colorFn: (ux, uy, uz, disp) => {
        const up = clamp((uy + 0.5) / 1.5, 0, 1);
        const c = darkCol.clone().lerp(baseCol, 0.25 + up * 0.65);
        if (disp < 0.88) c.multiplyScalar(0.76);
        else c.lerp(rust, 0.18 * up);
        return c;
      }
    });
  } else if (shape === 'smooth') {
    // 溪卵石：温润光滑的鹅卵石组合（一主两副，自然依偎）
    const rx = size * 0.68;
    const ry = size * clamp(heightRatio * 0.44, 0.24, 0.42);
    const rz = size * (0.50 + rnd() * 0.14);
    const seed1 = rnd() * 30;
    addDisplacedRockBlob(builder, {
      center: new THREE.Vector3(0, ry * 0.76, 0),
      rx, ry, rz,
      detail,
      flattenBottom: 0.24,
      deformFn: (ux, uy, uz) => 0.98 + smoothField(ux * 0.9, uy * 0.9, uz * 0.9, seed1) * 0.08,
      colorFn: (ux, uy, uz) => {
        const band = Math.sin(ux * 3.1 + uz * 2.2 + seed1) * 0.5 + 0.5;
        const top = clamp((uy + 0.6) / 1.6, 0, 1);
        return darkCol.clone().lerp(baseCol, 0.4 + top * 0.5).lerp(hiCol, band * 0.24);
      }
    });
    for (let k = 0; k < 2; k += 1) {
      const ang = (k === 0 ? 0.55 : -2.25) + (rnd() - 0.5) * 0.5;
      const scale = k === 0 ? 0.52 : 0.38;
      const sOff = rnd() * 20;
      addDisplacedRockBlob(builder, {
        center: new THREE.Vector3(Math.cos(ang) * rx * 0.82, ry * scale * 0.72, Math.sin(ang) * rz * 0.86),
        rx: rx * scale, ry: ry * scale * 1.05, rz: rz * scale * 0.92,
        detail: Math.max(1, detail - (high ? 1 : 0)),
        flattenBottom: 0.25,
        deformFn: (ux, uy, uz) => 0.97 + smoothField(ux, uy, uz, sOff) * 0.07,
        colorFn: (ux, uy) => darkCol.clone().lerp(baseCol, 0.35 + clamp((uy + 0.5) / 1.5, 0, 1) * 0.6)
      });
    }
  } else if (shape === 'layered') {
    // 板岩：错落层叠的扁平片岩阶梯，天然水族岩台质感
    const layers = 3;
    let curY = 0;
    for (let l = 0; l < layers; l += 1) {
      const t = l / (layers - 1);
      const rx = size * (0.68 - t * 0.18) * (0.92 + rnd() * 0.16);
      const ry = size * (0.13 + rnd() * 0.04);
      const rz = size * (0.52 - t * 0.12) * (0.9 + rnd() * 0.18);
      const offX = (rnd() - 0.5) * size * 0.22;
      const offZ = (rnd() - 0.5) * size * 0.16;
      const sOff = rnd() * 25;
      addDisplacedRockBlob(builder, {
        center: new THREE.Vector3(offX, curY + ry * 0.82, offZ),
        rx, ry, rz,
        detail,
        flattenBottom: 0.18,
        deformFn: (ux, uy, uz) => {
          const flat = 1 - Math.pow(Math.abs(uy), 2) * 0.22;
          const edge = smoothField(ux * 2.1, uy * 1.2, uz * 2.1, sOff) * 0.16;
          return clamp(flat + edge, 0.72, 1.18);
        },
        colorFn: (ux, uy) => darkCol.clone().lerp(baseCol, 0.3 + t * 0.45 + clamp(uy, -0.5, 0.5) * 0.3)
          .lerp(hiCol, uy > 0.35 ? 0.2 : 0)
      });
      curY += ry * 1.35;
    }
  } else {
    // 砂岩：暖金沙色风化沉积岩，水平岩层纹理清晰
    const rx = size * 0.62;
    const ry = size * clamp(heightRatio * 0.48, 0.34, 0.62);
    const rz = size * (0.48 + rnd() * 0.16);
    const seed1 = rnd() * 30;
    addDisplacedRockBlob(builder, {
      center: new THREE.Vector3(0, ry * 0.76, 0),
      rx, ry, rz,
      detail,
      flattenBottom: 0.28,
      deformFn: (ux, uy, uz) => {
        const terrace = Math.sin(uy * 7.5 + seed1) * 0.09;
        const block = smoothField(ux * 1.6, uy * 1.4, uz * 1.6, seed1) * 0.2;
        return clamp(0.98 + terrace + block, 0.68, 1.22);
      },
      colorFn: (ux, uy) => {
        const strata = Math.sin(uy * 11 + seed1) * 0.5 + 0.5;
        return darkCol.clone().lerp(baseCol, 0.4 + strata * 0.45).lerp(hiCol, uy > 0.3 ? 0.25 : 0);
      }
    });
  }

  return builder.finalize();
}

// ------------------------------------------------------------------ 沉木（2 类）

export function buildWoodGeometry(appearance, quality = 'high') {
  const { typeId, params, color, highlight, shade: dark } = appearance;
  const high = quality !== 'low';
  const rnd = mulberry32(appearance.seed);
  const builder = createDecorBuilder({ withSway: true });

  const baseCol = new THREE.Color(color);
  const darkCol = new THREE.Color(dark);
  const hiCol = new THREE.Color(highlight);
  const steps = high ? 10 : 5;
  const radial = high ? 8 : 5;
  const barkColor = (t, ang) => {
    const sun = clamp(Math.sin(ang) * 0.5 + 0.5, 0, 1);
    const grain = Math.sin(t * 24 + Math.sin(ang * 2.3 + appearance.seed * 0.013) * 1.1) * 0.5 + 0.5;
    return darkCol.clone().lerp(baseCol, 0.35 + t * 0.5)
      .lerp(hiCol, sun * 0.24).multiplyScalar(0.96 + grain * 0.08);
  };

  if (typeId === 'stump') {
    // 沉木桩：古拙微弯主干 + 伏沙盘根 + 优雅斜伸枝干
    const H = Math.max(0.36, (params.height || 0.40) * 1.08);
    const girth = Math.max(0.088, (params.girth || 0.105) * 0.96);
    const leanDir = rnd() < 0.5 ? 1 : -1;
    const leanX = leanDir * (0.12 + rnd() * 0.08);
    const leanZ = (rnd() - 0.5) * 0.12;
    const trunkAt = (t) => new THREE.Vector3(
      leanX * Math.pow(t, 1.25) + Math.sin(t * 2.8) * 0.032 * leanDir,
      t * H,
      leanZ * t + Math.cos(t * 2.2) * 0.022
    );
    const trunkPts = [];
    const trunkR = [];
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      trunkPts.push(trunkAt(t));
      trunkR.push(girth * (1.22 - t * 0.66 + Math.pow(1 - t, 3.2) * 0.38));
    }
    addTaperedTube(builder, trunkPts, trunkR, radial, barkColor, 0.15, rnd() * 10);

    // 5 条柔弯贴沙板根
    const roots = 5;
    for (let r = 0; r < roots; r += 1) {
      const ang = (r / roots) * TAU + (rnd() - 0.5) * 0.42;
      const reach = girth * (2.6 + rnd() * 1.3);
      const rootSteps = high ? 6 : 3;
      const rootPts = [];
      const rootR = [];
      for (let i = 0; i <= rootSteps; i += 1) {
        const t = i / rootSteps;
        const curve = Math.sin(t * Math.PI) * 0.035;
        rootPts.push(new THREE.Vector3(
          Math.cos(ang) * reach * t - Math.sin(ang) * curve,
          H * 0.2 * Math.pow(1 - t, 1.8) + 0.01,
          Math.sin(ang) * reach * t + Math.cos(ang) * curve
        ));
        rootR.push(girth * (0.44 * (1 - t * 0.78)));
      }
      addTaperedTube(builder, rootPts, rootR, Math.max(4, radial - 2), barkColor, 0.09, rnd() * 10);
    }

    // 2 条舒展斜伸树枝（不再像对称犄角）
    const branchSpecs = [
      { t: 0.64, ang: (leanDir > 0 ? 0.3 : Math.PI - 0.3) + (rnd() - 0.5) * 0.45, len: H * 0.78, lift: 0.58, r0: 0.44 },
      { t: 0.82, ang: (leanDir > 0 ? -1.1 : 2.1) + (rnd() - 0.5) * 0.5, len: H * 0.54, lift: 0.65, r0: 0.32 }
    ];
    for (const sp of branchSpecs) {
      const origin = trunkAt(sp.t);
      const bSteps = high ? 5 : 3;
      const bPts = [];
      const bR = [];
      for (let k = 0; k <= bSteps; k += 1) {
        const u = k / bSteps;
        bPts.push(new THREE.Vector3(
          origin.x + Math.cos(sp.ang) * sp.len * u,
          origin.y + sp.len * (sp.lift * u + 0.1 * Math.sin(u * Math.PI)),
          origin.z + Math.sin(sp.ang) * sp.len * u
        ));
        bR.push(girth * sp.r0 * (1 - u * 0.78));
      }
      addTaperedTube(builder, bPts, bR, Math.max(4, radial - 2), barkColor, 0.08, rnd() * 10);
    }
  } else {
    // 沉木枝：优雅舒展的杜鹃根/流木主干 + 飘逸分叉细枝
    const len = Math.max(0.62, (params.length || 0.70) * 1.15);
    const H = Math.max(0.42, (params.height || 0.48) * 1.12);
    const girth = Math.max(0.052, (params.girth || 0.048) * 1.25);
    const archDir = rnd() < 0.5 ? 1 : -1;
    const sweepZ = (rnd() - 0.5) * 0.28;
    const mainAt = (t) => new THREE.Vector3(
      archDir * (-len * 0.34 + t * len * 0.82) + Math.sin(t * Math.PI) * 0.08 * archDir,
      0.03 + Math.sin(t * Math.PI * 0.78) * H * 0.86 + t * H * 0.26,
      sweepZ * (t - 0.3) + Math.sin(t * Math.PI * 1.5) * 0.07
    );
    const mainRadiusAt = (t) => girth * (1.25 * Math.pow(1 - t, 0.72) + 0.16);
    const mainPts = [];
    const mainR = [];
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      mainPts.push(mainAt(t));
      mainR.push(mainRadiusAt(t));
    }
    addTaperedTube(builder, mainPts, mainR, radial, barkColor, 0.1, rnd() * 10);

    // 2 条稳固触沙支根
    const rootBase = mainAt(0.2);
    for (const side of [-1, 1]) {
      const rPts = [
        rootBase.clone(),
        rootBase.clone().add(new THREE.Vector3(-archDir * 0.12, -rootBase.y * 0.55, side * 0.14)),
        new THREE.Vector3(rootBase.x - archDir * 0.24, 0.015, rootBase.z + side * 0.24)
      ];
      addTaperedTube(builder, rPts, [girth * 0.62, girth * 0.38, girth * 0.14], Math.max(4, radial - 2), barkColor, 0.08, rnd() * 10);
    }

    // 3 条舒展分叉细枝
    const branches = Math.max(2, Math.min(4, Math.round(params.branches || 3)));
    for (let b = 0; b < branches; b += 1) {
      const tBranch = clamp(0.32 + b * 0.2, 0.15, 0.88);
      const origin = mainAt(tBranch);
      const ang = (b % 2 === 0 ? 0.55 : -0.65) + (rnd() - 0.5) * 0.45;
      const bLen = len * (0.34 + rnd() * 0.22);
      const bPts = [];
      const bR = [];
      const bSteps = high ? 5 : 3;
      const baseRadius = mainRadiusAt(tBranch) * 0.68;
      for (let k = 0; k <= bSteps; k += 1) {
        const u = k / bSteps;
        bPts.push(new THREE.Vector3(
          origin.x + archDir * Math.cos(ang) * bLen * u,
          origin.y + bLen * (0.48 * u + 0.14 * Math.sin(u * Math.PI)),
          origin.z + Math.sin(ang) * bLen * u * 0.85
        ));
        bR.push(baseRadius * (1 - u * 0.78));
      }
      addTaperedTube(builder, bPts, bR, Math.max(4, radial - 2), barkColor, 0.06, rnd() * 10);
    }
  }

  return builder.finalize({ swayMax: 0.28 });
}

// ------------------------------------------------------------------ 材质与组装

// 水流是一道缓慢推过整缸的波：每株、每片叶子先后被带动，叶尖比叶基慢半拍，
// 不再是整丛植物像一块板子同时左右摆。
const SWAY_PARS = `
  uniform float uWaterTime;
  uniform float uPhase;
  uniform float uSwayAmp;
  uniform float uSwayFreq;
  attribute float aSway;
  ${SAND_HEIGHT_GLSL}`;
const swayMain = (rooted) => `
  {
    vec3 mofishRoot = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    float t = uWaterTime * uSwayFreq + uPhase + mofishRoot.x * 0.8;
    float phase = t + position.x * 2.1 + position.z * 1.5 - aSway * 0.9;
    float gust = 0.72 + 0.28 * sin(uWaterTime * 0.13 + mofishRoot.x * 0.7);
    float sway = (sin(phase) * 0.62 + sin(phase * 1.73 + 1.3) * 0.28 + sin(phase * 3.1 + position.y * 4.0) * 0.1) * gust;
    float bend = aSway * aSway * uSwayAmp;
    transformed.x += sway * bend;
    transformed.z += cos(phase * 0.81 + 0.6) * bend * 0.55 * gust;
    transformed.y -= sway * sway * bend * 0.3;
    ${rooted ? `// 每片叶子都从它脚下的沙面长出来
    vec3 at = (modelMatrix * vec4(transformed, 1.0)).xyz;
    transformed.y += (mofishSand(at.xz) - mofishSand(mofishRoot.xz)) / max(0.001, length(modelMatrix[1].xyz));` : ''}
  }`;

// 石纹与木纹：取同一张噪声贴图的两个方向叠加，不增加几何，也不新增贴图。
const STONE = `
  {
    float a = texture2D(uWaterTex, vMofishLocal.xy * 1.15 + vMofishLocal.z * 0.63).g;
    float b = texture2D(uWaterTex, vMofishLocal.zy * 3.4 - vMofishLocal.x * 0.91).g;
    diffuseColor.rgb *= 0.62 + 0.42 * a + 0.36 * b;
  }`;
// 苔藓的绒感：更细更密的明暗，边缘发亮
const FUZZ = `
  {
    float a = texture2D(uWaterTex, vMofishLocal.xy * 4.2 + vMofishLocal.z * 2.3).g;
    float b = texture2D(uWaterTex, vMofishLocal.zy * 9.1 - vMofishLocal.x * 3.7).g;
    diffuseColor.rgb *= 0.34 + 0.72 * a + 0.66 * b;
  }`;
const BARK = `
  {
    float a = texture2D(uWaterTex, vec2(vMofishLocal.x + vMofishLocal.z, vMofishLocal.y) * vec2(1.6, 0.5)).g;
    float b = texture2D(uWaterTex, vec2(vMofishLocal.x - vMofishLocal.z, vMofishLocal.y) * vec2(5.2, 1.3)).g;
    diffuseColor.rgb *= 0.58 + 0.46 * a + 0.42 * b;
  }`;

export function makeDecorMaterial(appearance, { sway = false, water = null } = {}) {
  const isPlant = appearance.kind === 'plant';
  const isRock = appearance.kind === 'rock';
  const isSmoothRock = isRock && appearance.shape === 'smooth';
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: isSmoothRock ? 0.62 : isRock ? 0.9 : isPlant ? 0.66 : 0.86,
    metalness: 0.0,
    flatShading: isRock && !isSmoothRock,
    side: isPlant ? THREE.DoubleSide : THREE.FrontSide
  });
  mat.userData.uniforms = null;
  const uniforms = sway ? {
    uPhase: { value: ((appearance.seed % 1000) / 1000) * TAU },
    uSwayAmp: { value: isPlant ? 0.095 : 0.008 },
    uSwayFreq: { value: isPlant ? 0.62 : 0.26 },
    uWaterTime: { value: 0 } // 浸入水中时由共用时钟接管
  } : null;
  mat.userData.uniforms = uniforms;
  return submerge(mat, water, {
    key: `${appearance.shape === 'moss' ? 'moss' : appearance.kind}${sway ? '-sway' : ''}`, uniforms,
    vertexPars: sway ? SWAY_PARS : '', vertexMain: sway ? swayMain(isPlant) : '',
    albedo: water ? (isRock ? STONE : appearance.shape === 'moss' ? FUZZ : isPlant ? '' : BARK) : '', leaf: isPlant && appearance.shape !== 'moss' ? 0.9 : 0
  });
}

/** 创建造景网格。返回 THREE.Group：root 里含主网格。 */
export function createDecorMesh(appearance, { quality = 'high', water = null } = {}) {
  let geometry;
  if (appearance.kind === 'plant') geometry = buildPlantGeometry(appearance, quality);
  else if (appearance.kind === 'rock') geometry = buildRockGeometry(appearance, quality);
  else geometry = buildWoodGeometry(appearance, quality);

  const material = makeDecorMaterial(appearance, { sway: appearance.kind !== 'rock', water });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = quality === 'high' && appearance.kind !== 'plant';
  mesh.receiveShadow = quality === 'high';
  const group = new THREE.Group();
  group.add(mesh);
  group.userData = { appearance, geometry, material, mesh };
  return group;
}

export function disposeDecor(group) {
  if (!group) return;
  const data = group.userData || {};
  const geometries = new Set();
  const materials = new Set();
  const addMaterial = (material) => {
    if (Array.isArray(material)) material.forEach(addMaterial);
    else if (material?.dispose) materials.add(material);
  };
  const addGeometry = (geometry) => { if (geometry?.dispose) geometries.add(geometry); };
  addGeometry(data.geometry);
  addGeometry(data.mesh?.geometry);
  addMaterial(data.material);
  group.traverse?.((object) => {
    addGeometry(object.geometry);
    addMaterial(object.material);
  });
  geometries.forEach((geometry) => geometry.dispose());
  materials.forEach((material) => material.dispose());
  group.clear();
}

/** 沉木/石头摆到沙面上时，几何原点已经在底部中心，直接放到 y=0。 */
export function decorGroundOffset(appearance) {
  return 0;
}
