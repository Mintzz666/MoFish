// Scene-only, deterministic colour/drawing data. No DOM, Three.js, random stream
// or animation: the backdrop is painted once into the scene's existing texture.
export const SCENE_PALETTES = Object.freeze({
  day: Object.freeze({
    colors: Object.freeze({
      bg: '#e9f2ea', water: '#9ddccb',
      key: '#fff2d8', fill: '#d5ecea', rim: '#eafff6',
      hemiSky: '#f1fbf6', hemiGround: '#bdb596',
      wall: '#ffffff', sand: '#e8dccb', pebbles: '#d8cdb9',
      caustic: '#f6ffe6', mote: '#f4fbe9'
    }),
    exposure: 1.13, hemiIntensity: 1.35, keyIntensity: 3.1,
    fillIntensity: 0.85, rimIntensity: 0.9
  }),
  night: Object.freeze({
    colors: Object.freeze({
      bg: '#142733', water: '#4a8397',
      key: '#cfe2ff', fill: '#86b4d2', rim: '#a9d4ff',
      hemiSky: '#6f94b8', hemiGround: '#2b4152',
      wall: '#7f9fb8', sand: '#94a7b3', pebbles: '#8aa0ad',
      caustic: '#9fd0f0', mote: '#8ff0e4'
    }),
    // 月光：主光冷而柔，环境压低；鱼仍由轮廓光勾出来，不是蒙一层黑。
    exposure: 1.02, hemiIntensity: 0.8, keyIntensity: 1.65,
    fillIntensity: 0.5, rimIntensity: 1.15
  })
});

export const SAND_COLORS = Object.freeze({ light: '#f3e6d0', shade: '#e0cfb4', soil: '#96805f' });

// 水色跟着背景走：[深处, 近水面]。水、侧玻璃倒影和远景的吸收共用这一对颜色，才像同一缸水。
export const WATER_TINTS = Object.freeze({
  default: Object.freeze({ day: Object.freeze(['#2f8583', '#a4dccd']), night: Object.freeze(['#12303f', '#2f6479']) }),
  mist: Object.freeze({ day: Object.freeze(['#7fb0a2', '#dcefe6']), night: Object.freeze(['#17333c', '#3a6673']) }),
  dawn: Object.freeze({ day: Object.freeze(['#b58f7a', '#fbe6cc']), night: Object.freeze(['#2a2c44', '#5d6186']) }),
  deep: Object.freeze({ day: Object.freeze(['#17566f', '#6fb9cd']), night: Object.freeze(['#0a2233', '#1f5068']) }),
  paper: Object.freeze({ day: Object.freeze(['#a9b39c', '#f2ecdc']), night: Object.freeze(['#23313a', '#556c76']) })
});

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
    depth.addColorStop(0, '#c9eee0');
    depth.addColorStop(0.28, '#8fd0c3');
    depth.addColorStop(0.68, '#4f9f9a');
    depth.addColorStop(1, '#387f7e');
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

/**
 * 远处的水草剪影：低对比、边缘柔和，只给默认水色添一层纵深。
 * 固定序列、不消耗随机种子；自带背景与自定义照片不画。
 */
export function paintDistantGarden(ctx, width, height) {
  ctx.save();
  try {
    ctx.lineCap = 'round';
    const layers = [
      { tone: '64,140,132', alpha: 0.05, reach: 0.62, width: 15, step: 0.0181 },
      { tone: '45,118,112', alpha: 0.055, reach: 0.46, width: 10, step: 0.0149 }
    ];
    for (const [index, layer] of layers.entries()) {
      for (let i = 0; i < 46; i += 1) {
        const n = (i * 0.61803398875 + index * 0.37) % 1;
        const u = n < 0.5 ? n * 0.72 : 1 - (1 - n) * 0.72; // 两侧密、中间疏，给游动留白
        const crowd = Math.pow(Math.abs(u - 0.5) * 2, 0.8);
        const tall = height * layer.reach * (0.28 + crowd * 0.72) * (0.6 + ((i * 0.7548776662) % 1) * 0.5);
        const x = u * width, lean = (((i * 0.5698402910) % 1) - 0.5) * width * 0.055;
        for (const [grow, fade] of [[2.3, 0.5], [1.5, 0.8], [0.8, 1]]) { // 三遍由宽到窄，代替模糊滤镜
          ctx.strokeStyle = `rgba(${layer.tone},${layer.alpha * fade})`;
          ctx.lineWidth = layer.width * grow;
          ctx.beginPath();
          ctx.moveTo(x, height);
          ctx.bezierCurveTo(x + lean * 0.2, height - tall * 0.4, x + lean * 0.7, height - tall * 0.75, x + lean, height - tall);
          ctx.stroke();
        }
      }
    }
  } finally {
    ctx.restore();
  }
}
