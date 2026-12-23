// 「在水里」这件事：一张程序生成的水纹贴图 + 一段注入到所有材质的着色代码。
//
// 以前焦散只是沙面上的一层发光贴片，鱼和石头不受影响，于是看起来像沙子上有油渍。
// 现在由同一束阳光穿过水面，按真实折射聚出亮线，再调制主光：
// 沙、石、叶、鱼背同时被扫过，落在阴影里的地方不会发亮。
// 远处按「光在水里走了多远」吸收并融进水色，因此水有体积，而不是一层灰雾。
import * as THREE from 'three';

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

let sharedPixels = null; // 切换 2D/3D、重建画布时复用像素，只重新上传

export function createWater({ waterY, frontZ, level = 1 } = {}) {
  sharedPixels ||= paintWaterTexture();
  const texture = new THREE.DataTexture(sharedPixels, 256, 256, THREE.RGFormat, THREE.UnsignedByteType);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  const materials = new Set();
  const uniforms = {
    uWaterTime: { value: 0 },
    uWaterTex: { value: texture },
    uSun: { value: new THREE.Vector2(0.2, 0.5) },       // 阳光每下沉 1 单位的水平偏移
    uTank: { value: new THREE.Vector2(waterY, frontZ) },
    uCaustic: { value: 1 },
    uMurk: { value: 0.12 },
    uAbsorb: { value: new THREE.Color(0.075, 0.022, 0.018) },
    uDeep: { value: new THREE.Color('#3d8583') },
    uShallow: { value: new THREE.Color('#b9e6da') }
  };
  return {
    texture, uniforms, materials,
    level,
    setLevel(next) {
      if ((next > 0) === (this.level > 0)) { this.level = next; return; }
      this.level = next;
      materials.forEach((material) => { material.needsUpdate = true; });
    },
    dispose() { texture.dispose(); materials.clear(); }
  };
}

const VERTEX_PARS = `
  varying vec3 vMofishWorld;
  varying vec3 vMofishLocal;`;

const FRAGMENT_PARS = `
  varying vec3 vMofishWorld;
  varying vec3 vMofishLocal;
  uniform float uWaterTime;
  uniform sampler2D uWaterTex;
  uniform vec2 uSun;
  uniform vec2 uTank;
  uniform float uCaustic;
  uniform float uMurk;
  uniform vec3 uAbsorb;
  uniform vec3 uDeep;
  uniform vec3 uShallow;
  float mofishCaustic(vec3 at) {
    float depth = max(0.0, uTank.x - at.y);
    vec2 uv = (at.xz + uSun * depth) * 0.36;
    float a = texture2D(uWaterTex, uv + uWaterTime * vec2(0.0105, 0.0072)).r;
    float b = texture2D(uWaterTex, uv * 1.31 + vec2(0.37, 0.11) - uWaterTime * vec2(0.0088, 0.0121)).r;
    // 两层光网取较暗者：亮线只在两束光都聚焦处出现，会聚散、会断开，像真的水波
    float net = min(a, b);
    return smoothstep(0.2, 0.86, net) * (0.55 + 0.45 * smoothstep(0.0, 1.1, depth));
  }
  vec3 mofishThroughWater(vec3 color, vec3 at) {
    vec3 ray = at - cameraPosition;
    float enter = ray.z < -0.0001 ? clamp((uTank.y - cameraPosition.z) / ray.z, 0.0, 1.0) : 0.0;
    float path = length(ray) * (1.0 - enter);
    vec3 body = mix(uDeep, uShallow, smoothstep(0.0, uTank.x, at.y));
    return mix(color * exp(-path * uAbsorb), body, 1.0 - exp(-path * uMurk));
  }`;

const DIRECT = 'getDirectionalLightInfo( directionalLight, directLight );';
const RE_DIRECT = 'RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );';

function litChunk({ leaf }) {
  const chunk = THREE.ShaderChunk.lights_fragment_begin;
  const start = chunk.indexOf('#if ( NUM_DIR_LIGHTS > 0 )');
  if (start < 0) return chunk;
  let directional = chunk.slice(start);
  directional = directional.replace(DIRECT, `${DIRECT}
		#if UNROLLED_LOOP_INDEX == 0
		directLight.color *= mofishSun;
		#endif`);
  // 叶片与鱼鳍很薄：背光时阳光会透过来，而不是变成黑影
  if (leaf) directional = directional.replace(RE_DIRECT, `${RE_DIRECT}
		#if UNROLLED_LOOP_INDEX == 0
		reflectedLight.directDiffuse += directLight.color * material.diffuseColor * RECIPROCAL_PI * ${leaf.toFixed(2)} * saturate( dot( - geometryNormal, directLight.direction ) );
		#endif`);
  return chunk.slice(0, start) + directional;
}

/**
 * 让一个 three 材质「浸在水里」，可同时附加顶点形变（鱼的摆动、水草的摇曳）。
 * water 为 null 时只注入形变，供单元测试与独立预览使用。
 */
export function submerge(material, water, {
  key = 'plain', uniforms = null, vertexPars = '', vertexMain = '', fragmentPars = '', albedo = '', lit = true, leaf = 0, caustic = 1
} = {}) {
  material.onBeforeCompile = (shader) => {
    if (uniforms) Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${water ? VERTEX_PARS : ''}\n${vertexPars}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${vertexMain}`);
    if (!water) return;
    Object.assign(shader.uniforms, water.uniforms);
    shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
      vMofishLocal = position;
      vec4 mofishWorld = vec4( transformed, 1.0 );
      #ifdef USE_INSTANCING
        mofishWorld = instanceMatrix * mofishWorld;
        vMofishLocal = ( instanceMatrix * vec4( position, 1.0 ) ).xyz;
      #endif
      vMofishWorld = ( modelMatrix * mofishWorld ).xyz;`);
    const caustics = water.level > 0;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAGMENT_PARS}\n${fragmentPars}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${albedo}`)
      .replace('#include <opaque_fragment>', `#include <opaque_fragment>
      gl_FragColor.rgb = mofishThroughWater( gl_FragColor.rgb, vMofishWorld );`);
    if (!lit) return;
    shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_begin>', `
      // 越深越暗；水面聚出的亮线调制的是阳光本身，所以会被阴影挡住、也跟着朝向变化
      float mofishSun = mix( 0.66, 1.06, saturate( vMofishWorld.y / uTank.x ) );
      ${caustics ? `mofishSun *= mix( 1.0, ${(1 - 0.44 * caustic).toFixed(3)} + ${(2 * caustic).toFixed(2)} * mofishCaustic( vMofishWorld ), uCaustic );` : ''}
      ${litChunk({ leaf })}`);
  };
  material.customProgramCacheKey = () => `mofish-${key}-${water ? (water.level > 0 ? 'c' : 'n') : 'dry'}`;
  if (water) {
    water.materials.add(material);
    material.addEventListener('dispose', () => water.materials.delete(material));
  }
  return material;
}
