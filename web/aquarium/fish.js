// 精致像素/体素观赏鱼：造型来自共用底稿 web/fish-voxels.js，这里负责变成 3D 网格并让它「活」起来。
//
// 轮廓是方格，光影是圆的：每个顶点的受光方向取自方块底下那条真正圆润的鱼，而不是方块自己的六个面。
// 于是剪影仍是清楚的像素，明暗却像一条活鱼，不再是一堆反光的塑料积木。
//
// 游动不再是一块硬身体拖着一片会转的尾巴：摆动由顶点着色器完成，一道波从头传到尾，
// 幅度逐渐放大；转弯时整条身体弯成弧线；鳍缘比身体慢半拍。方块仍是方块，只是整条鱼变软了。
// 每条鱼只有两个绘制调用（身体、鳍），比原来的六个更省。
import * as THREE from 'three';
import { sketchFish } from '../fish-voxels.js';
import { submerge } from './underwater.js';

// 体素边长（世界单位），供独立体素网格使用。
export const VOXEL = 0.045;

// 单方块六个面的法向、立体明暗阶梯与四角（逆时针朝外）
const FACES = [
  { dir: [1, 0, 0], shade: 0.98, corners: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]] },
  { dir: [-1, 0, 0], shade: 0.9, corners: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },
  { dir: [0, 1, 0], shade: 1.05, corners: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]] },
  { dir: [0, -1, 0], shade: 0.8, corners: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
  { dir: [0, 0, 1], shade: 1, corners: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
  { dir: [0, 0, -1], shade: 1, corners: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]] }
];

/** 把一组 {x,y,z,color} 体素网格化成只含暴露面的几何（顶点色 + 立体面明暗）。 */
export function meshVoxels(voxels, origin = { x: 0, y: 0, z: 0 }, { voxel = VOXEL, voxelZ = voxel } = {}) {
  const key = (x, y, z) => `${x},${y},${z}`;
  const filled = new Map();
  for (const v of voxels) filled.set(key(v.x, v.y, v.z), v); // 同格重复写入时，最后一次着色生效
  const mesh = createMesher();
  for (const v of filled.values()) {
    const color = new THREE.Color(v.color);
    for (const face of FACES) {
      const [dx, dy, dz] = face.dir;
      if (filled.has(key(v.x + dx, v.y + dy, v.z + dz))) continue;
      mesh.quad(face.corners.map(([cx, cy, cz]) => [
        (v.x + cx - origin.x) * voxel, (v.y + cy - origin.y) * voxel, (v.z + cz - origin.z) * voxelZ
      ]), face.dir, color, face.shade);
    }
  }
  return mesh.geometry();
}

function createMesher({ alpha = false, fin = false, round = null } = {}) {
  const positions = [], normals = [], colors = [], cells = [], fins = [], indices = [];
  return {
    quad(corners, dir, color, shade = 1, { size = [1, 1], opacity = 1, weight = 0, side = 0 } = {}) {
      const base = positions.length / 3;
      corners.forEach((p, i) => {
        positions.push(p[0], p[1], p[2]);
        const n = round ? round(p, dir) : dir;
        normals.push(n[0], n[1], n[2]);
        colors.push(Math.min(1, color.r * shade), Math.min(1, color.g * shade), Math.min(1, color.b * shade));
        if (alpha) colors.push(opacity);
        cells.push((i === 1 || i === 2) ? size[0] : 0, i > 1 ? size[1] : 0);
        if (fin) fins.push(typeof weight === 'function' ? weight(p[0], p[1]) : weight, side);
      });
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    },
    geometry() {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, alpha ? 4 : 3));
      geo.setAttribute('aCell', new THREE.Float32BufferAttribute(cells, 2));
      if (fin) geo.setAttribute('aFin', new THREE.Float32BufferAttribute(fins, 2));
      geo.setIndex(indices);
      return geo;
    }
  };
}

