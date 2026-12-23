// 浏览器测试用什么画 3D。默认软件渲染（CPU）：没有显卡的电脑、Mac 和 GitHub 自动检查都能跑，结果一致。
// 有独立显卡的 Windows 电脑可以设 MOFISH_TEST_RENDERER=gpu，把绘制交给显卡，给 CPU 减负。
// 只在自己的环境里设这个变量，不要写进仓库；没设、写错或不是 Windows 时一律回到 CPU。
const SOFTWARE = ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader'];
const GPU = ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--use-gl=angle', '--use-angle=d3d11'];

export function usesGpu({ env = process.env, platform = process.platform } = {}) {
  return env.MOFISH_TEST_RENDERER === 'gpu' && platform === 'win32';
}

/** disableGpu：软件渲染时沿用各脚本原来的 --disable-gpu；用显卡时不能带它。 */
export function rendererArgs({ disableGpu = false, env = process.env, platform = process.platform } = {}) {
  if (usesGpu({ env, platform })) return [...GPU];
  return [...(disableGpu ? ['--disable-gpu'] : []), ...SOFTWARE];
}

export function rendererLabel(options) {
  return usesGpu(options) ? '显卡（D3D11）' : 'CPU 软件渲染';
}
