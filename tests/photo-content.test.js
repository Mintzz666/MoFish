import test from 'node:test';
import assert from 'node:assert/strict';
import { photoContent } from './helpers/photo-content.mjs';

const width = 414, height = 888;
const measure = pixels => photoContent(pixels, width, height);

test('moonlit postcard measures detail between grid points in all three channels', () => {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    const shade = (i / 4) % 37;
    pixels.set([33 + shade, 60 + shade, 90 + shade, 255], i);
  }
  const flat = measure(pixels);
  assert.equal(flat.range, 36);
  assert.ok(flat.contentColors > 16);
  // Small dark detail falls between grid points at x=50,64 and y=107,137.
  for (let y = 115; y < 122; y++) for (let x = 55; x < 61; x++) {
    pixels.set([16, 24, 36, 255], (y * width + x) * 4);
  }
  assert.deepEqual(measure(pixels), {
    range: 53, channelRanges: [53, 72, 90], contentColors: flat.contentColors
  });
});

test('postcard borders, a stray highlight and a single bright channel cannot pass as a scene', () => {
  const pixels = new Uint8ClampedArray(width * height * 4);
  pixels.fill(255, 0, width * 12 * 4);
  pixels.fill(255, width * 812 * 4);
  assert.equal(measure(pixels).range, 0);
  const i = (120 * width + 60) * 4;
  pixels.set([255, 255, 255, 255], i);
  assert.equal(measure(pixels).contentColors, 1);
  pixels.set([255, 0, 0, 255], i);
  assert.equal(measure(pixels).range, 0);
});