/** 方块底下那条圆润的鱼：由每一列的高度和厚度还原椭圆截面，求出那一点真正的朝向。 */
function roundNormals(sketch, vs) {
  const { column, cols, rows, depth } = sketch;
  const at = (x) => column[Math.min(cols - 1, Math.max(0, x))];
  return ([px, py, pz], dir) => {
    const x = px / vs + cols / 2, i = Math.floor(x);
    const c = at(i), prev = at(i - 1), next = at(i + 1);
    const half = c.h / 2 + 0.5, thick = Math.max(1, depth * 0.5 * Math.min(1, c.h / Math.max(4, rows * 0.7))) + 0.35;
    const y = (py / vs + rows / 2 - (c.centre + 0.5)) / half, z = pz / vs / thick;
    const taper = (prev.h - next.h) * 0.16; // 往吻端或尾柄收窄时，侧面会微微朝前或朝后
    let nx = taper * Math.abs(y) + dir[0] * 0.3, ny = y / half * 2.4 + dir[1] * 0.3, nz = z / thick * 1.5 + dir[2] * 0.34;
    const n = Math.hypot(nx, ny, nz) || 1;
    return [nx / n, ny / n, nz / n];
  };
}

/** 身体：每个侧面格子只出两片大面，上下/前后只补露出来的台阶，三角形比逐方块少得多。 */
function bodyGeometry(sketch, vs) {
  const mesh = createMesher({ round: roundNormals(sketch, vs) });
  const at = new Map(sketch.body.map((c) => [`${c.x},${c.y}`, c]));
  const over = new Map(sketch.surface.map((c) => [`${c.x},${c.y}`, c.color]));
  const ox = sketch.cols / 2, oy = sketch.rows / 2;
  const color = new THREE.Color(), skin = new THREE.Color();
  for (const cell of sketch.body) {
    const { x, y, thick } = cell;
    const x0 = (x - ox) * vs, x1 = x0 + vs, y0 = (y - oy) * vs, y1 = y0 + vs, z = thick / 2 * vs;
    color.set(cell.color);
    skin.set(over.get(`${x},${y}`) || cell.color);
    mesh.quad([[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]], [0, 0, 1], skin, FACES[4].shade);
    mesh.quad([[x1, y0, -z], [x0, y0, -z], [x0, y1, -z], [x1, y1, -z]], [0, 0, -1], skin, FACES[5].shade);
    const steps = (nx, ny, dir, shade, build) => {
      const other = at.get(`${nx},${ny}`)?.thick ?? 0;
      if (other >= thick) return;
      const strips = other === 0 ? [[-z, z]] : [[other / 2 * vs, z], [-z, -other / 2 * vs]];
      for (const [a, b] of strips) {
        const n = Math.max(1, Math.round((b - a) / vs));
        // 眼睛与腮红包到侧棱上，从正前方也看得见
        const edge = over.has(`${x},${y}`) && thick > 1;
        if (!edge) { build(a, b, dir, color, shade, n); continue; }
        const outer = Math.min(vs, (b - a) / (other === 0 ? 2 : 1));
        if (other === 0) {
          build(-z, -z + outer, dir, skin, shade, 1); build(z - outer, z, dir, skin, shade, 1);
          if (thick > 2) build(-z + outer, z - outer, dir, color, shade, thick - 2);
        } else if (a >= 0) {
          build(z - outer, z, dir, skin, shade, 1); if (b - a > vs * 1.01) build(a, z - outer, dir, color, shade, n - 1);
        } else {
          build(-z, -z + outer, dir, skin, shade, 1); if (b - a > vs * 1.01) build(-z + outer, b, dir, color, shade, n - 1);
        }
      }
    };
    steps(x + 1, y, [1, 0, 0], FACES[0].shade, (a, b, d, c, s, n) => mesh.quad([[x1, y0, b], [x1, y0, a], [x1, y1, a], [x1, y1, b]], d, c, s, { size: [n, 1] }));
    steps(x - 1, y, [-1, 0, 0], FACES[1].shade, (a, b, d, c, s, n) => mesh.quad([[x0, y0, a], [x0, y0, b], [x0, y1, b], [x0, y1, a]], d, c, s, { size: [n, 1] }));
    steps(x, y + 1, [0, 1, 0], FACES[2].shade, (a, b, d, c, s, n) => mesh.quad([[x0, y1, b], [x1, y1, b], [x1, y1, a], [x0, y1, a]], d, c, s, { size: [1, n] }));
    steps(x, y - 1, [0, -1, 0], FACES[3].shade, (a, b, d, c, s, n) => mesh.quad([[x0, y0, a], [x1, y0, a], [x1, y0, b], [x0, y0, b]], d, c, s, { size: [1, n] }));
  }
  // 眼睛：两侧各一颗齐平的小方豆，正面看是左右两粒圆眼；高光是贴在外侧的小亮片
  const { cells, z: eyeZ, glints } = sketch.eye;
  const own = new Set(cells.map((c) => `${c.x},${c.y}`));
  skin.set(sketch.eye.color);
  for (const { x, y } of cells) {
    // 外缘比方格大一丝，避免与头顶、下巴的面重合而闪烁
    const lip = vs * 0.03, x0 = (x - ox) * vs - (own.has(`${x - 1},${y}`) ? 0 : lip), x1 = (x + 1 - ox) * vs + (own.has(`${x + 1},${y}`) ? 0 : lip);
    const y0 = (y - oy) * vs - (own.has(`${x},${y - 1}`) ? 0 : lip), y1 = (y + 1 - oy) * vs + (own.has(`${x},${y + 1}`) ? 0 : lip);
    const z = eyeZ * vs, root = Math.max(0, eyeZ - 1.1) * vs;
    const flat = { size: [0, 0] };
    mesh.quad([[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]], [0, 0, 1], skin, 1, flat);
    mesh.quad([[x1, y0, -z], [x0, y0, -z], [x0, y1, -z], [x1, y1, -z]], [0, 0, -1], skin, 1, flat);
    for (const [a, b] of [[root, z], [-z, -root]]) {
      if (!own.has(`${x + 1},${y}`)) mesh.quad([[x1, y0, b], [x1, y0, a], [x1, y1, a], [x1, y1, b]], [1, 0, 0], skin, 1, flat);
      if (!own.has(`${x - 1},${y}`)) mesh.quad([[x0, y0, a], [x0, y0, b], [x0, y1, b], [x0, y1, a]], [-1, 0, 0], skin, 1, flat);
      if (!own.has(`${x},${y + 1}`)) mesh.quad([[x0, y1, b], [x1, y1, b], [x1, y1, a], [x0, y1, a]], [0, 1, 0], skin, 1, flat);
      if (!own.has(`${x},${y - 1}`)) mesh.quad([[x0, y0, a], [x1, y0, a], [x1, y0, b], [x0, y0, b]], [0, -1, 0], skin, 1, flat);
    }
  }
  for (const { x, y, size, color: tone } of glints) {
    skin.set(tone);
    const gx = (x - ox) * vs, gy = (y - oy) * vs, half = size * vs / 2, z = (eyeZ + 0.03) * vs, flat = { size: [0, 0] };
    mesh.quad([[gx - half, gy - half, z], [gx + half, gy - half, z], [gx + half, gy + half, z], [gx - half, gy + half, z]], [0, 0, 1], skin, 1, flat);
    mesh.quad([[gx + half, gy - half, -z], [gx - half, gy - half, -z], [gx - half, gy + half, -z], [gx + half, gy + half, -z]], [0, 0, -1], skin, 1, flat);
  }
  return mesh.geometry();
}

