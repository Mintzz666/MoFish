// 鱼缸的公共尺度与地形：3D、2D 与游动逻辑读同一份数字。不依赖 Three.js。
import { smoothstep } from './motion.js';

/**
 * 宽和深固定（旧存档里的造景只记平面位置，换算永远不变）；
 * 水深跟着窗口走，见 frame.js。这里的 waterY 是 16:9 窗口下的水深，也是还没量到窗口时的初值。
 */
export const TANK = Object.freeze({
  width: 4.84,
  height: 2.8,
  depth: 2.2,
  waterY: 2.6,
  sandY: 0,
  front: 1.1
});

/** 沙面起伏：前低后高，左后方有个缓坡。旧存档里的造景只记平面坐标，会自动落在新的坡面上。 */
export function sandHeightAt(x, z) {
  const back = smoothstep((0.42 - z) / 1.5);
  const mound = Math.exp(-((x + 1.35) ** 2 * 0.55 + (z + 0.72) ** 2 * 1.5)) * 0.11
    + Math.exp(-((x - 1.75) ** 2 * 0.8 + (z + 0.8) ** 2 * 1.8)) * 0.06;
  return TANK.sandY + back * 0.2 + mound * back
    + Math.sin(x * 1.1 + z * 0.7) * 0.026 + Math.sin(x * 2.3 - z * 1.4) * 0.014 + 0.02;
}

// 与上面同一条公式的着色器版本，让铺地的草每一根都长在沙面上，而不是整块悬空。
export const SAND_HEIGHT_GLSL = `
  float mofishSand(vec2 p) {
    float back = smoothstep(0.0, 1.5, 0.42 - p.y);
    float mound = exp(-((p.x + 1.35) * (p.x + 1.35) * 0.55 + (p.y + 0.72) * (p.y + 0.72) * 1.5)) * 0.11
      + exp(-((p.x - 1.75) * (p.x - 1.75) * 0.8 + (p.y + 0.8) * (p.y + 0.8) * 1.8)) * 0.06;
    return back * 0.2 + mound * back + sin(p.x * 1.1 + p.y * 0.7) * 0.026 + sin(p.x * 2.3 - p.y * 1.4) * 0.014 + 0.02;
  }`;

// 真实的石头偏灰：[压灰程度, 目标色调]。只影响显示，不改动存档里的外观种子。
export const STONE_TONES = Object.freeze({
  ridged: Object.freeze([0.72, '#7e8789']),
  porous: Object.freeze([0.42, '#5d4c45']),
  smooth: Object.freeze([0.55, '#a39a8a']),
  layered: Object.freeze([0.62, '#6d757d']),
  blocky: Object.freeze([0.34, '#b89c78'])
});
