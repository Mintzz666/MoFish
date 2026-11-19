// Local-only photography. No state writes, network, account identifiers or persistent album.
const count = (value, max) => Number.isFinite(value) ? Math.min(max, Math.max(0, Math.floor(value))) : 0;

export function photoFilename(date = new Date()) {
  const pad = value => String(value).padStart(2, '0');
  return `mofish-${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}.png`;
}

/** Preserve the entire aquarium; bounded backing store even on high-DPR devices. */
export function composePostcard(frame, { doc = document, night = false, fishCount = 0, decorCount = 0 } = {}) {
  if (!frame || !Number.isFinite(frame.width) || !Number.isFinite(frame.height) || frame.width < 2 || frame.height < 2) {
    throw new Error('画面还没准备好，请等小鱼游起来后再试。');
  }
  const ratio = Math.min(1, 1440 / frame.width, 1200 / frame.height);
  const width = Math.max(2, Math.round(frame.width * ratio)), height = Math.max(2, Math.round(frame.height * ratio));
  const pad = Math.max(12, Math.round(width * 0.022));
  const footer = Math.max(64, Math.round(width * 0.065));
  const card = doc.createElement('canvas');
  card.width = width + pad * 2; card.height = height + pad * 2 + footer;
  const ctx = card.getContext('2d');
  if (!ctx) throw new Error('此浏览器暂时无法制作图片。');
  ctx.fillStyle = night ? '#1b302b' : '#faf8ef';
  ctx.fillRect(0, 0, card.width, card.height);
  ctx.drawImage(frame, pad, pad, width, height);
  const size = Math.max(14, Math.round(width * 0.018));
  ctx.textBaseline = 'middle';
  ctx.fillStyle = night ? '#e3eadd' : '#25473c';
  ctx.font = `600 ${size}px system-ui, "PingFang SC", sans-serif`;
  ctx.fillText('MoFish / 一方水景', pad, height + pad + footer * 0.42);
  ctx.fillStyle = night ? '#b2c7b8' : '#526c60';
  ctx.font = `${Math.max(11, Math.round(size * 0.72))}px system-ui, "PingFang SC", sans-serif`;
  ctx.fillText(`${count(fishCount, 12)} 位小伙伴 · ${count(decorCount, 24)} 件造景 · ${night ? '月光' : '日光'}`, pad, height + pad + footer * 0.78);
  return card;
}

export function encodePNG(canvas, { timeoutMs = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('图片制作超时，鱼缸未受影响，可以重拍。')), timeoutMs);
    const fail = error => { clearTimeout(timer); reject(error); };
    try {
      canvas.toBlob(blob => {
        clearTimeout(timer);
        if (blob && blob.size > 0 && blob.type === 'image/png') resolve(blob);
        else reject(new Error('未能生成 PNG 图片，请重拍；鱼缸没有改变。'));
      }, 'image/png');
    } catch { fail(new Error('此浏览器未能导出图片，请重拍；鱼缸没有改变。')); }
  });
}

