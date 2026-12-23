// 「窗口就是鱼缸」：前玻璃贴着窗口、水面画在工具栏下沿、镜头只动眼睛不动玻璃。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createRig, fitWindow, frustum } from '../web/aquarium/frame.js';
import { createPane } from '../web/aquarium/pane.js';
import { TANK, pixelRatioFor, rewindClock } from '../web/aquarium/scene.js';

const WINDOWS = [[390, 844, 60], [360, 640, 60], [820, 1180, 52], [844, 390, 44], [1024, 768, 52], [1440, 900, 52], [1920, 1080, 52], [2560, 1100, 52]];
const settle = (rig, seconds = 8, clock = 0) => { let frame; for (let t = 0; t < seconds; t += 1 / 30) frame = rig.step(1 / 30, clock + t); return frame; };
const toScreen = (frame, point) => { // 与 scene.js 相同的移轴投影
  const camera = new THREE.PerspectiveCamera();
  const { left, right, top, bottom } = frustum(frame, 0.5);
  camera.position.set(frame.eye.x, frame.eye.y, frame.eye.z);
  camera.projectionMatrix.makePerspective(left, right, top, bottom, 0.5, 40);
  camera.updateMatrixWorld();
  return new THREE.Vector3(...point).project(camera);
};

test('the water surface sits just below the toolbar in every window, and the glass edge never shows', () => {
  for (const [width, height, air] of WINDOWS) {
    const fit = fitWindow(width, height, air);
    const pixels = (fit.floor + fit.height - fit.level) / fit.height * height;
    assert.ok(Math.abs(pixels - air - 9) < 0.01, `${width}×${height}: waterline at ${pixels.toFixed(1)}px`);
    assert.ok(fit.width <= TANK.width - 0.07, 'the window stays inside the tank');
    assert.ok(Math.abs(fit.width / fit.height - width / height) < 1e-9, 'nothing is stretched');
    if (width >= height * 1.4) assert.equal(fit.minZoom, 1, 'a landscape window already shows the whole tank');
    else if (width < height) assert.ok(fit.width / fit.minZoom > TANK.width, 'a phone can zoom out until the whole tank fits');
  }
});

test('dragging a window through short landscape and tall portrait sizes keeps the surface aligned', () => {
  const rig = createRig();
  const sizes = [[390, 844, 52], [390, 1550, 52], [844, 320, 44], [1200, 376, 44],
    [1280, 480, 44], [1920, 480, 44], [2560, 1000, 52], [1440, 900, 52]];
  for (const [width, height, bar] of sizes) {
    rig.resize(width, height, bar);
    // 与两种画面真正处理窗口尺寸变化时的第一帧一致。
    const frame = rig.step(0);
    const y = (frame.top - frame.level) / (frame.top - frame.bottom) * height;
    assert.ok(Math.abs(y - bar - 9) < 0.01, `${width}×${height}: waterline at ${y}px`);
    assert.ok(Math.abs(frame.bottom - rig.fit.floor) < 1e-6);
  }
});

test('looking around moves the eye, never the glass: the front pane stays glued to the window', () => {
  const rig = createRig();
  rig.resize(1440, 900, 52);
  for (const move of [() => {}, () => rig.hover(1, -1), () => rig.pan(0.5, 0.2), () => rig.raise(true)]) {
    move();
    const frame = settle(rig);
    for (const [x, y, sx, sy] of [[frame.left, frame.bottom, -1, -1], [frame.right, frame.top, 1, 1]]) {
      const at = toScreen(frame, [x, y, TANK.front]);
      assert.ok(Math.abs(at.x - sx) < 1e-6 && Math.abs(at.y - sy) < 1e-6);
    }
    const post = [toScreen(frame, [0.8, 0.3, -0.6]), toScreen(frame, [0.8, 2, -0.6])];
    assert.ok(Math.abs(post[0].x - post[1].x) < 1e-9, 'vertical lines stay vertical, the tank never looks like a leaning box');
  }
});

