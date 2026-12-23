import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { copyCanvasFrame } from '../web/capture-frame.js';
import { createView2D } from '../web/view2d.js';
import { createRenderPolicy } from '../web/render-policy.js';
import { TANK, QUALITY, DEFAULT_VIEW, sandHeightAt } from '../web/aquarium/scene.js';
import * as swim from '../web/aquarium/swim.js';
import { damp } from '../web/aquarium/motion.js';
import { createFishMesh, disposeFish } from '../web/aquarium/fish.js';
import { createDecorMesh, disposeDecor } from '../web/aquarium/decor.js';
import * as model from '../web/model.js';
import { FISH_TYPE_BY_ID, DECOR_KINDS } from '../web/catalog.js';

const sceneSource = readFileSync(new URL('../web/aquarium/scene.js', import.meta.url), 'utf8');
const view3dSource = readFileSync(new URL('../web/aquarium/view3d.js', import.meta.url), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));

// A bounded recording surface, not a browser rasterizer. Pixel tokens are copied
// by value so independence/order are exercised without pretending to test PNGs.
function recordingCanvas(width = 320, height = 180) {
  const listeners = new Map();
  const surface = { width, height, pixels: [7, 11, 13], paintCount: 0, drawCalls: [], style: {},
    clientWidth: width, clientHeight: height,
    getBoundingClientRect() { return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight }; },
    addEventListener(name, listener, options = {}) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(listener);
      options.signal?.addEventListener('abort', () => listeners.get(name).delete(listener), { once: true });
    },
    removeEventListener(name, listener) { listeners.get(name)?.delete(listener); },
    dispatch(name, event = {}) { for (const listener of listeners.get(name) || []) listener(event); }
  };
  const ctx = { globalAlpha: 1, lost: false, isContextLost() { return this.lost; },
    createLinearGradient(...coords) {
      assert.ok(coords.every(Number.isFinite));
      return { addColorStop(offset, color) { assert.ok(offset >= 0 && offset <= 1); assert.equal(typeof color, 'string'); } };
    },
    drawImage(source, x, y, ...rest) {
      if (rest.length) { // painting a cached sprite or scenery layer, not copying a finished frame
        assert.ok([x, y, ...rest].every(Number.isFinite));
        surface.pixels = [++surface.paintCount, surface.width, surface.height];
        return;
      }
      assert.equal(x, 0); assert.equal(y, 0);
      surface.drawCalls.push({ source, x, y });
      surface.pixels = [...source.pixels];
    }
  };
  for (const name of ['setTransform', 'beginPath', 'moveTo', 'lineTo', 'quadraticCurveTo', 'bezierCurveTo',
    'arc', 'ellipse', 'closePath', 'save', 'restore', 'translate', 'rotate', 'scale', 'clip']) {
    ctx[name] = (...coords) => assert.ok(coords.every(Number.isFinite), `${name} only receives finite coordinates`);
  }
  for (const name of ['fill', 'stroke', 'fillRect']) {
    ctx[name] = (...coords) => {
      assert.ok(coords.every(Number.isFinite));
      surface.pixels = [++surface.paintCount, surface.width, surface.height];
    };
  }
  surface.context = ctx;
  surface.getContext = kind => { assert.equal(kind, '2d'); return ctx; };
  return surface;
}

function animationQueue() {
  let issued = 0;
  const callbacks = new Map();
  return {
    request(callback) { const id = ++issued; callbacks.set(id, callback); return id; },
    cancel(id) { callbacks.delete(id); },
    step(ts) {
      const entries = [...callbacks]; callbacks.clear();
      for (const [, callback] of entries) callback(ts);
    },
    get issued() { return issued; }, get pending() { return callbacks.size; }
  };
}

