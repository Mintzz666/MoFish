// Runs in the page against the decoded PNG. Keep it self-contained for CDP.
export function photoContent(pixels, width, height) {
  const left = Math.round(width * .12), top = Math.round(height * .12);
  const right = width * .88, bottom = height * .72;
  const lo = [255, 255, 255], hi = [0, 0, 0];

  // The phone drawer shifts the scene. A sparse grid can miss a whole fish
  // at night, so measure contrast at every pixel inside the same crop.
  for (let y = top; y < bottom; y++) {
    for (let x = left, i = (y * width + left) * 4; x < right; x++, i += 4) {
      for (let c = 0; c < 3; c++) {
        const value = pixels[i + c];
        lo[c] = Math.min(lo[c], value);
        hi[c] = Math.max(hi[c], value);
      }
    }
  }

  // Retain the original, independent colour grid. A handful of isolated
  // bright pixels on an otherwise blank image must not count as a scene.
  const dx = Math.max(1, Math.round(width / 30)), dy = Math.max(1, Math.round(height / 30));
  const colors = new Set();
  for (let y = top; y < bottom; y += dy) {
    for (let x = left; x < right; x += dx) {
      const i = (y * width + x) * 4;
      colors.add((pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2]);
    }
  }
  const channelRanges = hi.map((value, c) => value - lo[c]);
  return { range: Math.min(...channelRanges), channelRanges, contentColors: colors.size };
}
