// 精致像素/体素（voxel）观赏鱼：保留清晰的方块画风与高辨识度，同时细化轮廓、配色、
// 灵动眼神、细须与轻薄半透明鳍尾，让每一种小鱼在日光与月光下都生动耐看。
//
// 结构：
//   * 身体：按列（tail→head）堆砌细腻体素，融合鱼种轮廓参数、珠光反荫蔽、腮弧与有机像素花纹；
//   * 眼睛：外侧微凸的 2×2 深色瞳孔 + 白色高光点，辅以柔和腮红/颊色；
//   * 鳍与尾：独立轻薄半透明体素薄片（背鳍、臀鳍、腹鳍、胸鳍、六种尾形），尾鳍绕尾柄独立摆动。
import * as THREE from 'three';

const clamp = (n, a, b) => Math.min(b, Math.max(a, n));

// 体素边长（世界单位）。
export const VOXEL = 0.045;

// 轮廓控制点：0 = 尾柄，1 = 吻端
const PROFILE = {
  h: [0.18, 0.42, 0.72, 0.95, 1.0, 0.93, 0.72, 0.44, 0.16],
  w: [0.16, 0.36, 0.66, 0.92, 0.98, 0.9, 0.66, 0.42, 0.16]
};

function sampleCurve(values, u) {
  const t = clamp(u, 0, 1) * (values.length - 1);
  const i = Math.min(values.length - 2, Math.floor(t));
  const f = t - i;
  const p0 = values[Math.max(0, i - 1)];
  const p1 = values[i];
  const p2 = values[i + 1];
  const p3 = values[Math.min(values.length - 1, i + 2)];
  const m1 = (p2 - p0) / 2;
  const m2 = (p3 - p1) / 2;
  const f2 = f * f;
  const f3 = f2 * f;
  return (2 * f3 - 3 * f2 + 1) * p1 + (f3 - 2 * f2 + f) * m1 + (-2 * f3 + 3 * f2) * p2 + (f3 - f2) * m2;
}

function specOf(type, quality) {
  const b = type.body;
  const detail = quality === 'low' ? 0.76 : 1;
  return {
    cols: clamp(Math.round(18 * (b.len / 0.55) * detail), quality === 'low' ? 11 : 14, 28),
    rows: clamp(Math.round(b.depth * 19 * detail), quality === 'low' ? 4 : 5, 19),
    depth: clamp(Math.round((b.width || 0.42) * 5.6 * detail) * 2 + 1, 3, 7),
    head: b.head ?? 0.62,
    peduncle: b.peduncle ?? 0.3,
    arch: b.arch ?? 0.1,
    tail: type.fins.tail || 'fork',
    dorsal: type.fins.dorsal || 'tri'
  };
}

// 单方块六个面的法向、立体明暗阶梯与四角（逆时针朝外）
const FACES = [
  { dir: [1, 0, 0], shade: 0.97, corners: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]] },
  { dir: [-1, 0, 0], shade: 0.87, corners: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },
  { dir: [0, 1, 0], shade: 1.04, corners: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]] },
  { dir: [0, -1, 0], shade: 0.76, corners: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
  { dir: [0, 0, 1], shade: 0.93, corners: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
  { dir: [0, 0, -1], shade: 0.89, corners: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]] }
];

