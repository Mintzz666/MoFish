// 「在水里」这件事：一张程序生成的水纹贴图 + 一段注入到所有材质的着色代码。
//
// 以前焦散只是沙面上的一层发光贴片，鱼和石头不受影响，于是看起来像沙子上有油渍。
// 现在由同一束阳光穿过水面，按真实折射聚出亮线，再调制主光：
// 沙、石、叶、鱼背同时被扫过，落在阴影里的地方不会发亮。
// 远处按「光在水里走了多远」吸收并融进水色，因此水有体积，而不是一层灰雾。
import * as THREE from 'three';
import { paintWaterTexture } from './water-texture.js';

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
    vec2 uv = (at.xz + uSun * depth) * 0.52;
    float a = texture2D(uWaterTex, uv + uWaterTime * vec2(0.0105, 0.0072)).r;
    float b = texture2D(uWaterTex, uv * 1.31 + vec2(0.37, 0.11) - uWaterTime * vec2(0.0088, 0.0121)).r;
    // 两层光网取较暗者：亮线只在两束光都聚焦处出现，会聚散、会断开，像真的水波
    float net = min(a, b);
    return smoothstep(0.26, 0.92, net) * (0.55 + 0.45 * smoothstep(0.0, 1.1, depth));
  }
  vec3 mofishThroughWater(vec3 color, vec3 at) {
    vec3 ray = at - cameraPosition;
    float enter = ray.z < -0.0001 ? clamp((uTank.y - cameraPosition.z) / ray.z, 0.0, 1.0) : 0.0;
    float path = length(ray) * (1.0 - enter);
    vec3 body = mix(uDeep, uShallow, smoothstep(0.0, uTank.x, at.y));
    return mix(color * exp(-path * uAbsorb), body, 1.0 - exp(-path * uMurk));
  }`;

// 表面起伏：用相邻像素的高度差推出朝向，不需要法线贴图（albedo 片段里的变量可以直接用）
const BUMP_PARS = `
  vec3 mofishBump( vec3 at, vec3 n, float h ) {
    vec3 sx = dFdx( at ), sy = dFdy( at );
    vec3 r1 = cross( sy, n ), r2 = cross( n, sx );
    float det = dot( sx, r1 );
    vec3 slope = sign( det ) * ( dFdx( h ) * r1 + dFdy( h ) * r2 );
    return normalize( abs( det ) * n - slope );
  }`;

// 影子的软边每个像素要查 16 次深度图，可绝大多数像素不在边上：先看这一小块的四角，
// 都照得到或都照不到就直接得出结果，画面不变，手机上能省下这一步的大半。
const SOFT_EDGE = 'uv -= f * texelSize;', PLAIN_READ = 'unpackRGBAToDepth( texture2D( depths, uv ) )';
export const SHADOW_PARS = THREE.ShaderChunk.shadowmap_pars_fragment
  .replace(PLAIN_READ, 'unpackRGBAToDepth( textureLod( depths, uv, 0.0 ) )') // 不依赖相邻像素，才能真的跳过后面的查询
  .replace(SOFT_EDGE, `${SOFT_EDGE}
			float mofishLit = texture2DCompare( shadowMap, uv - texelSize, shadowCoord.z )
				+ texture2DCompare( shadowMap, uv + vec2( 2.0 * dx, - dy ), shadowCoord.z )
				+ texture2DCompare( shadowMap, uv + vec2( - dx, 2.0 * dy ), shadowCoord.z )
				+ texture2DCompare( shadowMap, uv + 2.0 * texelSize, shadowCoord.z );
			shadow = mofishLit * 0.25;
			if ( mofishLit > 0.5 && mofishLit < 3.5 ) // 紧接着的那一句就是原来的 16 次取样`);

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
  key = 'plain', uniforms = null, vertexPars = '', vertexMain = '', fragmentPars = '', albedo = '', bump = '', bumpScale = 0.03, finish = '', glow = '', lit = true, leaf = 0, caustic = 1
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
      .replace('#include <common>', `#include <common>\n${FRAGMENT_PARS}\n${bump ? BUMP_PARS : ''}\n${fragmentPars}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${albedo}`)
      .replace('#include <opaque_fragment>', `#include <opaque_fragment>
      gl_FragColor.rgb = mofishThroughWater( gl_FragColor.rgb, vMofishWorld );
      ${finish}`);
    if (glow && caustics) shader.fragmentShader = shader.fragmentShader.replace('#include <dithering_fragment>', `${glow}\n#include <dithering_fragment>`);
    if (bump && caustics) shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
      ${bump}
      normal = mofishBump( - vViewPosition, normal, mofishH * ${bumpScale.toFixed(4)} );`);
    if (!lit) return;
    shader.fragmentShader = shader.fragmentShader.replace('#include <shadowmap_pars_fragment>', SHADOW_PARS).replace('#include <lights_fragment_begin>', `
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
