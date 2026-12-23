// 3D 鱼缸场景：本机 GPU 实时渲染，无外部模型/贴图/字体/远程资源。
//
// 光只有一个来源：阳光（夜里是月光）穿过水面。它同时决定影子、水下光网、光柱和水色，
// 具体着色在 underwater.js；本文件负责缸体、地形、水面、浮游物和镜头。
// 效果档只改变像素密度、阴影、光网与粒子数量，不改变几何和存档坐标。
import * as THREE from 'three';
import { createGlassTank, GLASS_THICKNESS, SUBSTRATE_DEPTH } from './glass.js';
import { SCENE_PALETTES, SAND_COLORS, WATER_TINTS, paintTankBackdrop, paintDistantGarden, sandShadeAt } from './scene-palette.js';
import { drawCoverImage, normalizeBackdrop, paintPresetBackdrop } from './backdrop.js';
import { copyCanvasFrame } from '../capture-frame.js';
import { createWater, submerge } from './underwater.js';
import { TANK, sandHeightAt } from './tank.js';

export { TANK, sandHeightAt };

// 默认机位略低于水面：既看得见缸口，也能从水下看到水面的波光。
export const DEFAULT_VIEW = Object.freeze({ fov: 42, yaw: 0, pitch: 0.21, distance: 5.1, targetY: 1.02, offsetZ: 0.15 });

// A tap selects a column on the water. Project it from the actual camera
// after orbit/zoom. Vertical position controls depth when tapping below the rim.
export function feedingPoint(camera, u, v) {
  const ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2(2*u-1, 1-2*v),camera);
  const y = TANK.waterY - .04;
  const xLimit=TANK.width/2-.2, zLimit=TANK.depth/2-.23;
  const point = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0,1,0),-y),new THREE.Vector3());
  if (point && Math.abs(point.x)<=xLimit && Math.abs(point.z)<=zLimit) return point;
  // Intersect the vertical screen column with the food's surface height.
  const normal = new THREE.Vector3(1,0,(2*u-1)/camera.projectionMatrix.elements[0]).applyQuaternion(camera.quaternion);
  const origin=camera.position;
  const target=new THREE.Vector3(0,y,THREE.MathUtils.clamp((v-.5)*TANK.depth,-zLimit,zLimit));
  const offset=normal.dot(origin)-normal.dot(target);
  if(Math.abs(normal.x)>.0001) target.x=offset/normal.x;
  if (Math.abs(target.x)>xLimit || Math.abs(normal.x)<=.0001) {
    target.x=THREE.MathUtils.clamp(target.x,-xLimit,xLimit);
    if (Math.abs(normal.z)>.0001) target.z+= (offset-normal.x*target.x)/normal.z;
    target.z=THREE.MathUtils.clamp(target.z,-zLimit,zLimit);
  }
  return target;
}

/**
 * 「水下近景」离缸中心多远。横屏贴着前玻璃看；竖屏很窄，再贴近一条成鱼就占满画面，
 * 所以退到前玻璃的整个高度刚好铺满屏幕，左右仍能放下一整条鱼。
 */
export function closeDistance(aspect, view = DEFAULT_VIEW) {
  const wide = Math.min(3.35, 4.85 / Math.max(1.6, aspect));
  const tall = TANK.depth / 2 + (TANK.height + 0.08) / 2 / Math.tan(THREE.MathUtils.degToRad(view.fov / 2));
  return THREE.MathUtils.lerp(tall, wide, THREE.MathUtils.smoothstep(aspect, 0.6, 1));
}

/** 让整只玻璃缸刚好装进画面（四角不裁切，也不浪费边距），返回相对默认距离的倍数。 */
export function tankFitScale(aspect, view = DEFAULT_VIEW) {
  const tan = Math.tan(THREE.MathUtils.degToRad(view.fov / 2));
  const c = Math.cos(view.pitch), s = Math.sin(view.pitch);
  const hx = TANK.width / 2 + GLASS_THICKNESS, hz = TANK.depth / 2 + GLASS_THICKNESS;
  let need = 0;
  for (const y of [-SUBSTRATE_DEPTH - GLASS_THICKNESS - 0.04, TANK.height]) {
    for (const z of [-hz, hz]) {
      // 相机坐标系里，角点相对目标点的偏移；解出让它落在安全框内所需的最小距离
      const dy = y - view.targetY, dz = z - view.offsetZ;
      const up = dy * c - dz * s, toward = dy * s + dz * c;
      need = Math.max(need, toward + Math.abs(up) / (tan * 0.945), toward + hx / (tan * Math.max(0.2, aspect) * 0.965));
    }
  }
  return need / view.distance;
}

export const QUALITY = {
  high: {
    pixelRatio: 2,
    shadows: true,
    shadowSize: 2048,
    antialias: true,
    caustics: true,
    motes: 150,
    fishSegments: 'high',
    decorDetail: 'high'
  },
  low: {
    pixelRatio: 1,
    shadows: false,
    shadowSize: 512,
    antialias: false,
    caustics: false,
    motes: 60,
    fishSegments: 'low',
    decorDetail: 'low'
  }
};

// 清晰度按「总像素预算」分配，而不是一刀切的倍率：手机上的小鱼缸可以画得很细，
// 大屏全屏观赏时则自动收敛，发热与画面大小脱钩。
const PIXEL_BUDGET = [0.7e6, 1.45e6, 4.2e6];
const PIXEL_CAP = [1.5, 2, 2];
export function pixelRatioFor(level, width, height, devicePixelRatio = 1) {
  const area = Math.max(1, width * height);
  return Math.max(Math.min(1, devicePixelRatio), Math.min(devicePixelRatio, PIXEL_CAP[level] ?? 2, Math.sqrt((PIXEL_BUDGET[level] ?? PIXEL_BUDGET[1]) / area)));
}

function makePalette({ colors, ...lighting }) {
  return { ...lighting, ...Object.fromEntries(Object.entries(colors)
    .map(([name, color]) => [name, new THREE.Color(color)])) };
}
const DAY = makePalette(SCENE_PALETTES.day);
const NIGHT = makePalette(SCENE_PALETTES.night);

function createBackdropSurface() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 270;
  const ctx = canvas.getContext('2d');
  paintTankBackdrop(ctx, canvas.width, canvas.height);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return { canvas, ctx, texture };
}