/** 把一组 {x,y,z,color} 体素网格化成只含暴露面的几何（顶点色 + 立体面明暗）。 */
export function meshVoxels(voxels, origin = { x: 0, y: 0, z: 0 }, { voxel = VOXEL, voxelZ = voxel, sway = null } = {}) {
  const key = (x, y, z) => `${x},${y},${z}`;
  const filled = new Map();
  for (const v of voxels) filled.set(key(v.x, v.y, v.z), v);

  const positions = [];
  const normals = [];
  const colors = [];
  const indices = [];
  const shade = new THREE.Color();

  // 同一格可能由身体/花纹反复写入，最后一次着色生效；只生成一份暴露表面。
  for (const v of filled.values()) {
    for (const face of FACES) {
      const [dx, dy, dz] = face.dir;
      if (filled.has(key(v.x + dx, v.y + dy, v.z + dz))) continue;
      const base = positions.length / 3;
      for (const [cx, cy, cz] of face.corners) {
        positions.push(
          (v.x + cx - origin.x) * voxel,
          (v.y + cy - origin.y) * voxel,
          (v.z + cz - origin.z) * voxelZ
        );
        normals.push(dx, dy, dz);
        shade.set(v.color).multiplyScalar(face.shade);
        colors.push(
          Math.min(1, shade.r),
          Math.min(1, shade.g),
          Math.min(1, shade.b)
        );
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

function makePaletteColors(appearance) {
  const body = new THREE.Color(appearance.body).offsetHSL(0, 0.14, -0.045);
  const dorsal = body.clone().offsetHSL(0, -0.02, -0.19);
  const belly = new THREE.Color(appearance.belly).offsetHSL(0, 0.01, 0.015);
  const accent = new THREE.Color(appearance.accent).offsetHSL(0, 0.1, -0.1);
  const fin = new THREE.Color(appearance.fin).offsetHSL(0, 0.12, -0.035);
  const finTip = fin.clone().lerp(new THREE.Color('#fff7e6'), 0.34);
  const finRib = fin.clone().lerp(accent, 0.42);
  const highlight = body.clone().lerp(new THREE.Color('#fff7df'), 0.32);
  const eyeRim = new THREE.Color('#f6e5b7');
  const shimmer = new THREE.Color('#fff8e7');
  return { body, dorsal, belly, accent, fin, finTip, finRib, highlight, eyeRim, shimmer };
}

function colorOf(palette, appearance, row, rows, col, cols, topY, botY) {
  const span = Math.max(1, topY - botY);
  const t = clamp((row - botY) / span, 0, 1);
  const u = col / Math.max(1, cols - 1);
  const c = new THREE.Color();

  // 像素反荫蔽：下腹留亮，体侧保持主色，背脊加深一阶。
  if (t < 0.24) {
    c.copy(palette.belly).lerp(palette.body, (t / 0.24) * 0.82);
  } else if (t > 0.78) {
    c.copy(palette.body).lerp(palette.dorsal, (t - 0.78) / 0.22);
  } else {
    c.copy(palette.body);
    if (Math.abs(t - 0.57) < 0.12 && u > 0.16 && u < 0.78) {
      c.lerp(palette.highlight, 0.28);
    } else if (Math.abs(t - 0.38) < 0.06 && u > 0.2 && u < 0.72) {
      c.lerp(palette.shimmer, 0.1);
    }
  }

  // 淡淡鳃盖分隔像素，让头部与身躯更有层次
  const gillCol = Math.round(cols * 0.67);
  if (col === gillCol && t > 0.22 && t < 0.72) {
    c.multiplyScalar(0.76);
  }

  // 精致像素花纹
  const p = appearance.pattern;
  if (p === 'stripe') {
    const stride = Math.max(3, Math.round(3.2 / (appearance.patternScale || 1)));
    if (col > cols * 0.15 && col < cols * 0.78 && t > 0.24) {
      if (col % stride === 1) c.lerp(palette.accent, 0.7);
      else if (col % stride === 2) c.lerp(palette.highlight, 0.14);
    }
  } else if (p === 'band') {
    if ((Math.abs(u - 0.44) < 0.085 || Math.abs(u - 0.66) < 0.065) && t > 0.18) {
      c.lerp(palette.accent, 0.68);
    }
  } else if (p === 'spot') {
    const hash = ((col * 37 + row * 17) ^ (col * 7)) & 15;
    if (hash < 3 && u > 0.14 && u < 0.78 && t > 0.26) {
      c.lerp(palette.accent, 0.72);
    } else if (hash === 3 && u > 0.14 && u < 0.78 && t > 0.26) {
      c.lerp(palette.highlight, 0.22);
    }
  } else if (p === 'saddle') {
    if (t > 0.5 && u > 0.26 && u < 0.7) {
      c.lerp(palette.accent, 0.68);
    }
  } else if (p === 'gradient') {
    c.lerp(palette.accent, Math.pow(1 - u, 1.15) * 0.56);
  }

  return c;
}

/**
 * 生成一条精致像素/体素观赏鱼。
 * 返回 group，userData 里有 tailPivot / pectoralL / pectoralR 供视图层做自然摆动。
 */
export function createFishMesh(type, appearance, growth, quality = 'high') {
  const spec = specOf(type, quality);
  const { cols, rows, depth } = spec;
  const props = appearance.props || { head: 1, fin: 1, eye: 1 };
  const palette = makePaletteColors(appearance);
  const group = new THREE.Group();

  const bodyVoxels = [];
  const finVoxels = [];
  const tailBodyVoxels = [];
  const tailFinVoxels = [];
  const tailStart = Math.max(2, Math.round(cols * 0.16));

  // 体侧轮廓：每列的高度与轻微拱背偏移
  const column = [];
  for (let i = 0; i < cols; i += 1) {
    const u = i / (cols - 1);
    const h = Math.max(1, sampleCurve(PROFILE.h, u) * rows);
    const headTaper = u > 0.72 ? 1 - Math.pow((u - 0.72) / 0.28, 1.45) * (1 - spec.head * 0.82) : 1;
    const peduncle = i < tailStart ? 0.42 + spec.peduncle + (i / tailStart) * 0.26 : 1;
    const juvenileHead = u > 0.62 ? 1 + (props.head - 1) * 0.8 : 1;
    const colH = Math.max(1, Math.round(h * headTaper * peduncle * juvenileHead));
    const archShift = Math.sin(Math.PI * u) * spec.arch * Math.min(2.2, rows * 0.14);
    const center = (rows - 1) / 2 + archShift;
    column.push({
      h: colH,
      center,
      bot: Math.max(0, Math.ceil(center - colH / 2)),
      top: Math.min(rows - 1, Math.floor(center + colH / 2))
    });
  }

  // 鱼身与尾柄体素（尾柄保持完整体素厚度与不透明材质，和鱼身无缝衔接）
  for (let i = 0; i < cols; i += 1) {
    const { h, center, bot, top } = column[i];
    const half = h / 2;
    for (let r = 0; r < rows; r += 1) {
      const dy = Math.abs(r - center);
      if (dy > half) continue;
      const edge = half === 0 ? 0 : 1 - Math.pow(dy / (half + 0.35), 2);
      const along = sampleCurve(PROFILE.w, i / (cols - 1));
      const wanted = depth * Math.sqrt(Math.max(0, edge)) * Math.sqrt(Math.max(0.08, along));
      const thick = clamp(1 + Math.round((wanted - 1) / 2) * 2, 1, depth);
      const zStart = -(thick - 1) / 2;
      for (let d = 0; d < thick; d += 1) {
        const color = colorOf(palette, appearance, r, rows, i, cols, top, bot);
        const voxel = { x: i, y: r, z: zStart + d, color };
        if (i < tailStart) tailBodyVoxels.push(voxel);
        else bodyVoxels.push(voxel);
      }
    }
  }

  // 灵动像素大眼睛（按每格实际最外侧体素上色，不会因头部收窄而缺角）
  const eyeCol = cols - Math.max(4, Math.round(cols * 0.21));
  const eyeRow = clamp(Math.round(column[eyeCol].center + column[eyeCol].h * 0.14), 1, rows - 2);
  const eyeDark = new THREE.Color('#10191e');
  const eyeWhite = new THREE.Color('#fffdf3');
  const cheekTint = palette.accent.clone().lerp(new THREE.Color('#f7b9aa'), 0.45);
  const outerByXY = new Map();
  for (const v of bodyVoxels) {
    const k = `${v.x},${v.y}`;
    const pair = outerByXY.get(k);
    if (!pair) outerByXY.set(k, { pos: v, neg: v });
    else {
      if (v.z > pair.pos.z) pair.pos = v;
      if (v.z < pair.neg.z) pair.neg = v;
    }
  }
  const outerAt = (x, y, side) => {
    const pair = outerByXY.get(`${x},${y}`);
    return pair ? (side > 0 ? pair.pos : pair.neg) : null;
  };

  for (const side of [1, -1]) {
    const p00 = outerAt(eyeCol, eyeRow, side);
    if (!p00) continue;
    p00.color = eyeDark;
    // Juveniles keep a two-cell eye even on narrow bodies; the dark pupil and
    // cream glint remain legible when the whole fish is rendered very small.
    if (rows >= 7 || props.eye > 1.1) {
      const p10 = outerAt(eyeCol + 1, eyeRow, side);
      const p01 = outerAt(eyeCol, eyeRow + 1, side);
      const p11 = outerAt(eyeCol + 1, eyeRow + 1, side);
      if (p10) p10.color = eyeDark;
      if (p01) p01.color = eyeDark;
      if (p11) p11.color = eyeWhite;
      else if (p01) p01.color = eyeWhite;
      const cheek = outerAt(eyeCol - 1, eyeRow - 1, side);
      if (cheek) cheek.color = cheek.color.clone().lerp(cheekTint, 0.34);
      if (props.eye > 1.1) {
        const rim = outerAt(eyeCol - 1, eyeRow, side);
        if (rim) rim.color = rim.color.clone().lerp(palette.eyeRim, 0.34);
      }
    } else {
      const glint = outerAt(eyeCol, eyeRow + 1, side) || outerAt(eyeCol + 1, eyeRow + 1, side);
      if (glint) glint.color = eyeWhite;
    }
  }

  // 精致小嘴像素
  const mouthColor = palette.accent.clone().multiplyScalar(0.5);
  bodyVoxels.push({
    x: cols - 1,
    y: clamp(Math.round(column[cols - 1].center - 0.6), 0, rows - 1),
    z: 0,
    color: mouthColor
  });

  // 细须（仅长须鱼种在下颌处点缀，保持吻端清爽可爱）
  const barbels = Number(type.fins.barbels) || 0;
  if (barbels >= 4) {
    const whiskerCol = palette.fin.clone().multiplyScalar(0.92);
    const noseY = clamp(Math.round(column[cols - 1].center - 1), 1, rows - 1);
    for (const side of [1, -1]) {
      bodyVoxels.push({ x: cols - 1, y: noseY - 1, z: side, color: whiskerCol });
      bodyVoxels.push({ x: cols - 2, y: noseY - 2, z: side, color: whiskerCol });
    }
  }

  // 轻薄半透明背鳍（独立薄体素网格，边缘柔和提亮）
  if (spec.dorsal !== 'none') {
    const from = Math.round(cols * (spec.dorsal === 'long' ? 0.24 : spec.dorsal === 'ridge' ? 0.18 : 0.32));
    const to = Math.round(cols * (spec.dorsal === 'ridge' ? 0.78 : 0.72));
    for (let i = from; i <= to; i += 1) {
      const top = column[i].top;
      const span = (i - from) / Math.max(1, to - from);
      const peakFactor = spec.dorsal === 'long' ? 0.7 : spec.dorsal === 'ridge' || spec.dorsal === 'small' ? 0.25 : 0.54;
      const finPeak = spec.dorsal === 'ridge' || spec.dorsal === 'small'
        ? 1
        : Math.max(1, rows * (type.fins.dorsalSize || 0.28) * peakFactor * props.fin);
      const height = Math.max(1, Math.round(finPeak * Math.sin(Math.PI * Math.pow(span, 0.78))));
      for (let k = 1; k <= height; k += 1) {
        const tipMix = k / Math.max(1, height);
        const ray = (i - from) % Math.max(3, Math.round((to - from) / 5)) === 0 && k === height;
        const colColor = palette.fin.clone().lerp(palette.finTip, tipMix * 0.42);
        if (ray) colColor.lerp(palette.finRib, 0.34);
        finVoxels.push({ x: i - Math.floor((k - 1) * 0.35), y: top + k, z: 0, color: colColor });
      }
    }
  }

  // 轻薄半透明臀鳍
  const analVal = type.fins.anal === 'ridge' ? (type.fins.analSize || 0.1) : Number(type.fins.anal) || 0;
  if (type.fins.anal !== 'none' && analVal > 0) {
    const from = Math.round(cols * 0.2);
    const to = Math.round(cols * (type.fins.anal === 'ridge' ? 0.56 : 0.44));
    const maxH = Math.max(1, Math.round(rows * analVal * 0.48 * props.fin));
    for (let i = from; i <= to; i += 1) {
      const bottom = column[i].bot;
      const span = (i - from) / Math.max(1, to - from);
      const h = Math.max(1, Math.round(maxH * Math.sin(Math.PI * span)));
      for (let k = 1; k <= h; k += 1) {
        const ray = (i - from) % Math.max(3, Math.round((to - from) / 5)) === 0 && k === h;
        const colColor = palette.fin.clone().lerp(palette.finTip, (k / Math.max(1, h)) * 0.55);
        if (ray) colColor.lerp(palette.finRib, 0.34);
        finVoxels.push({ x: i - Math.floor((k - 1) * 0.35), y: bottom - k, z: 0, color: colColor });
      }
    }
  }

  // 尾鳍：六种精致像素尾形（薄片半透明，边缘柔和渐亮）
  const tailLen = Math.max(3, Math.round(({ veil: 7, fan: 5, round: 4, fork: 5, lance: 5, spade: 4 }[spec.tail] || 5) * (0.72 + (type.fins.tailSize || 0.34) * 0.48) * props.fin));
  const tailRows = Math.max(4, Math.round(rows * (0.58 + (type.fins.tailSize || 0.34) * 0.46) * props.fin));
  const midTail = Math.round(column[0].center);
  for (let i = 1; i <= tailLen; i += 1) {
    const spread = i / tailLen;
    let half = Math.max(1, Math.round((tailRows / 2) * (0.44 + spread * 0.6)));
    if (spec.tail === 'lance') half = Math.max(1, Math.round((tailRows / 2) * (1 - spread * 0.72)));
    else if (spec.tail === 'spade') half = Math.max(1, Math.round((tailRows / 2) * Math.sin(spread * Math.PI * 0.78)));
    for (let k = -half; k <= half; k += 1) {
      const y = midTail + k;
      if (y < -1 || y > rows) continue;
      if (spec.tail === 'fork' && i > 1 && Math.abs(k) <= Math.max(0, Math.round(half * spread * 0.85) - 1)) continue;
      if (spec.tail === 'veil' && i >= tailLen - 1 && Math.abs(k) < 1) continue;
      if (spec.tail === 'round' && i === tailLen && Math.abs(k) >= half) continue;
      const rib = Math.abs(k) > 0 && i % Math.max(2, Math.round(tailLen / 4)) === 0;
      const tipColor = palette.fin.clone().lerp(palette.finTip, Math.pow(spread, 0.85) * 0.5);
      if (rib) tipColor.lerp(palette.finRib, 0.38);
      tailFinVoxels.push({ x: -i, y, z: 0, color: tipColor });
    }
  }

  const vs = 1 / cols;
  const finThinZ = vs * 0.56;
  const offsetX = -(cols * vs) / 2;

  const bodyGeo = meshVoxels(bodyVoxels, { x: cols / 2, y: rows / 2, z: 0.5 }, { voxel: vs });
  const tailBodyGeo = meshVoxels(tailBodyVoxels, { x: tailStart, y: rows / 2, z: 0.5 }, { voxel: vs });
  const tailFinGeo = meshVoxels(tailFinVoxels, { x: tailStart, y: rows / 2, z: 0.5 }, { voxel: vs, voxelZ: finThinZ });
  const hasBodyFins = finVoxels.length > 0;
  const bodyFinGeo = hasBodyFins
    ? meshVoxels(finVoxels, { x: cols / 2, y: rows / 2, z: 0.5 }, { voxel: vs, voxelZ: finThinZ })
    : null;

  const bodyMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.62,
    metalness: 0.02,
    flatShading: true
  });
  const finMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.46,
    metalness: 0.02,
    transparent: true,
    opacity: 0.9,
    flatShading: true
  });

  // children[0] 保持为鱼身主网格
  const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
  bodyMesh.castShadow = quality === 'high';
  group.add(bodyMesh);

  if (bodyFinGeo) {
    const bodyFinMesh = new THREE.Mesh(bodyFinGeo, finMat);
    group.add(bodyFinMesh);
  }

  // 尾：独立轴心放在尾柄处，尾柄实体 + 薄片尾鳍一同自然摆动
  const tailPivot = new THREE.Group();
  tailPivot.position.set(tailStart * vs + offsetX, 0, 0);
  const tailBodyMesh = new THREE.Mesh(tailBodyGeo, bodyMat);
  tailBodyMesh.castShadow = quality === 'high';
  const tailFinMesh = new THREE.Mesh(tailFinGeo, finMat);
  tailPivot.add(tailBodyMesh, tailFinMesh);
  group.add(tailPivot);

  // 精致小扇形像素胸鳍
  const pectoralVoxels = [
    { x: 0, y: 0, z: 0, color: palette.fin },
    { x: 1, y: 0, z: 0, color: palette.fin.clone().lerp(palette.finTip, 0.4) },
    { x: 1, y: -1, z: 0, color: palette.finTip },
    { x: 2, y: 0, z: 0, color: palette.finTip }
  ];
  const pectoralGeo = meshVoxels(pectoralVoxels, { x: 0, y: 0.5, z: 0.5 }, { voxel: vs * 0.85, voxelZ: finThinZ });
  const pectoralL = new THREE.Mesh(pectoralGeo, finMat);
  const pectoralR = new THREE.Mesh(pectoralGeo, finMat);
  bodyGeo.computeBoundingBox();
  const gillCol = Math.round(cols * 0.66);
  const gillY = clamp(
    (column[gillCol].center - rows / 2 - column[gillCol].h * 0.16) * vs,
    bodyGeo.boundingBox.min.y * 0.72,
    bodyGeo.boundingBox.max.y * 0.4
  );
  const gillZ = Math.max(0.62, (depth * Math.sqrt(sampleCurve(PROFILE.w, gillCol / (cols - 1))) - 0.8) / 2) * vs;
  pectoralL.position.set(gillCol * vs + offsetX, gillY, gillZ);
  pectoralL.rotation.set(0.16, -0.62, -0.18);
  pectoralR.position.set(gillCol * vs + offsetX, gillY, -gillZ);
  pectoralR.rotation.set(-0.16, Math.PI + 0.62, 0.18);
  group.add(pectoralL, pectoralR);

  const geometries = [bodyGeo, tailBodyGeo, tailFinGeo, pectoralGeo];
  if (bodyFinGeo) geometries.push(bodyFinGeo);

  group.userData = {
    type,
    appearance,
    growth,
    tailPivot,
    pectoralL,
    pectoralR,
    wagAmp: 0.40 + (type.fins.tail === 'veil' ? 0.1 : 0),
    wagFreq: type.id === 'dart' ? 7.0 : type.id === 'puff' ? 2.8 : 4.4,
    wagPhase: appearance.phase ?? Math.random() * Math.PI * 2,
    materials: [bodyMat, finMat],
    geometries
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
