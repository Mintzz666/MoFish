// 水景的颜色与背板绘制：只有确定的数据与画法。不碰 DOM、不依赖 Three.js、不用随机数，也没有动画。
//
// 方向是「清水」：白天像一缸被柔光从上方照透的净水，底子接近白，颜色留给草、石和鱼；
// 关灯后是深蓝的月夜。水面以上是「空气」，和工具栏、浏览器标题栏连成一片。

export const SCENE_PALETTES = Object.freeze({
  day: Object.freeze({
    colors: Object.freeze({
      key: '#fff6e6', fill: '#dfeef2', rim: '#f4fffd',
      hemiSky: '#f3fbfd', hemiGround: '#cdc3b0',
      wall: '#ffffff', sand: '#f1e9dc', pebbles: '#ddd3c2',
      caustic: '#ffffff', mote: '#ffffff', glint: '#ffffff'
    }),
    exposure: 1.06, hemiIntensity: 1.5, keyIntensity: 2.7,
    fillIntensity: 0.6, rimIntensity: 0.9
  }),
  night: Object.freeze({
    colors: Object.freeze({
      key: '#c9dcff', fill: '#6d9cc4', rim: '#b4d8ff',
      hemiSky: '#6c97bd', hemiGround: '#1a2a37',
      wall: '#3a6179', sand: '#4d5f6b', pebbles: '#5b6c78',
      caustic: '#9cc9f2', mote: '#93efe6', glint: '#a9cfe8'
    }),
    // 月光：主光冷而柔，环境压低；鱼由轮廓光勾出来，不是蒙一层黑。
    exposure: 1.08, hemiIntensity: 1.0, keyIntensity: 1.9,
    fillIntensity: 0.55, rimIntensity: 1.5
  })
});

export const SAND_COLORS = Object.freeze({ light: '#f7f2e9', shade: '#e4dbcc', soil: '#bcae94' });

/**
 * 每种背景自带一套水：[深处, 近水面]，以及水面以上的空气色 room。
 * 水、远景的吸收、工具栏底色和浏览器标题栏共用这几个颜色，整个窗口才像同一缸水。
 */
export const WATER_TINTS = Object.freeze({
  default: Object.freeze({ day: Object.freeze(['#8abfc9', '#def2f3']), night: Object.freeze(['#0b2130', '#22536b']), room: Object.freeze(['#f6f8f9', '#0e1519']) }),
  mist: Object.freeze({ day: Object.freeze(['#a9c1bc', '#edf4f1']), night: Object.freeze(['#13272e', '#2c4c56']), room: Object.freeze(['#f6f8f6', '#11181a']) }),
  dawn: Object.freeze({ day: Object.freeze(['#cdb9ae', '#fdf0e6']), night: Object.freeze(['#171d30', '#3a4666']), room: Object.freeze(['#fbf8f5', '#14151d']) }),
  deep: Object.freeze({ day: Object.freeze(['#123b52', '#5aa2ba']), night: Object.freeze(['#071a28', '#153c52']), room: Object.freeze(['#eef4f6', '#0c1318']) }),
  paper: Object.freeze({ day: Object.freeze(['#c9c2b4', '#f8f4ec']), night: Object.freeze(['#1a2229', '#3d4b54']), room: Object.freeze(['#faf8f4', '#141618']) })
});

const channel = (hex, i) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
const mixHex = (a, b, t) => `#${[0, 1, 2].map((i) => Math.round(channel(a, i) + (channel(b, i) - channel(a, i)) * t).toString(16).padStart(2, '0')).join('')}`;

/** 水面以上的空气色。界面、浏览器标题栏和画面里的那一条都取这个值。 */
export function roomColor(presetId, night = 0) {
  const [day, dark] = (WATER_TINTS[presetId] || WATER_TINTS.default).room;
  return mixHex(day, dark, Math.max(0, Math.min(1, Number(night) || 0)));
}

