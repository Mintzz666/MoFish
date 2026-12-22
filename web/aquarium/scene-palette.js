// Scene-only, deterministic colour/drawing data. No DOM, Three.js, random stream
// or animation: the backdrop is painted once into the scene's existing texture.
export const SCENE_PALETTES = Object.freeze({
  day: Object.freeze({
    colors: Object.freeze({
      bg: '#edf5ef', fog: '#d4e8df', water: '#91cfbd',
      key: '#fff6e8', fill: '#d9eee5',
      hemiSky: '#f5fbf6', hemiGround: '#cfc2a7',
      wall: '#fffef9', sand: '#fffaf0', pebbles: '#aa9e87',
      caustic: '#eaf6d8', mote: '#f2f8e9'
    }),
    exposure: 1.14, hemiIntensity: 1.2, keyIntensity: 2.2,
    fillIntensity: 0.52, rimIntensity: 2.15
  }),
  night: Object.freeze({
    colors: Object.freeze({
      bg: '#142732', fog: '#1b3541', water: '#487d8d',
      key: '#dfedff', fill: '#9ac6d4',
      hemiSky: '#668596', hemiGround: '#344751',
      wall: '#6d91a5', sand: '#c0c3b7', pebbles: '#8398a0',
      caustic: '#a9d0df', mote: '#bfdbe6'
    }),
    // Keep a cool, legible key/fill for the fish while the unlit wall and
    // substrate recede. Night is a change of light, not a black overlay.
    exposure: 1.02, hemiIntensity: 0.84, keyIntensity: 1.48,
    fillIntensity: 0.52, rimIntensity: 1.14
  })
});

export const SAND_COLORS = Object.freeze({ light: '#e8ddc4', shade: '#c8bc9f' });

// Normalised floor coordinates: u left→right, v back→front. Small ripples
// replace the old broad sideways brown patch; height and random seeds are not
// involved, so placement, saved decor and both geometry qualities stay intact.
export function sandShadeAt(u, v) {
  const x = Math.max(0, Math.min(1, u));
  const z = Math.max(0, Math.min(1, v));
  const edge = Math.pow(x * 2 - 1, 4) * 0.045;
  // Long, gently bending current lines carry most of the texture; a very
  // small cross-grain keeps the floor from looking like evenly spaced bands.
  const current = Math.sin((x * 1.65 + z * 0.46) * Math.PI * 8 + Math.sin(z * 6) * 0.45) * 0.007;
  const grain = Math.sin(x * 23 + z * 17) * Math.sin(x * 37 - z * 29) * 0.017;
  return 0.12 + (1 - z) * 0.18 + edge + current + grain;
}

export function paintTankBackdrop(ctx, width, height) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new RangeError('Backdrop dimensions must be positive and finite');
  }
  ctx.save();
  try {
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    const depth = ctx.createLinearGradient(0, 0, 0, height);
    depth.addColorStop(0, '#e5f1e7');
    depth.addColorStop(0.28, '#b5d8ca');
    depth.addColorStop(0.68, '#7eada0');
    depth.addColorStop(1, '#557d77');
    ctx.fillStyle = depth;
    ctx.fillRect(0, 0, width, height);

    // Broad, soft overhead wash, not a beam. The square texture stretches with
    // the existing wide wall, making a calm elliptical pool of upper light.
    const glow = ctx.createRadialGradient(width * 0.46, height * 0.02, 0,
      width * 0.46, height * 0.02, width * 0.76);
    glow.addColorStop(0, 'rgba(255,247,226,0.28)');
    glow.addColorStop(0.55, 'rgba(255,247,226,0.075)');
    glow.addColorStop(1, 'rgba(255,247,226,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);

    const edges = ctx.createLinearGradient(0, 0, width, 0);
    edges.addColorStop(0, 'rgba(27,62,63,0.18)');
    edges.addColorStop(0.18, 'rgba(27,62,63,0.035)');
    edges.addColorStop(0.42, 'rgba(24,65,70,0)');
    edges.addColorStop(0.64, 'rgba(24,65,70,0)');
    edges.addColorStop(0.84, 'rgba(27,62,63,0.035)');
    edges.addColorStop(1, 'rgba(27,62,63,0.19)');
    ctx.fillStyle = edges;
    ctx.fillRect(0, 0, width, height);

    const floor = ctx.createLinearGradient(0, height * 0.58, 0, height);
    floor.addColorStop(0, 'rgba(27,61,62,0)');
    floor.addColorStop(1, 'rgba(27,61,62,0.09)');
    ctx.fillStyle = floor;
    ctx.fillRect(0, 0, width, height);
  } finally {
    ctx.restore();
  }
}
