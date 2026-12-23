// 水里的远景：5 款内置背景 + 本机自定义图片（仅存本机浏览器，不上云）。内置的都是大片柔光，不和小鱼抢。
import { paintTankBackdrop } from './scene-palette.js';

export const BACKDROP_KEY = 'mofish.backdrop';
export const MAX_CUSTOM_FILE_BYTES = 12 * 1024 * 1024;
export const MAX_CUSTOM_DATA_URL_LENGTH = 1_800_000;

export const BACKDROP_PRESETS = Object.freeze([
  Object.freeze({ id: 'default', name: '清浅水色', note: '默认浅蓝绿光感，清爽通透' }),
  Object.freeze({ id: 'mist', name: '远山雾岚', note: '淡淡青绿远山，留白柔和' }),
  Object.freeze({ id: 'dawn', name: '晨曦暖光', note: '柔杏暖光过渡，像清晨窗边' }),
  Object.freeze({ id: 'deep', name: '静谧深海', note: '深邃海蓝背板，更衬亮色小鱼' }),
  Object.freeze({ id: 'paper', name: '素雅宣纸', note: '温润米白与淡影，极简画廊感' })
]);

export const BACKDROP_PRESET_BY_ID = Object.freeze(
  Object.fromEntries(BACKDROP_PRESETS.map((preset) => [preset.id, preset]))
);

export const DEFAULT_BACKDROP = Object.freeze({ kind: 'preset', presetId: 'default' });

const ALLOWED_DATA_URL = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const ALLOWED_MIME = /^image\/(?:png|jpeg|jpg|webp|gif|avif|bmp)$/i;

export function isDefaultBackdrop(pref) {
  const normalized = normalizeBackdrop(pref);
  return normalized.kind === 'preset' && normalized.presetId === 'default';
}

export function normalizeBackdrop(value) {
  if (!value || typeof value !== 'object') return DEFAULT_BACKDROP;
  if (value.kind === 'preset' && typeof value.presetId === 'string' && BACKDROP_PRESET_BY_ID[value.presetId]) {
    return { kind: 'preset', presetId: value.presetId };
  }
  if (
    value.kind === 'custom'
    && typeof value.dataUrl === 'string'
    && value.dataUrl.length <= MAX_CUSTOM_DATA_URL_LENGTH
    && ALLOWED_DATA_URL.test(value.dataUrl)
  ) {
    const rawName = typeof value.name === 'string' ? value.name.trim() : '';
    return {
      kind: 'custom',
      dataUrl: value.dataUrl,
      name: rawName ? rawName.slice(0, 40) : '自定义图片'
    };
  }
  return DEFAULT_BACKDROP;
}

export function readBackdropPref(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem?.(BACKDROP_KEY);
    if (!raw) return DEFAULT_BACKDROP;
    return normalizeBackdrop(JSON.parse(raw));
  } catch {
    return DEFAULT_BACKDROP;
  }
}

export function writeBackdropPref(pref, storage = globalThis.localStorage) {
  const normalized = normalizeBackdrop(pref);
  try {
    if (!storage?.setItem) return { ok: false, pref: normalized, reason: 'unavailable' };
    if (isDefaultBackdrop(normalized)) {
      storage.removeItem?.(BACKDROP_KEY);
    } else {
      storage.setItem(BACKDROP_KEY, JSON.stringify(normalized));
    }
    return { ok: true, pref: normalized };
  } catch {
    return { ok: false, pref: normalized, reason: 'quota' };
  }
}

/** 等比居中裁切（cover）把图片铺满指定画布区域，避免拉伸变形。 */
export function drawCoverImage(ctx, image, width, height, { baseColor = '#dcece8' } = {}) {
  const srcW = Number(image?.naturalWidth || image?.width) || 0;
  const srcH = Number(image?.naturalHeight || image?.height) || 0;
  if (!ctx || width < 1 || height < 1 || srcW < 1 || srcH < 1) return false;
  ctx.save();
  if (baseColor) {
    ctx.fillStyle = baseColor;
    ctx.fillRect(0, 0, width, height);
  }
  const targetRatio = width / height;
  const srcRatio = srcW / srcH;
  let sx = 0;
  let sy = 0;
  let sw = srcW;
  let sh = srcH;
  if (srcRatio > targetRatio) {
    sw = srcH * targetRatio;
    sx = (srcW - sw) * 0.5;
  } else {
    sh = srcW / targetRatio;
    sy = (srcH - sh) * 0.5;
  }
  ctx.drawImage(image, sx, sy, sw, sh, 0, 0, width, height);
  ctx.restore();
  return true;
}

