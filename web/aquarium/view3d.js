// 3D 视图：把领域状态（fish/decor）映射成场景对象，并处理相机、选取、布景拖拽与喂食。
//
// 分工：
// - 状态（鱼的成长/名字/造景变换）只由 app.js 修改；本文件只读状态并调用回调报告交互。
// - 每帧只更新 uniform / transform，不重建几何；只有阶段变化或换 seed 才重建单个对象。
// - 所有 GPU 资源都能通过 dispose() 释放，供画质切换、2D 降级和页面卸载时使用。
import * as THREE from 'three';
import { TANK, QUALITY, createTankScene, sandHeightAt, feedingPoint } from './scene.js';
import { createFishMesh, disposeFish } from './fish.js';
import { createDecorMesh, disposeDecor } from './decor.js';
import { FISH_TYPE_BY_ID, DECOR_KINDS } from '../catalog.js';
import { fishAppearance, decorAppearance, fishSizeFactor, stageOf, temperament } from '../model.js';
import { advanceMotion, damp } from './motion.js';
import { createSwimmer, stepSwimmer, setMood, beckon, familiarity } from './swim.js';
import { createRenderPolicy } from '../render-policy.js';

const MAX_FOOD = 40;
const TAU = Math.PI * 2;
// 手指比小鱼粗得多：没有精确点中时，这个像素范围内最近的鱼也算点到。
const PICK_RADIUS = { touch: 34, pen: 22, mouse: 14 };

const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const worldFromNormalized = (x, z) => ({
  x: (x - 0.5) * TANK.width * 0.9,
  z: (z - 0.5) * TANK.depth * 0.82
});
// 住得越满，每条鱼的观感体型略收一点，十二条也游得开；不影响存档里的成长。
const crowding = (count) => 1 - 0.15 * clamp((count - 4) / 8, 0, 1);