test('zooming keeps what is under the pointer in place and panning stops at the ends of the tank', () => {
  const rig = createRig();
  rig.resize(1440, 900, 52);
  const under = (frame, u, v) => [frame.left + u * (frame.right - frame.left), frame.top - v * (frame.top - frame.bottom)];
  const before = under(settle(rig), 0.3, 0.6);
  for (let i = 0; i < 6; i += 1) rig.zoom(0.9, 0.3, 0.6);
  const closer = settle(rig), after = under(closer, 0.3, 0.6);
  assert.ok(closer.zoom > 1.8);
  assert.ok(Math.hypot(after[0] - before[0], after[1] - before[1]) < 0.01);
  for (let i = 0; i < 40; i += 1) rig.pan(0.5, 0.5);
  const end = settle(rig);
  assert.ok(end.left >= -TANK.width / 2 - 0.05 && end.bottom >= 0 && end.top <= rig.fit.floor + rig.fit.height + 1e-6);
  assert.equal(rig.isDefault, false);
  rig.reset();
  assert.ok(Math.abs(settle(rig).zoom - 1) < 0.01 && rig.isDefault);
  for (let i = 0; i < 60; i += 1) rig.zoom(0.8);
  assert.ok(settle(rig).zoom < 3.5, 'a fish never fills the whole window');
});

test('resizing the window raises or lowers the water smoothly and keeps the default view fitted', () => {
  const rig = createRig();
  rig.resize(1440, 900, 52);
  const wide = settle(rig).level;
  rig.resize(1440, 1200, 52);
  const first = rig.step(1 / 30, 0).level;
  assert.ok(first > wide && first < rig.fit.level, 'the water rises instead of jumping');
  const tall = settle(rig);
  assert.ok(Math.abs(tall.level - rig.fit.level) < 0.01 && tall.zoom === 1);
  assert.ok(Math.abs((tall.right - tall.left) / (tall.top - tall.bottom) - 1.2) < 1e-6);
});

test('a phone keeps a fish company: slowly, only when left alone, and never past the glass', () => {
  const rig = createRig();
  rig.resize(390, 844, 60);
  const follow = (seconds, x) => { for (let t = 0; t < seconds; t += 1 / 30) { rig.accompany(x, 1 / 30); rig.step(1 / 30, t); } return rig.want.x; };
  assert.equal(follow(5, 1.6), 0, 'nothing moves during the first seconds');
  const early = follow(6, 1.6), later = follow(2, 1.6);
  assert.ok(early > 0 && later - early <= 0.33, 'the drift is slower than a cruising fish');
  assert.ok(follow(60, 9) <= TANK.width / 2 - rig.fit.width / 2);
  rig.pan(0.2, 0);
  const held = rig.want.x;
  assert.equal(follow(6, -2), held, 'touching the water hands the view back to you');
  const wide = createRig();
  wide.resize(1440, 900, 52);
  for (let t = 0; t < 40; t += 1 / 30) { wide.accompany(2, 1 / 30); wide.step(1 / 30, t); }
  assert.equal(wide.want.x, 0, 'a window that shows the whole tank stays still');
});

test('the phone drawer lifts the view so the fish you opened stays visible above it', () => {
  const rig = createRig(), fish = { x: 0.9, y: 0.6 };
  rig.resize(390, 844, 60);
  const base = settle(rig);
  rig.setCover(0.64, fish);
  const frame = settle(rig), v = (frame.top - fish.y) / (frame.top - frame.bottom), u = (fish.x - frame.left) / (frame.right - frame.left);
  assert.ok(v > 0.08 && v < 0.34, `the fish sits in the uncovered part, at ${v.toFixed(2)}`);
  assert.ok(u > 0.2 && u < 0.8);
  rig.setCover(0);
  const back = settle(rig);
  assert.ok(Math.abs(back.bottom - base.bottom) < 0.01 && Math.abs(back.left - base.left) < 0.01, 'closing the drawer restores your own view');
});