const wash = (ctx, width, height, gradient, stops) => {
  for (const [at, color] of stops) gradient.addColorStop(at, color);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);
};

/** 一道远山：山脊化开，山脚沉进雾里。叠几遍错开的浅色代替模糊滤镜。 */
function drawRidge(ctx, width, height, points, rgb, alpha) {
  const passes = 6;
  for (let pass = 0; pass < passes; pass += 1) {
    const drop = pass * height * 0.006;
    ctx.beginPath();
    ctx.moveTo(0, height);
    ctx.lineTo(0, points[0][1] * height + drop);
    for (let i = 0; i < points.length - 1; i += 1) {
      const [x0, y0] = points[i], [x1, y1] = points[i + 1];
      ctx.quadraticCurveTo(x0 * width, y0 * height + drop, (x0 + x1) / 2 * width, (y0 + y1) / 2 * height + drop);
    }
    const last = points[points.length - 1];
    ctx.lineTo(last[0] * width, last[1] * height + drop);
    ctx.lineTo(width, height);
    ctx.closePath();
    const top = Math.min(...points.map(([, y]) => y)) * height, fade = ctx.createLinearGradient(0, top, 0, top + height * 0.34);
    fade.addColorStop(0, `rgba(${rgb},${(alpha / passes).toFixed(4)})`);
    fade.addColorStop(1, `rgba(${rgb},0)`);
    ctx.fillStyle = fade;
    ctx.fill();
  }
}

/** 两侧和水底略微收暗，中间留亮。各款背景都有，只是深浅不同。 */
function paintPresetDepth(ctx, width, height, presetId) {
  const [rgb, edge, floor] = { deep: ['4,20,32', 0.34, 0.3], paper: ['96,86,68', 0.12, 0.1], dawn: ['120,84,64', 0.1, 0.06] }[presetId] || ['48,84,84', 0.13, 0.08];
  wash(ctx, width, height, ctx.createLinearGradient(0, 0, width, 0), [
    [0, `rgba(${rgb},${edge})`], [0.28, `rgba(${rgb},${(edge * 0.18).toFixed(3)})`], [0.5, `rgba(${rgb},0)`],
    [0.72, `rgba(${rgb},${(edge * 0.18).toFixed(3)})`], [1, `rgba(${rgb},${edge})`]
  ]);
  wash(ctx, width, height, ctx.createLinearGradient(0, height * 0.55, 0, height), [[0, `rgba(${rgb},0)`], [1, `rgba(${rgb},${floor})`]]);
}