export function createView3D({
  canvas,
  quality = 'high',
  night = false,
  backdrop = null,
  onEat = () => {},
  placeFood = () => false,
  wheelZooms = () => true,
  onWheelPassed = () => {},
  onPickFish = () => {},
  onPickDecor = () => {},
  onDecorMove = () => {},
  onDecorCancel = () => {},
  onDecorCommit = () => {},
  onError = () => {},
  onFeed = () => {},
  reduceMotion = false,
  canFeed = () => true
}) {
  const initialQuality = ['auto', 'low', 'high'].includes(quality) ? quality : 'high';
  const qualityKey = 'high'; // Geometry stays stable across effect-only quality changes.
  let currentQuality = initialQuality;
  const renderPolicy = createRenderPolicy();
  renderPolicy.setQualityPolicy(initialQuality);
  const listenerController = new AbortController();
  let scene3d = null;
  let disposed = false;
  let contextLost = false;
  let paused = false;
  let state = null;
  const agents = new Map();
  const decorNodes = new Map();
  const foodPool = [];
  const foods = [];
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const clock = { last: 0, time: 0 };
  let swimmers = [];
  let obstacles = [];
  let ready = false;            // 着色器编译完成前不画，避免第一帧卡住整个页面
  let preparing = null;
  let pearlAt = 0;
  let selection = null;         // 选中的造景 id
  let selectionRing = null;
  let highlightedNode = null;
  let mode = 'view';            // 'view' | 'decor'
  let playMode = false;
  let playPoint = null;
  let playPointerActive = false;
  let playTouchPointerId = null;
  let foodMesh = null;
  let foodDummy = new THREE.Object3D();
  let animationHandle = null;
  let dragState = null;
  let pointers = new Map();
  let lastPinch = 0;
  let nightTarget = night;
  let currentBackdrop = backdrop;
  let following=null, closeAnchor=null;
  function frameView(mode,id) {
    following=mode==='fish'&&agents.has(id)?id:null;
    // Portrait crops most of the tank. Keep a resident in the loose shot
    // without inheriting a previous tight follow or changing the saved orbit.
    closeAnchor = mode==='close' && !reduceMotion ? [...agents.values()].sort((a,b)=>
      Math.abs(a.group.position.x)-Math.abs(b.group.position.x))[0]?.id : null;
    const subject=agents.get(following || closeAnchor);
    scene3d?.setFraming(following?'fish':mode==='tank'?'tank':'close',subject?.group.position,subject?.visualScale);
    notifyInteraction();
  }
  let needsResize = true;
  let requestedVisible = true;
  let appliedEffectsLevel = -1;

  const now = () => globalThis.performance?.now?.() ?? Date.now();

  function settings() {
    const level = renderPolicy.effectsLevel;
    return {
      ...QUALITY[qualityKey],
      shadows: level > 0,
      caustics: level > 0
    };
  }

  function applyEffectsLevel() {
    const level = renderPolicy.effectsLevel;
    if (appliedEffectsLevel === level) return;
    appliedEffectsLevel = level;
    scene3d?.setEffectsLevel(level);
    const shadows = level > 0;
    agents.forEach((agent) => {
      setFishCastShadow(agent, shadows);
    });
    decorNodes.forEach((node) => {
      const mesh = node.group.userData.mesh;
      if (mesh) {
        mesh.castShadow = shadows && node.item.kind !== 'plant';
        mesh.receiveShadow = shadows;
      }
    });
  }

  function setFishCastShadow(agent, enabled) {
    for (const mesh of agent.group.children) if (mesh.isMesh) mesh.castShadow = enabled;
    if (agent.group.children[0]) agent.group.children[0].receiveShadow = enabled;
  }

  function setQualityPolicy(policy) {
    renderPolicy.setQualityPolicy(policy);
    currentQuality = renderPolicy.performanceInfo.policy;
    applyEffectsLevel();
  }

  function setActivity(activity = {}) {
    if (Object.hasOwn(activity, 'visible')) requestedVisible = Boolean(activity.visible);
    renderPolicy.setActivity({
      visible: requestedVisible && !paused && !disposed,
      ...(Object.hasOwn(activity, 'interacting') ? { interacting: activity.interacting } : {}),
      ...(Object.hasOwn(activity, 'watching') ? { watching: activity.watching } : {})
    });
    if (requestedVisible && !paused && !disposed) start();
    else stop();
  }

  function notifyInteraction() {
    renderPolicy.notifyInteraction();
  }

  // ---------------------------------------------------------------- 初始化
  function init() {
    scene3d = createTankScene({ canvas, quality: qualityKey, reduceMotion, effectsLevel: renderPolicy.effectsLevel,
      powerPreference: initialQuality === 'high' ? 'high-performance' : 'low-power' });
    appliedEffectsLevel = renderPolicy.effectsLevel;
    scene3d.setNight(nightTarget ? 1 : 0);
    if (currentBackdrop) scene3d.setBackdrop(currentBackdrop);
    scene3d.resize(canvas.clientWidth || 800, canvas.clientHeight || 480);

    const foodGeo = new THREE.IcosahedronGeometry(0.017, 0);
    const foodMat = new THREE.MeshStandardMaterial({ color: '#e8b56a', roughness: 0.8, emissive: '#8a5a22', emissiveIntensity: 0.35 });
    foodMesh = new THREE.InstancedMesh(foodGeo, foodMat, MAX_FOOD);
    foodMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    foodMesh.count = 0;
    foodMesh.frustumCulled = false;
    scene3d.tankGroup.add(foodMesh);

    selectionRing = createSelectionRing();
    scene3d.tankGroup.add(selectionRing);

    start();
  }

  /** 选中圈是一条贴着沙面起伏的细带，不随物件变大而变粗，也不会盖住鱼。 */
  function createSelectionRing() {
    const steps = 72;
    const geometry = new THREE.BufferGeometry();
    const index = [];
    for (let i = 0; i < steps; i += 1) {
      const a = i * 3, b = ((i + 1) % steps) * 3;
      index.push(a, a + 1, b + 1, a, b + 1, b, a + 1, a + 2, b + 2, a + 1, b + 2, b + 1);
    }
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(steps * 9), 3));
    const alpha = new Float32Array(steps * 12).fill(1);
    for (let i = 0; i < steps * 3; i += 1) alpha[i * 4 + 3] = i % 3 === 0 ? 0.95 : i % 3 === 1 ? 0.55 : 0; // 内缘清楚、外缘化开
    geometry.setAttribute('color', new THREE.BufferAttribute(alpha, 4));
    geometry.setIndex(index);
    const ring = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: '#ffd873', vertexColors: true, transparent: true, side: THREE.DoubleSide, depthWrite: false, depthTest: false, toneMapped: false }));
    ring.frustumCulled = false;
    ring.renderOrder = 2;
    ring.visible = false;
    ring.userData.steps = steps;
    return ring;
  }

  function layoutSelectionRing(x, z, radius) {
    const { steps } = selectionRing.userData;
    const position = selectionRing.geometry.getAttribute('position');
    const halfX = TANK.width / 2 - 0.02, halfZ = TANK.depth / 2 - 0.02;
    for (let i = 0; i < steps; i += 1) {
      const angle = i / steps * TAU;
      [0, 0.02, 0.075].forEach((extra, k) => {
        const px = clamp(x + Math.cos(angle) * (radius + extra), -halfX, halfX), pz = clamp(z + Math.sin(angle) * (radius + extra), -halfZ, halfZ);
        position.setXYZ(i * 3 + k, px, sandHeightAt(px, pz) + 0.014, pz);
      });
    }
    position.needsUpdate = true;
  }

  function onContextLost(event) {
    event.preventDefault();
    contextLost = true;
    stop();
    onError('context-lost');
  }

  // ---------------------------------------------------------------- 状态同步
  function setState(next, { rebuildDecor = false } = {}) {
    state = next;
    if (!scene3d) return;
    syncFish(next.fish);
    if((following&&!agents.has(following)) || (closeAnchor&&!agents.has(closeAnchor)))frameView('close');
    syncDecor(next.decor, { rebuild: rebuildDecor });
    if (selection && !next.decor.some((d) => d.id === selection)) selectDecor(null);
    updateSelectionRing();
  }

  function syncFish(fishList) {
    const seen = new Set();
    const crowd = crowding(fishList.length);
    fishList.forEach((fish, index) => {
      seen.add(fish.id);
      const type = FISH_TYPE_BY_ID[fish.species] || FISH_TYPE_BY_ID.sunset;
      const appearance = fishAppearance(fish);
      const stageIndex = stageOf(fish.growth).index;
      // Keep the smallest fry legible while preserving monotonic growth through adulthood.
      // 高身的鱼（罗扇、月光银）按体高再收一点，成年后也不会顶满水层。
      const size = type.body.len * appearance.lenScale * (.27 + 1.27 * fishSizeFactor(fish.growth)) * crowd * (1 - .16 * clamp((type.body.depth - .55) / .4, 0, 1));
      let agent = agents.get(fish.id);
      if (!agent) {
        agent = createAgent(fish, type, appearance, stageIndex, size, index, fishList.length);
        agents.set(fish.id, agent);
        scene3d.tankGroup.add(agent.group);
      } else if (agent.stageIndex !== stageIndex || agent.typeId !== type.id || agent.fish.look?.seed !== fish.look?.seed) {
        rebuildAgentMesh(agent, fish, type, appearance, stageIndex);
      }
      agent.fish = fish;
      agent.targetSize = size;
      const { swimmer } = agent;
      swimmer.type = type;
      swimmer.traits = temperament(fish);
      swimmer.meals = fish.meals;
      swimmer.baseSpeed = type.motion.speed * (.6 + .24 * swimmer.traits.pace) * appearance.tempo;
      swimmer.tempo = appearance.tempo;
    });
    for (const [id, agent] of agents) {
      if (!seen.has(id)) {
        disposeFish(agent.group);
        scene3d.tankGroup.remove(agent.group);
        agents.delete(id);
      }
    }
    swimmers = [...agents.values()].map((agent) => agent.swimmer);
  }

  function createAgent(fish, type, appearance, stageIndex, size, index, total) {
    const group = createFishMesh(type, appearance, fish.growth, settings().fishSegments, scene3d.waterBody ?? null);
    group.rotation.order = 'YZX'; // 先侧倾，再俯仰，最后转向：抬头永远是朝自己的前方抬
    group.userData.fishId = fish.id;
    // 初始就铺开：沿缸宽均匀分布，深浅/高度按序错开，避免一开局挤成一团
    const spread = TANK.width * 0.74;
    const slot = total <= 1 ? 0.5 : index / (total - 1);
    const x = -spread / 2 + slot * spread + (Math.random() - 0.5) * 0.25;
    const z = ((index * 0.618) % 1 - 0.5) * TANK.depth * 0.6;
    const y = sandHeightAt(x, z) + 0.4 + type.motion.depthBias * (TANK.waterY - 1.1) + ((index % 3) - 1) * 0.12;
    const swimmer = createSwimmer({
      id: fish.id, type, traits: temperament(fish), size, x, y, z,
      yaw: (x > 0 ? Math.PI : 0) + (Math.random() - 0.5) * 0.5, phase: appearance.phase, meals: fish.meals
    });
    const agent = { id: fish.id, group, typeId: type.id, stageIndex, fish, swimmer, targetSize: size, visualScale: size };
    setFishCastShadow(agent, renderPolicy.effectsLevel > 0);
    poseFish(agent);
    return agent;
  }

  function rebuildAgentMesh(agent, fish, type, appearance, stageIndex) {
    disposeFish(agent.group);
    // disposeFish 会清空 group 的子对象，但保留 group 本身与其变换。
    const fresh = createFishMesh(type, appearance, fish.growth, settings().fishSegments, scene3d.waterBody ?? null);
    while (fresh.children.length) agent.group.add(fresh.children[0]);
    agent.group.userData = fresh.userData;
    agent.group.userData.fishId = fish.id;
    setFishCastShadow(agent, renderPolicy.effectsLevel > 0);
    agent.stageIndex = stageIndex;
    agent.typeId = type.id;
    poseFish(agent);
  }

  function syncDecor(decorList, { rebuild = false } = {}) {
    const seen = new Set();
    decorList.forEach((item) => {
      seen.add(item.id);
      let node = decorNodes.get(item.id);
      const key = `${item.kind}:${item.type}:${item.seed}:${qualityKey}`;
      if (!node) {
        node = createDecorNode(item, key);
        decorNodes.set(item.id, node);
        scene3d.tankGroup.add(node.group);
      } else if (node.key !== key || rebuild) {
        disposeDecor(node.group);
        scene3d.tankGroup.remove(node.group);
        node = createDecorNode(item, key);
        decorNodes.set(item.id, node);
        scene3d.tankGroup.add(node.group);
      }
      node.item = item;
      applyDecorTransform(node, item);
    });
    for (const [id, node] of decorNodes) {
      if (!seen.has(id)) {
        disposeDecor(node.group);
        scene3d.tankGroup.remove(node.group);
        decorNodes.delete(id);
      }
    }
    scene3d.shadeFootprints?.(decorNodes.values());
    obstacles = [...decorNodes.values()].map(({ group, item }) => {
      const box = group.userData.geometry.boundingBox, scale = group.scale.x;
      const height = (box.max.y - box.min.y) * scale;
      return {
        id: item.id, kind: item.kind, type: item.type, solid: item.kind !== 'plant',
        x: group.position.x + (box.max.x + box.min.x) / 2 * scale, z: group.position.z + (box.max.z + box.min.z) / 2 * scale,
        radius: Math.max(box.max.x - box.min.x, box.max.z - box.min.z) * 0.5 * scale * (item.kind === 'wood' ? 0.62 : 0.86),
        top: group.position.y + box.min.y * scale + height, height
      };
    });
  }

  function createDecorNode(item, key) {
    const appearance = decorAppearance(item.kind, item.type, item.seed);
    const group = createDecorMesh(appearance, { quality: settings().decorDetail, water: scene3d.waterBody ?? null });
    group.userData.decorId = item.id;
    group.userData.appearance = appearance;
    const mesh = group.userData.mesh;
    if (mesh) {
      mesh.castShadow = settings().shadows && item.kind !== 'plant';
      mesh.receiveShadow = settings().shadows;
    }
    // Low effects use the sand's ambient shading. Never allocate a one-off blob
    // only for objects created after an automatic tier change.
    return { group, key, item };
  }

  function applyDecorTransform(node, item) {
    const world = worldFromNormalized(item.x, item.z);
    node.group.position.set(world.x, 0, world.z);
    node.group.rotation.y = Math.PI * 2 - item.rot;
    const appearance = node.group.userData.appearance;
    node.group.scale.setScalar(item.scale * (appearance?.scaleJitter ?? 1));
    const geometry = node.group.userData.geometry;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    // 沙面有起伏；让实际几何底部贴合当地沙面，避免矮石头被整个埋住。
    node.group.position.y = sandHeightAt(world.x, world.z) - geometry.boundingBox.min.y * node.group.scale.y;
  }

  // ---------------------------------------------------------------- 选中
  function selectDecor(id) {
    selection = id;
    updateSelectionRing();
  }

  function updateSelectionRing() {
    if (!selectionRing) return;
    const node = selection ? decorNodes.get(selection) : null;
    // 选中效果只留在视图材料中，不写入外观 seed 或云端存档。
    // 换造型/画质会重建 node，因此也要恢复旧材料并高亮新材料。
    if (highlightedNode !== node) {
      if (highlightedNode) {
        const material = highlightedNode.group.userData.material;
        material.emissive.copy(highlightedNode.selectionEmissive);
        material.emissiveIntensity = highlightedNode.selectionIntensity;
      }
      highlightedNode = node;
      if (node) {
        const material = node.group.userData.material;
        node.selectionEmissive = material.emissive.clone();
        node.selectionIntensity = material.emissiveIntensity;
        material.emissive.set('#8c6b2c');
        material.emissiveIntensity = 0.65;
      }
    }
    if (!node) {
      selectionRing.visible = false;
      return;
    }
    const geometry = node.group.userData.geometry;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    const box = geometry.boundingBox;
    const radius = Math.hypot(Math.max(Math.abs(box.min.x), Math.abs(box.max.x)), Math.max(Math.abs(box.min.z), Math.abs(box.max.z))) * node.group.scale.x + 0.05;
    // 水草的叶子会向外弯很多：圈住根部即可，不必把整片叶幅都圈进去
    const base = node.item.kind === 'plant' ? radius * 0.52 : node.item.kind === 'wood' ? radius * 0.72 : radius * 0.86;
    layoutSelectionRing(node.group.position.x, node.group.position.z, clamp(base, 0.16, 0.8));
    selectionRing.visible = true;
  }

  // ---------------------------------------------------------------- 食物
  function spawnFood(x, z, count = 5) {
    if (canFeed() === false) return false;
    notifyInteraction();
    addFood(x, z, count);
    return true;
  }

  function addFood(x, z, count) {
    for (let i = 0; i < count; i += 1) {
      if (foods.length >= MAX_FOOD) foods.shift();
      foods.push({
        x: clamp(x + (Math.random() - 0.5) * 0.34, -TANK.width / 2 + 0.15, TANK.width / 2 - 0.15),
        y: TANK.waterY - 0.04,
        z: clamp(z + (Math.random() - 0.5) * 0.24, -TANK.depth / 2 + 0.12, TANK.depth / 2 - 0.12),
        vy: -(0.035 + Math.random() * 0.03),
        phase: Math.random() * TAU,
        age: 0
      });
    }
  }

  function updateFood(dt, time) {
    for (let i = foods.length - 1; i >= 0; i -= 1) {
      const food = foods[i];
      food.age += dt;
      const floor = sandHeightAt(food.x, food.z) + 0.018;
      if (food.y > floor) {
        food.y = Math.max(floor, food.y + food.vy * dt);
        food.x += Math.sin(time * 0.7 + food.phase) * dt * 0.02;
      }
      if (food.age > 30) foods.splice(i, 1); // 落到沙面的留给贴底的小鱼，过一会儿自己化开
    }
    if (foodMesh) {
      foodMesh.count = foods.length;
      foods.forEach((food, i) => {
        foodDummy.position.set(food.x, food.y, food.z);
        foodDummy.rotation.set(food.phase, food.phase * 2 + time * 0.4, 0);
        foodDummy.scale.setScalar(clamp((30 - food.age) / 4, 0, 1));
        foodDummy.updateMatrix();
        foodMesh.setMatrixAt(i, foodDummy.matrix);
      });
      if (foods.length) foodMesh.instanceMatrix.needsUpdate = true;
    }
  }

  // ---------------------------------------------------------------- 游动
  const lure = { ids: new Set(), x: 0, y: 0, z: 0 };
  const swimEnvironment = {
    halfW: TANK.width / 2, halfD: TANK.depth / 2, waterY: TANK.waterY, floorAt: sandHeightAt,
    foods, get obstacles() { return obstacles; }, get night() { return scene3d?.night || 0; },
    calm: reduceMotion, lure: null, get viewerX() { return scene3d?.camera?.position?.x || 0; }
  };

  function updateFish(dt) {
    lure.ids.clear();
    if (playMode && mode === 'view' && playPointerActive && playPoint && swimmers.length) {
      swimmers
        .map((s) => ({ s, distance: Math.hypot(s.x - playPoint.x, s.y - playPoint.y, s.z - playPoint.z) - s.traits.curiosity * 1.2 }))
        .sort((a, b) => a.distance - b.distance)
        .slice(0, 4)
        .forEach(({ s }) => lure.ids.add(s.id));
      Object.assign(lure, { x: playPoint.x, y: playPoint.y, z: playPoint.z });
    }
    swimEnvironment.lure = lure.ids.size ? lure : null;
    for (const swimmer of swimmers) {
      const eaten = stepSwimmer(swimmer, swimmers, swimEnvironment, dt);
      if (!eaten) continue;
      const index = foods.indexOf(eaten);
      if (index >= 0) foods.splice(index, 1);
      const mouth = swimmer.size * 0.5;
      scene3d.addBubbles?.(swimmer.x + Math.cos(swimmer.yaw) * mouth, swimmer.y + 0.04, swimmer.z + Math.sin(swimmer.yaw) * mouth, 2, 0.03);
      onEat(swimmer.id, { x: eaten.x, y: eaten.y, z: eaten.z });
    }
    for (const agent of agents.values()) {
      agent.visualScale = damp(agent.visualScale, agent.targetSize, 1.2, dt); // 长大是慢慢变大，不会一下子跳一号
      agent.swimmer.size = agent.visualScale;
    }
  }

  /** 把一条鱼的姿态写进场景：位置与朝向给变换，摆动与弯曲给着色器。 */
  function poseFish(agent) {
    const { group, swimmer: a } = agent;
    const gulp = a.clock - a.ateAt < 0.4 ? Math.sin((a.clock - a.ateAt) / 0.4 * Math.PI) * 0.045 : 0;
    group.position.set(a.x, a.y, a.z);
    group.rotation.set(a.roll, -a.yaw, a.pitch);
    group.scale.set(agent.visualScale * (1 - gulp * 0.4), agent.visualScale * (1 + gulp), agent.visualScale * (1 + gulp));
    const { uSwim, uFins, uEel } = group.userData.swim;
    const { gait } = a;
    uSwim.value.set(a.phase, gait.beat * a.beat * (reduceMotion ? 0.6 : 1) * 1.25, a.curl, gait.wave);
    uFins.value.x = 0.03 * gait.flutter * (0.45 + 0.55 * a.beat);
    uFins.value.y = a.pectoral;
    uEel.value = gait.eel || 0;
  }

  /** 白天的水草会冒出一小串细泡；夜里不冒。 */
  function pearl(time) {
    if (reduceMotion || time < pearlAt || !scene3d.addBubbles) return;
    pearlAt = time + 1.6 + Math.random() * 3.2;
    const plants = obstacles.filter((o) => o.kind === 'plant');
    if (!plants.length || scene3d.night > 0.5) return;
    const plant = plants[Math.floor(Math.random() * plants.length)];
    scene3d.addBubbles(plant.x + (Math.random() - 0.5) * plant.radius, plant.top - plant.height * (0.1 + Math.random() * 0.4), plant.z + (Math.random() - 0.5) * plant.radius, 1 + Math.floor(Math.random() * 3), 0.05);
  }

  // ---------------------------------------------------------------- 渲染循环
  function frame(ts) {
    if (disposed || paused) return;
    if (!scene3d) return;
    // 数据到位后先让驱动把着色器编译完；期间页面照常响应。最多等 4 秒，之后直接画。
    if (!ready) {
      if (state && !preparing) {
        flushSize();
        preparing = Promise.resolve(scene3d.prepare?.()).catch(() => {}).then(() => { ready = true; });
        setTimeout(() => { ready = true; }, 4000);
      }
      animationHandle = requestAnimationFrame(frame);
      return;
    }
    if (!renderPolicy.shouldRender(ts)) {
      animationHandle = requestAnimationFrame(frame);
      return;
    }
    const workStartedAt = now();
    const t = ts / 1000;
    const dt = clock.last ? Math.min((ts - clock.last) / 1000, 0.25) : 0;
    clock.last = ts;
    clock.time = t;
    applyEffectsLevel();
    flushSize();
    advanceMotion(dt,t,(step,time) => { updateFood(step,time); updateFish(step); });
    for (const agent of agents.values()) poseFish(agent);
    pearl(t);
    if (selectionRing && selectionRing.visible) {
      selectionRing.material.opacity = reduceMotion ? 0.95 : 0.86 + Math.sin(t * 2.2) * 0.12;
    }
    scene3d.update(dt, t);
    renderPolicy.recordWork(now() - workStartedAt, ts);
    animationHandle = requestAnimationFrame(frame);
  }

  function start() {
    if (animationHandle || disposed || paused || !requestedVisible) return;
    clock.last = 0;
    animationHandle = requestAnimationFrame(frame);
  }

  function stop() {
    if (animationHandle) cancelAnimationFrame(animationHandle);
    animationHandle = null;
  }

  function pause() {
    if (paused) return;
    paused = true;
    setActivity({});
  }

  function resume() {
    if (!paused) return;
    paused = false;
    setActivity({});
  }

  // ---------------------------------------------------------------- 指针交互
  function setMode(next) {
    mode = next === 'decor' ? 'decor' : 'view';
    if (mode !== 'view') setPlayMode(false);
    canvas.style.cursor = mode === 'decor' ? 'grab' : 'default';
    if (mode === 'view') selectDecor(null);
  }

  function setPlayMode(enabled) {
    playMode = Boolean(enabled) && mode === 'view';
    if (!playMode) {
      playPointerActive = false;
      playTouchPointerId = null;
    }
    return playMode;
  }

  function greetFish(id, { ripple = true } = {}) {
    const agent = agents.get(id);
    if (!agent) return false;
    agent.swimmer.greetAt = agent.swimmer.clock;
    if (ripple) scene3d?.addRipple?.(agent.swimmer.x, agent.swimmer.z, 0.3);
    return true;
  }

  /** 轻触水面：近处的几条先打个招呼，好奇的会真的凑过来看看手指。 */
  function greetNearestFish(point) {
    const nearest = [...swimmers]
      .sort((a, b) => Math.hypot(a.x - point.x, a.y - point.y, a.z - point.z) - Math.hypot(b.x - point.x, b.y - point.y, b.z - point.z))
      .slice(0, 3);
    nearest.forEach((swimmer, i) => {
      greetFish(swimmer.id, { ripple: false });
      if (i === 0 || swimmer.traits.curiosity > 0.45) beckon(swimmer, point, 2 + swimmer.traits.curiosity * 1.6);
    });
  }

  /** 长大或纪念日：绕身一串细泡，再摆摆尾巴。 */
  function celebrate(id) {
    const agent = agents.get(id);
    if (!agent) return false;
    const { swimmer: a } = agent;
    for (let i = 0; i < 5; i += 1) scene3d.addBubbles?.(a.x + (Math.random() - 0.5) * a.size, a.y - a.size * 0.2, a.z + (Math.random() - 0.5) * 0.2, 2, 0.12);
    return greetFish(id);
  }

  /** 你回来了：最熟的几条鱼陆续游到玻璃前看看你。 */
  function welcome(limit = 3) {
    if (!swimmers.length || scene3d?.night > 0.6) return 0;
    const known = [...swimmers].sort((a, b) => familiarity(b.meals) + b.traits.curiosity * 0.4 - familiarity(a.meals) - a.traits.curiosity * 0.4).slice(0, limit);
    known.forEach((swimmer) => setMood(swimmer, 'glance', swimmers, swimEnvironment));
    return known.length;
  }

  /** 正在发生的事，供界面写一句「此刻」。只报告真实状态，不编故事。 */
  function moments() {
    return swimmers.map((s) => {
      const spot = s.spotId ? obstacles.find((o) => o.id === s.spotId) : null;
      return { id: s.id, mood: s.mood, settled: s.settled, buddyId: s.buddyId, spot: spot ? { kind: spot.kind, type: spot.type } : null, speed: s.speed, height: (s.y - sandHeightAt(s.x, s.z)) / TANK.waterY };
    });
  }

  function getPointer(event) {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top, width: rect.width, height: rect.height };
  }

  const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const middlePlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
  function aimRay(px, py, rect) {
    pointer.set((px / rect.width) * 2 - 1, -(py / rect.height) * 2 + 1);
    raycaster.setFromCamera(pointer, scene3d.camera);
    return raycaster.ray;
  }
  function floorAt(px, py, rect, height = 0) {
    if (!scene3d) return null;
    floorPlane.constant = -height;
    return aimRay(px, py, rect).intersectPlane(floorPlane, new THREE.Vector3());
  }
  /** 屏幕上指着哪里，就是水里的哪里：取视线与鱼缸中间那层水的交点，而不是投到缸底。 */
  function waterAt(px, py, rect) {
    const point = aimRay(px, py, rect).intersectPlane(middlePlane, new THREE.Vector3());
    if (!point) return null;
    const x = clamp(point.x, -TANK.width / 2 + 0.24, TANK.width / 2 - 0.24);
    return { x, y: clamp(point.y, sandHeightAt(x, 0) + 0.16, TANK.waterY - 0.2), z: 0 };
  }

  function updatePlayPointer(event, p = getPointer(event)) {
    if (!playMode || mode !== 'view' || !scene3d) return;
    if (event.pointerType === 'touch' && playTouchPointerId !== event.pointerId) return;
    const point = waterAt(p.x, p.y, p);
    if (!point) return;
    playPoint = point;
    playPointerActive = true;
  }

  /** 屏幕距离最近、且在容差内的鱼；用来照顾手指和小鱼苗。 */
  function fishNear(px, py, rect, radius) {
    const at = new THREE.Vector3();
    let best = null, score = Infinity;
    for (const agent of agents.values()) {
      at.copy(agent.group.position).project(scene3d.camera);
      if (at.z > 1) continue;
      const d = Math.hypot((at.x + 1) / 2 * rect.width - px, (1 - at.y) / 2 * rect.height - py);
      if (d < radius && d < score) { score = d; best = agent.id; }
    }
    return best;
  }

  function pickAt(px, py, rect, pointerType = 'mouse') {
    if (!scene3d) return null;
    aimRay(px, py, rect);
    const fishHits = raycaster.intersectObjects([...agents.values()].map((a) => a.group), true);
    const decorHits = raycaster.intersectObjects([...decorNodes.values()].map((n) => n.group), true);
    const fishHit = fishHits[0];
    const decorHit = decorHits[0];
    if (mode === 'view' && fishHit && (!decorHit || fishHit.distance <= decorHit.distance)) {
      let obj = fishHit.object;
      while (obj && !obj.userData?.fishId) obj = obj.parent;
      if (obj) return { kind: 'fish', id: obj.userData.fishId };
    }
    if (mode === 'view') {
      const id = fishNear(px, py, rect, PICK_RADIUS[pointerType] ?? PICK_RADIUS.mouse);
      if (id) return { kind: 'fish', id };
    }
    if (decorHit) {
      let obj = decorHit.object;
      while (obj && !obj.userData?.decorId) obj = obj.parent;
      if (obj) return { kind: 'decor', id: obj.userData.decorId, point: decorHit.point };
    }
    const point = waterAt(px, py, rect);
    return point ? { kind: 'water', point } : { kind: 'none' };
  }

  function bindPointer() {
    const onPointerDown = (event) => {
      notifyInteraction();
      canvas.focus?.();
      pointers.set(event.pointerId, getPointer(event));
      canvas.setPointerCapture?.(event.pointerId);
      if (playMode && mode === 'view') {
        if (event.pointerType === 'touch') playTouchPointerId = event.pointerId;
        updatePlayPointer(event);
      }
      if (pointers.size > 1) {
        if (pointers.size === 2) {
          const [a, b] = [...pointers.values()];
          lastPinch = Math.hypot(a.x - b.x, a.y - b.y);
        }
        if(dragState?.decorPicked)onDecorCancel();
        dragState = null;
        return;
      }
      const p = getPointer(event);
      const hit = pickAt(p.x, p.y, p, event.pointerType);
      const decorNode = hit?.kind === 'decor' ? decorNodes.get(hit.id) : null;
      const floorStart = decorNode ? floorAt(p.x, p.y, p, decorNode.group.position.y) : null;
      dragState = {
        pointerId: event.pointerId,
        startX: event.clientX, startY: event.clientY,
        lastX: event.clientX, lastY: event.clientY,
        moved: 0,
        maxDistance: 0,
        downAt: now(),
        hit,
        pointerType: event.pointerType,
        singleFinger: event.pointerType !== 'touch' || pointers.size === 1,
        dragging: false,
        decorPicked: false,
        mode,
        anchor: decorNode && floorStart ? { x: decorNode.group.position.x - floorStart.x, z: decorNode.group.position.z - floorStart.z } : { x: 0, z: 0 }
      };
    };

    const onPointerMove = (event) => {
      notifyInteraction();
      if (pointers.has(event.pointerId)) pointers.set(event.pointerId, getPointer(event));
      if (playMode && mode === 'view') updatePlayPointer(event);
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (lastPinch > 0) scene3d?.zoom(lastPinch / Math.max(1, dist));
        lastPinch = dist;
        return;
      }
      if (!dragState || dragState.pointerId !== event.pointerId) return;
      const dx = event.clientX - dragState.lastX;
      const dy = event.clientY - dragState.lastY;
      dragState.lastX = event.clientX;
      dragState.lastY = event.clientY;
      dragState.moved += Math.abs(dx) + Math.abs(dy);
      dragState.maxDistance = Math.max(dragState.maxDistance, Math.hypot(event.clientX - dragState.startX, event.clientY - dragState.startY));
      if (!dragState.dragging && dragState.maxDistance > 8) {
        dragState.dragging = true;
        if (mode === 'decor' && dragState.hit?.kind === 'decor') {
          selectDecor(dragState.hit.id);
          onPickDecor(dragState.hit.id);
          dragState.decorPicked = true;
          canvas.style.cursor = 'grabbing';
        }
      }

      // 触屏逗鱼时，手指沿缸面滑动来引导小鱼；不同时把同一手势解释为转相机。
      if (mode === 'view' && playMode) return;

      if (mode === 'decor' && dragState.hit?.kind === 'decor' && dragState.dragging) {
        const rect = canvas.getBoundingClientRect();
        const node = decorNodes.get(dragState.hit.id);
        const point = node ? floorAt(event.clientX - rect.left, event.clientY - rect.top, rect, node.group.position.y) : null;
        if (point && node) {
          const nx = clamp((point.x + dragState.anchor.x) / (TANK.width * 0.9) + 0.5, 0.03, 0.97);
          const nz = clamp((point.z + dragState.anchor.z) / (TANK.depth * 0.82) + 0.5, 0.03, 0.97);
          onDecorMove(dragState.hit.id, { x: nx, z: nz }, false);
          updateSelectionRing();
        }
        return;
      }
      if (dragState.dragging) {
        scene3d?.orbit(dx / Math.max(220, canvas.clientWidth), -dy / Math.max(180, canvas.clientHeight));
      }
    };

    const finish = (event) => {
      notifyInteraction();
      pointers.delete(event.pointerId);
      if (pointers.size < 2) lastPinch = 0;
      if (playTouchPointerId === event.pointerId) {
        playTouchPointerId = null;
        playPointerActive = false;
      }
      if (!dragState || dragState.pointerId !== event.pointerId) return;
      const stateSnapshot = dragState;
      dragState = null;
      canvas.style.cursor = mode === 'decor' ? 'grab' : 'default';
      if (event.type === 'pointercancel') {if(stateSnapshot.decorPicked)onDecorCancel();return;}
      if (stateSnapshot.dragging && mode === 'decor' && stateSnapshot.hit?.kind === 'decor') {
        const node = decorNodes.get(stateSnapshot.hit.id);
        if (node) {
          const nx = clamp(node.group.position.x / (TANK.width * 0.9) + 0.5, 0, 1);
          const nz = clamp(node.group.position.z / (TANK.depth * 0.82) + 0.5, 0, 1);
          onDecorCommit(stateSnapshot.hit.id, { x: nx, z: nz });
        }
        return;
      }
      if (stateSnapshot.dragging || !stateSnapshot.singleFinger || stateSnapshot.maxDistance>8) return;
      if(now()-stateSnapshot.downAt>500)return;
      const end=getPointer(event);
      if(mode==='view' && placeFood(end.x/end.width,end.y/end.height))return;
      const hit = stateSnapshot.hit;
      if (!hit) return;
      if (hit.kind === 'fish') {
        greetFish(hit.id);
        onPickFish(hit.id);
      }
      else if (hit.kind === 'decor') {
        if (mode === 'decor') {
          if (!stateSnapshot.decorPicked) {
            selectDecor(hit.id);
            onPickDecor(hit.id);
          }
        }
        else onPickDecor(hit.id);
      } else if (hit.kind === 'water') {
        if (mode === 'view') {
          scene3d?.addRipple?.(hit.point.x, hit.point.z, 0.52);
          greetNearestFish(hit.point);
          if (playMode) return;
        } else {
          selectDecor(null);
          onPickDecor(null);
        }
      }
    };
    const onPointerLeave = (event) => {
      notifyInteraction();
      playPointerActive = false;
      if (playTouchPointerId === event.pointerId) playTouchPointerId = null;
      if (dragState && dragState.pointerId === event.pointerId && dragState.dragging) finish(event);
    };

    canvas.addEventListener('pointerdown', onPointerDown, { signal: listenerController.signal });
    canvas.addEventListener('pointermove', onPointerMove, { signal: listenerController.signal });
    canvas.addEventListener('pointerup', finish, { signal: listenerController.signal });
    canvas.addEventListener('pointercancel', finish, { signal: listenerController.signal });
    canvas.addEventListener('pointerleave', onPointerLeave, { signal: listenerController.signal });

    // 滚轮先让给页面滚动。捏合触控板（浏览器会带上 ctrlKey）、按住 Ctrl/⌘，或身后没有页面可滚的沉浸画面，才是缩放。
    const onWheel = (event) => {
      if (!event.ctrlKey && !event.metaKey && !wheelZooms()) { onWheelPassed(); return; }
      notifyInteraction();
      event.preventDefault();
      const delta = event.deltaY * (event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? 300 : 1);
      scene3d?.zoom(Math.exp(clamp(delta * (event.ctrlKey ? 0.006 : 0.0006), -0.08, 0.08))); // 捏合的步子很碎，按幅度缩放才跟手
    };
    canvas.addEventListener('wheel', onWheel, { passive: false, signal: listenerController.signal });

    const onKeyDown = (event) => {
      notifyInteraction();
      const step = event.shiftKey ? 0.06 : 0.02;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        if (mode === 'decor' && selection) {
          event.preventDefault();
          const node = decorNodes.get(selection);
          if (node) {
            const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
            const dz = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
            const nx = clamp(node.group.position.x / (TANK.width * 0.9) + 0.5 + dx, 0.03, 0.97);
            const nz = clamp(node.group.position.z / (TANK.depth * 0.82) + 0.5 + dz, 0.03, 0.97);
            node.group.position.set((nx - 0.5) * TANK.width * 0.9, 0, (nz - 0.5) * TANK.depth * 0.82);
            onDecorCommit(selection, { x: nx, z: nz });
            updateSelectionRing();
          }
        } else {
          event.preventDefault();
          const dx = event.key === 'ArrowLeft' ? -0.08 : event.key === 'ArrowRight' ? 0.08 : 0;
          const dy = event.key === 'ArrowUp' ? -0.06 : event.key === 'ArrowDown' ? 0.06 : 0;
          if (dx || dy) scene3d?.orbit(dx, dy);
        }
      } else if ((event.key === ' ' || event.code === 'Space') && mode === 'view') {
        event.preventDefault();
        feedRandom('keyboard');
      }
    };
    canvas.addEventListener('keydown', onKeyDown, { signal: listenerController.signal });
  }

  function feedAt(u,v){
    if(!scene3d||mode!=='view'||!canFeed())return;
    const {x,z}=feedingPoint(scene3d.camera,u,v);
    if(Number.isFinite(x)&&spawnFood(x,z,6)){
      scene3d.addRipple(x,z,.6);
      onFeed({x,z,source:'point'});
    }
  }

  function feedRandom(source = 'button') {
    if (canFeed() === false) return false;
    notifyInteraction();
    const x = (Math.random() - 0.5) * TANK.width * 0.5;
    const z = (Math.random() - 0.5) * TANK.depth * 0.5;
    addFood(x, z, 6);
    scene3d?.addRipple?.(x, z, 0.5);
    onFeed({ x, z, source });
    return true;
  }

  function captureFrame() {
    if (disposed) throw new Error('鱼缸画面已关闭，请重新打开后再拍。');
    if (contextLost) throw new Error('3D 画面已中断，请恢复画面后再拍。');
    if (!state || !scene3d) throw new Error('鱼缸画面尚未准备好，请稍后再拍。');
    flushSize();
    return scene3d.captureFrame();
  }

  function resetCamera() {
    if (disposed || contextLost || !scene3d) return;
    scene3d.resetCamera();
    notifyInteraction();
  }

  function getCameraInfo() {
    if (!scene3d || disposed) return null;
    const { yaw, pitch, distance, target } = scene3d.cameraState;
    return Object.freeze({ yaw, pitch, distance, target: Object.freeze({ x: target.x, y: target.y, z: target.z }) });
  }

  // ---------------------------------------------------------------- 生命周期
  // Quality changes affect runtime effects and frame pacing, retaining this canvas and geometry.
  function setNight(on) {
    nightTarget = Boolean(on);
    scene3d?.setNight(nightTarget);
  }

  function setBackdrop(pref) {
    currentBackdrop = pref;
    scene3d?.setBackdrop?.(pref);
  }

  function nudgeSelected(transform) {
    if (!selection) return null;
    const node = decorNodes.get(selection);
    if (!node) return null;
    const item = node.item;
    const next = { ...item, ...transform };
    node.item = next;
    applyDecorTransform(node, next);
    updateSelectionRing();
    return next;
  }

  function getSelected() {
    return selection;
  }

  // Changing the backing buffer clears it. Resize just before the next
  // draw (or synchronous photo), never after a rendered frame.
  function resize() { needsResize = true; }
  function flushSize() {
    if (!needsResize || !scene3d) return;
    scene3d.resize(canvas.clientWidth, canvas.clientHeight);
    needsResize = false;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    // 先摘掉 contextlost 监听：dispose 里的 forceContextLoss 会触发它，
    // 否则会被误判成「运行中丢失上下文」，导致递归切换到 2D。
    canvas.removeEventListener('webglcontextlost', onContextLost);
    listenerController.abort();
    stop();
    renderPolicy.setActivity({ visible: false });
    if (scene3d) scene3d.dispose();
    scene3d = null;
    swimmers = [];
    obstacles = [];
    agents.clear();
    decorNodes.clear();
    foods.length = 0;
    pointers.clear();
  }

  init();
  bindPointer();
  canvas.addEventListener('webglcontextlost', onContextLost, { signal: listenerController.signal });

  return {
    setState, setMode, setPlayMode, greetFish, celebrate, welcome, setNight, setBackdrop, feedRandom, resize, pause, resume, dispose,
    captureFrame, resetCamera, frameView, feedAt,
    get cameraInfo() { return getCameraInfo(); },
    setQualityPolicy, setActivity, notifyInteraction,
    selectDecor, getSelected, nudgeSelected,
    spawnFood,
    get quality() { return currentQuality; },
    get lightingMix() { return scene3d?.night ?? 0; },
    get performanceInfo() { return renderPolicy.performanceInfo; },
    get playMode() { return playMode; },
    get motionInfo() {
      return {foodCount: foods.length, lureActive: playPointerActive, fish: swimmers.map(a => ({id:a.id,x:a.x,y:a.y,z:a.z,speed:a.speed,heading:a.yaw,pitch:a.pitch,mood:a.mood,greeting:a.clock-a.greetAt<1.8}))};
    },
    get moments() { return moments(); },
    get hasSelection() { return Boolean(selection); },
    get selectionFeedback() {
      const group = highlightedNode?.group;
      return {
        id: highlightedNode?.item.id ?? null, visible: Boolean(selectionRing?.visible), intensity: group?.userData.material.emissiveIntensity ?? 0,
        bottomY: group ? group.position.y + group.userData.geometry.boundingBox.min.y * group.scale.y : null,
        sandY: group ? sandHeightAt(group.position.x, group.position.z) : null
      };
    },
    get isDisposed() { return disposed; },
    get rendererInfo() { return scene3d?.renderer?.info?.render || null; },
    get resourceInfo() {
      const info = scene3d?.renderer?.info;
      return info ? {geometries:info.memory.geometries,textures:info.memory.textures,drawCalls:info.render.calls,triangles:info.render.triangles} : null;
    }
  };
}
