// 3D 鱼缸场景：本机 GPU 实时渲染，无外部模型/贴图/字体/远程资源。
//
// 窗口就是鱼缸：前玻璃贴着窗口边缘，水面以上是空气（工具栏就放在那里），水面以下是一整片水。
// 光只有一个来源：阳光（夜里是月光）穿过水面。它同时决定影子、水下光网、光柱和水色，
// 具体着色在 underwater.js，取景在 frame.js；本文件负责地形、水面、浮游物和把它们组装起来。
// 效果档只改变像素密度、阴影、光网与粒子数量，不改变几何和存档坐标。
import * as THREE from 'three';
import { createPane } from './pane.js';
import { createRig, frustum } from './frame.js';
import { SCENE_PALETTES, SAND_COLORS, WATER_TINTS, paintDistantGarden, roomColor, sandShadeAt } from './scene-palette.js';
import { drawCoverImage, normalizeBackdrop, paintPresetBackdrop } from './backdrop.js';
import { BEAM, BUBBLE_FRAG, BUBBLE_VERT, MOTE_FRAG, MOTE_VERT, PLAIN_VERT, SHAFT_FRAG, SURFACE_FRAG, SURFACE_VERT } from './scene-shaders.js';
import { copyCanvasFrame } from '../capture-frame.js';
import { createWater, submerge } from './underwater.js';
import { TANK, sandHeightAt } from './tank.js';

export { TANK, sandHeightAt };

// 画面里看得到的水比鱼能游到的更宽：没有侧壁和墙角，两边慢慢化进水色里。
const REACH = 4.4;
const BACK = -TANK.depth / 2 - 0.06;
const OVERHEAD = 1.5;    // 背板高出水面的倍数，见 backWall
const PHOTO_WIDTH = 6.5; // 背景图按这个宽度铺，默认视角刚好看全；再往两侧是镜像，不露边

/** 点哪里，食物就落到哪里：点在沙面上就落在那一处，点在水里就从那一列的水面撒下来。 */
export function feedingPoint(camera, u, v, level = TANK.waterY) {
  const { ray } = (() => { const caster = new THREE.Raycaster(); caster.setFromCamera(new THREE.Vector2(2 * u - 1, 1 - 2 * v), camera); return caster; })();
  const xLimit = TANK.width / 2 - 0.2, zLimit = TANK.depth / 2 - 0.23;
  const floor = ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.1), new THREE.Vector3());
  const point = floor && Math.abs(floor.z) <= TANK.depth / 2 ? floor
    : ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), 0), new THREE.Vector3()) || new THREE.Vector3();
  return new THREE.Vector3(clamp(point.x, -xLimit, xLimit), level - 0.04, clamp(point.z, -zLimit, zLimit));
}

export const QUALITY = {
  high: { antialias: true, caustics: true, motes: 110, fishSegments: 'high', decorDetail: 'high' },
  low: { antialias: false, caustics: false, motes: 50, fishSegments: 'low', decorDetail: 'low' }
};

// 清晰度按「总像素预算」分配，而不是一刀切的倍率：手机上可以画得很细，
// 大屏全窗观赏时自动收敛，发热与窗口大小脱钩。
const PIXEL_BUDGET = [0.9e6, 3.2e6, 5.2e6];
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
  canvas.width = 1280;
  canvas.height = 640;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.MirroredRepeatWrapping;
  return { canvas, ctx: canvas.getContext('2d'), texture };
}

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

