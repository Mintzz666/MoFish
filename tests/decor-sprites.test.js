// 平面模式的造景小图：每一种都画得出来、不出边、同一粒种子永远长一个样。
import test from 'node:test';
import assert from 'node:assert/strict';
import { paintDecorSprite } from '../web/decor-sprites.js';
import { DECOR_KINDS } from '../web/catalog.js';
import { decorAppearance } from '../web/model.js';

/** 只记账的画布：把每个落笔点换算回像素，记下范围和用过的颜色。 */
function recorder() {
  const log = [], box = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
  let m = [1, 0, 0, 1, 0, 0];
  const stack = [];
  const mul = ([a, b, c, d, e, f]) => { const [A, B, C, D, E, F] = m; m = [A * a + C * b, B * a + D * b, A * c + C * d, B * c + D * d, A * e + C * f + E, B * e + D * f + F]; };
  const point = (x, y) => {
    assert.ok(Number.isFinite(x) && Number.isFinite(y), 'every stroke lands on a real coordinate');
    const px = m[0] * x + m[2] * y + m[4], py = m[1] * x + m[3] * y + m[5];
    box.left = Math.min(box.left, px); box.right = Math.max(box.right, px); box.top = Math.min(box.top, py); box.bottom = Math.max(box.bottom, py);
    log.push(`${px.toFixed(2)},${py.toFixed(2)}`);
  };
  const context = {
    save: () => stack.push(m), restore: () => { m = stack.pop(); },
    translate: (x, y) => mul([1, 0, 0, 1, x, y]), scale: (x, y) => mul([x, 0, 0, y, 0, 0]),
    rotate: (r) => mul([Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0]), transform: (...args) => mul(args),
    moveTo: point, lineTo: point,
    quadraticCurveTo: (a, b, x, y) => point(x, y), bezierCurveTo: (a, b, c, d, x, y) => point(x, y),
    arc: (x, y, r) => { point(x - r, y); point(x + r, y); }, ellipse: (x, y, rx, ry) => { point(x - rx, y - ry); point(x + rx, y + ry); },
    fillRect: (x, y, w, h) => { point(x, y); point(x + w, y + h); }, rect: (x, y, w, h) => { point(x, y); point(x + w, y + h); },
    beginPath() {}, closePath() {}, fill() { log.push(`fill ${this.fillStyle?.stops ?? this.fillStyle}`); }, stroke() { log.push(`stroke ${this.strokeStyle}`); }, clip() {},
    createLinearGradient: () => { const g = { stops: '', addColorStop(at, color) { g.stops += `${at}${color}`; } }; return g; },
    createRadialGradient: () => { const g = { stops: '', addColorStop(at, color) { g.stops += `${at}${color}`; } }; return g; }
  };
  const doc = { createElement: () => ({ width: 0, height: 0, getContext: () => context }) };
  return { doc, log, box };
}
const paint = (kind, type, seed, options = {}) => {
  const { doc, log, box } = recorder();
  const sprite = paintDecorSprite(decorAppearance(kind, type, seed), options.scale || 160, { ...options, doc });
  return { ...sprite, log, box };
};
const all = Object.entries(DECOR_KINDS).flatMap(([kind, { types }]) => types.map((type) => [kind, type.id]));

test('every plant, stone and driftwood paints a flat picture that fits its own canvas', () => {
  assert.equal(all.length, 13);
  for (const [kind, type] of all) for (let seed = 1; seed < 2000; seed += 13) {
    const { canvas, x, y, log, box } = paint(kind, type, seed);
    assert.ok(log.length > 20, `${type} is more than a blob`);
    assert.ok(box.left >= -1 && box.right <= canvas.width + 1 && box.top >= -1, `${type} #${seed} is not cut off: ${JSON.stringify(box)} in ${canvas.width}×${canvas.height}`);
    assert.ok(x > 0 && x < canvas.width && y > canvas.height * 0.5 && y <= canvas.height, `${type} stands on its root`);
    assert.ok(!/NaN|undefined/.test(log.join(' ')), `${type} uses real colours`);
  }
});

test('the same seed always grows the same picture, another seed does not, and distance only fades the colour', () => {
  for (const [kind, type] of all) {
    const first = paint(kind, type, 31).log.join(' ');
    assert.equal(paint(kind, type, 31).log.join(' '), first, type);
    assert.notEqual(paint(kind, type, 32).log.join(' '), first, type);
    const strokes = (log) => log.filter((entry) => !/^(fill|stroke)/.test(entry));
    assert.deepEqual(strokes(paint(kind, type, 31, { fog: 0.5 }).log), strokes(paint(kind, type, 31).log), `${type} keeps its shape in the distance`);
  }
});
