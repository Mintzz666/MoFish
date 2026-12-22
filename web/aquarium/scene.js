// 3D 鱼缸场景：本机 GPU 实时渲染，无外部模型/贴图/字体/远程资源。
//
// 结构：五块有厚度的无边框玻璃 + 沙底 + 水面，开口向上，相机在缸外前半空间内受限环绕。
// 光影走「柔和主光 + 环境补光 + 接触阴影 + 水面高光 + 水下焦散」的组合，
// 高画质开启阴影贴图与焦散，低画质关闭阴影、降低像素比与粒子数量。
import * as THREE from 'three';
import { createGlassTank, GLASS_THICKNESS } from './glass.js';
import { SCENE_PALETTES, SAND_COLORS, paintTankBackdrop, sandShadeAt } from './scene-palette.js';
import { drawCoverImage, normalizeBackdrop, paintPresetBackdrop } from './backdrop.js';
import { copyCanvasFrame } from '../capture-frame.js';

export const TANK = Object.freeze({
  width: 4.84,
  height: 2.53,
  depth: 2.2,
  waterY: 2.354,
  sandY: 0,
  front: 1.1
});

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

export function sandHeightAt(x, z) {
  return TANK.sandY + Math.sin(x * 1.1 + z * 0.7) * 0.035 + Math.sin(x * 2.3 - z * 1.4) * 0.018 + 0.02;
}

export function tankFitScale(aspect) {
  // Match the default camera's 42° vertical field of view and 0.32 pitch.
  const halfFov = Math.tan(THREE.MathUtils.degToRad(42 / 2));
  const halfWidth = TANK.width / 2 + GLASS_THICKNESS + 0.08;
  const fitDistance = (TANK.depth / 2 + GLASS_THICKNESS
    + halfWidth * 1.06 / (halfFov * Math.max(0.2, aspect))) / Math.cos(0.32);
  return Math.max(1, fitDistance / 5.1);
}

export const QUALITY = {
  high: {
    pixelRatio: 2,
    shadows: true,
    shadowSize: 2048,
    antialias: true,
    caustics: true,
    motes: 140,
    fishSegments: 'high',
    decorDetail: 'high'
  },
  low: {
    pixelRatio: 1,
    shadows: false,
    shadowSize: 512,
    antialias: false,
    caustics: false,
    motes: 46,
    fishSegments: 'low',
    decorDetail: 'low'
  }
};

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

function blobShadowTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  grad.addColorStop(0, 'rgba(12,30,30,0.34)');
  grad.addColorStop(0.55, 'rgba(12,30,30,0.16)');
  grad.addColorStop(1, 'rgba(12,30,30,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(canvas);
}

const WATER_VERT = `
  varying vec3 vWorld;
  varying vec2 vUv;
  uniform float uTime;
  uniform float uMotion;
  uniform vec4 uRipples[8];
  void main() {
    vUv = uv;
    vec4 world = modelMatrix * vec4(position, 1.0);
    float lift = sin(world.x * 2.5 + uTime * 0.8) * cos(world.z * 2.1 - uTime * 0.6) * 0.006;
    for (int i = 0; i < 8; i++) {
      float age = max(0.0, uTime - uRipples[i].z);
      float d = distance(world.xz, uRipples[i].xy);
      lift += sin(d * 22.0 - age * 7.0) * exp(-d * 1.5 - age * 1.1) * uRipples[i].w * 0.012;
    }
    world.y += lift * uMotion;
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const WATER_FRAG = `
  precision highp float;
  varying vec3 vWorld;
  varying vec2 vUv;
  uniform float uTime;
  uniform float uNight;
  uniform vec3 uColor;
  uniform vec3 uKeyColor;
  uniform float uMotion;
  uniform vec4 uRipples[8];
  void main() {
    vec2 p = vWorld.xz * 1.35;
    float t = uTime;
    float rippleLight = 0.0;
    vec2 rippleSlope = vec2(0.0);
    for (int i = 0; i < 8; i++) {
      float age = max(0.0, t - uRipples[i].z);
      vec2 delta = vWorld.xz - uRipples[i].xy;
      float d = length(delta);
      float ring = exp(-pow((d - age * 0.46) * 16.0, 2.0)) * exp(-age * 0.85) * uRipples[i].w;
      rippleLight += ring;
      rippleSlope += delta / max(0.02, d) * ring * 0.18;
    }
    vec3 n = normalize(vec3(
      cos(p.x * 2.2 + t * 0.9) * 0.07 + cos((p.x + p.y) * 3.1 - t * 1.3) * 0.04,
      1.0,
      cos(p.y * 2.6 - t * 0.8) * 0.07 + cos((p.x - p.y) * 2.4 + t * 1.1) * 0.04
    ) + vec3(rippleSlope.x, 0.0, rippleSlope.y) * uMotion);
    vec3 V = normalize(cameraPosition - vWorld);
    float fres = pow(1.0 - clamp(dot(V, n), 0.0, 1.0), 2.2);
    vec3 L = normalize(vec3(0.25, 1.0, 0.4));
    float spec = pow(max(dot(reflect(-L, n), V), 0.0), 64.0);
    vec3 reflected = reflect(-V, n);
    float windowGlow = exp(-pow((reflected.x + reflected.z * 0.3 - 0.25) * 5.0, 2.0)) * smoothstep(0.1, 0.8, reflected.y);
    vec3 col = mix(uColor, vec3(0.95, 0.99, 1.0), clamp(fres * 0.32 + spec * 0.35 + windowGlow * 0.22 + rippleLight * 0.35, 0.0, 0.8));
    col = mix(col, uKeyColor, 0.18);
    float alpha = (0.08 + fres * 0.16 + spec * 0.18 + windowGlow * 0.08 + rippleLight * 0.18) * (1.0 - uNight * 0.28);
    gl_FragColor = vec4(col, alpha);
  }
