// 鱼缸背板背景：内置 5 款轻量手绘背景 + 本机自定义图片（仅存本机浏览器，不上云）。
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

function drawRidge(ctx, width, height, points, baseColor, fadeColor) {
  ctx.beginPath();
  ctx.moveTo(0, height);
  ctx.lineTo(0, points[0][1] * height);
  for (let i = 0; i < points.length - 1; i += 1) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[i + 1];
    const mx = ((x0 + x1) * 0.5) * width;
    const my = ((y0 + y1) * 0.5) * height;
    ctx.quadraticCurveTo(x0 * width, y0 * height, mx, my);
  }
  const last = points[points.length - 1];
  ctx.lineTo(last[0] * width, last[1] * height);
  ctx.lineTo(width, height);
  ctx.closePath();
  const grad = ctx.createLinearGradient(0, height * 0.35, 0, height);
  grad.addColorStop(0, baseColor);
  grad.addColorStop(1, fadeColor);
  ctx.fillStyle = grad;
  ctx.fill();
}

function paintPresetDepth(ctx, width, height, presetId) {
  const deep = presetId === 'deep';
  const paper = presetId === 'paper';
  const edgeColor = deep ? 'rgba(4,20,30,' : paper ? 'rgba(89,82,67,' : 'rgba(25,58,59,';
  const edge = ctx.createLinearGradient(0, 0, width, 0);
  edge.addColorStop(0, `${edgeColor}${deep ? 0.2 : paper ? 0.045 : 0.09})`);
  edge.addColorStop(0.18, `${edgeColor}${deep ? 0.05 : paper ? 0.012 : 0.02})`);
  edge.addColorStop(0.44, `${edgeColor}0)`);
  edge.addColorStop(0.66, `${edgeColor}0)`);
  edge.addColorStop(0.84, `${edgeColor}${deep ? 0.05 : paper ? 0.012 : 0.02})`);
  edge.addColorStop(1, `${edgeColor}${deep ? 0.21 : paper ? 0.05 : 0.1})`);
  ctx.fillStyle = edge;
  ctx.fillRect(0, 0, width, height);

  const floor = ctx.createLinearGradient(0, height * 0.62, 0, height);
  const floorTint = deep ? 'rgba(5,19,29,' : paper ? 'rgba(100,91,73,' : 'rgba(31,66,65,';
  floor.addColorStop(0, `${floorTint}0)`);
  floor.addColorStop(1, `${floorTint}${deep ? 0.18 : paper ? 0.075 : 0.095})`);
  ctx.fillStyle = floor;
  ctx.fillRect(0, 0, width, height);
}