/** Capture immediately, encode asynchronously, discard every stale identity/request. */
export function createPhotoUI({ doc = document, capture, getContext, getScope, beforeOpen = async () => {}, beforeCapture = null,
  compose = composePostcard, encode = encodePNG, urls = URL, nav = globalThis.navigator, FileCtor = globalThis.File, onNotice = () => {} }) {
  const $ = id => doc.getElementById(id);
  const dialog = $('photo-dialog'), preview = $('photo-preview'), download = $('photo-download'), share = $('photo-share');
  let serial = 0, url = null, scope = getScope(), currentBlob = null, currentFilename = null, sharing = false;
  function buildSharePayload(blob, filename) {
    if (!blob || !filename || typeof nav?.share !== 'function' || typeof nav?.canShare !== 'function' || typeof FileCtor !== 'function') {
      return null;
    }
    try {
      const file = new FileCtor([blob], filename, { type: 'image/png' });
      const payload = { files: [file], title: 'MoFish 留影' };
      return nav.canShare(payload) ? payload : null;
    } catch { return null; }
  }
  function release() {
    if (url) urls.revokeObjectURL(url);
    url = null;
    currentBlob = null;
    currentFilename = null;
    sharing = false;
    preview.removeAttribute('src');
    download.removeAttribute('href');
    download.setAttribute('aria-disabled', 'true');
    download.tabIndex = -1;
    if (share) { share.hidden = true; share.disabled = true; }
  }
  function clear() {
    serial++;
    release();
    dialog.removeAttribute('aria-busy');
    $('photo-retake').disabled = false;
    scope = getScope();
    if (dialog.open) dialog.close();
  }
  function invalidateIfScopeChanged() { if (scope !== getScope()) clear(); }
  async function take() {
    const request = ++serial, capturedScope = getScope();
    scope = capturedScope;
    release();
    dialog.setAttribute('aria-busy', 'true');
    $('photo-retake').disabled = true;
    $('photo-status').textContent = '正在留下这一刻…';
    let frame, card;
    try {
      if (beforeCapture) {
        await beforeCapture();
        if (request !== serial || capturedScope !== getScope() || !dialog.open) return;
      }
      frame = capture();
      card = compose(frame, { ...getContext(), doc });
      const blob = await encode(card);
      if (request !== serial || capturedScope !== getScope() || !dialog.open) return;
      const filename = photoFilename();
      url = urls.createObjectURL(blob);
      currentBlob = blob;
      currentFilename = filename;
      preview.src = url;
      download.href = url;
      download.download = filename;
      download.setAttribute('aria-disabled', 'false');
      download.tabIndex = 0;
      const canShare = Boolean(share && buildSharePayload(blob, filename));
      if (share) { share.hidden = !canShare; share.disabled = !canShare; }
      $('photo-status').textContent = canShare
        ? '图片已在本机生成。可以保存、分享，也可以重拍；不会改动鱼缸。'
        : '图片已在本机生成。可以下载，也可以重拍；不会改动鱼缸。';
    } catch (error) {
      if (request === serial && capturedScope === getScope()) $('photo-status').textContent = error.message || '暂时无法拍照，请重试。';
    } finally {
      // Both canvases are task-local independent copies, never the live renderer.
      for (const image of new Set([frame, card])) if (image) { image.width = 1; image.height = 1; }
      if (request === serial) { dialog.removeAttribute('aria-busy'); $('photo-retake').disabled = false; }
    }
  }
  async function open() {
    const requestedScope = getScope(), request = ++serial;
    try {
      await beforeOpen();
      if (request !== serial || requestedScope !== getScope()) return;
      scope = requestedScope;
      if (!dialog.open) dialog.showModal();
      await take();
    } catch (error) {
      if (request !== serial || requestedScope !== getScope()) return;
      const message = error.message || '暂时无法打开摄影预览。';
      $('photo-status').textContent = message;
      if (!dialog.open) onNotice(message);
    }
  }
  $('photo-close').addEventListener('click', () => dialog.close());
  $('photo-retake').addEventListener('click', () => { invalidateIfScopeChanged(); if (dialog.open) take(); });
  // A queued close from an earlier preview must not clear a freshly reopened one.
  dialog.addEventListener('close', () => { if (!dialog.open) clear(); });
  download.addEventListener('click', event => {
    if (!url || scope !== getScope()) { event.preventDefault(); invalidateIfScopeChanged(); return; }
    $('photo-status').textContent = '正在交给浏览器下载。手机也可以长按预览图片保存。';
  });
  share?.addEventListener('click', async () => {
    if (sharing) return;
    if (!currentBlob || !currentFilename || scope !== getScope()) { invalidateIfScopeChanged(); return; }
    const payload = buildSharePayload(currentBlob, currentFilename);
    if (!payload) {
      share.hidden = true; share.disabled = true;
      $('photo-status').textContent = '当前浏览器不支持直接分享图片，可以点击「保存图片」。';
      return;
    }
    const request = serial, activeScope = scope;
    sharing = true;
    share.disabled = true;
    try {
      await nav.share(payload);
      if (request !== serial || activeScope !== getScope() || !dialog.open) return;
      $('photo-status').textContent = '已交给系统分享。';
    } catch (error) {
      if (request !== serial || activeScope !== getScope() || !dialog.open) return;
      $('photo-status').textContent = error?.name === 'AbortError'
        ? '已取消分享，图片仍保留在预览中。'
        : '暂时无法打开系统分享，可以点击「保存图片」。';
    } finally {
      if (request === serial) {
        sharing = false;
        share.disabled = !currentBlob || share.hidden;
      }
    }
  });
  return { open, clear, invalidateIfScopeChanged };
}