test('following a fish keeps it a modest part of the picture; reduced motion never drifts', () => {
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const rig = createRig(), fish = { x: 0.7, y: 1.2 };
    rig.resize(width, height, 52);
    rig.setMode('fish', fish, 0.3);
    const frame = settle(rig), share = 0.3 / (frame.right - frame.left);
    assert.ok(share > 0.08 && share < 0.34, `a grown fish takes ${(share * 100).toFixed(0)}% of the width`);
    assert.ok(Math.abs((frame.left + frame.right) / 2 - fish.x) < 0.02);
  }
  const calm = createRig({ reduceMotion: true });
  calm.resize(1440, 900, 52);
  calm.setMode('close');
  const a = { ...calm.step(1 / 30, 10) }, b = calm.step(1 / 30, 90);
  assert.ok(Math.abs(a.left - b.left) < 1e-9 && Math.abs(a.bottom - b.bottom) < 1e-9);
});

test('the pane draws only the air and the waterline, and shows the glass edge only when zoomed out', () => {
  const { group, line, edge, layout, setLight } = createPane();
  const rig = createRig();
  rig.resize(390, 844, 60);
  const near = settle(rig);
  layout(near);
  assert.ok(line.visible && line.position.y + line.scale.y / 2 >= near.top && line.position.y - line.scale.y / 2 < near.level);
  assert.equal(edge.visible, false);
  for (let i = 0; i < 30; i += 1) rig.zoom(1.2);
  layout(settle(rig));
  assert.equal(edge.visible, true);
  setLight({ roomColor: new THREE.Color('#0e1519'), glint: new THREE.Color('#ffffff'), under: new THREE.Color('#123'), night: 1 });
  assert.equal(line.material.uniforms.uRoom.value, edge.material.uniforms.uRoom.value, 'one air colour for the strip and the surroundings');
  assert.equal(group.children.length, 2);
});

test('the page is told when the water rises behind the toolbar, and only when that changes', () => {
  const told = [], rig = createRig({ reduceMotion: true, onSurface: (floating) => told.push(floating) });
  for (const [w, h, air] of [[1440, 900, 52], [390, 844, 52], [844, 390, 44], [2200, 1000, 52]]) { rig.resize(w, h, air); rig.step(0.016, 0); rig.step(0.016, 0); }
  assert.deepEqual(told, [false], 'the default view always keeps the toolbar in the air');
  rig.resize(390, 844, 52);
  rig.setCover(0.6, { x: 0, y: 1.4 }); rig.step(0.016, 0); rig.step(0.016, 0);
  assert.deepEqual(told, [false, true], 'the phone drawer lifts the tank');
  rig.setCover(0); rig.step(0.016, 0);
  rig.zoom(0.4, 0.5, 0.8); rig.step(0.016, 0);
  assert.deepEqual(told, [false, true, false, true], 'so does looking closely at the sand');
  rig.reset(); rig.step(0.016, 0);
  assert.equal(told.at(-1), false);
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
  assert.equal(pixelRatioFor(1, 390, 844, 3), 2, 'a phone draws at twice its layout size');
  assert.equal(pixelRatioFor(1, 900, 500, 1), 1, 'never above what the display can show');
  for (const level of [0, 1, 2]) for (const [w, h, dpr] of [[390, 844, 3], [1440, 900, 2], [1920, 1080, 2], [2560, 1440, 2]]) {
    const ratio = pixelRatioFor(level, w, h, dpr);
    assert.ok(ratio >= 1 && ratio <= 2);
    if (ratio > 1) assert.ok(w * h * ratio * ratio <= [0.9e6, 3.2e6, 5.2e6][level] * 1.001);
  }
  assert.ok(pixelRatioFor(0, 1440, 900, 2) < pixelRatioFor(1, 1440, 900, 2));
});