/** 缸底在桌面上的接触阴影：没有它，鱼缸像悬在空中。 */
function contactShadowTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createRadialGradient(32, 32, 8, 32, 32, 31);
  grad.addColorStop(0, 'rgba(18,42,38,0.62)');
  grad.addColorStop(0.55, 'rgba(18,42,38,0.3)');
  grad.addColorStop(1, 'rgba(18,42,38,0)');
  ctx.scale(2, 1);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(canvas);
}

const SURFACE_VERT = `
  varying vec3 vWorld;
  varying vec2 vSlope;
  varying float vRing;
  uniform float uTime;
  uniform float uMotion;
  uniform vec4 uRipples[8];
  void wave(vec2 p, vec2 dir, float k, float w, float a, inout float lift, inout vec2 slope) {
    float phase = dot(p, dir) * k + uTime * w;
    lift += sin(phase) * a;
    slope += dir * k * a * cos(phase);
  }
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    float lift = 0.0;
    vec2 slope = vec2(0.0);
    wave(world.xz, vec2(0.94, 0.34), 2.3, 0.85, 0.0064, lift, slope);
    wave(world.xz, vec2(-0.5, 0.87), 3.7, 1.15, 0.0040, lift, slope);
    wave(world.xz, vec2(0.2, -0.98), 6.1, 1.70, 0.0021, lift, slope);
    wave(world.xz, vec2(-0.9, -0.42), 9.7, 2.30, 0.0010, lift, slope);
    lift *= uMotion; slope *= uMotion;
    vRing = 0.0;
    for (int i = 0; i < 8; i++) {
      float age = max(0.0, uTime - uRipples[i].z);
      vec2 delta = world.xz - uRipples[i].xy;
      float d = length(delta);
      // 波前之外还没有动静；波圈向外走、越走越弱
      float reached = smoothstep(0.0, 0.16, age * 0.62 + 0.06 - d);
      float power = uRipples[i].w * exp(-d * 1.1 - age * 0.95) * reached;
      float phase = d * 24.0 - age * 9.0;
      lift += sin(phase) * power * 0.016;
      slope += delta / max(0.03, d) * cos(phase) * power * 0.3;
      vRing += abs(cos(phase)) * power;
    }
    world.y += lift;
    vWorld = world.xyz;
    vSlope = slope;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const SURFACE_FRAG = `
  varying vec3 vWorld;
  varying vec2 vSlope;
  varying float vRing;
  uniform float uTime;
  uniform float uMotion;
  uniform float uNight;
  uniform float uSparkle;
  uniform vec3 uKey;
  uniform vec3 uDeep;
  uniform vec3 uShallow;
  uniform sampler2D uWaterTex;
  float height(vec2 p) {
    return texture2D(uWaterTex, p * 0.42 + uTime * vec2(0.016, 0.011)).g * 0.6
      + texture2D(uWaterTex, p * 0.93 - uTime * vec2(0.013, 0.019)).g * 0.4;
  }
  void main() {
    vec2 p = vWorld.xz;
    const float e = 0.02;
    vec2 micro = vec2(height(p + vec2(e, 0.0)) - height(p - vec2(e, 0.0)), height(p + vec2(0.0, e)) - height(p - vec2(0.0, e)));
    vec3 n = normalize(vec3(-vSlope.x - micro.x * 1.5, 1.0, -vSlope.y - micro.y * 1.5));
    vec3 view = normalize(cameraPosition - vWorld);
    float light = min(texture2D(uWaterTex, p * 0.5 + n.xz * 0.5 + uTime * vec2(0.014, 0.01)).r,
      texture2D(uWaterTex, p * 0.67 - n.xz * 0.4 - uTime * vec2(0.012, 0.017)).r);
    float spark = smoothstep(0.42, 0.9, light) * uSparkle + vRing * 0.55;
    vec3 color;
    float alpha;
    if (gl_FrontFacing) { // 从水面上方看：近处清澈，越斜越像镜面
      float fres = pow(1.0 - clamp(dot(view, n), 0.0, 1.0), 3.0);
      vec3 sky = mix(vec3(0.93, 0.98, 0.96), vec3(0.2, 0.34, 0.45), uNight);
      color = mix(uShallow, sky, 0.25 + fres * 0.6) + uKey * spark * 0.4;
      alpha = clamp(0.12 + fres * 0.5 + spark * 0.32, 0.0, 0.9);
    } else { // 从水下看：全反射，水面是一整片会晃动的银镜
      vec3 down = reflect(-view, -n);
      float open = smoothstep(0.05, 0.42, abs(view.y)); // 越贴着水面望过去，波纹挤得越密：远处收淡，免得碎成横条
      float tilt = smoothstep(0.0, 1.0, 0.5 + down.y * 0.7 + (n.x + n.z) * mix(0.55, 1.5, open));
      color = mix(uDeep * 1.2, uShallow * 1.04, mix(0.42, tilt, 0.45 + 0.55 * open)) + uKey * spark * mix(0.2, 0.55, open);
      alpha = 0.97;
    }
    gl_FragColor = vec4(color, alpha);
    #include <colorspace_fragment>
  }
`;

const SHAFT_FRAG = `
  varying vec3 vWorld;
  uniform float uTime;
  uniform float uStrength;
  uniform float uTop;
  uniform float uSeed;
  uniform vec2 uSun;
  uniform vec3 uTint;
  uniform sampler2D uWaterTex;
  void main() {
    float depth = max(0.0, uTop - vWorld.y);
    // 顺着阳光的斜度往回找到它穿过水面的位置，光柱就和沙面上的光网、影子同一个方向
    float x = vWorld.x + uSun.x * depth;
    float a = texture2D(uWaterTex, vec2(x * 0.19 + uTime * 0.0036, uSeed)).r;
    float b = texture2D(uWaterTex, vec2(x * 0.127 - uTime * 0.0027, uSeed + 0.37)).r;
    float beam = smoothstep(0.34, 0.95, a * 0.55 + b * 0.55);
    beam *= beam;
    float fade = exp(-depth * 0.5) * smoothstep(0.0, 0.25, depth) * smoothstep(0.02, 0.6, vWorld.y);
    float edge = smoothstep(2.42, 1.7, abs(vWorld.x));
    gl_FragColor = vec4(uTint, beam * fade * edge * uStrength);
    #include <colorspace_fragment>
  }