`;

const CAUSTIC_FRAG = `
  precision highp float;
  varying vec3 vWorld;
  uniform float uTime;
  uniform float uNight;
  uniform vec3 uColor;
  void main() {
    vec2 uv = vWorld.xz;
    float t = uTime;
    float a = sin(uv.x * 6.8 + t * 0.65) * sin(uv.y * 6.0 - t * 0.52);
    float b = sin((uv.x + uv.y) * 4.4 - t * 0.42) * sin((uv.x - uv.y) * 5.1 + t * 0.34);
    float c = smoothstep(0.28, 1.0, a) * 0.6 + smoothstep(0.34, 1.0, b) * 0.4;
    float fade = smoothstep(0.0, 0.55, uv.y + 0.9);
    float alpha = c * 0.115 * (1.0 - uNight * 0.45) * (0.6 + fade * 0.5);
    gl_FragColor = vec4(uColor, alpha);
  }
`;

const SHAFT_FRAG = `
  precision highp float;
  varying vec3 vWorld;
  varying vec2 vUv;
  uniform float uTime;
  uniform float uNight;
  void main() {
    float sway = sin(vUv.x * 3.0 + uTime * 0.25) * 0.06;
    float x = abs(vUv.x - 0.5 + sway);
    float horizontal = smoothstep(0.5, 0.02, x);
    float vertical = smoothstep(0.0, 0.35, vUv.y) * smoothstep(1.0, 0.55, vUv.y);
    float alpha = horizontal * vertical * 0.085 * (1.0 - uNight * 0.48);
    vec3 tint = mix(vec3(1.0, 0.98, 0.90), vec3(0.72, 0.88, 0.98), uNight);
    gl_FragColor = vec4(tint, alpha);
  }
`;

const SIMPLE_VERT = `
  varying vec3 vWorld;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

function makeWaterMaterial(reduceMotion) {
  return new THREE.ShaderMaterial({
    vertexShader: WATER_VERT,
    fragmentShader: WATER_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uNight: { value: 0 },
      uColor: { value: DAY.water.clone() },
      uKeyColor: { value: DAY.key.clone() },
      uMotion: { value: reduceMotion ? 0.12 : 1 },
      uRipples: { value: Array.from({length: 8}, () => new THREE.Vector4(0, 0, -100, 0)) }
    }
  });
}

function makeCausticMaterial() {
  return new THREE.ShaderMaterial({
    vertexShader: SIMPLE_VERT,
    fragmentShader: CAUSTIC_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uNight: { value: 0 },
      uColor: { value: DAY.caustic.clone() }
    }
  });
}