function paintPaperFibers(ctx, width, height) {
  ctx.save();
  try {
    ctx.lineCap = 'round';
    for (let i = 0; i < 24; i += 1) {
      const x = ((i * 0.61803398875) % 1) * width;
      const y = ((i * 0.75487766625 + 0.13) % 1) * height;
      const length = width * (0.018 + (i % 4) * 0.006);
      ctx.strokeStyle = `rgba(111,101,82,${0.018 + (i % 3) * 0.006})`;
      ctx.lineWidth = 0.45 + (i % 3) * 0.2;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(x + length * 0.48, y + ((i % 5) - 2) * 0.5,
        x + length, y + ((i % 4) - 1.5) * 0.7);
      ctx.stroke();
    }
  } finally {
    ctx.restore();
  }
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
    if (presetId === 'mist') {
      const sky = ctx.createLinearGradient(0, 0, 0, height);
      sky.addColorStop(0, '#edf5f1');
      sky.addColorStop(0.54, '#d6e9e3');
      sky.addColorStop(1, '#bdd8d1');
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, width, height);

      const sun = ctx.createRadialGradient(width * 0.24, height * 0.24, 0, width * 0.24, height * 0.24, width * 0.34);
      sun.addColorStop(0, 'rgba(255,253,245,0.62)');
      sun.addColorStop(0.6, 'rgba(255,253,245,0.16)');
      sun.addColorStop(1, 'rgba(255,253,245,0)');
      ctx.fillStyle = sun;
      ctx.fillRect(0, 0, width, height);

      drawRidge(ctx, width, height, [
        [0, 0.58], [0.16, 0.44], [0.34, 0.53], [0.54, 0.38], [0.74, 0.49], [0.9, 0.41], [1, 0.48]
      ], 'rgba(143,182,175,0.44)', 'rgba(186,216,210,0.06)');
      drawRidge(ctx, width, height, [
        [0, 0.68], [0.18, 0.56], [0.4, 0.64], [0.62, 0.51], [0.82, 0.6], [1, 0.54]
      ], 'rgba(110,156,149,0.46)', 'rgba(176,209,202,0.12)');
      drawRidge(ctx, width, height, [
        [0, 0.78], [0.22, 0.69], [0.48, 0.75], [0.76, 0.67], [1, 0.74]
      ], 'rgba(92,139,134,0.34)', 'rgba(164,199,192,0.16)');

      const veil = ctx.createLinearGradient(0, height * 0.58, 0, height);
      veil.addColorStop(0, 'rgba(235,246,242,0)');
      veil.addColorStop(1, 'rgba(218,236,230,0.42)');
      ctx.fillStyle = veil;
      ctx.fillRect(0, height * 0.58, width, height * 0.42);
    } else if (presetId === 'dawn') {
      const wash = ctx.createLinearGradient(0, 0, 0, height);
      wash.addColorStop(0, '#f7e9dc');
      wash.addColorStop(0.38, '#efe8df');
      wash.addColorStop(0.72, '#d1e4df');
      wash.addColorStop(1, '#b0d1cb');
      ctx.fillStyle = wash;
      ctx.fillRect(0, 0, width, height);

      const glow = ctx.createRadialGradient(width * 0.72, height * 0.22, 0, width * 0.72, height * 0.22, width * 0.48);
      glow.addColorStop(0, 'rgba(255,244,220,0.72)');
      glow.addColorStop(0.45, 'rgba(252,226,196,0.28)');
      glow.addColorStop(1, 'rgba(252,226,196,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, width, height);

      const cloud = ctx.createRadialGradient(width * 0.3, height * 0.36, 0, width * 0.3, height * 0.36, width * 0.36);
      cloud.addColorStop(0, 'rgba(255,250,242,0.36)');
      cloud.addColorStop(1, 'rgba(255,250,242,0)');
      ctx.fillStyle = cloud;
      ctx.fillRect(0, 0, width, height);
    } else if (presetId === 'deep') {
      const sea = ctx.createLinearGradient(0, 0, 0, height);
      sea.addColorStop(0, '#235a71');
      sea.addColorStop(0.48, '#164054');
      sea.addColorStop(1, '#0c2635');
      ctx.fillStyle = sea;
      ctx.fillRect(0, 0, width, height);

      const crown = ctx.createRadialGradient(width * 0.46, 0, 0, width * 0.46, 0, width * 0.56);
      crown.addColorStop(0, 'rgba(134,218,232,0.34)');
      crown.addColorStop(0.55, 'rgba(84,174,196,0.12)');
      crown.addColorStop(1, 'rgba(20,66,86,0)');
      ctx.fillStyle = crown;
      ctx.fillRect(0, 0, width, height);

      // 柔和深海光束与微气泡散景
      for (let i = 0; i < 3; i += 1) {
        const rx = width * (0.24 + i * 0.26);
        const beam = ctx.createLinearGradient(rx, 0, rx + width * 0.08, height * 0.88);
        beam.addColorStop(0, 'rgba(176,236,244,0.14)');
        beam.addColorStop(1, 'rgba(176,236,244,0)');
        ctx.fillStyle = beam;
        ctx.beginPath();
        ctx.moveTo(rx - width * 0.05, 0);
        ctx.lineTo(rx + width * 0.05, 0);
        ctx.lineTo(rx + width * 0.14, height);
        ctx.lineTo(rx - width * 0.01, height);
        ctx.closePath();
        ctx.fill();
      }
      const bokeh = [
        [0.14, 0.34, 0.016, 0.12], [0.22, 0.62, 0.011, 0.1], [0.37, 0.28, 0.019, 0.1],
        [0.58, 0.44, 0.014, 0.11], [0.74, 0.26, 0.021, 0.09], [0.85, 0.56, 0.013, 0.12],
        [0.66, 0.72, 0.01, 0.08], [0.3, 0.74, 0.012, 0.08]
      ];
      for (const [bx, by, br, alpha] of bokeh) {
        ctx.fillStyle = `rgba(188,238,246,${alpha})`;
        ctx.beginPath();
        ctx.arc(bx * width, by * height, br * width, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (presetId === 'paper') {
      const sheet = ctx.createLinearGradient(0, 0, 0, height);
      sheet.addColorStop(0, '#f7f4ec');
      sheet.addColorStop(0.58, '#ede8dc');
      sheet.addColorStop(1, '#dfd8c9');
      ctx.fillStyle = sheet;
      ctx.fillRect(0, 0, width, height);

      const studio = ctx.createRadialGradient(width * 0.5, height * 0.34, 0, width * 0.5, height * 0.34, width * 0.56);
      studio.addColorStop(0, 'rgba(255,253,248,0.68)');
      studio.addColorStop(1, 'rgba(220,212,196,0)');
      ctx.fillStyle = studio;
      ctx.fillRect(0, 0, width, height);

      // 淡墨水草/竹叶剪影，留在两侧留出中间主舞台
      const stems = [
        [0.08, 1.0, 0.12, 0.42, 0.14, 0.24],
        [0.13, 1.0, 0.18, 0.54, 0.22, 0.36],
        [0.88, 1.0, 0.85, 0.46, 0.82, 0.26],
        [0.93, 1.0, 0.9, 0.58, 0.87, 0.4]
      ];
      ctx.strokeStyle = 'rgba(126,136,120,0.16)';
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(1.4, width * 0.005);
      for (const [x0, y0, cx, cy, x1, y1] of stems) {
        ctx.beginPath();
        ctx.moveTo(x0 * width, y0 * height);
        ctx.quadraticCurveTo(cx * width, cy * height, x1 * width, y1 * height);
        ctx.stroke();
      }
      const leaves = [
        [0.12, 0.46, -0.7, 0.06], [0.14, 0.36, 0.55, 0.055], [0.19, 0.52, 0.72, 0.052],
        [0.85, 0.48, 0.68, 0.06], [0.83, 0.36, -0.58, 0.054], [0.89, 0.56, -0.74, 0.05]
      ];
      ctx.fillStyle = 'rgba(130,142,126,0.14)';
      for (const [lx, ly, angle, len] of leaves) {
        ctx.save();
        ctx.translate(lx * width, ly * height);
        ctx.rotate(angle);
        ctx.beginPath();
        ctx.ellipse(len * width * 0.5, 0, len * width * 0.5, len * width * 0.14, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      paintPaperFibers(ctx, width, height);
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
 * 输出比例贴近鱼缸背板（约 1.91:1），控制在适合本地保存的大小。
 */
export async function prepareCustomBackdrop(file, {
  doc = globalThis.document,
  maxWidth = 1024,
  maxHeight = 540,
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
