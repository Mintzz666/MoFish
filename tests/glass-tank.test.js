import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createGlassTank, GLASS_THICKNESS, SUBSTRATE_DEPTH } from '../web/aquarium/glass.js';
import { TANK, DEFAULT_VIEW, closeDistance, rewindClock, tankFitScale, pixelRatioFor } from '../web/aquarium/scene.js';

test('glass encloses the original interior on five sides and leaves the top open in both qualities', () => {
  for (const quality of ['high', 'low']) {
    const { group, panels } = createGlassTank(TANK, { quality });
    group.updateMatrixWorld(true);
    assert.equal(panels.length, 5);
    for (const panel of panels) {
      let nextIndex = 0;
      for (const face of panel.geometry.groups) {
        assert.equal(face.start, nextIndex, 'merged material groups must not leave invisible faces');
        assert.ok(panel.material[face.materialIndex]);
        nextIndex += face.count;
      }
      assert.equal(nextIndex, panel.geometry.index.count);
      const box = new THREE.Box3().setFromObject(panel);
      const size = box.getSize(new THREE.Vector3());
      assert.ok(Math.abs(Math.min(size.x, size.y, size.z) - GLASS_THICKNESS) < 1e-6);
      // Even the corners of the usable interior are never eaten by a pane.
      for (const x of [-TANK.width / 2 + 0.001, TANK.width / 2 - 0.001]) {
        for (const z of [-TANK.depth / 2 + 0.001, TANK.depth / 2 - 0.001]) {
          assert.equal(box.containsPoint(new THREE.Vector3(x, TANK.height / 2, z)), false);
        }
      }
    }
    const center = new THREE.Vector3(0, TANK.height / 2, 0);
    for (const direction of [new THREE.Vector3(1, 0, 0), new THREE.Vector3(-1, 0, 0),
      new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, -1, 0)]) {
      assert.ok(panels.some(p => new THREE.Ray(center, direction).intersectsBox(new THREE.Box3().setFromObject(p))));
    }
    assert.equal(panels.some(p => new THREE.Ray(center, new THREE.Vector3(0, 1, 0))
      .intersectsBox(new THREE.Box3().setFromObject(p))), false);
    assert.ok(TANK.waterY < TANK.height);
    const bottom = new THREE.Box3().setFromObject(panels.find(p => p.name === 'bottom'));
    assert.ok(Math.abs(bottom.max.y + SUBSTRATE_DEPTH) < 1e-6);
  }
});

test('low quality retains the tank geometry without transmission or reflection texture allocation', () => {
  const high = createGlassTank(TANK, { quality: 'high' });
  const low = createGlassTank(TANK, { quality: 'low' });
  assert.deepEqual(high.panels.map(p => p.geometry.parameters), low.panels.map(p => p.geometry.parameters));
  low.group.traverse(node => {
    for (const mat of Array.isArray(node.material) ? node.material : node.material ? [node.material] : []) {
      assert.equal(mat.envMap ?? null, null);
      assert.equal(mat.transmission ?? 0, 0);
    }
  });
});

test('night transition dims glass reflections without changing tank geometry or material instances', () => {
  const { group, panels, setNight } = createGlassTank(TANK);
  const front = panels.find(p => p.name === 'front');
  const pane = front.material[4];
  const bounds = new THREE.Box3().setFromObject(group).clone();
  const dayIntensity = pane.envMapIntensity;
  setNight(1);
  assert.ok(pane.envMapIntensity < dayIntensity);
  assert.ok(new THREE.Box3().setFromObject(group).equals(bounds));
  setNight(0);
  assert.equal(front.material[4], pane);
  assert.equal(pane.envMapIntensity, dayIntensity);
});

test('the default camera fits every outer glass corner and wastes little of the frame', () => {
  for (const aspect of [0.46, 0.6, 0.85, 1.05, 1.5, 1.8, 2.3, 2.6]) {
    const { fov, pitch, targetY, offsetZ } = DEFAULT_VIEW;
    const camera = new THREE.PerspectiveCamera(fov, aspect, 0.1, 80);
    const distance = DEFAULT_VIEW.distance * tankFitScale(aspect);
    camera.position.set(0, targetY + Math.sin(pitch) * distance, Math.cos(pitch) * distance + offsetZ);
    camera.lookAt(0, targetY, 0);
    camera.updateMatrixWorld();
    let reach = 0;
    for (const x of [-1, 1]) for (const z of [-1, 1]) for (const y of [-SUBSTRATE_DEPTH - GLASS_THICKNESS, TANK.height]) {
      const corner = new THREE.Vector3(x * (TANK.width / 2 + GLASS_THICKNESS), y,
        z * (TANK.depth / 2 + GLASS_THICKNESS)).project(camera);
      assert.ok(Math.abs(corner.x) < 1 && Math.abs(corner.y) < 1, `glass corner clipped at aspect ${aspect}`);
      reach = Math.max(reach, Math.abs(corner.x), Math.abs(corner.y));
    }
    assert.ok(reach > 0.88, `the tank should fill the frame at aspect ${aspect}, reached ${reach.toFixed(2)}`);
  }
});