const FIN_THICKNESS = 0.3;

/** 鳍：背、臀、腹、尾、胸鳍与细须合成一张薄片网格；权重越大离鳍根越远，越透明、飘得越多。 */
function finGeometry(sketch, vs) {
  const mesh = createMesher({ alpha: true, fin: true });
  const color = new THREE.Color();
  const ox = sketch.cols / 2, oy = sketch.rows / 2, half = vs * FIN_THICKNESS / 2;
  const slab = (x0, y0, x1, y1, z0, z1, present, opts) => {
    mesh.quad([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1], color, 1, opts);
    mesh.quad([[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], [0, 0, -1], color, 1, opts);
    if (!present(1, 0)) mesh.quad([[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]], [1, 0, 0], color, 0.98, opts);
    if (!present(-1, 0)) mesh.quad([[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], [-1, 0, 0], color, 0.92, opts);
    if (!present(0, 1)) mesh.quad([[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], [0, 1, 0], color, 1.04, opts);
    if (!present(0, -1)) mesh.quad([[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [0, -1, 0], color, 0.84, opts);
  };
  const filled = new Set(sketch.fins.map((c) => `${c.x},${c.y}`));
  // 飘动权重按顶点位置连续变化：相邻两格的公共边永远取同一个值，鳍片摆动时不会裂开。
  const top = sketch.rows - 1, tall = { dorsal: 1, anal: 1, pelvic: 1 };
  for (const c of sketch.fins) if (c.part !== 'tail') tall[c.part] = Math.max(tall[c.part], c.part === 'dorsal' ? c.y - top + 1 : -c.y);
  const weigh = (part, x, y) => part === 'tail'
    ? Math.min(1, Math.max(0, -x / sketch.tailLen))
    : Math.min(1, Math.max(0, (part === 'dorsal' ? y - top + 1 : 0.5 - y) / (tall[part] + 1.5)));
  for (const cell of sketch.fins) {
    color.set(cell.color);
    const x0 = (cell.x - ox) * vs, y0 = (cell.y - oy) * vs;
    slab(x0, y0, x0 + vs, y0 + vs, -half, half, (dx, dy) => filled.has(`${cell.x + dx},${cell.y + dy}`), {
      opacity: 0.94 - cell.weight * 0.3,
      weight: (px, py) => weigh(cell.part, px / vs + ox, py / vs + oy)
    });
  }
  const { pectoral } = sketch;
  const own = new Set(pectoral.cells.map((c) => `${c.x},${c.y}`));
  const hingeX = (pectoral.x + 0.5 - ox) * vs, hingeZ = pectoral.z * vs;
  for (const side of [1, -1]) {
    for (const cell of pectoral.cells) {
      color.set(cell.color);
      const x1 = hingeX - cell.x * vs, y0 = (pectoral.y - oy + cell.y) * vs, z = side * hingeZ;
      slab(x1 - vs, y0, x1, y0 + vs, z - half, z + half, (dx, dy) => own.has(`${cell.x - dx},${cell.y + dy}`), { opacity: 0.88 - cell.x * 0.07, weight: 0, side });
    }
  }
  if (sketch.barbels) { // 细须：几节渐细的小条，向前下方垂，不再是两块方砖
    const { count, x, y, z } = sketch.barbels;
    color.set(sketch.barbels.color);
    for (let i = 0; i < count; i += 1) {
      const side = i % 2 ? -1 : 1, row = Math.floor(i / 2);
      for (let k = 0; k < 4; k += 1) {
        const w = vs * (0.2 - k * 0.032);
        const bx = (x - ox - row * 1.7 + 0.5 + k * 0.34 - k * k * 0.13) * vs, by = (y - oy - 0.18 - k * 0.42) * vs, bz = side * (z * 0.62 + k * 0.24) * vs;
        slab(bx - w, by - vs * 0.26, bx + w, by + vs * 0.2, bz - w, bz + w, () => false, { opacity: 0.94, weight: 0.12 + k * 0.1 });
      }
    }
  }
  return { geometry: mesh.geometry(), hingeX, hingeZ, hingeY: (pectoral.y - oy) * vs };
}

// ------------------------------------------------------------------ 游动（GPU 顶点形变）
const swimPars = (fin) => `
  ${fin ? 'attribute vec2 aFin; uniform vec4 uFins;' : ''}
  uniform vec4 uSwim;  // 相位, 尾尖摆幅, 弯曲, 体内波数
  uniform float uEel;  // 0 = 主要摆尾，1 = 全身蛇行`;
const swimMain = (fin) => `
  {
    ${fin ? `if (aFin.y != 0.0) { // 胸鳍绕鳃后的铰链张合
      float back = uFins.z - transformed.x;
      float lift = transformed.z - aFin.y * uFins.w;
      transformed.x = uFins.z - back * cos(uFins.y);
      transformed.z = aFin.y * (uFins.w + back * sin(uFins.y)) + lift * cos(uFins.y);
      transformed.y -= back * sin(uFins.y) * 0.34;
    }` : ''}
    float along = 0.5 - transformed.x; // 吻端 0 → 尾柄 1 → 尾尖约 1.4
    float sway = mix(0.075 - 0.36 * along + 0.8 * along * along, 0.3 + 0.52 * along, uEel);
    float side = uSwim.y * sway * sin(uSwim.x - along * uSwim.w);
    ${fin ? 'side += uFins.x * aFin.x * aFin.x * sin(uSwim.x - along * uSwim.w - 1.1 - aFin.x * 1.3);' : ''}
    float from = along - 0.36;
    side += uSwim.z * from * from * 0.5;
    transformed.x += uSwim.z * uSwim.z * from * from * from / 6.0;
    transformed.z += side;
  }`;

const cellPars = `
  varying vec2 vMofishCell;`;
// 凑得很近时，身体上每一格有一道几乎看不见的接缝；远看按像素宽度自动消失，不闪烁。鳍上没有接缝，才像薄纱
const cellEdge = `
  {
    vec2 mofishWidth = fwidth(vMofishCell);
    vec2 mofishNear = min(fract(vMofishCell), 1.0 - fract(vMofishCell));
    vec2 mofishLine = 1.0 - smoothstep(mofishWidth * 0.4, mofishWidth * 1.5 + 0.018, mofishNear);
    diffuseColor.rgb *= 1.0 - 0.06 * max(mofishLine.x, mofishLine.y) * (1.0 - smoothstep(0.03, 0.14, max(mofishWidth.x, mofishWidth.y)));
  }`;

function swimMaterial(water, uniforms, { fin = false } = {}) {
  const material = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: fin ? 0.72 : 0.62, metalness: 0, transparent: fin
  });
  return submerge(material, water, {
    key: fin ? 'fin' : 'fish', uniforms, leaf: fin ? 0.85 : 0,
    vertexPars: `attribute vec2 aCell;${cellPars}${swimPars(fin)}`,
    vertexMain: `vMofishCell = aCell;${swimMain(fin)}`,
    fragmentPars: cellPars, albedo: water && !fin ? cellEdge : ''
  });
}

function swimDepth(uniforms, fin) {
  const material = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  return submerge(material, null, { key: fin ? 'fin-depth' : 'fish-depth', uniforms, vertexPars: swimPars(fin), vertexMain: swimMain(fin) });
}

/**
 * 生成一条精致像素/体素观赏鱼。返回 group：children[0] 是鱼身，children[1] 是全部鳍。
 * userData.swim 里的 uniform 由视图层每帧写入；tailPivot / pectoralL / pectoralR 是定位锚点。
 */
export function createFishMesh(type, appearance, growth, quality = 'high', water = null) {
  const sketch = sketchFish({ ...appearance, typeId: type.id }, { detail: quality === 'low' ? 0.76 : 1 });
  const vs = 1 / sketch.cols;
  const group = new THREE.Group();
  const bodyGeo = bodyGeometry(sketch, vs);
  const fins = finGeometry(sketch, vs);
  const swim = {
    uSwim: { value: new THREE.Vector4(appearance.phase || 0, 0.06, 0, 5) },
    uEel: { value: 0 }
  };
  const finSwim = { ...swim, uFins: { value: new THREE.Vector4(0.03, 0.5, fins.hingeX, fins.hingeZ) } };
  const bodyMat = swimMaterial(water, swim);
  const finMat = swimMaterial(water, finSwim, { fin: true });
  const depths = [swimDepth(swim, false), swimDepth(finSwim, true)];
  const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
  const finMesh = new THREE.Mesh(fins.geometry, finMat);
  bodyMesh.castShadow = finMesh.castShadow = quality === 'high';
  bodyMesh.receiveShadow = quality === 'high';
  bodyMesh.customDepthMaterial = depths[0];
  finMesh.customDepthMaterial = depths[1];
  group.add(bodyMesh, finMesh);

  const anchor = (x, y, z) => { const node = new THREE.Object3D(); node.position.set(x, y, z); return node; };
  group.userData = {
    type, appearance, growth, swim: finSwim,
    tailPivot: anchor(-0.5, 0, 0),
    pectoralL: anchor(fins.hingeX, fins.hingeY, fins.hingeZ),
    pectoralR: anchor(fins.hingeX, fins.hingeY, -fins.hingeZ),
    length: 1 + sketch.tailLen * vs,
    materials: [bodyMat, finMat],
    depths,
    geometries: [bodyGeo, fins.geometry]
  };
  return group;
}

/** 释放一条鱼占用的 GPU 资源。 */
export function disposeFish(group) {
  if (!group) return;
  const data = group.userData || {};
  (data.geometries || []).forEach((g) => g.dispose?.());
  [...(data.materials || []), ...(data.depths || [])].forEach((m) => m.dispose?.());
  group.clear();
}