/** 沙面深浅。u 左→右，v 后→前。细浪纹很轻，主要靠起伏自己受光。 */
export function sandShadeAt(u, v) {
  const x = Math.max(0, Math.min(1, u));
  const z = Math.max(0, Math.min(1, v));
  const current = Math.sin((x * 1.65 + z * 0.46) * Math.PI * 8 + Math.sin(z * 6) * 0.45) * 0.02;
  const grain = Math.sin(x * 23 + z * 17) * Math.sin(x * 37 - z * 29) * 0.02;
  return 0.16 + (1 - z) * 0.2 + current + grain;
}

function fill(ctx, width, height, gradient, stops) {
  for (const [at, color] of stops) gradient.addColorStop(at, color);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);
}

/** 默认背板：上亮下沉的一整片柔光，像水草缸后面那块磨砂灯箱。 */
export function paintTankBackdrop(ctx, width, height) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new RangeError('Backdrop dimensions must be positive and finite');
  }
  ctx.save();
  try {
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    fill(ctx, width, height, ctx.createLinearGradient(0, 0, 0, height), [
      [0, '#f3fbfb'], [0.28, '#dcf0f1'], [0.64, '#b0d7dd'], [1, '#8abfc9']
    ]);
    // 光从正上方铺下来，中间最亮，向两侧慢慢收
    fill(ctx, width, height, ctx.createRadialGradient(width * 0.48, height * -0.05, 0, width * 0.48, height * -0.05, width * 0.62), [
      [0, 'rgba(255,255,255,0.72)'], [0.5, 'rgba(255,255,255,0.24)'], [1, 'rgba(255,255,255,0)']
    ]);
    fill(ctx, width, height, ctx.createLinearGradient(0, 0, width, 0), [
      [0, 'rgba(58,110,122,0.24)'], [0.26, 'rgba(58,110,122,0.05)'], [0.5, 'rgba(58,110,122,0)'],
      [0.74, 'rgba(58,110,122,0.05)'], [1, 'rgba(58,110,122,0.24)']
    ]);
  } finally {
    ctx.restore();
  }
}

/**
 * 远处失焦的草影：低对比、边缘化开，只给默认水色添一层纵深。
 * 固定序列、不消耗随机种子；其他背景与自定义照片不画。
 */
export function paintDistantGarden(ctx, width, height) {
  ctx.save();
  try {
    ctx.lineCap = 'round';
    const layers = [
      { tone: '96,150,150', alpha: 0.016, reach: 0.5, width: 26 },
      { tone: '78,136,134', alpha: 0.019, reach: 0.34, width: 17 }
    ];
    for (const [index, layer] of layers.entries()) {
      for (let i = 0; i < 40; i += 1) {
        const n = (i * 0.61803398875 + index * 0.37) % 1;
        const u = n < 0.5 ? n * 0.74 : 1 - (1 - n) * 0.74; // 两侧密、中间疏，给游动留白
        const crowd = Math.pow(Math.abs(u - 0.5) * 2, 0.8);
        const tall = height * layer.reach * (0.24 + crowd * 0.76) * (0.6 + ((i * 0.7548776662) % 1) * 0.5);
        const x = u * width, lean = (((i * 0.5698402910) % 1) - 0.5) * width * 0.05;
        for (const [grow, fade] of [[3.4, 0.4], [2.2, 0.6], [1.3, 0.8], [0.7, 1]]) { // 由宽到窄叠几遍，代替模糊滤镜
          ctx.strokeStyle = `rgba(${layer.tone},${(layer.alpha * fade).toFixed(4)})`;
          ctx.lineWidth = layer.width * grow * width / 1024;
          ctx.beginPath();
          ctx.moveTo(x, height * 1.02);
          ctx.bezierCurveTo(x + lean * 0.2, height - tall * 0.4, x + lean * 0.7, height - tall * 0.75, x + lean, height - tall);
          ctx.stroke();
        }
      }
    }
  } finally {
    ctx.restore();
  }
}
