import test from 'node:test';
import assert from 'node:assert/strict';
import { PerspectiveCamera, Vector3 } from 'three';
import { TANK, feedingPoint } from '../web/aquarium/scene.js';
import { createRig, frustum } from '../web/aquarium/frame.js';

function cameraFor(width, height, prepare = () => {}) {
  const rig = createRig();
  rig.resize(width, height, 52);
  prepare(rig);
  let frame;
  for (let i = 0; i < 240; i += 1) frame = rig.step(1 / 30, i / 30);
  const camera = new PerspectiveCamera(), { left, right, top, bottom } = frustum(frame, 0.5);
  camera.position.set(frame.eye.x, frame.eye.y, frame.eye.z);
  camera.projectionMatrix.makePerspective(left, right, top, bottom, 0.5, 40);
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  camera.updateMatrixWorld();
  return { camera, frame };
}
const views = [
  ['手机', 390, 844], ['电脑', 1440, 900], ['超宽屏', 2560, 1100],
  ['拉近', 1440, 900, (rig) => { rig.zoom(0.6, 0.3, 0.8); }], ['从侧面看', 1440, 900, (rig) => { rig.pan(0.6, 0); }], ['抬高眼睛', 1440, 900, (rig) => { rig.raise(true); }]
];

test('点沙面，食物就落在那一处；点水里，就从那一列的水面撒下来', () => {
  for (const [name, width, height, prepare] of views) {
    const { camera, frame } = cameraFor(width, height, prepare);
    const middle = (frame.left + frame.right) / 2;
    for (const [x, z] of [[middle - 0.2, 0.3], [middle + 0.25, -0.4]]) {
      const spot = new Vector3(x, 0.1, z).project(camera);
      const point = feedingPoint(camera, (spot.x + 1) / 2, (1 - spot.y) / 2, frame.level);
      assert.ok(Math.hypot(point.x - x, point.z - z) < 1e-6, `${name}：落点 ${point.x.toFixed(3)}, ${point.z.toFixed(3)}`);
      assert.ok(Math.abs(point.y - (frame.level - 0.04)) < 1e-9, '食物总是从水面开始往下沉');
    }
    const water = new Vector3(middle + 0.1, 1.5, 0).project(camera);
    const point = feedingPoint(camera, (water.x + 1) / 2, (1 - water.y) / 2, frame.level);
    assert.ok(Math.abs(point.x - (middle + 0.1)) < 1e-6 && Math.abs(point.z) < 1e-6, name);
  }
});

test('点到窗口最边上，食物也不会掉到缸外', () => {
  for (const [name, width, height, prepare] of views) {
    const { camera, frame } = cameraFor(width, height, prepare);
    for (const u of [0, 0.5, 1]) for (const v of [0, 0.5, 1]) {
      const p = feedingPoint(camera, u, v, frame.level);
      assert.ok(Math.abs(p.x) < TANK.width / 2 && Math.abs(p.z) < TANK.depth / 2, `${name} ${u},${v}`);
    }
  }
});
