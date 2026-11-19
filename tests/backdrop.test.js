import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BACKDROP_KEY, BACKDROP_PRESETS, DEFAULT_BACKDROP,
  drawCoverImage, isDefaultBackdrop, normalizeBackdrop,
  paintPresetBackdrop, prepareCustomBackdrop, readBackdropPref, writeBackdropPref
} from '../web/aquarium/backdrop.js';
import { paintTankBackdrop } from '../web/aquarium/scene-palette.js';

function makeRecordingContext() {
  const ops = [];
  let saves = 0;
  let restores = 0;
  const checkNums = (name, args) => {
    assert.ok(args.every(Number.isFinite), `${name} must use finite coordinates`);
  };
  return {
    ops,
    get saves() { return saves; },
    get restores() { return restores; },
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    save() { saves += 1; ops.push(['save']); },
    restore() { restores += 1; ops.push(['restore']); },
    translate(x, y) { checkNums('translate', [x, y]); ops.push(['translate', x, y]); },
    rotate(a) { checkNums('rotate', [a]); ops.push(['rotate', a]); },
    createLinearGradient(...c) {
      checkNums('linearGradient', c);
      const stops = [];
      return { addColorStop(t, color) { checkNums('stop', [t]); stops.push([t, color]); }, stops };
    },
    createRadialGradient(...c) {
      checkNums('radialGradient', c);
      const stops = [];
      return { addColorStop(t, color) { checkNums('stop', [t]); stops.push([t, color]); }, stops };
    },
    fillRect(...c) { checkNums('fillRect', c); ops.push(['fillRect', ...c]); },
    beginPath() { ops.push(['beginPath']); },
    closePath() { ops.push(['closePath']); },
    moveTo(x, y) { checkNums('moveTo', [x, y]); ops.push(['moveTo', x, y]); },
    lineTo(x, y) { checkNums('lineTo', [x, y]); ops.push(['lineTo', x, y]); },
    quadraticCurveTo(...c) { checkNums('quadraticCurveTo', c); ops.push(['quadraticCurveTo', ...c]); },
    arc(...c) { checkNums('arc', c); ops.push(['arc', ...c]); },
    ellipse(...c) { checkNums('ellipse', c); ops.push(['ellipse', ...c]); },
    fill() { ops.push(['fill']); },
    stroke() { ops.push(['stroke']); },
    drawImage(img, ...c) { checkNums('drawImage', c); ops.push(['drawImage', c]); }
  };
}

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    size: () => map.size
  };
}

test('all five backdrop presets paint deterministically with balanced canvas state', (t) => {
  t.mock.method(Math, 'random', () => { throw new Error('presets must not call Math.random'); });
  assert.equal(BACKDROP_PRESETS.length, 5);
  for (const preset of BACKDROP_PRESETS) {
    const ctx = makeRecordingContext();
    paintPresetBackdrop(preset.id, ctx, 512, 270);
    assert.ok(ctx.ops.length > 0, `${preset.id} should paint`);
    assert.equal(ctx.saves, ctx.restores, `${preset.id} must balance save/restore`);
  }
  const viaPreset = makeRecordingContext();
  const viaBase = makeRecordingContext();
  paintPresetBackdrop('default', viaPreset, 256, 256);
  paintTankBackdrop(viaBase, 256, 256);
  assert.deepEqual(viaPreset.ops, viaBase.ops);
});

test('drawCoverImage preserves aspect ratio for portrait and landscape images', () => {
  const wideCtx = makeRecordingContext();
  assert.equal(drawCoverImage(wideCtx, { naturalWidth: 1600, naturalHeight: 400 }, 500, 250), true);
  const wideCall = wideCtx.ops.find(([op]) => op === 'drawImage')[1];
  assert.deepEqual(wideCall, [400, 0, 800, 400, 0, 0, 500, 250]);
  assert.equal(wideCtx.saves, wideCtx.restores);

  const tallCtx = makeRecordingContext();
  assert.equal(drawCoverImage(tallCtx, { naturalWidth: 400, naturalHeight: 1200 }, 500, 250), true);
  const tallCall = tallCtx.ops.find(([op]) => op === 'drawImage')[1];
  assert.deepEqual(tallCall, [0, 500, 400, 200, 0, 0, 500, 250]);
  assert.equal(tallCtx.saves, tallCtx.restores);

  assert.equal(drawCoverImage(tallCtx, { naturalWidth: 0, naturalHeight: 100 }, 500, 250), false);
});

test('backdrop normalization and local persistence reject unsafe values and handle quota errors', () => {
  const validPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  assert.deepEqual(normalizeBackdrop(null), DEFAULT_BACKDROP);
  assert.deepEqual(normalizeBackdrop({ kind: 'preset', presetId: 'unknown' }), DEFAULT_BACKDROP);
  assert.deepEqual(normalizeBackdrop({ kind: 'preset', presetId: 'mist' }), { kind: 'preset', presetId: 'mist' });
  assert.deepEqual(normalizeBackdrop({ kind: 'custom', dataUrl: 'https://example.com/a.png' }), DEFAULT_BACKDROP);
  assert.deepEqual(normalizeBackdrop({ kind: 'custom', dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' }), DEFAULT_BACKDROP);
  assert.deepEqual(normalizeBackdrop({ kind: 'custom', dataUrl: validPng, name: '  窗外晴空  ' }), {
    kind: 'custom', dataUrl: validPng, name: '窗外晴空'
  });

  const storage = makeMemoryStorage();
  assert.equal(isDefaultBackdrop(readBackdropPref(storage)), true);

  const savedMist = writeBackdropPref({ kind: 'preset', presetId: 'deep' }, storage);
  assert.equal(savedMist.ok, true);
  assert.deepEqual(readBackdropPref(storage), { kind: 'preset', presetId: 'deep' });

  const savedCustom = writeBackdropPref({ kind: 'custom', dataUrl: validPng, name: '我的风景' }, storage);
  assert.equal(savedCustom.ok, true);
  assert.deepEqual(readBackdropPref(storage), { kind: 'custom', dataUrl: validPng, name: '我的风景' });

  // Returning to default removes the dedicated storage key cleanly.
  const reset = writeBackdropPref(DEFAULT_BACKDROP, storage);
  assert.equal(reset.ok, true);
  assert.equal(storage.getItem(BACKDROP_KEY), null);

  // Corrupted JSON falls back cleanly.
  storage.setItem(BACKDROP_KEY, '{broken');
  assert.deepEqual(readBackdropPref(storage), DEFAULT_BACKDROP);

  // Quota error returns ok:false without throwing.
  const fullStorage = { setItem() { throw new Error('QuotaExceededError'); } };
  const result = writeBackdropPref({ kind: 'custom', dataUrl: validPng, name: 'big' }, fullStorage);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'quota');
});

test('prepareCustomBackdrop rejects non-image and oversized files before reading', async () => {
  await assert.rejects(() => prepareCustomBackdrop(null), /选择一张图片/);
  await assert.rejects(() => prepareCustomBackdrop({ type: 'image/svg+xml', size: 100 }), /PNG、JPG 或 WebP/);
  await assert.rejects(() => prepareCustomBackdrop({ type: 'image/png', size: 20 * 1024 * 1024 }), /12MB/);
});
