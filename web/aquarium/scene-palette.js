// Scene-only, deterministic colour/drawing data. No DOM, Three.js, random stream
// or animation: the backdrop is painted once into the scene's existing texture.
export const SCENE_PALETTES = Object.freeze({
  day: Object.freeze({
    colors: Object.freeze({
      bg: '#edf3ec', fog: '#d7ece2', water: '#98dfd0',
      key: '#fffaf0', fill: '#cff0e5',
      hemiSky: '#f4fcf7', hemiGround: '#d0bf9c',
      wall: '#ffffff', sand: '#ffffff', pebbles: '#b6a88c',
      caustic: '#eefad8', mote: '#f2faea'
    }),
    exposure: 1.16, hemiIntensity: 1.22, keyIntensity: 2.28,
    fillIntensity: 0.52, rimIntensity: 2.15
  }),
  night: Object.freeze({
    colors: Object.freeze({
      bg: '#152934', fog: '#1f3a47', water: '#4b869b',
      key: '#c4e0f2', fill: '#79abc0',
      hemiSky: '#698da0', hemiGround: '#384e57',
      wall: '#6e96b2', sand: '#b2c6d4', pebbles: '#849fa9',
      caustic: '#a9d3e8', mote: '#c3e2f0'
    }),
    // Keep a cool, legible key/fill for the fish while the unlit wall and
    // substrate recede. Night is a change of light, not a black overlay.
    exposure: 1.04, hemiIntensity: 0.78, keyIntensity: 1.32,
    fillIntensity: 0.46, rimIntensity: 0.95
  })
});

export const SAND_COLORS = Object.freeze({ light: '#e6d9bc', shade: '#c9bea4' });

// Normalised floor coordinates: u left→right, v back→front. Small ripples
// replace the old broad sideways brown patch; height and random seeds are not
// involved, so placement, saved decor and both geometry qualities stay intact.
export function sandShadeAt(u, v) {
  const x = Math.max(0, Math.min(1, u));
  const z = Math.max(0, Math.min(1, v));
  const edge = Math.pow(x * 2 - 1, 4) * 0.045;
  const ripple = Math.sin(x * 23 + z * 17) * Math.sin(x * 37 - z * 29) * 0.025;
  return 0.12 + (1 - z) * 0.18 + edge + ripple;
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
    depth.addColorStop(0, '#dcebe2');
    depth.addColorStop(0.28, '#acd3c5');
    depth.addColorStop(0.68, '#7aafa4');
    depth.addColorStop(1, '#568782');
    ctx.fillStyle = depth;
    ctx.fillRect(0, 0, width, height);

    // Broad, soft overhead wash, not a beam. The square texture stretches with
    // the existing wide wall, making a calm elliptical pool of upper light.
    const glow = ctx.createRadialGradient(width * 0.46, height * 0.02, 0,
      width * 0.46, height * 0.02, width * 0.76);
    glow.addColorStop(0, 'rgba(255,248,227,0.30)');
    glow.addColorStop(0.55, 'rgba(255,248,227,0.08)');
    glow.addColorStop(1, 'rgba(255,248,227,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);

    const edges = ctx.createLinearGradient(0, 0, width, 0);
    edges.addColorStop(0, 'rgba(24,65,70,0.19)');
    edges.addColorStop(0.18, 'rgba(24,65,70,0.04)');
    edges.addColorStop(0.42, 'rgba(24,65,70,0)');
    edges.addColorStop(0.64, 'rgba(24,65,70,0)');
    edges.addColorStop(0.84, 'rgba(24,65,70,0.04)');
    edges.addColorStop(1, 'rgba(24,65,70,0.21)');
    ctx.fillStyle = edges;
    ctx.fillRect(0, 0, width, height);

    const floor = ctx.createLinearGradient(0, height * 0.58, 0, height);
    floor.addColorStop(0, 'rgba(28,65,70,0)');
    floor.addColorStop(1, 'rgba(28,65,70,0.10)');
    ctx.fillStyle = floor;
    ctx.fillRect(0, 0, width, height);
  } finally {
    ctx.restore();
  }
}