function installCanvasEnvironment(t, queue) {
  for (const [key, value] of Object.entries({
    window: { devicePixelRatio: 1 },
    document: { createElement(tag) { assert.equal(tag, 'canvas'); return recordingCanvas(0, 0); } },
    requestAnimationFrame: callback => queue.request(callback),
    cancelAnimationFrame: id => queue.cancel(id)
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
}

function stateFixture() {
  return { fish: [model.makeFish(0, 1000, { id: 'fish-one', seed: 42, growth: 0.4 })], decor: [] };
}

// Execute the actual scene capture/reset functions against a small renderer
// seam. No alternate capture implementation, WebGL process or temporary file.
function sceneHarness(canvas) {
  const events = [];
  const context = { lost: false, isContextLost() { return this.lost; } };
  const cameraState = { yaw: 0.4, pitch: 0.5, distance: 6.3, target: { x: 0, y: 0.98, z: 0 } };
  const scene = {}, camera = {};
  const renderer = { renders: 0, getContext: () => context, render(s, c) {
    assert.equal(s, scene); assert.equal(c, camera);
    events.push('render'); this.renders++; canvas.pixels = [this.renders, 23, 29];
  } };
  const scope = vm.createContext({ canvas, renderer, scene, camera, cameraState, DEFAULT_VIEW, disposed: false,
    applyCamera() { events.push('reset'); },
    copyCanvasFrame(source) {
      events.push('copy');
      return copyCanvasFrame(source, { createCanvas: () => recordingCanvas(0, 0) });
    }
  });
  const extract = (name, end) => {
    const start = sceneSource.indexOf(`  function ${name}(`);
    assert.ok(start >= 0);
    const finish = sceneSource.indexOf(end, start);
    assert.ok(finish > start);
    return sceneSource.slice(start, finish);
  };
  vm.runInContext(extract('captureFrame', '  function dispose()') + '\n' + extract('resetCamera', '  function resize('), scope);
  return { scope, renderer, context, cameraState, events,
    captureFrame: () => scope.captureFrame(), resetCamera: () => scope.resetCamera() };
}

function view3dHarness(options = {}) {
  const canvas = recordingCanvas();
  const queue = animationQueue();
  const scene = sceneHarness(canvas);
  let updates = 0, eats = 0;
  const facade = { cameraState: scene.cameraState, tankGroup: new THREE.Group(),
    setNight() {}, resize() {}, setEffectsLevel() {}, dispose() { scene.scope.disposed = true; },
    captureFrame: scene.captureFrame, resetCamera: scene.resetCamera,
    update() { updates++; throw new Error('capture must not update the scene'); }
  };
  const scope = vm.createContext({ THREE, TANK, QUALITY, sandHeightAt,
    createTankScene: () => facade, createFishMesh, disposeFish, createDecorMesh, disposeDecor,
    FISH_TYPE_BY_ID, DECOR_KINDS, ...model, ...swim, damp, createRenderPolicy, AbortController,
    performance: { now: () => 100 },
    advanceMotion() { throw new Error('capture must not advance motion'); },
    requestAnimationFrame: callback => queue.request(callback), cancelAnimationFrame: id => queue.cancel(id)
  });
  // Keep the production function body intact; substitute only imported dependencies.
  const code = view3dSource.replace(/^import .*;\n/gm, '').replace('export function createView3D', 'function createView3D');
  vm.runInContext(code, scope);
  const view = scope.createView3D({ canvas, quality: 'auto', onEat() { eats++; }, ...options });
  return { canvas, queue, scene, view, facade, get updates() { return updates; }, get eats() { return eats; } };
}

function assertChineseError(fn, pattern = /画面|拍照|再拍/) {
  assert.throws(fn, error => error?.name === 'Error' && pattern.test(error.message));
}

test('canvas copy preserves backing dimensions and pixels in independent synchronous snapshots', () => {
  const source = recordingCanvas(640, 360);
  const createCanvas = () => recordingCanvas(0, 0);
  const first = copyCanvasFrame(source, { createCanvas });
  assert.notEqual(first, source);
  assert.deepEqual([first.width, first.height], [640, 360]);
  assert.deepEqual(first.pixels, [7, 11, 13]);
  source.pixels[0] = 99;
  const second = copyCanvasFrame(source, { createCanvas });
  assert.notEqual(first, second);
  assert.deepEqual(first.pixels, [7, 11, 13]);
  assert.deepEqual(second.pixels, [99, 11, 13]);
  assert.equal(source.drawCalls.length, 0, 'the live source is never painted into');
  assert.equal(first.drawCalls.length, 1);
});

test('canvas copy rejects invalid dimensions without allocating and rejects source aliasing', () => {
  for (const size of [0, -1, NaN, Infinity, 1.5, undefined]) {
    for (const dimension of ['width', 'height']) {
      let allocations = 0;
      const source = recordingCanvas(); source[dimension] = size;
      assertChineseError(() => copyCanvasFrame(source, { createCanvas() { allocations++; } }));
      assert.equal(allocations, 0);
    }
  }
  const source = recordingCanvas();
  assertChineseError(() => copyCanvasFrame(source, { createCanvas: () => source }));
  assert.deepEqual([source.width, source.height, source.pixels], [320, 180, [7, 11, 13]]);
});

test('canvas allocation/context/copy failures throw Chinese errors and release only failed destinations', () => {
  const source = recordingCanvas();
  assertChineseError(() => copyCanvasFrame(source, { createCanvas() { throw new Error('allocation failed'); } }));
  for (const failure of ['missing', 'lost', 'draw', 'lost-during-copy']) {
    const target = recordingCanvas(0, 0);
    if (failure === 'missing') target.getContext = () => null;
    if (failure === 'lost') target.context.lost = true;
    if (failure === 'draw') target.context.drawImage = () => { throw new Error('copy failed'); };
    if (failure === 'lost-during-copy') target.context.drawImage = () => { target.context.lost = true; };
    assertChineseError(() => copyCanvasFrame(source, { createCanvas: () => target }));
    assert.deepEqual([target.width, target.height], [0, 0]);
    assert.deepEqual([source.width, source.height], [320, 180]);
  }
});

test('3D scene capture renders then copies in the same stack, without update or async work', () => {
  const canvas = recordingCanvas();
  const h = sceneHarness(canvas);
  const first = h.captureFrame();
  assert.deepEqual(h.events, ['render', 'copy']);
  assert.deepEqual(first.pixels, [1, 23, 29]);
  const second = h.captureFrame();
  assert.deepEqual(h.events, ['render', 'copy', 'render', 'copy']);
  assert.deepEqual(first.pixels, [1, 23, 29]);
  assert.deepEqual(second.pixels, [2, 23, 29]);
  assert.notEqual(first, second);
});

test('3D scene capture rejects lost/disposed/empty frames and renderer failure instead of copying blank success', () => {
  const h = sceneHarness(recordingCanvas());
  h.context.lost = true;
  assertChineseError(() => h.captureFrame());
  assert.equal(h.renderer.renders, 0);
  h.context.lost = false;
  h.scope.disposed = true;
  assertChineseError(() => h.captureFrame());
  h.scope.disposed = false;
  h.scope.canvas.width = 0;
  assertChineseError(() => h.captureFrame());
  h.scope.canvas.width = 320;
  h.renderer.render = () => { throw new Error('GPU failed'); };
  assertChineseError(() => h.captureFrame());
  assert.equal(h.events.length, 0);
  h.renderer.render = () => { h.context.lost = true; };
  assertChineseError(() => h.captureFrame());
  assert.equal(h.events.length, 0, 'loss during rendering never reaches the copy');
});

test('actual 3D view capture leaves fish/food/light/state/resources and the existing animation loop untouched', () => {
  const h = view3dHarness();
  assertChineseError(() => h.view.captureFrame(), /尚未准备/);
  const state = stateFixture();
  h.view.setState(state);
  h.view.spawnFood(0, 0, 3);
  const before = { state: plain(state), motion: plain(h.view.motionInfo), camera: plain(h.view.cameraInfo),
    performance: plain(h.view.performanceInfo), resources: h.facade.tankGroup.children.slice(), issued: h.queue.issued };
  const first = h.view.captureFrame();
  const second = h.view.captureFrame();
  assert.notEqual(first, second);
  assert.deepEqual(plain(state), before.state);
  assert.deepEqual(plain(h.view.motionInfo), before.motion);
  assert.deepEqual(plain(h.view.cameraInfo), before.camera);
  assert.deepEqual(plain(h.view.performanceInfo), before.performance);
  assert.deepEqual(h.facade.tankGroup.children, before.resources);
  assert.equal(h.queue.issued, before.issued);
  assert.equal(h.queue.pending, 1);
  assert.equal(h.updates, 0); assert.equal(h.eats, 0);
  h.view.pause();
  assert.equal(h.queue.pending, 0);
  h.view.captureFrame();
  assert.equal(h.queue.pending, 0, 'a paused capture must not restart rAF');
  h.view.dispose();
  assertChineseError(() => h.view.captureFrame(), /已关闭/);
});

test('actual 3D view rejects context loss even before disposal', () => {
  const h = view3dHarness();
  h.view.setState(stateFixture());
  let prevented = false;
  h.canvas.dispatch('webglcontextlost', { preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(h.queue.pending, 0);
  assertChineseError(() => h.view.captureFrame(), /已中断/);
  assert.equal(h.scene.renderer.renders, 0);
  h.view.dispose();
});

test('the wheel belongs to the page unless the user pinches, holds Ctrl/Cmd or watches quietly', () => {
  let immersive = false, passed = 0;
  const h = view3dHarness({ wheelZooms: () => immersive, onWheelPassed: () => { passed += 1; } });
  const zooms = [];
  h.facade.zoom = (factor) => zooms.push(factor);
  const wheel = (event) => { let stopped = false; h.canvas.dispatch('wheel', { deltaY: 100, deltaMode: 0, ctrlKey: false, metaKey: false, ...event, preventDefault() { stopped = true; } }); return stopped; };
  assert.equal(wheel({}), false, 'the page keeps scrolling');
  assert.deepEqual([zooms.length, passed], [0, 1]);
  assert.equal(wheel({ ctrlKey: true }), true);
  assert.equal(wheel({ metaKey: true, deltaY: -100 }), true);
  assert.ok(zooms[0] > 1 && zooms[1] < 1, 'away and closer');
  wheel({ ctrlKey: true, deltaY: 2 });
  assert.ok(zooms[2] > 1 && zooms[2] < 1.02, 'a trackpad pinch arrives in tiny steps and must not jump');
  immersive = true;
  assert.equal(wheel({}), true, 'nothing to scroll behind a full screen tank');
  assert.ok(zooms.every((z) => z > 0.9 && z < 1.1));
  h.view.dispose();
});

test('actual 3D reset calls the real scene reset and marks interaction; cameraInfo is detached and frozen', () => {
  const h = view3dHarness();
  const before = h.view.cameraInfo;
  assert.equal(Object.isFrozen(before), true);
  assert.equal(Object.isFrozen(before.target), true);
  assert.throws(() => { before.target.y = 88; }, TypeError);
  h.scene.cameraState.target.y = 1.1;
  assert.equal(before.target.y, 0.98, 'the old snapshot cannot track mutable camera state');
  assert.equal(h.view.performanceInfo.targetFps, 30);
  const issued = h.queue.issued;
  h.view.resetCamera();
  assert.deepEqual(plain(h.view.cameraInfo), { yaw: DEFAULT_VIEW.yaw, pitch: DEFAULT_VIEW.pitch, distance: DEFAULT_VIEW.distance, target: { x: 0, y: 1.1, z: 0 } });
  assert.deepEqual(h.scene.events, ['reset']);
  assert.equal(h.view.performanceInfo.targetFps, 60, 'reset marks an actual interaction');
  assert.equal(h.queue.issued, issued);
  assert.equal(h.scene.renderer.renders, 0);
  h.view.dispose();
  assert.equal(h.view.cameraInfo, null);
});

test('actual 2D view only copies a real frame, with no simulation, paint, light, state or extra rAF changes', t => {
  const queue = animationQueue(); installCanvasEnvironment(t, queue);
  const canvas = recordingCanvas();
  let eats = 0;
  const view = createView2D({ canvas, quality: 'low', onEat() { eats++; } });
  t.after(() => view.dispose());
  assertChineseError(() => view.captureFrame(), /尚未准备/);
  queue.step(1000);
  assertChineseError(() => view.captureFrame(), /尚未准备/);
  const state = stateFixture();
  view.setState(state);
  queue.step(1040); queue.step(1080);
  view.spawnFood(100, 100, 3);
  const before = { state: plain(state), motion: plain(view.motionInfo), light: view.lightingMix,
    performance: plain(view.performanceInfo), paints: canvas.paintCount, issued: queue.issued };
  const first = view.captureFrame();
  const second = view.captureFrame();
  assert.notEqual(first, canvas); assert.notEqual(first, second);
  assert.deepEqual(first.pixels, canvas.pixels);
  assert.deepEqual(plain(state), before.state);
  assert.deepEqual(plain(view.motionInfo), before.motion);
  assert.equal(view.lightingMix, before.light);
  assert.deepEqual(plain(view.performanceInfo), before.performance);
  assert.equal(canvas.paintCount, before.paints);
  assert.equal(queue.issued, before.issued); assert.equal(queue.pending, 1);
  assert.equal(eats, 0);
  view.pause();
  view.captureFrame();
  assert.equal(queue.pending, 0);
  canvas.pixels[0] += 100;
  assert.notEqual(first.pixels[0], canvas.pixels[0]);
});

test('2D resize, identity/state replacement and context loss invalidate pixels until a new real frame', t => {
  const queue = animationQueue(); installCanvasEnvironment(t, queue);
  const canvas = recordingCanvas();
  const view = createView2D({ canvas, quality: 'low' });
  t.after(() => view.dispose());
  view.setState(stateFixture()); queue.step(1000); queue.step(1040);
  view.captureFrame();
  view.resize();
  assertChineseError(() => view.captureFrame(), /尚未准备/);
  queue.step(1080); view.captureFrame();
  view.setState(stateFixture());
  assertChineseError(() => view.captureFrame(), /尚未准备/);
  queue.step(1120); view.captureFrame();
  canvas.dispatch('contextlost');
  assertChineseError(() => view.captureFrame(), /已中断/);
  assert.equal(queue.pending, 0);
  canvas.dispatch('contextrestored');
  assertChineseError(() => view.captureFrame(), /尚未准备/);
  assert.equal(queue.pending, 1);
  queue.step(1160); view.captureFrame();
  canvas.context.lost = true;
  assertChineseError(() => view.captureFrame(), /已中断/);
  canvas.context.lost = false;
  view.dispose();
  assertChineseError(() => view.captureFrame(), /已关闭/);
  assert.equal(queue.pending, 0);
});