/** 沙床：比鱼缸宽，两侧一直铺进水色里；前沿留一条剖面，手机上缩小看整缸时才看得到。 */
function sandGeometry() {
  const cols = 104, rows = 32, depth = TANK.front - BACK, stride = cols + 1;
  const top = new THREE.PlaneGeometry(REACH * 2, depth, cols, rows);
  top.rotateX(-Math.PI / 2);
  top.translate(0, 0, (TANK.front + BACK) / 2);
  const source = top.getAttribute('position');
  const positions = [], colors = [], indices = [...top.index.array];
  const light = new THREE.Color(SAND_COLORS.light), dark = new THREE.Color(SAND_COLORS.shade), soil = new THREE.Color(SAND_COLORS.soil), color = new THREE.Color();
  for (let i = 0; i < source.count; i += 1) {
    const x = source.getX(i), z = source.getZ(i);
    positions.push(x, sandHeightAt(x, z), z);
    color.copy(light).lerp(dark, sandShadeAt(x / TANK.width + 0.5, (z - BACK) / depth));
    colors.push(color.r, color.g, color.b);
  }
  let previous = -1;
  for (let i = 0; i <= cols; i += 1) {
    const at = (rows * stride + i) * 3, base = positions.length / 3;
    positions.push(positions[at], positions[at + 1], positions[at + 2], positions[at], -0.1, positions[at + 2]);
    color.copy(dark).lerp(soil, 0.3);
    colors.push(color.r, color.g, color.b, soil.r, soil.g, soil.b);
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
export function createTankScene({ canvas, quality = 'high', initialNight = false, reduceMotion = false, effectsLevel, powerPreference = 'default', air = 52, onSurface }) {
  const settings = QUALITY[quality === 'low' ? 'low' : 'high'];
  let currentEffectsLevel = Number.isInteger(effectsLevel) ? clamp(effectsLevel, 0, 2) : quality === 'low' ? 0 : 2;
  let rendererWidth = 0, rendererHeight = 0, airHeight = air;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: settings.antialias, alpha: false, powerPreference, preserveDrawingBuffer: false });
  renderer.setPixelRatio(pixelRatioFor(currentEffectsLevel, canvas.clientWidth || 800, canvas.clientHeight || 480, window.devicePixelRatio || 1));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  // ACES 会把鲜亮的像素颜色压灰；Neutral 保留原色，只收高光。
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = DAY.exposure;
  renderer.shadowMap.enabled = currentEffectsLevel > 0;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false; // 由 update() 决定何时重画影子

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(roomColor('default', 0));
  const camera = new THREE.PerspectiveCamera(30, 1, 0.5, 40);
  const rig = createRig({ reduceMotion, onSurface });

  // ---------------------------------------------------------------- 灯光
  const hemi = new THREE.HemisphereLight(DAY.hemiSky.getHex(), DAY.hemiGround.getHex(), DAY.hemiIntensity);
  scene.add(hemi);
  const key = new THREE.DirectionalLight(DAY.key.getHex(), DAY.keyIntensity);
  key.position.set(-1.7, 7.2, 2.7);
  key.castShadow = currentEffectsLevel > 0;
  key.shadow.mapSize.setScalar(currentEffectsLevel === 2 ? 2048 : 1024);
  key.shadow.bias = -0.0008;
  key.shadow.normalBias = 0.012;
  key.shadow.radius = 4;
  scene.add(key);
  const fill = new THREE.DirectionalLight(DAY.fill.getHex(), DAY.fillIntensity);
  fill.position.set(3.0, 1.8, 4.2);
  scene.add(fill);
  // 从后上方勾一道边，让鱼从背景里「站」出来
  const rim = new THREE.DirectionalLight(DAY.rim.getHex(), DAY.rimIntensity);
  rim.position.set(0.6, 3.4, -3.4);
  scene.add(rim);

  /** 影子的取景框刚好包住这缸水：水深变了就重新量一次。 */
  let shadowLevel = 0;
  function fitShadow(level) {
    if (Math.abs(level - shadowLevel) < 0.12) return;
    shadowLevel = level;
    const cam = key.shadow.camera;
    const view = new THREE.Matrix4().lookAt(key.position, new THREE.Vector3(), new THREE.Vector3(0, 1, 0)).setPosition(key.position).invert();
    const box = new THREE.Box3(), corner = new THREE.Vector3();
    for (const x of [-TANK.width / 2 - 0.1, TANK.width / 2 + 0.1]) for (const y of [-0.05, level]) for (const z of [BACK, TANK.front]) box.expandByPoint(corner.set(x, y, z).applyMatrix4(view));
    cam.left = box.min.x; cam.right = box.max.x; cam.bottom = box.min.y; cam.top = box.max.y;
    cam.near = Math.max(0.1, -box.max.z - 0.3); cam.far = -box.min.z + 0.4;
    cam.updateProjectionMatrix();
  }

  // ---------------------------------------------------------------- 水与背板
  const tankGroup = new THREE.Group();
  scene.add(tankGroup);
  const waterBody = createWater({ waterY: rig.fit.level, frontZ: TANK.front, level: currentEffectsLevel });
  waterBody.uniforms.uSun.value.set(key.position.x / key.position.y, key.position.z / key.position.y);

  const backdropSurface = createBackdropSurface();
  // 光柱：最远的一层直接画在背板上，近处的一层隔着水叠在鱼和造景前后。
  const beam = { uBeamTime: { value: 0 }, uBeamPower: { value: 0.1 }, uBeamTint: { value: DAY.caustic.clone() } };
  const wallMat = submerge(new THREE.MeshBasicMaterial({ map: backdropSurface.texture, color: DAY.wall, toneMapped: false, dithering: true }), waterBody, {
    key: 'wall', lit: false, uniforms: beam, fragmentPars: `uniform float uBeamTime; uniform float uBeamPower; uniform vec3 uBeamTint; ${BEAM}`,
    glow: 'gl_FragColor.rgb += linearToOutputTexel( vec4( uBeamTint, 1.0 ) ).rgb * mofishBeam( vMofishWorld, 0.13, uBeamTime ) * mofishBeamFade( vMofishWorld ) * uBeamPower;'
  });
  const wallGeo = new THREE.PlaneGeometry(1, 1);
  const wallUv = wallGeo.getAttribute('uv');
  // 背板比水面更高：从水下斜着望上去，水面尽头接着的仍是同一片亮光
  for (let i = 0; i < wallUv.count; i += 1) wallUv.setXY(i, (wallUv.getX(i) - 0.5) * (REACH * 2 / PHOTO_WIDTH) + 0.5, wallUv.getY(i) * OVERHEAD);
  const backWall = new THREE.Mesh(wallGeo, wallMat);
  backWall.position.z = BACK - 0.01;
  tankGroup.add(backWall);

  // 沙面：轻微起伏与缓坡，顶点色做深浅过渡，着色器补上细沙颗粒；越远越融进水色，看不到硬邦邦的墙根。
  const { geometry: sandGeo, topCount } = sandGeometry();
  const sandPos = sandGeo.getAttribute('position');
  const horizon = { value: new THREE.Color('#a9cdd2') };
  const sand = new THREE.Mesh(sandGeo, submerge(new THREE.MeshStandardMaterial({
    color: DAY.sand, vertexColors: true, roughness: 0.98, metalness: 0, dithering: true
  }), waterBody, {
    key: 'sand', caustic: 0.5, uniforms: { uHorizon: horizon }, fragmentPars: 'uniform vec3 uHorizon;',
    albedo: `
      float mofishGrain = texture2D(uWaterTex, vMofishLocal.xz * 1.3).g + texture2D(uWaterTex, vMofishLocal.xz * 5.1 + 0.37).g;
      float mofishSpeck = texture2D(uWaterTex, vMofishLocal.xz * 13.7 + 0.13).g;
      diffuseColor.rgb *= 0.9 + 0.1 * mofishGrain;
      diffuseColor.rgb *= 1.0 - 0.13 * smoothstep(0.58, 0.72, mofishSpeck) + 0.06 * smoothstep(0.42, 0.3, mofishSpeck);`,
    finish: `
      float mofishFar = smoothstep( -0.05, ${BACK.toFixed(2)}, vMofishWorld.z );
      float mofishWide = smoothstep( 2.5, 4.2, abs( vMofishWorld.x ) );
      gl_FragColor.rgb = mix( gl_FragColor.rgb, uHorizon, max( mofishFar * mofishFar * 0.82, mofishWide * 0.7 ) );`
  }));
  sand.receiveShadow = currentEffectsLevel > 0;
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
      footprints.push([position.x, position.z, clamp((max.x - min.x + max.z - min.z) * 0.3 * scale.x, 0.13, 0.52)]);
    }
    const signature = JSON.stringify(footprints);
    if (previousFootprints === signature) return;
    previousFootprints = signature;
    const shade = new Float32Array(topCount);
    for (const [cx, cz, r] of footprints) {
      for (let i = 0; i < topCount; i += 1) {
        const dx = sandPos.getX(i) - cx, dz = sandPos.getZ(i) - cz;
        const weight = 1 - (dx * dx + dz * dz) / (r * r * 1.8);
        if (weight > 0) shade[i] = Math.max(shade[i], weight * weight);
      }
    }
    for (let i = 0; i < shade.length; i += 1) {
      const k = 1 - 0.5 * shade[i];
      sandAttribute.setXYZ(i, sandColors[i * 3] * k, sandColors[i * 3 + 1] * k, sandColors[i * 3 + 2] * k);
    }
    sandAttribute.needsUpdate = true;
  }

  // 沙面碎卵石：固定种子，刷新/切换画质都保持同一批（不进入存档，也不影响操作）
  const pebbles = (() => {
    let seed = 90210;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const count = settings.caustics ? 64 : 26;
    const mat = submerge(new THREE.MeshStandardMaterial({ color: DAY.pebbles, roughness: 0.92, metalness: 0 }), waterBody, { key: 'pebble' });
    const mesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.02, 1), mat, count);
    const dummy = new THREE.Object3D(), tone = new THREE.Color();
    let cx = 0, cz = 0;
    for (let i = 0; i < count; i += 1) { // 成小堆散落，而不是均匀撒开
      const lead = i % 7 === 0;
      const px = (rnd() - 0.5) * TANK.width * 1.1, pz = (rnd() - 0.5) * TANK.depth * 0.86;
      if (lead) { cx = px; cz = pz; }
      const x = lead ? px : cx + (rnd() - 0.5) * 0.4;
      const z = clamp(lead ? pz : cz + (rnd() - 0.5) * 0.26, BACK + 0.1, TANK.front - 0.08);
      dummy.position.set(x, sandHeightAt(x, z) + 0.002, z);
      dummy.rotation.set(rnd() * 3, rnd() * 3, rnd() * 3);
      const s = (lead ? 0.8 : 0.32) + rnd() * 0.6;
      dummy.scale.set(s, s * (0.5 + rnd() * 0.3), s);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, tone.setHSL(0.08 + rnd() * 0.05, 0.05 + rnd() * 0.12, 0.55 + rnd() * 0.34));
    }
    mesh.receiveShadow = currentEffectsLevel > 0;
    mesh.instanceMatrix.needsUpdate = true;
    return mesh;
  })();
  tankGroup.add(pebbles);

  // 水面
  const waterGeo = new THREE.PlaneGeometry(REACH * 2, TANK.front - BACK, 84, 26);
  waterGeo.rotateX(-Math.PI / 2);
  waterGeo.translate(0, 0, (TANK.front + BACK) / 2);
  const waterMat = new THREE.ShaderMaterial({
    vertexShader: SURFACE_VERT, fragmentShader: SURFACE_FRAG, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 }, uSparkle: { value: 1 }, uTank: waterBody.uniforms.uTank,
      uMotion: { value: reduceMotion ? 0.15 : 1 },
      uKey: { value: DAY.key.clone() }, uSheen: { value: new THREE.Color('#ffffff') }, uShallow: waterBody.uniforms.uShallow, uWaterTex: waterBody.uniforms.uWaterTex,
      uRipples: { value: Array.from({ length: 8 }, () => new THREE.Vector4(0, 0, -100, 0)) }
    }
  });
  const water = new THREE.Mesh(waterGeo, waterMat);
  water.renderOrder = 3;
  tankGroup.add(water);

  const { uTank, uSun, uWaterTex } = waterBody.uniforms;
  const shafts = new THREE.Mesh(new THREE.PlaneGeometry(REACH * 2, 1), new THREE.ShaderMaterial({
    vertexShader: PLAIN_VERT, fragmentShader: SHAFT_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { ...beam, uTank, uSun, uWaterTex }
  }));
  shafts.position.z = 0.25;
  shafts.renderOrder = 4;
  shafts.visible = currentEffectsLevel > 0;
  tankGroup.add(shafts);

  const pane = createPane({ reduceMotion });
  tankGroup.add(pane.group);

  // ---------------------------------------------------------------- 微粒与气泡
  const pixelSize = { value: 600 }, surfaceAt = { value: rig.fit.level };
  const moteCount = (level) => level === 0 ? QUALITY.low.motes : QUALITY.high.motes;
  const moteGeo = new THREE.BufferGeometry();
  {
    const positions = [], seeds = [];
    for (let i = 0; i < QUALITY.high.motes; i += 1) {
      positions.push((Math.random() - 0.5) * TANK.width * 1.2, Math.random() * 4, (Math.random() - 0.5) * TANK.depth * 0.86);
      seeds.push(Math.random());
    }
    moteGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    moteGeo.setAttribute('aSeed', new THREE.Float32BufferAttribute(seeds, 1));
    moteGeo.setDrawRange(0, moteCount(currentEffectsLevel));
  }
  const moteMat = new THREE.ShaderMaterial({
    vertexShader: MOTE_VERT, fragmentShader: MOTE_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 }, uTop: surfaceAt, uHalf: { value: TANK.width * 0.62 }, uPixel: pixelSize, uNight: { value: 0 }, uTint: { value: DAY.mote.clone() } }
  });
  const motes = new THREE.Points(moteGeo, moteMat);
  motes.frustumCulled = false;
  motes.renderOrder = 5;
  tankGroup.add(motes);

  const bubbleGeo = new THREE.BufferGeometry();
  bubbleGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(BUBBLES * 3), 3).setUsage(THREE.DynamicDrawUsage));
  bubbleGeo.setAttribute('aBorn', new THREE.BufferAttribute(new Float32Array(BUBBLES * 3).fill(1e9), 3).setUsage(THREE.DynamicDrawUsage));
  const bubbleMat = new THREE.ShaderMaterial({
    vertexShader: BUBBLE_VERT, fragmentShader: BUBBLE_FRAG, transparent: true, depthWrite: false,
    uniforms: { uTime: { value: 0 }, uTop: surfaceAt, uPixel: pixelSize, uTint: { value: new THREE.Color('#f4ffff') } }
  });
  const bubbles = new THREE.Points(bubbleGeo, bubbleMat);
  bubbles.frustumCulled = false;
  bubbles.renderOrder = 5;
  tankGroup.add(bubbles);
  let bubbleCursor = 0;
  function addBubbles(x, y, z, count = 1, spread = 0.03) {
    const at = bubbleGeo.getAttribute('position'), born = bubbleGeo.getAttribute('aBorn');
    for (let i = 0; i < count; i += 1) {
      at.setXYZ(bubbleCursor, x + (Math.random() - 0.5) * spread, y, z + (Math.random() - 0.5) * spread);
      born.setXYZ(bubbleCursor, elapsed + i * (0.08 + Math.random() * 0.16), 0.004 + Math.random() * 0.007, Math.random());
      bubbleCursor = (bubbleCursor + 1) % BUBBLES;
    }
    at.needsUpdate = born.needsUpdate = true;
  }

  // ---------------------------------------------------------------- 状态
  let tint = WATER_TINTS.default;
  const shades = { deepDay: new THREE.Color(), shallowDay: new THREE.Color(), deepNight: new THREE.Color(), shallowNight: new THREE.Color(), roomDay: new THREE.Color(), roomNight: new THREE.Color() };
  function applyTint() {
    shades.deepDay.set(tint.day[0]); shades.shallowDay.set(tint.day[1]);
    shades.deepNight.set(tint.night[0]); shades.shallowNight.set(tint.night[1]);
    shades.roomDay.set(tint.room[0]); shades.roomNight.set(tint.room[1]);
  }
  applyTint();
  // 重开和切换画面时直接沿用当前灯光，之后开关灯才需要渐变。
  let night = initialNight ? 1 : 0, nightTarget = night;
  let elapsed = 0, shadowAge = Infinity, rippleCursor = 0, disposed = false, backdropSerial = 0;
  function addRipple(x, z, strength = 0.8) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    waterMat.uniforms.uRipples.value[rippleCursor].set(x, z, elapsed, clamp(strength, 0, 1));
    rippleCursor = (rippleCursor + 1) % 8;
  }

  function setBackdrop(pref) {
    if (disposed) return;
    const next = normalizeBackdrop(pref);
    tint = WATER_TINTS[next.presetId] ?? WATER_TINTS.default;
    applyTint();
    applyNight(night);
    const serial = ++backdropSerial;
    const { canvas: wallCanvas, ctx, texture } = backdropSurface;
    if (!ctx) return;
    if (next.kind === 'preset') {
      paintPresetBackdrop(next.presetId, ctx, wallCanvas.width, wallCanvas.height);
      if (next.presetId === 'default') paintDistantGarden(ctx, wallCanvas.width, wallCanvas.height);
      texture.needsUpdate = true;
      return;
    }
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (disposed || serial !== backdropSerial) return;
      if (drawCoverImage(ctx, img, wallCanvas.width, wallCanvas.height)) texture.needsUpdate = true;
    };
    img.onerror = () => {
      if (disposed || serial !== backdropSerial) return;
      paintPresetBackdrop('default', ctx, wallCanvas.width, wallCanvas.height);
      texture.needsUpdate = true;
    };
    img.src = next.dataUrl;
  }

  // ---------------------------------------------------------------- 镜头
  let shownFrame = rig.step(0, 0);
  function applyFrame(dt = 0) {
    const frame = shownFrame = rig.step(dt, elapsed);
    const { eye, level } = frame, { left, right, top, bottom } = frustum(frame, camera.near);
    camera.position.set(eye.x, eye.y, eye.z);
    camera.projectionMatrix.makePerspective(left, right, top, bottom, camera.near, camera.far);
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    camera.updateMatrixWorld();
    pixelSize.value = canvas.height * frame.distance / (frame.top - frame.bottom);
    waterBody.uniforms.uTank.value.x = level;
    surfaceAt.value = level;
    water.position.y = level;
    backWall.scale.set(REACH * 2, level * OVERHEAD, 1);
    backWall.position.y = level * OVERHEAD / 2;
    const lit = Math.min(level, 3.3); // 再深光柱已经淡尽，不必铺到底
    shafts.scale.y = lit; shafts.position.y = level - lit / 2;
    pane.layout(frame);
    fitShadow(level);
  }

  /** nextAir 是工具栏的像素高度：水面就画在它下面。 */
  function resize(width, height, nextAir = airHeight) {
    if (width < 2 || height < 2) return;
    airHeight = nextAir;
    rendererWidth = Math.round(width);
    rendererHeight = Math.round(height);
    rig.resize(width, height, airHeight);
    applyResolution();
    applyFrame(0);
  }

  function applyResolution() {
    if (rendererWidth < 2 || rendererHeight < 2) return;
    renderer.setPixelRatio(pixelRatioFor(currentEffectsLevel, rendererWidth, rendererHeight, window.devicePixelRatio || 1));
    renderer.setSize(rendererWidth, rendererHeight, false);
  }

  function setEffectsLevel(level) {
    const next = clamp(Math.round(level), 0, 2);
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
      key.shadow.mapSize.set(shadowSize, shadowSize);
    }
    shadowAge = Infinity;
    sand.receiveShadow = shadows;
    pebbles.receiveShadow = shadows;
    shafts.visible = shadows;
    moteGeo.setDrawRange(0, moteCount(currentEffectsLevel));
    return true;
  }

  function setNight(on) { nightTarget = on ? 1 : 0; }

  const roomNow = new THREE.Color(), scratch = new THREE.Color();
  function applyNight(value) {
    night = value;
    const mix = THREE.MathUtils.lerp;
    hemi.color.copy(DAY.hemiSky).lerp(NIGHT.hemiSky, value);
    hemi.groundColor.copy(DAY.hemiGround).lerp(NIGHT.hemiGround, value);
    hemi.intensity = mix(DAY.hemiIntensity, NIGHT.hemiIntensity, value);
    key.color.copy(DAY.key).lerp(NIGHT.key, value);
    key.intensity = mix(DAY.keyIntensity, NIGHT.keyIntensity, value);
    fill.color.copy(DAY.fill).lerp(NIGHT.fill, value);
    fill.intensity = mix(DAY.fillIntensity, NIGHT.fillIntensity, value);
    rim.color.copy(DAY.rim).lerp(NIGHT.rim, value);
    rim.intensity = mix(DAY.rimIntensity, NIGHT.rimIntensity, value);
    renderer.toneMappingExposure = mix(DAY.exposure, NIGHT.exposure, value);
    // Reuse preallocated scene colours/uniforms: no canvas redraw, texture
    // upload or vertex-buffer update.
    const body = waterBody.uniforms;
    body.uDeep.value.copy(shades.deepDay).lerp(shades.deepNight, value);
    body.uShallow.value.copy(shades.shallowDay).lerp(shades.shallowNight, value);
    body.uMurk.value = mix(0.13, 0.17, value);
    body.uCaustic.value = mix(1, 0.7, value);
    horizon.value.copy(body.uDeep.value).lerp(body.uShallow.value, 0.3);
    // 望上去的那片银光：清水时接近白，深海里跟着暗下来
    waterMat.uniforms.uSheen.value.set('#ffffff').lerp(shades.shallowDay, 1 - Math.min(1, shades.shallowDay.g * 1.35)).lerp(scratch.copy(shades.shallowNight).multiplyScalar(2.1), value);
    waterMat.uniforms.uSparkle.value = mix(1, 0.5, value);
    waterMat.uniforms.uKey.value.copy(DAY.key).lerp(NIGHT.key, value);
    beam.uBeamTint.value.copy(DAY.caustic).lerp(NIGHT.caustic, value);
    wallMat.color.copy(DAY.wall).lerp(NIGHT.wall, value);
    sand.material.color.copy(DAY.sand).lerp(NIGHT.sand, value);
    pebbles.material.color.copy(DAY.pebbles).lerp(NIGHT.pebbles, value);
    moteMat.uniforms.uTint.value.copy(DAY.mote).lerp(NIGHT.mote, value);
    moteMat.uniforms.uNight.value = value;
    bubbleMat.uniforms.uTint.value.set('#f4ffff').lerp(NIGHT.mote, value * 0.7);
    // 水下保留渐变，水面以上是透明工具栏的底色，和文字、窗口标题栏一起切换。
    roomNow.copy(nightTarget ? shades.roomNight : shades.roomDay);
    scene.background.copy(roomNow);
    pane.setLight({ roomColor: roomNow, glint: scratch.copy(DAY.glint).lerp(NIGHT.glint, value), under: body.uDeep.value, night: value });
  }
  setBackdrop(null);

  function update(dt) {
    elapsed = rewindClock(elapsed + dt, waterMat.uniforms.uRipples.value, bubbleGeo.getAttribute('aBorn'));
    applyFrame(dt);
    if (night !== nightTarget) {
      const step = Math.min(1, dt * 1.6);
      applyNight(night + (nightTarget - night) * step);
      if (Math.abs(nightTarget - night) < 0.01) applyNight(nightTarget);
    }
    const flow = elapsed * (reduceMotion ? 0.3 : 1);
    waterBody.uniforms.uWaterTime.value = flow;
    waterMat.uniforms.uTime.value = elapsed;
    beam.uBeamTime.value = flow;
    moteMat.uniforms.uTime.value = flow;
    bubbleMat.uniforms.uTime.value = elapsed;
    pane.setTime(flow);
    // 影子跟着鱼走就够了，不必和画面同频：60 帧时隔帧更新，省掉一半的阴影绘制。
    shadowAge += dt;
    renderer.shadowMap.needsUpdate = currentEffectsLevel > 0 && shadowAge > 0.028;
    if (renderer.shadowMap.needsUpdate) shadowAge = 0;
    renderer.render(scene, camera);
  }

  /**
   * 现场画一组小样：借用这块画布的一角逐个画、逐个拷走，最后马上把鱼缸画回来。
   * 全程在同一个任务里完成，屏幕上看不到中间过程，也不用再开第二个 3D 环境。
   */
  function renderTiles(items, make, discard, { width = 264, height = 212 } = {}) {
    if (disposed || !items.length || canvas.width < width || canvas.height < height) return {};
    const studio = new THREE.Scene(), lens = new THREE.PerspectiveCamera(16, width / height, 0.1, 60);
    // 底子是一片浅水色。自己铺一块、用完就释放；交给 scene.background 的话，渲染器会一直留着它。
    const paper = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      vertexShader: 'varying float vUp; void main() { vUp = uv.y; gl_Position = vec4( position.xy, 1.0, 1.0 ); }',
      fragmentShader: 'varying float vUp; void main() { gl_FragColor = vec4( mix( vec3( 0.776, 0.886, 0.902 ), vec3( 0.933, 0.973, 0.973 ), vUp ), 1.0 ); }',
      depthTest: false, depthWrite: false
    }));
    paper.frustumCulled = false;
    paper.renderOrder = -1;
    studio.add(paper);
    const sun = new THREE.DirectionalLight('#fff6e6', 2.8), side = new THREE.DirectionalLight('#dfeef2', 0.8);
    sun.position.set(-2.4, 5, 3.6); side.position.set(3, 1.5, 3);
    studio.add(sun, side, new THREE.HemisphereLight('#f6fcfd', '#c8c0b0', 1.7));
    const clear = createWater({ waterY: 0.01, frontZ: 100, level: 1 }); // 清水：只借它的纹理，不带雾和光网
    clear.uniforms.uMurk.value = 0; clear.uniforms.uCaustic.value = 0; clear.uniforms.uAbsorb.value.setRGB(0, 0, 0);
    const out = document.createElement('canvas'), ctx = out.getContext('2d'), images = {};
    out.width = width; out.height = height;
    const ratio = renderer.getPixelRatio(), shadows = renderer.shadowMap.enabled, exposure = renderer.toneMappingExposure;
    const box = new THREE.Box3(), size = new THREE.Vector3(), middle = new THREE.Vector3();
    renderer.shadowMap.enabled = false;
    renderer.toneMappingExposure = DAY.exposure;
    renderer.setScissorTest(true);
    renderer.setViewport(0, 0, width / ratio, height / ratio);
    renderer.setScissor(0, 0, width / ratio, height / ratio);
    try {
      for (const item of items) {
        const model = make(item, clear);
        studio.add(model);
        box.setFromObject(model).getSize(size);
        box.getCenter(middle);
        const reach = Math.max(size.y * 0.5, size.x * 0.5 / lens.aspect) / Math.tan(THREE.MathUtils.degToRad(lens.fov / 2)) * 1.2 + size.z * 0.5;
        lens.position.set(middle.x, middle.y + reach * 0.2, middle.z + reach * 0.98);
        lens.lookAt(middle);
        renderer.render(studio, lens);
        ctx.drawImage(canvas, 0, canvas.height - height, width, height, 0, 0, width, height);
        images[item.id] = out.toDataURL('image/webp', 0.9);
        studio.remove(model);
        discard(model);
      }
    } finally {
      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, rendererWidth, rendererHeight);
      renderer.shadowMap.enabled = shadows;
      renderer.toneMappingExposure = exposure;
      paper.geometry.dispose(); paper.material.dispose(); clear.dispose();
      renderer.render(scene, camera);
    }
    return images;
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
    const geometries = new Set(), materials = new Set(), textures = new Set();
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
    renderer, scene, camera, tankGroup, sand, water, waterBody, pane, rig, settings,
    shadeFootprints, resize, update, prepare, captureFrame, renderTiles, setNight, setBackdrop, setEffectsLevel, dispose, addRipple, addBubbles,
    setFraming: rig.setMode, pan: rig.pan, zoom: rig.zoom, hover: rig.hover, raise: rig.raise, resetCamera: rig.reset,
    get frame() { return shownFrame; },
    get level() { return shownFrame.level; },
    get elapsed() { return elapsed; },
    get night() { return night; },
    get effectsLevel() { return currentEffectsLevel; }
  };
}

function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