`;

const PLAIN_VERT = `
  varying vec3 vWorld;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const SIDE_FRAG = `
  varying vec3 vWorld;
  uniform vec2 uTank;
  uniform vec3 uDeep;
  uniform vec3 uShallow;
  void main() {
    // 从正面看，侧玻璃会全反射：看到的仍是水，而不是外面的房间
    vec3 water = mix(uDeep, uShallow, smoothstep(0.0, uTank.x, vWorld.y));
    float near = smoothstep(-uTank.y, uTank.y, vWorld.z);
    gl_FragColor = vec4(water * mix(0.9, 1.06, near), mix(0.98, 0.74, near));
    #include <colorspace_fragment>
  }
`;

// 浮游微粒：位置全在着色器里算，不再每帧改写并上传缓冲区。夜里会像夜光藻一样微微明灭。
const MOTE_VERT = `
  attribute float aSeed;
  uniform float uTime;
  uniform float uTop;
  uniform float uHalf;
  uniform float uPixel;
  uniform float uNight;
  varying float vGlow;
  void main() {
    vec3 p = position;
    float a = fract(aSeed * 7.13), b = fract(aSeed * 3.71);
    p.y = 0.12 + mod(p.y + uTime * (0.006 + 0.012 * a), uTop - 0.2);
    p.x = clamp(p.x + sin(uTime * 0.19 + aSeed * 40.0) * 0.12 + sin(uTime * 0.061 + aSeed * 11.0) * 0.2, -uHalf, uHalf);
    p.z += cos(uTime * 0.16 + aSeed * 23.0) * 0.1;
    vec4 view = modelViewMatrix * vec4(p, 1.0);
    vGlow = mix(0.3 + 0.35 * b, pow(0.5 + 0.5 * sin(uTime * (0.35 + a * 0.6) + aSeed * 60.0), 3.0) * step(0.45, b), uNight);
    gl_PointSize = mix(0.011 + 0.012 * a, 0.02 + 0.022 * a, uNight) * uPixel / -view.z;
    gl_Position = projectionMatrix * view;
  }
`;
const MOTE_FRAG = `
  uniform vec3 uTint;
  varying float vGlow;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    gl_FragColor = vec4(uTint, vGlow * smoothstep(0.5, 0.06, d));
    #include <colorspace_fragment>
  }
`;

const BUBBLE_VERT = `
  attribute vec3 aBorn; // 出生时刻, 半径, 种子
  uniform float uTime;
  uniform float uTop;
  uniform float uPixel;
  varying float vAlive;
  void main() {
    float age = uTime - aBorn.x;
    vec3 p = position;
    p.y += age * (0.26 + aBorn.y * 7.0) * smoothstep(0.0, 0.5, age + 0.15);
    p.x += sin(age * (3.4 + aBorn.z * 2.0) + aBorn.z * 40.0) * 0.02 * min(1.0, age * 2.0);
    p.z += cos(age * (2.9 + aBorn.z * 2.0) + aBorn.z * 17.0) * 0.016 * min(1.0, age * 2.0);
    vAlive = step(0.0, age) * step(aBorn.x, 1.0e8) * step(p.y, uTop - 0.01) * min(1.0, age * 5.0);
    vec4 view = modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = vAlive > 0.0 ? aBorn.y * 2.0 * uPixel / -view.z : 0.0;
    gl_Position = vAlive > 0.0 ? projectionMatrix * view : vec4(2.0, 2.0, 2.0, 1.0);
  }
`;
const BUBBLE_FRAG = `
  uniform vec3 uTint;
  varying float vAlive;
  void main() {
    vec2 q = gl_PointCoord - 0.5;
    float d = length(q);
    float rim = smoothstep(0.5, 0.43, d) * smoothstep(0.24, 0.46, d);
    float glint = smoothstep(0.15, 0.02, length(q - vec2(-0.15, -0.17)));
    gl_FragColor = vec4(mix(uTint, vec3(1.0), glint), (rim * 0.62 + glint * 0.95 + smoothstep(0.5, 0.42, d) * 0.07) * vAlive);
    #include <colorspace_fragment>
  }
`;

const BUBBLES = 56;
const LAP = 4 * 3600;

/**
 * 鱼缸可能一挂就是几天。着色器里的时间太大会丢精度，水面和气泡会发抖：
 * 满四小时往回拨一圈，正在扩散的涟漪、正在上升的气泡一起平移，看不出接缝。
 */
export function rewindClock(elapsed, ripples, born) {
  if (elapsed < LAP) return elapsed;
  for (const ripple of ripples) ripple.z -= LAP;
  for (let i = 0; i < born.count; i += 1) if (born.getX(i) < 1e8) born.setX(i, born.getX(i) - LAP); // 1e8 以上表示还没冒出来
  born.needsUpdate = true;
  return elapsed - LAP;
}