test('the close-up leaves room for a whole grown fish on a tall phone and stays near the glass on wide screens', () => {
  const tan = Math.tan(THREE.MathUtils.degToRad(DEFAULT_VIEW.fov / 2));
  const widthAt = (aspect, z) => 2 * (closeDistance(aspect) - z) * tan * aspect;
  assert.ok(widthAt(390 / 844, 0) > 1.5, 'mid-water');
  assert.ok(widthAt(390 / 844, 0.6) > 1.25, 'near the front pane, where fish come to look at you');
  assert.ok(2 * (closeDistance(390 / 844) - TANK.depth / 2) * tan < TANK.height + 0.12, 'the pane still fills the screen from top to bottom');
  for (const aspect of [1.2, 1.6, 2.2]) assert.ok(closeDistance(aspect) <= 3.35, 'landscape keeps the underwater look');
  const steps = [0.4, 0.6, 0.7, 0.8, 0.9, 1, 1.6].map((a) => closeDistance(a));
  assert.ok(steps.every((d, i) => i === 0 || d <= steps[i - 1] + 1e-9), 'rotating or resizing never jumps back and forth');
});

test('the rear glass is drawn before the water so its rim never shows through the reflective underside', () => {
  const { group, panels } = createGlassTank(TANK, { quality: 'high' });
  const water = 3;
  const back = panels.find((p) => p.name === 'back'), front = panels.find((p) => p.name === 'front');
  assert.ok(back.renderOrder < water && front.renderOrder > water);
  const rims = group.children.filter((c) => c.name === 'rim-highlight');
  assert.ok(rims.filter((c) => c.position.z < 0).every((c) => c.renderOrder < water));
});

test('a tank left open for weeks keeps its shader clock small without disturbing ripples or bubbles', () => {
  const ripples = [new THREE.Vector4(0, 0, 14399.5, 1), new THREE.Vector4(0, 0, -100, 0)];
  const born = new THREE.BufferAttribute(new Float32Array([14399, 0.01, 0.2, 1e9, 0, 0]), 3);
  let clock = 0, longest = 0;
  for (let day = 0; day < 21; day += 1) for (let hour = 0; hour < 24; hour += 1) { clock = rewindClock(clock + 3600, [], new THREE.BufferAttribute(new Float32Array(0), 3)); longest = Math.max(longest, clock); }
  assert.ok(longest < 4 * 3600 + 1);
  const after = rewindClock(14400.5, ripples, born);
  assert.ok(Math.abs(after - ripples[0].z - 1) < 1e-6, 'the ripple is still one second old');
  assert.ok(Math.abs(after - born.getX(0) - 1.5) < 1e-2, 'the bubble keeps rising from where it was');
  assert.ok(born.getX(1) > 1e8, 'bubbles that have not appeared stay hidden');
});

test('resolution follows a pixel budget: crisp on a phone, bounded on a large screen', () => {
  assert.equal(pixelRatioFor(1, 364, 243, 3), 2, 'a small phone tank is no longer drawn at 1.25x and stretched');
  assert.equal(pixelRatioFor(1, 900, 500, 1), 1, 'never above what the display can show');
  for (const level of [0, 1, 2]) for (const [w, h, dpr] of [[390, 844, 3], [1358, 565, 2], [1920, 1080, 2], [2560, 1440, 2]]) {
    const ratio = pixelRatioFor(level, w, h, dpr);
    assert.ok(ratio >= 1 && ratio <= 2);
    if (ratio > 1) assert.ok(w * h * ratio * ratio <= [0.7e6, 1.45e6, 4.2e6][level] * 1.001);
  }
  assert.ok(pixelRatioFor(0, 1358, 565, 2) < pixelRatioFor(1, 1358, 565, 2));
});
