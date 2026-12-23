import test from 'node:test';
import assert from 'node:assert/strict';
import { SCENE_PALETTES, SAND_COLORS, WATER_TINTS, paintTankBackdrop, roomColor, sandShadeAt } from '../web/aquarium/scene-palette.js';

// Records real drawing inputs, not a permissive no-op Canvas mock. The sampler
// below composites our four gradient fills in sRGB without a DOM or WebGL.
function recordingContext() {
  const ctx = {
    gradients: [], fills: [], saves: 0, restores: 0,
    globalAlpha: 0.27, globalCompositeOperation: 'multiply', fillStyle: '#123456',
    save() {
      this.saves += 1;
      this.saved = [this.globalAlpha, this.globalCompositeOperation, this.fillStyle];
    },
    restore() {
      this.restores += 1;
      [this.globalAlpha, this.globalCompositeOperation, this.fillStyle] = this.saved;
    },
    gradient(type, coords) {
      assert.ok(coords.every(Number.isFinite), 'all gradient coordinates must be finite');
      const gradient = { type, coords, stops: [], addColorStop(stop, color) {
        assert.ok(Number.isFinite(stop) && stop >= 0 && stop <= 1);
        assert.ok(this.stops.length === 0 || stop > this.stops.at(-1)[0], 'ordered stops');
        rgba(color);
        this.stops.push([stop, color]);
      } };
      this.gradients.push(gradient);
      return gradient;
    },
    createLinearGradient(...coords) { return this.gradient('linear', coords); },
    createRadialGradient(...coords) {
      assert.ok(coords[2] >= 0 && coords[5] > coords[2]);
      return this.gradient('radial', coords);
    },
    fillRect(...coords) {
      assert.ok(coords.every(Number.isFinite), 'all paint operations must be finite');
      assert.equal(this.globalAlpha, 1);
      assert.equal(this.globalCompositeOperation, 'source-over');
      assert.ok(this.gradients.includes(this.fillStyle));
      this.fills.push({ coords, gradient: this.fillStyle });
    }
  };
  return ctx;
}

function rgba(css) {
  let values;
  if (/^#[0-9a-f]{6}$/i.test(css)) {
    values = [1, 3, 5].map(i => parseInt(css.slice(i, i + 2), 16) / 255).concat(1);
  } else {
    const match = /^rgba\((\d+),(\d+),(\d+),([\d.]+)\)$/.exec(css);
    assert.ok(match, `valid CSS colour: ${css}`);
    values = match.slice(1, 4).map(n => Number(n) / 255).concat(Number(match[4]));
  }
  assert.ok(values.every(n => Number.isFinite(n) && n >= 0 && n <= 1));
  return values;
}

const mix = (a, b, t) => a.map((n, i) => n + (b[i] - n) * t);
const linear = n => n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
const luminance = rgb => rgb.slice(0, 3).map(linear).reduce((n, c, i) => n + c * [0.2126, 0.7152, 0.0722][i], 0);

function sample(ctx, x, y) {
  let color = [0, 0, 0];
  for (const { gradient: { type, coords: c, stops } } of ctx.fills) {
    let t;
    if (type === 'linear') {
      const dx = c[2] - c[0], dy = c[3] - c[1];
      assert.ok(dx * dx + dy * dy > 0);
      t = ((x - c[0]) * dx + (y - c[1]) * dy) / (dx * dx + dy * dy);
    } else {
      assert.equal(c[0], c[3]); assert.equal(c[1], c[4]); assert.equal(c[2], 0);
      t = Math.hypot(x - c[0], y - c[1]) / c[5];
    }
    t = Math.max(0, Math.min(1, t));
    const end = Math.max(1, stops.findIndex(([offset]) => offset >= t));
    const [a, b] = [stops[end - 1], stops[end]];
    const source = mix(rgba(a[1]), rgba(b[1]), (t - a[0]) / (b[0] - a[0]));
    color = mix(color, source, source[3]);
  }
  return color;
}

function painted(width = 256, height = 256) {
  const ctx = recordingContext();
  paintTankBackdrop(ctx, width, height);
  return ctx;
}

test('static backdrop records bounded 2D gradients, full opaque coverage and balanced Canvas state', () => {
  for (const [width, height] of [[256, 256], [128, 64]]) {
    const ctx = painted(width, height);
    assert.equal(ctx.gradients.length, 3);
    assert.equal(ctx.gradients.filter(g => g.type === 'radial').length, 1, 'one broad wash, no stacked beams');
    assert.equal(ctx.fills.length, 3);
    assert.equal(ctx.saves, 1); assert.equal(ctx.restores, 1);
    assert.equal(ctx.globalAlpha, 0.27);
    assert.equal(ctx.globalCompositeOperation, 'multiply');
    assert.equal(ctx.fillStyle, '#123456');
    for (const { coords, gradient } of ctx.fills) {
      assert.deepEqual(coords, [0, 0, width, height]);
      assert.equal(gradient.stops[0][0], 0);
      assert.equal(gradient.stops.at(-1)[0], 1);
    }
    assert.ok(ctx.gradients[0].stops.every(([, color]) => rgba(color)[3] === 1));
  }
});

test('backdrop has visible but restrained horizontal depth and a brighter upper centre without effects', () => {
  const ctx = painted();
  const centre = luminance(sample(ctx, 128, 64));
  for (const x of [8, 248]) {
    const edge = luminance(sample(ctx, x, 64));
    assert.ok(centre > edge * 1.08, 'low-quality depth cannot depend only on a vertical gradient');
    assert.ok(centre < edge * 1.6, 'no heavy vignette');
  }
  const top = luminance(sample(ctx, 128, 16));
  const bottom = luminance(sample(ctx, 128, 240));
  assert.ok(top > 0.85 && top > bottom * 1.6 && bottom > 0.35, 'clear, back-lit water: almost white above, still bright at the floor');
  for (let x = 8; x <= 248; x += 8) {
    assert.ok(Math.abs(luminance(sample(ctx, x, 64)) - luminance(sample(ctx, x - 8, 64))) < 0.035,
      'light varies smoothly instead of narrow columns');
  }
});

