// Mac 上的 Safari 不像别的浏览器那样把触控板捏合报告成「按住 Ctrl 的滚轮」，而是另发一组手势事件。
// 不接住它，被放大的就是整个网页，而不是鱼缸。
// iPhone 和 iPad 也会发这组事件，但手指已经由指针事件处理过了（busy），那时只拦住网页放大，不重复缩放。

/** onZoom(factor, u, v)：factor < 1 是拉近；u、v 是指针在画面里的位置（0–1）。 */
export function listenForPinch(canvas, { signal, busy = () => false, onZoom }) {
  let last = 1;
  const on = (type, run) => canvas.addEventListener(type, (event) => { event.preventDefault(); run(event); }, { passive: false, signal });
  on('gesturestart', () => { last = 1; });
  on('gesturechange', (event) => {
    if (busy() || !(event.scale > 0)) return;
    const box = canvas.getBoundingClientRect();
    onZoom(last / event.scale, (event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height);
    last = event.scale;
  });
  on('gestureend', () => { last = 1; });
}
