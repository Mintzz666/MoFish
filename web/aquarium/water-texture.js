// 程序生成的水纹：3D 着色器与 2D 画布共用。不依赖 Three.js，2D 会话不会因此下载 3D 引擎。
const TAU = Math.PI * 2;

function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * R = 焦散：撒一片光子穿过可平铺的波面，按斜率偏折后累积；G = 平铺噪声（沙粒、石纹）。
 * 固定种子、纯计算，不下载任何贴图；256² 约十几毫秒，整个会话只算一次。
 */
export function paintWaterTexture(size = 256, photons = 420) {
  const rnd = seeded(20261222);
  const waves = [];
  while (waves.length < 15) {
    const kx = Math.round((rnd() - 0.5) * 12), ky = Math.round((rnd() - 0.5) * 12), k = Math.hypot(kx, ky);
    if (k < 1.9 || k > 6.2) continue;
    waves.push({ kx, ky, amp: 0.0105 / Math.pow(k, 1.12), phase: rnd() * TAU });
  }
  // sin(a+b) 拆成按行/按列查表，避免上百万次三角函数
  const table = waves.map(({ kx, ky, phase }) => {
    const row = new Float32Array(photons * 4);
    for (let i = 0; i < photons; i += 1) {
      const x = i / photons * TAU;
      row[i * 4] = Math.cos(kx * x + phase); row[i * 4 + 1] = Math.sin(kx * x + phase);
      row[i * 4 + 2] = Math.cos(ky * x); row[i * 4 + 3] = Math.sin(ky * x);
    }
    return row;
  });
  const light = new Float32Array(size * size);
  for (let j = 0; j < photons; j += 1) {
    for (let i = 0; i < photons; i += 1) {
      let sx = 0, sy = 0;
      for (let w = 0; w < waves.length; w += 1) {
        const row = table[w];
        const slope = (row[i * 4] * row[j * 4 + 2] - row[i * 4 + 1] * row[j * 4 + 3]) * waves[w].amp;
        sx += slope * waves[w].kx; sy += slope * waves[w].ky;
      }
      const px = ((i / photons + sx + 1) % 1) * size, py = ((j / photons + sy + 1) % 1) * size;
      const x0 = Math.floor(px) % size, y0 = Math.floor(py) % size, fx = px - Math.floor(px), fy = py - Math.floor(py);
      const x1 = (x0 + 1) % size, y1 = (y0 + 1) % size;
      light[y0 * size + x0] += (1 - fx) * (1 - fy); light[y0 * size + x1] += fx * (1 - fy);
      light[y1 * size + x0] += (1 - fx) * fy; light[y1 * size + x1] += fx * fy;
    }
  }
  const mean = photons * photons / (size * size);
  const noise = new Float32Array(size * size);
  for (const [cells, weight] of [[8, 0.42], [21, 0.28], [55, 0.18], [128, 0.12]]) {
    const lattice = Float32Array.from({ length: cells * cells }, rnd);
    for (let y = 0; y < size; y += 1) {
      const gy = y / size * cells, y0 = Math.floor(gy), ty = gy - y0, wy = ty * ty * (3 - 2 * ty);
      for (let x = 0; x < size; x += 1) {
        const gx = x / size * cells, x0 = Math.floor(gx), tx = gx - x0, wx = tx * tx * (3 - 2 * tx);
        const at = (a, b) => lattice[(b % cells) * cells + (a % cells)];
        const top = at(x0, y0) * (1 - wx) + at(x0 + 1, y0) * wx, bottom = at(x0, y0 + 1) * (1 - wx) + at(x0 + 1, y0 + 1) * wx;
        noise[y * size + x] += (top * (1 - wy) + bottom * wy) * weight;
      }
    }
  }
  const data = new Uint8Array(size * size * 2);
  for (let i = 0; i < light.length; i += 1) {
    data[i * 2] = Math.round(255 * (1 - Math.exp(-0.62 * light[i] / mean)));
    data[i * 2 + 1] = Math.round(255 * Math.min(1, noise[i]));
  }
  return data;
}