export function paintPresetBackdrop(presetId, ctx, width, height) {
  if (!ctx || width < 1 || height < 1) return;
  if (!presetId || presetId === 'default' || !BACKDROP_PRESET_BY_ID[presetId]) {
    paintTankBackdrop(ctx, width, height);
    return;
  }

  ctx.save();
  try {
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    const vertical = () => ctx.createLinearGradient(0, 0, 0, height);
    const glow = (x, y, r) => ctx.createRadialGradient(width * x, height * y, 0, width * x, height * y, width * r);
    if (presetId === 'mist') { // 远山雾岚：三重淡青的山，一层比一层近
      wash(ctx, width, height, vertical(), [[0, '#f5f9f6'], [0.5, '#e3eeea'], [1, '#c3d7d2']]);
      wash(ctx, width, height, glow(0.3, 0.12, 0.5), [[0, 'rgba(255,255,250,0.8)'], [1, 'rgba(255,255,250,0)']]);
      drawRidge(ctx, width, height, [[0, 0.5], [0.12, 0.43], [0.27, 0.5], [0.43, 0.36], [0.57, 0.46], [0.72, 0.4], [0.87, 0.48], [1, 0.42]], '132,170,166', 0.3);
      drawRidge(ctx, width, height, [[0, 0.62], [0.18, 0.53], [0.36, 0.63], [0.55, 0.54], [0.74, 0.62], [0.9, 0.52], [1, 0.57]], '104,148,144', 0.34);
      drawRidge(ctx, width, height, [[0, 0.74], [0.2, 0.69], [0.42, 0.77], [0.66, 0.7], [0.84, 0.76], [1, 0.71]], '84,128,126', 0.32);
    } else if (presetId === 'dawn') { // 晨曦暖光：右上方一团刚亮起来的暖色，落到水底转凉
      wash(ctx, width, height, vertical(), [[0, '#fff5ec'], [0.36, '#fbe6d6'], [0.7, '#e9d6cb'], [1, '#c9c8c6']]);
      wash(ctx, width, height, glow(0.7, 0.1, 0.56), [[0, 'rgba(255,240,212,0.95)'], [0.5, 'rgba(255,220,186,0.36)'], [1, 'rgba(255,214,180,0)']]);
    } else if (presetId === 'deep') { // 静谧深海：只有正上方透下一点光
      wash(ctx, width, height, vertical(), [[0, '#3f8fa9'], [0.34, '#236480'], [0.7, '#143f57'], [1, '#0c2a3d']]);
      wash(ctx, width, height, glow(0.48, -0.08, 0.62), [[0, 'rgba(150,222,234,0.6)'], [0.45, 'rgba(96,180,202,0.2)'], [1, 'rgba(40,110,136,0)']]);
    } else if (presetId === 'paper') { // 素雅宣纸：一张迎着光的纸，什么都不画
      wash(ctx, width, height, vertical(), [[0, '#fdfbf7'], [0.5, '#f4efe6'], [1, '#ddd5c7']]);
      wash(ctx, width, height, glow(0.48, 0.2, 0.52), [[0, 'rgba(255,255,252,0.85)'], [1, 'rgba(255,252,244,0)']]);
    }
    paintPresetDepth(ctx, width, height, presetId);
  } finally {
    ctx.restore();
  }
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片无法解码'));
    img.src = src;
  });
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.readAsDataURL(file);
  });
}

/**
 * 在浏览器本机读取、等比裁切并压缩用户选择的图片，不产生任何网络请求。
 * 输出 2:1，铺满整个窗口的后墙仍然清楚，又控制在适合本地保存的大小。
 */
export async function prepareCustomBackdrop(file, {
  doc = globalThis.document,
  maxWidth = 1280,
  maxHeight = 640,
  maxBytes = MAX_CUSTOM_FILE_BYTES
} = {}) {
  if (!file) throw new Error('请选择一张图片。');
  if (file.type && !ALLOWED_MIME.test(file.type)) {
    throw new Error('请选择 PNG、JPG 或 WebP 格式的图片。');
  }
  if (Number.isFinite(file.size) && file.size > maxBytes) {
    throw new Error('图片超过 12MB，请换一张小一点的图片。');
  }

  let objectUrl = null;
  let img = null;
  try {
    if (typeof URL?.createObjectURL === 'function' && typeof Blob !== 'undefined' && file instanceof Blob) {
      objectUrl = URL.createObjectURL(file);
      img = await loadImageElement(objectUrl);
    } else {
      const dataUrl = await readFileAsDataUrl(file);
      img = await loadImageElement(dataUrl);
    }
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }

  const canvas = doc.createElement('canvas');
  canvas.width = maxWidth;
  canvas.height = maxHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx || !drawCoverImage(ctx, img, maxWidth, maxHeight)) {
    throw new Error('这张图片暂时无法作为鱼缸背景，请换一张试试。');
  }

  let dataUrl = '';
  for (const quality of [0.86, 0.74, 0.62]) {
    dataUrl = canvas.toDataURL('image/jpeg', quality);
    if (dataUrl && dataUrl.length <= MAX_CUSTOM_DATA_URL_LENGTH && ALLOWED_DATA_URL.test(dataUrl)) break;
  }
  if (!ALLOWED_DATA_URL.test(dataUrl)) {
    dataUrl = canvas.toDataURL('image/png');
  }
  canvas.width = 0;
  canvas.height = 0;

  if (!ALLOWED_DATA_URL.test(dataUrl) || dataUrl.length > MAX_CUSTOM_DATA_URL_LENGTH) {
    throw new Error('图片处理后仍然过大，请换一张分辨率更轻的图片。');
  }

  const name = typeof file.name === 'string' && file.name.trim()
    ? file.name.replace(/\.[^.]+$/, '').trim().slice(0, 40)
    : '自定义图片';

  return { kind: 'custom', dataUrl, name: name || '自定义图片' };
}