test('painting is repeatable and resolution-independent without consuming randomness', t => {
  t.mock.method(Math, 'random', () => { throw new Error('scene painting must not consume a random seed'); });
  const a = painted(), b = painted(), scaled = painted(128, 128);
  const record = ctx => ctx.fills.map(({ coords, gradient }) => ({ coords, type: gradient.type, stops: gradient.stops }));
  assert.deepEqual(record(a), record(b));
  for (const [x, y] of [[0, 0], [64, 48], [128, 128], [256, 256]]) {
    assert.deepEqual(sample(a, x, y), sample(scaled, x / 2, y / 2));
  }
});

test('backdrop rejects non-finite/empty dimensions before drawing and restores state on drawing failure', () => {
  for (const size of [0, -1, NaN, Infinity]) {
    const ctx = recordingContext();
    assert.throws(() => paintTankBackdrop(ctx, size, 256), RangeError);
    assert.throws(() => paintTankBackdrop(ctx, 256, size), RangeError);
    assert.equal(ctx.saves, 0); assert.equal(ctx.fills.length, 0);
  }
  const ctx = recordingContext();
  ctx.fillRect = () => { throw new Error('simulated Canvas failure'); };
  assert.throws(() => paintTankBackdrop(ctx, 256, 256), /simulated Canvas failure/);
  assert.equal(ctx.restores, 1);
  assert.equal(ctx.fillStyle, '#123456');
});

test('sand shades are deterministic, bounded and fine-grained across the floor', () => {
  const shades = [];
  for (let row = 0; row <= 26; row += 1) {
    for (let col = 0; col <= 48; col += 1) {
      const u = col / 48, v = row / 26, shade = sandShadeAt(u, v);
      assert.equal(shade, sandShadeAt(u, v));
      assert.ok(Number.isFinite(shade) && shade >= 0.1 && shade <= 0.42);
      assert.ok(Math.abs(shade - 0.16 - (1 - v) * 0.2) <= 0.04 + Number.EPSILON, 'ripples never become broad mud patches');
      if (col > 0) assert.ok(Math.abs(shade - shades.at(-1)) < 0.06);
      if (row > 0) assert.ok(Math.abs(shade - shades[shades.length - 49]) < 0.06);
      shades.push(shade);
    }
  }
  const colors = shades.map(shade => {
    const a = rgba(SAND_COLORS.light).slice(0, 3).map(linear);
    const b = rgba(SAND_COLORS.shade).slice(0, 3).map(linear);
    return mix(a, b, shade).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  });
  assert.ok(Math.max(...colors) - Math.min(...colors) < 0.06, 'vertex colour contrast stays subtle');
  assert.ok(sandShadeAt(0.5, 0) - sandShadeAt(0.5, 1) > 0.13, 'rear sand recedes gently');
  assert.equal(sandShadeAt(-1, 2), sandShadeAt(0, 1));
});

test('night palette recedes in depth while preserving cool fish key/fill instead of crushing exposure', () => {
  const { day, night } = SCENE_PALETTES;
  assert.ok(Object.isFrozen(SCENE_PALETTES) && Object.isFrozen(night) && Object.isFrozen(night.colors));
  assert.deepEqual(Object.keys(day.colors), Object.keys(night.colors));
  for (const palette of [day, night]) {
    for (const css of Object.values(palette.colors)) rgba(css);
    for (const field of ['exposure', 'hemiIntensity', 'keyIntensity', 'fillIntensity', 'rimIntensity']) {
      assert.ok(Number.isFinite(palette[field]) && palette[field] > 0);
    }
  }
  for (const surface of ['wall', 'sand']) {
    const ratio = luminance(rgba(night.colors[surface])) / luminance(rgba(day.colors[surface]));
    assert.ok(ratio > 0.08 && ratio < 0.3, `${surface} falls into moonlight without becoming black`);
  }
  assert.ok(night.exposure >= 0.9 && night.exposure < 1.2);
  assert.ok(night.keyIntensity >= 0.85 && night.fillIntensity >= 0.3 && night.hemiIntensity >= 0.5);
  assert.ok(luminance(rgba(night.colors.key)) > luminance(rgba(night.colors.wall)) * 1.8);
  for (const light of ['key', 'fill', 'rim', 'caustic']) {
    const [r, , b] = rgba(night.colors[light]);
    assert.ok(b > r, `${light} shares the cool night light rather than a leftover warm day highlight`);
  }
});

test('every water shares one air colour with the toolbar, and it turns dark with the lamp', () => {
  for (const [id, tint] of Object.entries(WATER_TINTS)) {
    assert.equal(roomColor(id, 0), tint.room[0]);
    assert.equal(roomColor(id, 1), tint.room[1]);
    assert.ok(luminance(rgba(roomColor(id, 0))) > 0.8, `${id}: dark text stays readable by day`);
    assert.ok(luminance(rgba(roomColor(id, 1))) < 0.02, `${id}: light text stays readable at night`);
    assert.ok(luminance(rgba(tint.day[1])) > luminance(rgba(tint.day[0])), `${id}: brighter near the surface`);
    assert.match(roomColor(id, 0.5), /^#[0-9a-f]{6}$/);
  }
  assert.equal(roomColor('unknown', 0), WATER_TINTS.default.room[0]);
});
