// Local-only photography. No state writes, network, account identifiers or persistent album.
const count = (value, max) => Number.isFinite(value) ? Math.min(max, Math.max(0, Math.floor(value))) : 0;

export function photoFilename(date = new Date()) {
  const pad = value => String(value).padStart(2, '0');
  return `mofish-${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}.png`;
}

const ASPECTS = Object.freeze({
  original: null,
  landscape: 4 / 3,
  portrait: 3 / 4,
  square: 1
});

function photoCrop(frame, aspect) {
  const targetAspect = ASPECTS[aspect] ?? ASPECTS.original;
  if (!targetAspect) return { sx: 0, sy: 0, sw: frame.width, sh: frame.height };
  const sourceAspect = frame.width / frame.height;
  if (sourceAspect > targetAspect) {
    const sw = frame.height * targetAspect;
    return { sx: (frame.width - sw) / 2, sy: 0, sw, sh: frame.height };
  }
  const sh = frame.width / targetAspect;
  return { sx: 0, sy: (frame.height - sh) / 2, sw: frame.width, sh };
}

/** Keep the selected crop ratio, with a bounded backing store on high-DPR devices. */
export function composePostcard(frame, { doc = document, night = false, fishCount = 0, decorCount = 0,
  when = '', aspect = 'original', caption = true } = {}) {
  if (!frame || !Number.isFinite(frame.width) || !Number.isFinite(frame.height) || frame.width < 2 || frame.height < 2) {
    throw new Error('画面还没准备好，请等小鱼游起来后再试。');
  }
  const selectedAspect = Object.hasOwn(ASPECTS, aspect) ? aspect : 'original';
  const { sx, sy, sw, sh } = photoCrop(frame, selectedAspect);
  const contentScale = Math.min(1, 1440 / sw, 1200 / sh);
  const width = Math.max(2, Math.round(sw * contentScale)), height = Math.max(2, Math.round(sh * contentScale));
  const withCaption = Boolean(caption);
  const pad = withCaption ? Math.max(12, Math.round(width * 0.022)) : 0;
  const footer = withCaption ? Math.max(64, Math.round(width * 0.065)) : 0;
  const card = doc.createElement('canvas');
  card.width = width + pad * 2; card.height = height + pad * 2 + footer;
  const ctx = card.getContext('2d');
  if (!ctx) throw new Error('此浏览器暂时无法制作图片。');
  if (withCaption) {
    ctx.fillStyle = night ? '#1b302b' : '#faf8ef';
    ctx.fillRect(0, 0, card.width, card.height);
  }
  if (sx === 0 && sy === 0 && sw === frame.width && sh === frame.height) {
    ctx.drawImage(frame, pad, pad, width, height);
  } else {
    ctx.drawImage(frame, sx, sy, sw, sh, pad, pad, width, height);
  }
  if (!withCaption) return card;
  const size = Math.max(14, Math.round(width * 0.018));
  ctx.textBaseline = 'middle';
  ctx.fillStyle = night ? '#e3eadd' : '#25473c';
  ctx.font = `600 ${size}px system-ui, "PingFang SC", sans-serif`;
  ctx.fillText('MoFish / 一方水景', pad, height + pad + footer * 0.42);
  ctx.fillStyle = night ? '#b2c7b8' : '#526c60';
  ctx.font = `${Math.max(11, Math.round(size * 0.72))}px system-ui, "PingFang SC", sans-serif`;
  ctx.fillText(`${count(fishCount, 12)} 位小伙伴 · ${count(decorCount, 24)} 件造景 · ${night ? '月光' : '日光'}`, pad, height + pad + footer * 0.78);
  if (when) { // 日后翻到这张照片，还记得是哪一天
    ctx.textAlign = 'right';
    ctx.fillText(when, card.width - pad, height + pad + footer * 0.42);
    ctx.textAlign = 'left';
  }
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
  const aspectControl = $('photo-aspect'), captionControl = $('photo-caption');
  let serial = 0, url = null, scope = getScope(), currentBlob = null, currentFilename = null, sharing = false;
  let frozenFrame = null, frozenContext = null;
  let renderActive = false, queuedRender = null;
  function photoOptions() {
    const selected = aspectControl?.value;
    return {
      aspect: Object.hasOwn(ASPECTS, selected) ? selected : 'original',
      caption: captionControl ? Boolean(captionControl.checked) : true
    };
  }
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
  function releaseOutput() {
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
  function releaseFrame() {
    if (frozenFrame) { frozenFrame.width = 1; frozenFrame.height = 1; }
    frozenFrame = null;
    frozenContext = null;
  }
  function release() {
    releaseOutput();
    releaseFrame();
  }
  function clear() {
    serial++;
    queuedRender = null;
    release();
    dialog.removeAttribute('aria-busy');
    $('photo-retake').disabled = false;
    scope = getScope();
    if (dialog.open) dialog.close();
  }
  function invalidateIfScopeChanged() { if (scope !== getScope()) clear(); }
  function ownsScope(expected, request) {
    if (expected === getScope()) return true;
    if (request === serial) clear();
    return false;
  }
  function finishWork(request) {
    if (request !== serial) return;
    dialog.removeAttribute('aria-busy');
    $('photo-retake').disabled = false;
  }
  async function renderFrozen(request, capturedScope) {
    if (!frozenFrame) return;
    if (renderActive) {
      queuedRender = { request, capturedScope };
      return;
    }
    renderActive = true;
    let card;
    try {
      card = compose(frozenFrame, { ...frozenContext, ...photoOptions(), doc });
      const blob = await encode(card);
      if (!ownsScope(capturedScope, request) || request !== serial || !dialog.open) return;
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
      if (ownsScope(capturedScope, request) && request === serial) $('photo-status').textContent = error.message || '暂时无法拍照，请重试。';
    } finally {
      // The captured frame is retained only while this dialog is open; each temporary composition is discarded.
      if (card && card !== frozenFrame) { card.width = 1; card.height = 1; }
      renderActive = false;
      finishWork(request);
      const queued = queuedRender;
      queuedRender = null;
      if (queued && queued.request === serial && queued.capturedScope === scope && dialog.open && frozenFrame) {
        void renderFrozen(queued.request, queued.capturedScope);
      }
    }
  }
  async function take() {
    const request = ++serial, capturedScope = getScope();
    scope = capturedScope;
    release();
    dialog.setAttribute('aria-busy', 'true');
    $('photo-retake').disabled = true;
    $('photo-status').textContent = '正在留下这一刻…';
    let renderStarted = false;
    try {
      if (beforeCapture) {
        await beforeCapture();
        if (!ownsScope(capturedScope, request) || request !== serial || !dialog.open) return;
      }
      const frame = capture();
      if (request !== serial || !dialog.open) {
        if (frame) { frame.width = 1; frame.height = 1; }
        return;
      }
      if (!ownsScope(capturedScope, request)) {
        if (frame) { frame.width = 1; frame.height = 1; }
        return;
      }
      frozenFrame = frame;
      frozenContext = { ...getContext() };
      renderStarted = true;
      await renderFrozen(request, capturedScope);
    } catch (error) {
      if (ownsScope(capturedScope, request) && request === serial) $('photo-status').textContent = error.message || '暂时无法拍照，请重试。';
    } finally {
      if (!renderStarted) finishWork(request);
    }
  }
  function recompose() {
    invalidateIfScopeChanged();
    if (!dialog.open || !frozenFrame) return;
    const request = ++serial, capturedScope = scope;
    releaseOutput();
    dialog.setAttribute('aria-busy', 'true');
    $('photo-retake').disabled = true;
    $('photo-status').textContent = '正在调整照片…';
    void renderFrozen(request, capturedScope);
  }
  async function open() {
    const requestedScope = getScope(), request = ++serial;
    try {
      await beforeOpen();
      if (!ownsScope(requestedScope, request) || request !== serial) return;
      scope = requestedScope;
      if (!dialog.open) dialog.showModal();
      await take();
    } catch (error) {
      if (!ownsScope(requestedScope, request) || request !== serial) return;
      const message = error.message || '暂时无法打开摄影预览。';
      $('photo-status').textContent = message;
      if (!dialog.open) onNotice(message);
    }
  }
  $('photo-close').addEventListener('click', () => dialog.close());
  $('photo-retake').addEventListener('click', () => { invalidateIfScopeChanged(); if (dialog.open) take(); });
  aspectControl?.addEventListener('change', recompose);
  captionControl?.addEventListener('change', recompose);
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
