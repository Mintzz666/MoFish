// Copy pixels only: no DOM overlays, persistence, animation or simulation work.
// The caller must establish that its renderer contains a real, current frame.
export function copyCanvasFrame(sourceCanvas, { createCanvas = () => document.createElement('canvas') } = {}) {
  const width = sourceCanvas?.width;
  const height = sourceCanvas?.height;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
    throw new Error('鱼缸画面尚未准备好，请稍后再拍。');
  }

  let snapshot;
  try {
    snapshot = createCanvas();
    if (!snapshot || snapshot === sourceCanvas) throw new Error('independent canvas required');
    snapshot.width = width;
    snapshot.height = height;
    const context = snapshot.getContext('2d');
    if (!context || context.isContextLost?.()) throw new Error('2D context unavailable');
    context.drawImage(sourceCanvas, 0, 0);
    if (context.isContextLost?.()) throw new Error('2D context lost while copying');
    return snapshot;
  } catch (cause) {
    // Release failed allocations, never resize/clear the live source canvas.
    if (snapshot && snapshot !== sourceCanvas) {
      snapshot.width = 0;
      snapshot.height = 0;
    }
    throw new Error('无法复制鱼缸画面，请稍后重试拍照。', { cause });
  }
}