function makeShaftMaterial() {
  return new THREE.ShaderMaterial({
    vertexShader: SIMPLE_VERT,
    fragmentShader: SHAFT_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: { uTime: { value: 0 }, uNight: { value: 0 } }
  });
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
  const pixelRatioCap = (level) => [1, 1.25, 2][level] ?? 2;
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: settings.antialias,
    alpha: false,
    powerPreference,
    preserveDrawingBuffer: false
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, pixelRatioCap(currentEffectsLevel)));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = DAY.exposure;
  renderer.shadowMap.enabled = currentEffectsLevel > 0;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.background = DAY.bg.clone();
  scene.fog = new THREE.FogExp2(DAY.fog.getHex(), 0.046);

  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 80);
  camera.position.set(0, 1.5, 5.1);

  // ---------------------------------------------------------------- 灯光
  const hemi = new THREE.HemisphereLight(DAY.hemiSky.getHex(), DAY.hemiGround.getHex(), DAY.hemiIntensity);
  scene.add(hemi);

  const key = new THREE.DirectionalLight(DAY.key.getHex(), DAY.keyIntensity);
  key.position.set(1.4, 6.2, 3.4);
  key.castShadow = currentEffectsLevel > 0;
  key.shadow.mapSize.set(currentEffectsLevel === 2 ? 2048 : 1024, currentEffectsLevel === 2 ? 2048 : 1024);
  key.shadow.camera.left = -3.2;
  key.shadow.camera.right = 3.2;
  key.shadow.camera.top = 3.0;
  key.shadow.camera.bottom = -0.6;
  key.shadow.camera.near = 0.5;
  key.shadow.camera.far = 14;
  key.shadow.bias = -0.0012;
  key.shadow.radius = 2;
  scene.add(key);

  const fill = new THREE.DirectionalLight(DAY.fill.getHex(), DAY.fillIntensity);
  fill.position.set(-3.2, 2.4, 2.0);
  scene.add(fill);

  const rim = new THREE.PointLight(DAY.key.getHex(), DAY.rimIntensity, 9, 2);
  rim.position.set(0, 2.6, -0.8);
  scene.add(rim);

  // ---------------------------------------------------------------- 缸体
  const tankGroup = new THREE.Group();
  scene.add(tankGroup);

  const backdropSurface = createBackdropSurface();
  const wallMat = new THREE.MeshBasicMaterial({
    map: backdropSurface.texture,
    color: DAY.wall,
    toneMapped: false,
    side: THREE.DoubleSide
  });
  const backWall = new THREE.Mesh(new THREE.PlaneGeometry(TANK.width, TANK.height), wallMat);
  backWall.position.set(0, TANK.height / 2, -TANK.depth / 2 - GLASS_THICKNESS - 0.015);
  tankGroup.add(backWall);

  // Sample the adjacent edge of the existing backdrop on the inside of each
  // pane. From outside the tank the glass must remain transparent.
  const sideTint = new THREE.MeshBasicMaterial({
    map: backdropSurface.texture, transparent: true, opacity: .68,
    depthWrite: false, toneMapped: false, fog: false
  });
  for (const sign of [-1, 1]) {
    const g = new THREE.PlaneGeometry(TANK.depth, TANK.waterY);
    const uv = g.getAttribute('uv');
    for (let i=0; i<uv.count; i++) {
      const u=uv.getX(i);
      uv.setXY(i, sign<0 ? (1-u)*.19 : 1-u*.19, uv.getY(i)*TANK.waterY/TANK.height);
    }
    const reflection = new THREE.Mesh(g, sideTint);
    reflection.position.set(sign*TANK.width/2, TANK.waterY/2, 0);
    reflection.rotation.y = -sign * Math.PI / 2;
    reflection.renderOrder = -1;
    tankGroup.add(reflection);
  }

  // 沙面：轻微起伏，顶点色做深浅过渡，接收阴影。
  const sandGeo = new THREE.PlaneGeometry(TANK.width, TANK.depth, 48, 26);
  sandGeo.rotateX(-Math.PI / 2);
  const sandPos = sandGeo.getAttribute('position');
  const sandColors = [];
  const cSand = new THREE.Color(SAND_COLORS.light);
  const cSandDeep = new THREE.Color(SAND_COLORS.shade);
  const sandColor = new THREE.Color();
  for (let i = 0; i < sandPos.count; i += 1) {
    const x = sandPos.getX(i);
    const z = sandPos.getZ(i);
    sandPos.setY(i, sandHeightAt(x, z) - TANK.sandY);
    const shade = sandShadeAt(x / TANK.width + 0.5, z / TANK.depth + 0.5);
    sandColor.copy(cSand).lerp(cSandDeep, shade);
    sandColors.push(sandColor.r, sandColor.g, sandColor.b);
  }
  sandGeo.setAttribute('color', new THREE.Float32BufferAttribute(sandColors, 3));
  sandGeo.computeVertexNormals();
  const sand = new THREE.Mesh(sandGeo, new THREE.MeshStandardMaterial({
    color: DAY.sand, vertexColors: true, roughness: 0.96, metalness: 0
  }));
  sand.receiveShadow = currentEffectsLevel > 0;
  sand.position.set(0, TANK.sandY, 0);
  sand.userData.kind = 'sand';
  tankGroup.add(sand);

  // Bake contact shade into the existing floor grid only after a layout
  // change. This also anchors plants when dynamic shadows are switched off.
  const sandAttribute = sandGeo.getAttribute('color');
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
    const shade = new Float32Array(sandPos.count);
    for (const [cx,cz,r] of footprints) {
      for (let i=0; i<sandPos.count; i++) {
        const dx=sandPos.getX(i)-cx, dz=sandPos.getZ(i)-cz;
        const weight=1-(dx*dx+dz*dz)/(r*r*1.8);
        if (weight>0) shade[i]=Math.max(shade[i],weight*weight);
      }
    }
    for (let i=0; i<shade.length; i++) {
      const k=1-.47*shade[i];
      sandAttribute.setXYZ(i,sandColors[i*3]*k,sandColors[i*3+1]*k,sandColors[i*3+2]*k);
    }
    sandAttribute.needsUpdate = true;
  }

  // 沙面碎卵石：固定种子，刷新/切换画质都保持同一批（不进入存档，也不影响操作）
  let pebbles = null;
  {
    let seed = 90210;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const count = settings.caustics ? 46 : 22;
    const geo = new THREE.DodecahedronGeometry(0.028, 0);
    const mat = new THREE.MeshStandardMaterial({ color: DAY.pebbles, roughness: 0.95, metalness: 0, flatShading: true, vertexColors: false });
    pebbles = new THREE.InstancedMesh(geo, mat, count);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < count; i += 1) {
      const px = (rnd() - 0.5) * TANK.width * 0.92;
      const pz = (rnd() - 0.5) * TANK.depth * 0.9;
      dummy.position.set(px, sandHeightAt(px, pz) + 0.006, pz);
      dummy.rotation.set(rnd() * 3, rnd() * 3, rnd() * 3);
      const s2 = 0.5 + rnd() * 1.2;
      dummy.scale.set(s2, s2 * (0.45 + rnd() * 0.35), s2);
      dummy.updateMatrix();
      pebbles.setMatrixAt(i, dummy.matrix);
    }
    pebbles.receiveShadow = currentEffectsLevel > 0;
    pebbles.instanceMatrix.needsUpdate = true;
    tankGroup.add(pebbles);
  }

  // 水面
  const waterGeo = new THREE.PlaneGeometry(TANK.width, TANK.depth, settings.shadows ? 40 : 16, settings.shadows ? 20 : 8);
  waterGeo.rotateX(-Math.PI / 2);
  const waterMat = makeWaterMaterial(reduceMotion);
  const water = new THREE.Mesh(waterGeo, waterMat);
  water.position.set(0, TANK.waterY, 0);
  water.renderOrder = 3;
  tankGroup.add(water);

  // 水下焦散：贴沙面的加色平面，用极轻的图案暗示光斑（不做昂贵流体）。
  let caustics = null;
  {
    const geo = new THREE.PlaneGeometry(TANK.width * 0.98, TANK.depth * 0.98, 1, 1);
    geo.rotateX(-Math.PI / 2);
    caustics = new THREE.Mesh(geo, makeCausticMaterial());
    caustics.position.set(0, TANK.sandY + 0.09, 0);
    caustics.renderOrder = 2;
    caustics.visible = currentEffectsLevel > 0;
    tankGroup.add(caustics);
  }

  // 光柱：几片从水面斜向下的柔和渐变，夜间自动变暗。
  const shafts = [];
  const shaftMats = [];
  const shaftPositions = new WeakMap();
  const shaftCount = 3;
  for (let i = 0; i < shaftCount; i += 1) {
    const mat = makeShaftMaterial();
    shaftMats.push(mat);
    const geo = new THREE.PlaneGeometry(0.9 + i * 0.22, TANK.height * 1.15, 1, 1);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(-1.1 + i * 1.05, TANK.height * 0.48, -0.25 + i * 0.12);
    mesh.rotation.z = 0.18 - i * 0.08;
    mesh.renderOrder = 4;
    mesh.visible = currentEffectsLevel > 0;
    shaftPositions.set(mesh, { baseX: mesh.position.x, phase: i * 1.7 });
    shafts.push(mesh);
    tankGroup.add(mesh);
  }

  const glassTank = createGlassTank(TANK, { quality: geometryQuality });
  const glass = glassTank.group;
  tankGroup.add(glass);


  // ---------------------------------------------------------------- 微粒
  const moteCapacity = 140;
  let activeMoteCount = currentEffectsLevel === 0 ? 46 : moteCapacity;
  const motePositions = new Float32Array(moteCapacity * 3);
  const moteSeeds = new Float32Array(moteCapacity);
  for (let i = 0; i < moteCapacity; i += 1) {
    motePositions[i * 3] = (Math.random() - 0.5) * TANK.width * 0.94;
    motePositions[i * 3 + 1] = 0.15 + Math.random() * (TANK.height - 0.4);
    motePositions[i * 3 + 2] = (Math.random() - 0.5) * TANK.depth * 0.8;
    moteSeeds[i] = Math.random() * 100;
  }
  const moteGeo = new THREE.BufferGeometry();
  moteGeo.setAttribute('position', new THREE.Float32BufferAttribute(motePositions, 3));
  moteGeo.setDrawRange(0, activeMoteCount);
  const moteMat = new THREE.PointsMaterial({
    color: DAY.mote, size: 0.016, transparent: true, opacity: 0.5,
    depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true
  });
  const motes = new THREE.Points(moteGeo, moteMat);
  tankGroup.add(motes);

  const shadowTex = blobShadowTexture();
  const blobMat = new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, opacity: 0.62, depthWrite: false });

  // ---------------------------------------------------------------- 相机控制
  const cameraState = { yaw: 0, pitch: 0.32, distance: 5.1, target: new THREE.Vector3(0, 0.98, 0) };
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
  const themeTint=new THREE.Color(0xffffff);
  const accents = {default:0xffffff,mist:0xd6f2e5,dawn:0xffdaac,deep:0x8dd5ef,paper:0xffecd0};

  const LIMITS = { yaw: 0.62, pitchMin: 0.02, pitchMax: 0.62, distMin: 3.6, distMax: 7.2 };
  let night = 0;
  let nightTarget = 0;
  let elapsed = 0;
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
    themeTint.setHex(accents[next.presetId]??0xffffff);
    applyNight(night);
    const serial = ++backdropSerial;
    const { canvas: wallCanvas, ctx: wallCtx, texture: wallTexture } = backdropSurface;
    if (!wallCtx) return;
    if (next.kind === 'preset') {
      paintPresetBackdrop(next.presetId, wallCtx, wallCanvas.width, wallCanvas.height);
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
    const yaw = cameraState.yaw;
    const pitch = cameraState.pitch;
    const d = cameraState.distance * fitScale;
    const x = Math.sin(yaw) * Math.cos(pitch) * d;
    const y = cameraState.target.y + Math.sin(pitch) * d;
    const z = Math.cos(yaw) * Math.cos(pitch) * d + 0.15;
    const targetBlend=framing==='tank'?0:1;
    blend=THREE.MathUtils.damp(blend,targetBlend,6,dt);
    if(Math.abs(blend-targetBlend)<0.002)blend=targetBlend;
    const follow=framing==='fish'&&subject;
    // The lens stays in front of the near pane. Portrait crops the sides
    // rather than fitting a landscape tank into a narrow letterbox.
    if(framing!=='tank'){
      const rate=reduceMotion?1:1-Math.exp(-dt*(follow?5.5:2.3));
      const narrow = !follow && subject && camera.aspect < .92;
      const anchorX = follow ? subject.x : narrow ? subject.x * .88 : 0;
      centre.x+= (THREE.MathUtils.clamp(anchorX+pan,-2.1,2.1)-centre.x)*rate;
      centre.y+= ((follow?THREE.MathUtils.clamp(subject.y,.45,2.0):1.1)-centre.y)*rate;
      centre.z+= ((follow?subject.z:0)-centre.z)*rate;
    }
    const distance=(follow?Math.max(1.35,subjectSize*1.65,(.55+subjectSize*1.85)/Math.max(.45,camera.aspect)):Math.min(3.35,4.85/Math.max(1.6,camera.aspect)))*closeZoom;
    const closeZ=Math.max(1.44,centre.z+distance);
    camera.position.set(THREE.MathUtils.lerp(x,centre.x,blend),
      THREE.MathUtils.lerp(y,centre.y+.16,blend),THREE.MathUtils.lerp(z,closeZ,blend));
    aim.copy(cameraState.target).lerp(centre,blend);
    camera.lookAt(aim);
    scene.fog.density=THREE.MathUtils.lerp(.046/fitScale,.042,blend);
  }
  applyCamera();

  function orbit(dx, dy) {
    if(framing!=='tank'){pan=THREE.MathUtils.clamp(pan-dx*3,-1.74,1.74);return;}
    cameraState.yaw = clamp(cameraState.yaw + dx * 0.85, -LIMITS.yaw, LIMITS.yaw);
    cameraState.pitch = clamp(cameraState.pitch + dy * 0.6, LIMITS.pitchMin, LIMITS.pitchMax);
    applyCamera();
  }
  function zoom(factor) {
    if(framing!=='tank'){closeZoom=THREE.MathUtils.clamp(closeZoom*factor,.78,1.22);return;}
    cameraState.distance = clamp(cameraState.distance * factor, LIMITS.distMin, LIMITS.distMax);
    applyCamera();
  }
  function resetCamera() {
    cameraState.yaw = 0;
    cameraState.pitch = 0.32;
    cameraState.distance = 5.1;
    applyCamera();
  }

  function resize(width, height) {
    if (width < 2 || height < 2) return;
    rendererWidth = Math.round(width);
    rendererHeight = Math.round(height);
    camera.aspect = width / height;
    // Fit the nearest front rim, rather than a plane through the tank centre.
    // Otherwise portrait screens clip both glass corners despite fitting fish.
    fitScale = tankFitScale(camera.aspect);
    scene.fog.density = 0.046 / fitScale;
    applyCamera();
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
  }

  function setEffectsLevel(level) {
    const next = Math.max(0, Math.min(2, Math.round(level)));
    if (next === currentEffectsLevel) return false;
    currentEffectsLevel = next;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, pixelRatioCap(currentEffectsLevel)));
    if (rendererWidth >= 2 && rendererHeight >= 2) renderer.setSize(rendererWidth, rendererHeight, false);
    const shadows = currentEffectsLevel > 0;
    renderer.shadowMap.enabled = shadows;
    key.castShadow = shadows;
    const shadowSize = currentEffectsLevel === 2 ? 2048 : 1024;
    if (key.shadow.mapSize.x !== shadowSize) {
      key.shadow.map?.dispose(); key.shadow.map = null;
      key.shadow.mapSize.set(shadowSize,shadowSize);
    }
    sand.receiveShadow = shadows;
    pebbles.receiveShadow = shadows;
    caustics.visible = shadows;
    shafts.forEach((mesh) => { mesh.visible = shadows; });
    activeMoteCount = currentEffectsLevel === 0 ? 46 : moteCapacity;
    moteGeo.setDrawRange(0, activeMoteCount);
    return true;
  }

  function setNight(on) {
    nightTarget = on ? 1 : 0;
  }

  function applyNight(value) {
    night = value;
    const from = DAY;
    const to = NIGHT;
    scene.background.copy(from.bg).lerp(to.bg, value);
    scene.fog.color.copy(from.fog).lerp(to.fog, value);
    hemi.color.copy(from.hemiSky).lerp(to.hemiSky, value);
    hemi.groundColor.copy(from.hemiGround).lerp(to.hemiGround, value);
    hemi.intensity = THREE.MathUtils.lerp(from.hemiIntensity, to.hemiIntensity, value);
    key.color.copy(from.key).lerp(to.key, value);
    key.intensity = THREE.MathUtils.lerp(from.keyIntensity, to.keyIntensity, value);
    fill.color.copy(from.fill).lerp(to.fill, value);
    fill.intensity = THREE.MathUtils.lerp(from.fillIntensity, to.fillIntensity, value);
    rim.color.copy(from.key).lerp(to.key, value);
    rim.intensity = THREE.MathUtils.lerp(from.rimIntensity, to.rimIntensity, value);
    renderer.toneMappingExposure = THREE.MathUtils.lerp(from.exposure, to.exposure, value);
    // Reuse preallocated scene colours/uniforms: no canvas redraw, texture
    // upload or vertex-buffer update. Glass retains its existing lifecycle.
    waterMat.uniforms.uNight.value = value;
    waterMat.uniforms.uColor.value.copy(from.water).lerp(to.water, value);
    waterMat.uniforms.uKeyColor.value.copy(from.key).lerp(to.key, value);
    caustics.material.uniforms.uNight.value = value;
    caustics.material.uniforms.uColor.value.copy(from.caustic).lerp(to.caustic, value);
    for (const mat of shaftMats) mat.uniforms.uNight.value = value;
    wallMat.color.copy(from.wall).lerp(to.wall, value);
    sideTint.color.copy(wallMat.color).lerp(themeTint, .12);
    sand.material.color.copy(from.sand).lerp(to.sand, value);
    pebbles.material.color.copy(from.pebbles).lerp(to.pebbles, value);
    moteMat.color.copy(from.mote).lerp(to.mote, value);
    moteMat.opacity = 0.5 - value * 0.14;
    const strength=1-value*.63;
    scene.fog.color.lerp(themeTint,.16*strength);
    key.color.lerp(themeTint,.25*strength);
    sand.material.color.lerp(themeTint,.20*strength);
    waterMat.uniforms.uColor.value.lerp(themeTint,.24*strength);
    glassTank.setNight(value);
  }
  applyNight(0);

  function update(dt, time) {
    elapsed = time;
    if(framing!=='tank'||blend>0)applyCamera(dt);
    if (night !== nightTarget) {
      const step = Math.min(1, dt * 1.6);
      applyNight(night + (nightTarget - night) * step);
      if (Math.abs(nightTarget - night) < 0.01) applyNight(nightTarget);
    }
    waterMat.uniforms.uTime.value = time;
    if (caustics) caustics.material.uniforms.uTime.value = time;
    shaftMats.forEach((m) => { m.uniforms.uTime.value = time; });
    shafts.forEach((mesh) => {
      const info = shaftPositions.get(mesh);
      mesh.position.x = info.baseX + Math.sin(time * 0.22 + info.phase) * 0.12;
    });
    // 微粒缓慢漂浮
    const pos = moteGeo.getAttribute('position');
    for (let i = 0; i < activeMoteCount; i += 1) {
      const seed = moteSeeds[i];
      pos.setY(i, pos.getY(i) + dt * (0.018 + (i % 5) * 0.006));
      if (pos.getY(i) > TANK.height - 0.15) pos.setY(i, 0.12);
      pos.setX(i, pos.getX(i) + Math.sin(time * 0.3 + seed) * dt * 0.012);
    }
    pos.needsUpdate = true;
    renderer.render(scene, camera);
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
    const geometries = new Set(), materials = new Set(), textures = new Set();
    scene.traverse((obj) => {
      if (obj.geometry) geometries.add(obj.geometry);
      const mat = obj.material;
      for (const material of Array.isArray(mat) ? mat : mat ? [mat] : []) {
        materials.add(material);
        Object.values(material).forEach((v) => { if (v && v.isTexture) textures.add(v); });
      }
    });
    textures.add(shadowTex);
    textures.forEach(texture => texture.dispose());
    materials.forEach(material => material.dispose());
    geometries.forEach(geometry => geometry.dispose());
    renderer.dispose();
    renderer.forceContextLoss?.();
  }

  return {
    renderer, scene, camera, tankGroup, sand, glass, water, caustics,
    blobMaterial: blobMat, shadowTexture: shadowTex,
    settings, cameraState,
    shadeFootprints, setFraming, orbit, zoom, resetCamera, resize, update, captureFrame, setNight, setBackdrop, setEffectsLevel, dispose, addRipple,
    get elapsed() { return elapsed; },
    get night() { return night; },
    get effectsLevel() { return currentEffectsLevel; }
  };
}

function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