/** 沙床：带厚度的剖面，从侧面和正面玻璃都能看到分层，而不是一张漂着的皮。 */
function sandGeometry() {
  const cols = 60, rows = 30;
  const top = new THREE.PlaneGeometry(TANK.width, TANK.depth, cols, rows);
  top.rotateX(-Math.PI / 2);
  const source = top.getAttribute('position');
  const positions = [], colors = [], indices = [...top.index.array];
  const light = new THREE.Color(SAND_COLORS.light), dark = new THREE.Color(SAND_COLORS.shade), soil = new THREE.Color(SAND_COLORS.soil), color = new THREE.Color();
  for (let i = 0; i < source.count; i += 1) {
    const x = source.getX(i), z = source.getZ(i);
    positions.push(x, sandHeightAt(x, z), z);
    color.copy(light).lerp(dark, sandShadeAt(x / TANK.width + 0.5, z / TANK.depth + 0.5));
    colors.push(color.r, color.g, color.b);
  }
  const edge = [];
  const stride = cols + 1;
  for (let i = 0; i <= cols; i += 1) edge.push(rows * stride + i);                        // 前沿
  for (let j = rows - 1; j >= 0; j -= 1) edge.push(j * stride + cols);                     // 右
  for (let i = cols - 1; i >= 0; i -= 1) edge.push(i);                                     // 后
  for (let j = 1; j <= rows; j += 1) edge.push(j * stride);                                // 左
  let previous = -1;
  for (const index of edge) {
    const x = positions[index * 3], y = positions[index * 3 + 1], z = positions[index * 3 + 2], base = positions.length / 3;
    positions.push(x, y, z, x, -0.04, z); // 与缸底基材的上沿平齐，不重叠、不闪烁
    color.copy(dark).lerp(soil, 0.35); colors.push(color.r, color.g, color.b);
    colors.push(soil.r, soil.g, soil.b);
    if (previous >= 0) indices.push(previous, previous + 1, base + 1, previous, base + 1, base);
    previous = base;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  top.dispose();
  return { geometry, topCount: source.count };
}

/**
 * 建场景。返回的对象由 view3d 持有；dispose() 必须能释放全部 GPU 资源，
 * 因为用户可能在 2D/3D 之间反复切换（要求：切换后内存不能持续上涨）。
 */
export function createTankScene({ canvas, quality = 'high', reduceMotion = false, effectsLevel, powerPreference = 'default' }) {
  const geometryQuality = quality === 'low' ? 'low' : 'high';
  const settings = QUALITY[geometryQuality];
  let currentEffectsLevel = Number.isInteger(effectsLevel)
    ? Math.max(0, Math.min(2, effectsLevel))
    : geometryQuality === 'low' ? 0 : 2;
  let rendererWidth = 0;
  let rendererHeight = 0;
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: settings.antialias,
    alpha: false,
    powerPreference,
    preserveDrawingBuffer: false
  });
  renderer.setPixelRatio(pixelRatioFor(currentEffectsLevel, canvas.clientWidth || 800, canvas.clientHeight || 480, window.devicePixelRatio || 1));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  // ACES 会把鲜亮的体素颜色压灰；Neutral 保留原色，只收高光。
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = DAY.exposure;
  renderer.shadowMap.enabled = currentEffectsLevel > 0;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false; // 由 update() 决定何时重画影子

  const scene = new THREE.Scene();
  scene.background = DAY.bg.clone();

  const camera = new THREE.PerspectiveCamera(DEFAULT_VIEW.fov, 1, 0.1, 80);
  camera.position.set(0, 1.5, 5.1);

  // ---------------------------------------------------------------- 灯光
  const hemi = new THREE.HemisphereLight(DAY.hemiSky.getHex(), DAY.hemiGround.getHex(), DAY.hemiIntensity);
  scene.add(hemi);

  const key = new THREE.DirectionalLight(DAY.key.getHex(), DAY.keyIntensity);
  key.position.set(1.4, 6.2, 3.0);
  key.castShadow = currentEffectsLevel > 0;
  key.shadow.mapSize.set(currentEffectsLevel === 2 ? 2048 : 1024, currentEffectsLevel === 2 ? 2048 : 1024);
  key.shadow.camera.left = -3.0;
  key.shadow.camera.right = 3.0;
  key.shadow.camera.top = 2.3;
  key.shadow.camera.bottom = -1.5;
  key.shadow.camera.near = 3;
  key.shadow.camera.far = 9.5;
  key.shadow.bias = -0.0008;
  key.shadow.normalBias = 0.012;
  key.shadow.radius = 3;
  scene.add(key);

  const fill = new THREE.DirectionalLight(DAY.fill.getHex(), DAY.fillIntensity);
  fill.position.set(-3.2, 2.0, 3.6);
  scene.add(fill);

  // 从后上方勾一道边，让鱼从背景里「站」出来
  const rim = new THREE.DirectionalLight(DAY.rim.getHex(), DAY.rimIntensity);
  rim.position.set(-0.8, 3.2, -3.4);
  scene.add(rim);

  // ---------------------------------------------------------------- 缸体
  const tankGroup = new THREE.Group();
  scene.add(tankGroup);
  const waterBody = createWater({ waterY: TANK.waterY, frontZ: TANK.depth / 2, level: currentEffectsLevel });
  waterBody.uniforms.uSun.value.set(key.position.x / key.position.y, key.position.z / key.position.y);

  const backdropSurface = createBackdropSurface();
  const wallMat = submerge(new THREE.MeshBasicMaterial({
    map: backdropSurface.texture, color: DAY.wall, toneMapped: false
  }), waterBody, { key: 'wall', lit: false });
  // 背景板比水体略宽、并插进沙里：转角和沙面后沿不再漏出一道白缝。
  const wallMargin = GLASS_THICKNESS + 0.04;
  const wallGeo = new THREE.PlaneGeometry(TANK.width + wallMargin * 2, TANK.height + 0.12);
  const wallUv = wallGeo.getAttribute('uv');
  for (let i = 0; i < wallUv.count; i += 1) {
    wallUv.setXY(i, wallUv.getX(i) * (1 + wallMargin * 2 / TANK.width) - wallMargin / TANK.width,
      wallUv.getY(i) * (1 + 0.12 / TANK.height) - 0.12 / TANK.height);
  }
  const backWall = new THREE.Mesh(wallGeo, wallMat);
  backWall.position.set(0, TANK.height / 2 - 0.06, -TANK.depth / 2 - GLASS_THICKNESS - 0.012);
  tankGroup.add(backWall);

  const sideMat = new THREE.ShaderMaterial({
    vertexShader: PLAIN_VERT, fragmentShader: SIDE_FRAG, transparent: true, depthWrite: false,
    uniforms: { uTank: { value: new THREE.Vector2(TANK.waterY, TANK.depth / 2) }, uDeep: waterBody.uniforms.uDeep, uShallow: waterBody.uniforms.uShallow }
  });
  const sideGeo = new THREE.PlaneGeometry(TANK.depth + wallMargin, TANK.waterY + 0.06);
  for (const sign of [-1, 1]) {
    const side = new THREE.Mesh(sideGeo, sideMat);
    side.position.set(sign * TANK.width / 2, TANK.waterY / 2 - 0.03, -wallMargin / 2);
    side.rotation.y = -sign * Math.PI / 2;
    side.renderOrder = -1;
    tankGroup.add(side);
  }

  const contactTexture = contactShadowTexture();
  const contact = new THREE.Mesh(new THREE.PlaneGeometry(TANK.width + 1.5, TANK.depth + 1.5),
    new THREE.MeshBasicMaterial({ map: contactTexture, transparent: true, opacity: 0.5, depthWrite: false, toneMapped: false }));
  contact.rotation.x = -Math.PI / 2;
  contact.position.y = -SUBSTRATE_DEPTH - GLASS_THICKNESS - 0.04;
  contact.renderOrder = -2;
  tankGroup.add(contact);

  // 沙面：轻微起伏与缓坡，顶点色做深浅过渡，着色器补上细沙颗粒，接收阴影与光网。
  const { geometry: sandGeo, topCount } = sandGeometry();
  const sandPos = sandGeo.getAttribute('position');
  const sand = new THREE.Mesh(sandGeo, submerge(new THREE.MeshStandardMaterial({
    color: DAY.sand, vertexColors: true, roughness: 0.96, metalness: 0
  }), waterBody, {
    key: 'sand', caustic: 1.25,
    albedo: `
      float mofishGrain = texture2D(uWaterTex, vMofishLocal.xz * 1.9).g + texture2D(uWaterTex, vMofishLocal.xz * 6.3 + 0.37).g;
      float mofishSpeck = texture2D(uWaterTex, vMofishLocal.xz * 11.7 + 0.13).g;
      diffuseColor.rgb *= 0.82 + 0.18 * mofishGrain;
      diffuseColor.rgb *= 1.0 - 0.2 * smoothstep(0.6, 0.74, mofishSpeck) + 0.1 * smoothstep(0.42, 0.3, mofishSpeck);`
  }));
  sand.receiveShadow = currentEffectsLevel > 0;
  sand.position.set(0, TANK.sandY, 0);
  sand.userData.kind = 'sand';
  tankGroup.add(sand);

  // Bake contact shade into the existing floor grid only after a layout
  // change. This also anchors plants when dynamic shadows are switched off.
  const sandAttribute = sandGeo.getAttribute('color');
  const sandColors = Float32Array.from(sandAttribute.array);
  let previousFootprints = '';
  function shadeFootprints(nodes) {
    const footprints = [];
    for (const node of nodes) {
      const { position, scale } = node.group;
      const { min, max } = node.group.userData.geometry.boundingBox;
      const radius = THREE.MathUtils.clamp((max.x-min.x + max.z-min.z)*.3*scale.x, .13, .52);
      footprints.push([position.x, position.z, radius]);
    }
    const signature = JSON.stringify(footprints);
    if (previousFootprints === signature) return;
    previousFootprints = signature;
    const shade = new Float32Array(topCount);
    for (const [cx,cz,r] of footprints) {
      for (let i=0; i<topCount; i++) {
        const dx=sandPos.getX(i)-cx, dz=sandPos.getZ(i)-cz;
        const weight=1-(dx*dx+dz*dz)/(r*r*1.8);
        if (weight>0) shade[i]=Math.max(shade[i],weight*weight);
      }
    }
    for (let i=0; i<shade.length; i++) {
      const k=1-.44*shade[i];
      sandAttribute.setXYZ(i,sandColors[i*3]*k,sandColors[i*3+1]*k,sandColors[i*3+2]*k);
    }
    sandAttribute.needsUpdate = true;
  }

  // 沙面碎卵石：固定种子，刷新/切换画质都保持同一批（不进入存档，也不影响操作）
  let pebbles = null;
  {
    let seed = 90210;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const count = settings.caustics ? 78 : 30;
    const geo = new THREE.DodecahedronGeometry(0.026, 0);
    const mat = submerge(new THREE.MeshStandardMaterial({ color: DAY.pebbles, roughness: 0.92, metalness: 0, flatShading: true }), waterBody, { key: 'pebble' });
    pebbles = new THREE.InstancedMesh(geo, mat, count);
    const dummy = new THREE.Object3D(), tone = new THREE.Color();
    for (let i = 0; i < count; i += 1) {
      // 成小堆散落，而不是均匀撒开
      const cluster = i % 6 === 0 || i < 6;
      const px = (rnd() - 0.5) * TANK.width * 0.94, pz = (rnd() - 0.5) * TANK.depth * 0.9;
      if (cluster || !dummy.userData.x) { dummy.userData.x = px; dummy.userData.z = pz; }
      const x = THREE.MathUtils.clamp(cluster ? px : dummy.userData.x + (rnd() - 0.5) * 0.46, -TANK.width / 2 + 0.06, TANK.width / 2 - 0.06);
      const z = THREE.MathUtils.clamp(cluster ? pz : dummy.userData.z + (rnd() - 0.5) * 0.3, -TANK.depth / 2 + 0.06, TANK.depth / 2 - 0.06);
      dummy.position.set(x, sandHeightAt(x, z) + 0.004, z);
      dummy.rotation.set(rnd() * 3, rnd() * 3, rnd() * 3);
      const s2 = (cluster ? 0.8 : 0.36) + rnd() * 0.7;
      dummy.scale.set(s2, s2 * (0.45 + rnd() * 0.35), s2);
      dummy.updateMatrix();
      pebbles.setMatrixAt(i, dummy.matrix);
      pebbles.setColorAt(i, tone.setHSL(0.08 + rnd() * 0.05, 0.08 + rnd() * 0.16, 0.62 + rnd() * 0.34));
    }
    pebbles.receiveShadow = currentEffectsLevel > 0;
    pebbles.instanceMatrix.needsUpdate = true;
    tankGroup.add(pebbles);
  }

  // 水面
  const waterGeo = new THREE.PlaneGeometry(TANK.width, TANK.depth, 56, 26);
  waterGeo.rotateX(-Math.PI / 2);
  const waterMat = new THREE.ShaderMaterial({
    vertexShader: SURFACE_VERT, fragmentShader: SURFACE_FRAG, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 }, uNight: { value: 0 }, uSparkle: { value: 1 },
      uMotion: { value: reduceMotion ? 0.15 : 1 },
      uKey: { value: DAY.key.clone() }, uDeep: waterBody.uniforms.uDeep, uShallow: waterBody.uniforms.uShallow, uWaterTex: waterBody.uniforms.uWaterTex,
      uRipples: { value: Array.from({ length: 8 }, () => new THREE.Vector4(0, 0, -100, 0)) }
    }
  });
  const water = new THREE.Mesh(waterGeo, waterMat);
  water.position.set(0, TANK.waterY, 0);
  water.renderOrder = 3;
  tankGroup.add(water);

  // 光柱：几层随深度错开的柔光，和沙面光网来自同一束阳光。
  const shafts = [];
  const shaftGeo = new THREE.PlaneGeometry(TANK.width, TANK.waterY);
  const shaftTint = { value: DAY.caustic.clone() }, shaftStrength = { value: 0.15 }, shaftTime = { value: 0 };
  [[-0.82, 0.13], [-0.18, 0.46], [0.46, 0.79]].forEach(([z, seed], i) => {
    const mesh = new THREE.Mesh(shaftGeo, new THREE.ShaderMaterial({
      vertexShader: PLAIN_VERT, fragmentShader: SHAFT_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uTime: shaftTime, uStrength: shaftStrength, uTint: shaftTint, uTop: { value: TANK.waterY }, uSeed: { value: seed }, uSun: waterBody.uniforms.uSun, uWaterTex: waterBody.uniforms.uWaterTex }
    }));
    mesh.position.set(0, TANK.waterY / 2, z);
    mesh.renderOrder = 4 + i * 0.1;
    mesh.visible = currentEffectsLevel > 0;
    shafts.push(mesh);
    tankGroup.add(mesh);
  });

  const glassTank = createGlassTank(TANK, { quality: geometryQuality });
  const glass = glassTank.group;
  tankGroup.add(glass);

  // ---------------------------------------------------------------- 微粒与气泡
  const pixelSize = { value: 600 };
  const moteCount = (level) => level === 0 ? QUALITY.low.motes : QUALITY.high.motes;
  const moteGeo = new THREE.BufferGeometry();
  {
    const positions = [], seeds = [];
    for (let i = 0; i < QUALITY.high.motes; i += 1) {
      positions.push((Math.random() - 0.5) * TANK.width * 0.94, Math.random() * TANK.waterY, (Math.random() - 0.5) * TANK.depth * 0.82);
      seeds.push(Math.random());
    }
    moteGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    moteGeo.setAttribute('aSeed', new THREE.Float32BufferAttribute(seeds, 1));
    moteGeo.setDrawRange(0, moteCount(currentEffectsLevel));
  }
  const moteMat = new THREE.ShaderMaterial({
    vertexShader: MOTE_VERT, fragmentShader: MOTE_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 }, uTop: { value: TANK.waterY }, uHalf: { value: TANK.width / 2 - 0.05 }, uPixel: pixelSize, uNight: { value: 0 }, uTint: { value: DAY.mote.clone() } }
  });
  const motes = new THREE.Points(moteGeo, moteMat);
  motes.frustumCulled = false;
  tankGroup.add(motes);

  const bubbleGeo = new THREE.BufferGeometry();
  bubbleGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(BUBBLES * 3), 3).setUsage(THREE.DynamicDrawUsage));
  bubbleGeo.setAttribute('aBorn', new THREE.BufferAttribute(new Float32Array(BUBBLES * 3).fill(1e9), 3).setUsage(THREE.DynamicDrawUsage));
  const bubbleMat = new THREE.ShaderMaterial({
    vertexShader: BUBBLE_VERT, fragmentShader: BUBBLE_FRAG, transparent: true, depthWrite: false,
    uniforms: { uTime: { value: 0 }, uTop: { value: TANK.waterY }, uPixel: pixelSize, uTint: { value: new THREE.Color('#eafff8') } }
  });
  const bubbles = new THREE.Points(bubbleGeo, bubbleMat);
  bubbles.frustumCulled = false;
  bubbles.renderOrder = 5;
  tankGroup.add(bubbles);
  let bubbleCursor = 0;
  function addBubbles(x, y, z, count = 1, spread = 0.04) {
    const at = bubbleGeo.getAttribute('position'), born = bubbleGeo.getAttribute('aBorn');
    for (let i = 0; i < count; i += 1) {
      at.setXYZ(bubbleCursor, x + (Math.random() - 0.5) * spread, y, z + (Math.random() - 0.5) * spread);
      born.setXYZ(bubbleCursor, elapsed + i * (0.08 + Math.random() * 0.16), 0.007 + Math.random() * 0.012, Math.random());
      bubbleCursor = (bubbleCursor + 1) % BUBBLES;
    }
    at.needsUpdate = born.needsUpdate = true;
  }

  // ---------------------------------------------------------------- 相机控制
  const cameraState = { yaw: DEFAULT_VIEW.yaw, pitch: DEFAULT_VIEW.pitch, distance: DEFAULT_VIEW.distance, target: new THREE.Vector3(0, DEFAULT_VIEW.targetY, 0) };
  // 画面用的是缓动后的镜头；cameraState 是玩家给出的目标，松手后还有一小段自然的收尾。
  const shown = { yaw: cameraState.yaw, pitch: cameraState.pitch, distance: cameraState.distance };
  let fitScale = 1;
  // Independent framing leaves the player's original orbit untouched.
  let framing='tank', subject=null, subjectSize=0, blend=0, closeZoom=1, pan=0;
  const centre=new THREE.Vector3(0,1.12,0), aim=new THREE.Vector3();
  function setFraming(mode, point=null, size=0) {
    framing=mode;
    subject=point;
    subjectSize=size;
    closeZoom=1; pan=0;
    if(reduceMotion)blend=mode==='tank'?0:1;
    applyCamera(0);
  }
  let tint = WATER_TINTS.default;
  const tintDay = { deep: new THREE.Color(), shallow: new THREE.Color() }, tintNight = { deep: new THREE.Color(), shallow: new THREE.Color() };
  function applyTint() {
    tintDay.deep.set(tint.day[0]); tintDay.shallow.set(tint.day[1]);
    tintNight.deep.set(tint.night[0]); tintNight.shallow.set(tint.night[1]);
  }
  applyTint();

  const LIMITS = { yaw: 0.62, pitchMin: 0.02, pitchMax: 0.62, distMin: 3.4, distMax: 6.6 };
  let night = 0;
  let nightTarget = 0;
  let elapsed = 0;
  let shadowAge = Infinity;
  let rippleCursor = 0;
  function addRipple(x, z, strength = 0.8) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    waterMat.uniforms.uRipples.value[rippleCursor].set(x, z, elapsed, Math.max(0, Math.min(1, strength)));
    rippleCursor = (rippleCursor + 1) % 8;
  }
  let disposed = false;
  let backdropSerial = 0;

  function setBackdrop(pref) {
    if (disposed) return;
    const next = normalizeBackdrop(pref);
    tint = WATER_TINTS[next.presetId] ?? WATER_TINTS.default;
    applyTint();
    applyNight(night);
    const serial = ++backdropSerial;
    const { canvas: wallCanvas, ctx: wallCtx, texture: wallTexture } = backdropSurface;
    if (!wallCtx) return;
    if (next.kind === 'preset') {
      paintPresetBackdrop(next.presetId, wallCtx, wallCanvas.width, wallCanvas.height);
      if (next.presetId === 'default') paintDistantGarden(wallCtx, wallCanvas.width, wallCanvas.height);
      wallTexture.needsUpdate = true;
      return;
    }
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (disposed || serial !== backdropSerial) return;
      if (drawCoverImage(wallCtx, img, wallCanvas.width, wallCanvas.height)) {
        wallTexture.needsUpdate = true;
      }
    };
    img.onerror = () => {
      if (disposed || serial !== backdropSerial) return;
      paintPresetBackdrop('default', wallCtx, wallCanvas.width, wallCanvas.height);
      wallTexture.needsUpdate = true;
    };
    img.src = next.dataUrl;
  }

  function applyCamera(dt=0) {
    const ease = dt > 0 && !reduceMotion ? 1 - Math.exp(-dt * 10) : 1;
    shown.yaw += (cameraState.yaw - shown.yaw) * ease;
    shown.pitch += (cameraState.pitch - shown.pitch) * ease;
    shown.distance += (cameraState.distance - shown.distance) * ease;
    const { yaw, pitch } = shown;
    const d = shown.distance * fitScale;
    const x = Math.sin(yaw) * Math.cos(pitch) * d;
    const y = cameraState.target.y + Math.sin(pitch) * d;
    const z = Math.cos(yaw) * Math.cos(pitch) * d + DEFAULT_VIEW.offsetZ;
    const targetBlend=framing==='tank'?0:1;
    blend=THREE.MathUtils.damp(blend,targetBlend,6,dt);
    if(Math.abs(blend-targetBlend)<0.002)blend=targetBlend;
    const follow=framing==='fish'&&subject;
    // The lens stays in front of the near pane. Portrait crops the sides
    // rather than fitting a landscape tank into a narrow letterbox.
    if(framing!=='tank'){
      const rate=reduceMotion?1:1-Math.exp(-dt*(follow?3.4:2));
      const narrow = !follow && subject && camera.aspect < .92;
      const anchorX = follow ? subject.x : narrow ? subject.x * .88 : 0;
      // 静静看时镜头极缓慢地飘移，前后景错开，水就有了深度；减少动态时保持不动。
      const driftX = reduceMotion || follow ? 0 : Math.sin(elapsed * .052) * .3, driftY = reduceMotion ? 0 : Math.sin(elapsed * .037 + 1) * .045;
      centre.x+= (THREE.MathUtils.clamp(anchorX+pan+driftX,-2.1,2.1)-centre.x)*rate;
      centre.y+= ((follow?THREE.MathUtils.clamp(subject.y,.5,1.95):1.12)+driftY-centre.y)*rate;
      centre.z+= ((follow?subject.z:0)-centre.z)*rate;
    }
    const distance=(follow?Math.max(1.5,subjectSize*1.9,(.6+subjectSize*2.1)/Math.max(.45,camera.aspect)):closeDistance(camera.aspect))*closeZoom;
    const closeZ=Math.max(1.44,centre.z+distance);
    camera.position.set(THREE.MathUtils.lerp(x,centre.x,blend),
      THREE.MathUtils.lerp(y,centre.y+.1,blend),THREE.MathUtils.lerp(z,closeZ,blend));
    aim.copy(cameraState.target).lerp(centre,blend);
    camera.lookAt(aim);
  }
  applyCamera();

  function orbit(dx, dy) {
    if(framing!=='tank'){pan=THREE.MathUtils.clamp(pan-dx*3,-1.74,1.74);return;}
    cameraState.yaw = clamp(cameraState.yaw + dx * 0.85, -LIMITS.yaw, LIMITS.yaw);
    cameraState.pitch = clamp(cameraState.pitch + dy * 0.6, LIMITS.pitchMin, LIMITS.pitchMax);
  }
  function zoom(factor) {
    if(framing!=='tank'){closeZoom=THREE.MathUtils.clamp(closeZoom*factor,.72,1.22);return;}
    cameraState.distance = clamp(cameraState.distance * factor, LIMITS.distMin, LIMITS.distMax);
  }
  function resetCamera() {
    cameraState.yaw = DEFAULT_VIEW.yaw;
    cameraState.pitch = DEFAULT_VIEW.pitch;
    cameraState.distance = DEFAULT_VIEW.distance;
    applyCamera();
  }

  function resize(width, height) {
    if (width < 2 || height < 2) return;
    rendererWidth = Math.round(width);
    rendererHeight = Math.round(height);
    camera.aspect = width / height;
    // Fit every outer corner of the glass at the default view.
    fitScale = tankFitScale(camera.aspect);
    applyCamera();
    camera.updateProjectionMatrix();
    applyResolution();
  }

  function applyResolution() {
    if (rendererWidth < 2 || rendererHeight < 2) return;
    renderer.setPixelRatio(pixelRatioFor(currentEffectsLevel, rendererWidth, rendererHeight, window.devicePixelRatio || 1));
    renderer.setSize(rendererWidth, rendererHeight, false);
    pixelSize.value = canvas.height / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
  }

  function setEffectsLevel(level) {
    const next = Math.max(0, Math.min(2, Math.round(level)));
    if (next === currentEffectsLevel) return false;
    currentEffectsLevel = next;
    applyResolution();
    waterBody.setLevel(next);
    const shadows = currentEffectsLevel > 0;
    renderer.shadowMap.enabled = shadows;
    key.castShadow = shadows;
    const shadowSize = currentEffectsLevel === 2 ? 2048 : 1024;
    if (key.shadow.mapSize.x !== shadowSize) {
      key.shadow.map?.dispose(); key.shadow.map = null;
      key.shadow.mapSize.set(shadowSize,shadowSize);
    }
    shadowAge = Infinity;
    sand.receiveShadow = shadows;
    pebbles.receiveShadow = shadows;
    shafts.forEach((mesh) => { mesh.visible = shadows; });
    moteGeo.setDrawRange(0, moteCount(currentEffectsLevel));
    return true;
  }

  function setNight(on) {
    nightTarget = on ? 1 : 0;
  }

  function applyNight(value) {
    night = value;
    const from = DAY;
    const to = NIGHT;
    const mix = THREE.MathUtils.lerp;
    scene.background.copy(from.bg).lerp(to.bg, value);
    hemi.color.copy(from.hemiSky).lerp(to.hemiSky, value);
    hemi.groundColor.copy(from.hemiGround).lerp(to.hemiGround, value);
    hemi.intensity = mix(from.hemiIntensity, to.hemiIntensity, value);
    key.color.copy(from.key).lerp(to.key, value);
    key.intensity = mix(from.keyIntensity, to.keyIntensity, value);
    fill.color.copy(from.fill).lerp(to.fill, value);
    fill.intensity = mix(from.fillIntensity, to.fillIntensity, value);
    rim.color.copy(from.rim).lerp(to.rim, value);
    rim.intensity = mix(from.rimIntensity, to.rimIntensity, value);
    renderer.toneMappingExposure = mix(from.exposure, to.exposure, value);
    // Reuse preallocated scene colours/uniforms: no canvas redraw, texture
    // upload or vertex-buffer update. Glass retains its existing lifecycle.
    const body = waterBody.uniforms;
    body.uDeep.value.copy(tintDay.deep).lerp(tintNight.deep, value);
    body.uShallow.value.copy(tintDay.shallow).lerp(tintNight.shallow, value);
    body.uMurk.value = mix(0.085, 0.13, value);
    body.uCaustic.value = mix(1, 0.72, value);
    waterMat.uniforms.uNight.value = value;
    waterMat.uniforms.uSparkle.value = mix(1, 0.5, value);
    waterMat.uniforms.uKey.value.copy(from.key).lerp(to.key, value);
    shaftTint.value.copy(from.caustic).lerp(to.caustic, value);
    shaftStrength.value = mix(0.15, 0.17, value);
    wallMat.color.copy(from.wall).lerp(to.wall, value);
    sand.material.color.copy(from.sand).lerp(to.sand, value);
    pebbles.material.color.copy(from.pebbles).lerp(to.pebbles, value);
    contact.material.opacity = mix(0.5, 0.78, value);
    moteMat.uniforms.uTint.value.copy(from.mote).lerp(to.mote, value);
    moteMat.uniforms.uNight.value = value;
    bubbleMat.uniforms.uTint.value.set('#eafff8').lerp(to.mote, value * 0.7);
    glassTank.setNight(value);
  }
  setBackdrop(null);

  function update(dt) {
    elapsed = rewindClock(elapsed + dt, waterMat.uniforms.uRipples.value, bubbleGeo.getAttribute('aBorn'));
    applyCamera(dt);
    if (night !== nightTarget) {
      const step = Math.min(1, dt * 1.6);
      applyNight(night + (nightTarget - night) * step);
      if (Math.abs(nightTarget - night) < 0.01) applyNight(nightTarget);
    }
    const flow = elapsed * (reduceMotion ? 0.3 : 1);
    // 夜里的水更慢
    waterBody.uniforms.uWaterTime.value = flow;
    waterMat.uniforms.uTime.value = elapsed;
    shaftTime.value = flow;
    moteMat.uniforms.uTime.value = flow;
    bubbleMat.uniforms.uTime.value = elapsed;
    // 影子跟着鱼走就够了，不必和画面同频：60 帧时隔帧更新，省掉一半的阴影绘制。
    shadowAge += dt;
    renderer.shadowMap.needsUpdate = currentEffectsLevel > 0 && shadowAge > 0.028;
    if (renderer.shadowMap.needsUpdate) shadowAge = 0;
    renderer.render(scene, camera);
  }

  /** 首帧前把着色器编译好；支持并行编译的浏览器不会卡住界面。 */
  function prepare() {
    return typeof renderer.compileAsync === 'function' ? renderer.compileAsync(scene, camera) : Promise.resolve();
  }

  // Re-render existing transforms/uniforms only. Copy in this same call stack:
  // preserveDrawingBuffer stays false and no update/time/physics step runs here.
  function captureFrame() {
    if (disposed) throw new Error('鱼缸画面已关闭，请重新打开后再拍。');
    if (canvas.width < 1 || canvas.height < 1) throw new Error('鱼缸画面尚未准备好，请稍后再拍。');
    try {
      const context = renderer.getContext();
      if (!context || context.isContextLost()) throw new Error('3D 画面已中断，请恢复画面后再拍。');
      renderer.render(scene, camera);
      if (context.isContextLost()) throw new Error('3D 画面已中断，请恢复画面后再拍。');
      return copyCanvasFrame(canvas);
    } catch (cause) {
      throw new Error('当前 3D 画面无法拍照，请稍后重试。', { cause });
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    const geometries = new Set(), materials = new Set(), textures = new Set([contactTexture]);
    scene.traverse((obj) => {
      if (obj.geometry) geometries.add(obj.geometry);
      if (obj.customDepthMaterial) materials.add(obj.customDepthMaterial);
      const mat = obj.material;
      for (const material of Array.isArray(mat) ? mat : mat ? [mat] : []) {
        materials.add(material);
        Object.values(material).forEach((v) => { if (v && v.isTexture) textures.add(v); });
      }
    });
    textures.forEach(texture => texture.dispose());
    materials.forEach(material => material.dispose());
    geometries.forEach(geometry => geometry.dispose());
    waterBody.dispose();
    const lost = renderer.getContext?.()?.isContextLost?.();
    renderer.dispose();
    if (!lost) renderer.forceContextLoss?.();
  }

  return {
    renderer, scene, camera, tankGroup, sand, glass, water, waterBody,
    settings, cameraState,
    shadeFootprints, setFraming, orbit, zoom, resetCamera, resize, update, prepare, captureFrame, setNight, setBackdrop, setEffectsLevel, dispose, addRipple, addBubbles,
    get elapsed() { return elapsed; },
    get night() { return night; },
    get effectsLevel() { return currentEffectsLevel; }
  };
}

function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
