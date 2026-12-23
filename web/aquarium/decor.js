// 造景：把水草、石头、沉木的外形配上材质，交给场景。
//
// 约束：
//   * 同一 (kind, type, seed) 在任何设备与画质下完全确定性复现；
//   * 几何底部严格落在 y = 0，由视图层按沙面高度贴合放置；
//   * 低画质保持相同轮廓与尺寸，仅减少面数；
//   * 水草携带 aSway 顶点属性，随水流柔和摆动（根部始终固定在沙中）；石头和沉木不动。
import * as THREE from 'three';
import { submerge } from './underwater.js';
import { SAND_HEIGHT_GLSL } from './tank.js';
import { TAU } from './shape-kit.js';
import { buildPlantGeometry } from './plants.js';
import { buildRockGeometry, buildWoodGeometry } from './stones.js';

export { mulberry32 } from './shape-kit.js';
export { buildPlantGeometry, buildRockGeometry, buildWoodGeometry };

// 水流是一道缓慢推过整缸的波：每株、每片叶子先后被带动，叶尖比叶基慢半拍，
// 不再是整丛植物像一块板子同时左右摆。
const SWAY_PARS = `
  uniform float uWaterTime;
  uniform float uPhase;
  uniform float uSwayAmp;
  uniform float uSwayFreq;
  attribute float aSway;
  ${SAND_HEIGHT_GLSL}`;
const SWAY_MAIN = `
  {
    vec3 mofishRoot = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    float t = uWaterTime * uSwayFreq + uPhase + mofishRoot.x * 0.8;
    float phase = t + position.x * 2.1 + position.z * 1.5 - aSway * 0.9;
    float gust = 0.72 + 0.28 * sin(uWaterTime * 0.13 + mofishRoot.x * 0.7);
    float sway = (sin(phase) * 0.62 + sin(phase * 1.73 + 1.3) * 0.28 + sin(phase * 3.1 + position.y * 4.0) * 0.1) * gust;
    float bend = aSway * aSway * uSwayAmp;
    transformed.x += sway * bend;
    transformed.z += cos(phase * 0.81 + 0.6) * bend * 0.55 * gust;
    transformed.y -= sway * sway * bend * 0.3;
    // 每片叶子都从它脚下的沙面长出来
    vec3 at = (modelMatrix * vec4(transformed, 1.0)).xyz;
    transformed.y += (mofishSand(at.xz) - mofishSand(mofishRoot.xz)) / max(0.001, length(modelMatrix[1].xyz));
  }`;

// 石面：同一张噪声图从三个方向投影，取一粗一细两种尺度。偏向模糊的一级（第三个参数），
// 起伏才是一块块的，而不是满身划痕。
const STONE_FIELD = `
  float mofishTri( vec3 p, vec3 w, float s, float blur ) {
    return texture2D( uWaterTex, p.zy * s, blur ).g * w.x + texture2D( uWaterTex, p.xz * s + 0.37, blur ).g * w.y + texture2D( uWaterTex, p.xy * s + 0.71, blur ).g * w.z;
  }
  vec3 mofishStone( vec3 p ) {
    vec3 w = pow( abs( normalize( cross( dFdx( p ), dFdy( p ) ) ) ), vec3( 3.0 ) );
    w /= w.x + w.y + w.z;
    return vec3( mofishTri( p, w, 0.75, 2.4 ), mofishTri( p, w, 2.1, 2.0 ), mofishTri( p, w, 6.0, 0.0 ) );
  }`;
const stoneAlbedo = (vein) => `
  vec3 mofishRock = mofishStone( vMofishLocal );
  diffuseColor.rgb *= 0.42 + 0.62 * mofishRock.x + 0.36 * mofishRock.y + 0.16 * mofishRock.z;
  ${vein ? 'diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.8, 0.82, 0.81 ), 0.42 * smoothstep( 0.014, 0.002, abs( mofishRock.x - 0.5 ) ) * smoothstep( 0.42, 0.56, mofishRock.y ) );' : ''}`;
const stoneBump = 'float mofishH = mofishRock.x * 0.62 + mofishRock.y * 0.34 + mofishRock.z * 0.035;';
// 苔藓的绒感：又细又密的明暗
const FUZZ = `
  float mofishFuzzA = texture2D( uWaterTex, vMofishLocal.xy * 4.2 + vMofishLocal.z * 2.3 ).g;
  float mofishFuzzB = texture2D( uWaterTex, vMofishLocal.zy * 9.1 - vMofishLocal.x * 3.7 ).g;
  diffuseColor.rgb *= 0.5 + 0.55 * mofishFuzzA + 0.5 * mofishFuzzB;`;
// 木纹顺着枝条走：aGrain = 沿枝距离、绕枝角度
const BARK = `
  float mofishLong = texture2D( uWaterTex, vec2( vMofishGrain.x * 0.34, vMofishGrain.y * 0.42 + vMofishGrain.z * 0.17 ) ).g;
  float mofishFiber = texture2D( uWaterTex, vec2( vMofishGrain.x * 0.7 + 0.3, vMofishGrain.z * 0.95 - vMofishGrain.y * 0.4 ) ).g;
  diffuseColor.rgb *= 0.46 + 0.62 * mofishLong + 0.5 * mofishFiber;`;

export function makeDecorMaterial(appearance, { water = null } = {}) {
  const plant = appearance.kind === 'plant', rock = appearance.kind === 'rock', wood = appearance.kind === 'wood';
  const moss = appearance.shape === 'moss', pebble = appearance.shape === 'smooth';
  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff, vertexColors: true, metalness: 0,
    roughness: pebble ? 0.68 : rock ? 0.92 : plant ? (appearance.shape === 'rosette' ? 0.6 : 0.74) : 0.9,
    side: plant ? THREE.DoubleSide : THREE.FrontSide
  });
  const uniforms = plant ? {
    uPhase: { value: ((appearance.seed % 1000) / 1000) * TAU },
    uSwayAmp: { value: moss ? 0.012 : 0.09 },
    uSwayFreq: { value: 0.62 },
    uWaterTime: { value: 0 } // 浸入水中时由共用时钟接管
  } : null;
  material.userData.uniforms = uniforms;
  const vein = appearance.shape === 'ridged';
  return submerge(material, water, {
    key: moss ? 'moss' : pebble ? 'pebble-decor' : vein ? 'seiryu' : appearance.kind, uniforms,
    vertexPars: plant ? SWAY_PARS : wood ? 'attribute vec3 aGrain; varying vec3 vMofishGrain;' : '',
    vertexMain: plant ? SWAY_MAIN : wood ? 'vMofishGrain = aGrain;' : '',
    fragmentPars: rock ? STONE_FIELD : wood ? 'varying vec3 vMofishGrain;' : '',
    albedo: !water ? '' : rock ? stoneAlbedo(vein) : moss ? FUZZ : wood ? BARK : '',
    bump: !water ? '' : rock ? stoneBump : wood ? 'float mofishH = mofishLong * 0.5 + mofishFiber * 0.42;' : moss ? 'float mofishH = mofishFuzzA * 0.5 + mofishFuzzB * 0.5;' : '',
    bumpScale: pebble ? 0.03 : rock ? 0.17 : wood ? 0.03 : 0.03,
    leaf: plant && !moss ? 0.9 : 0
  });
}

/** 创建造景网格。返回 THREE.Group：root 里含主网格。 */
export function createDecorMesh(appearance, { quality = 'high', water = null } = {}) {
  const build = { plant: buildPlantGeometry, rock: buildRockGeometry, wood: buildWoodGeometry }[appearance.kind] || buildWoodGeometry;
  const geometry = build(appearance, quality);
  const material = makeDecorMaterial(appearance, { water });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = quality === 'high' && appearance.kind !== 'plant';
  mesh.receiveShadow = quality === 'high';
  const group = new THREE.Group();
  group.add(mesh);
  group.userData = { appearance, geometry, material, mesh };
  return group;
}

export function disposeDecor(group) {
  if (!group) return;
  const data = group.userData || {};
  const geometries = new Set();
  const materials = new Set();
  const addMaterial = (material) => {
    if (Array.isArray(material)) material.forEach(addMaterial);
    else if (material?.dispose) materials.add(material);
  };
  const addGeometry = (geometry) => { if (geometry?.dispose) geometries.add(geometry); };
  addGeometry(data.geometry);
  addGeometry(data.mesh?.geometry);
  addMaterial(data.material);
  group.traverse?.((object) => {
    addGeometry(object.geometry);
    addMaterial(object.material);
  });
  geometries.forEach((geometry) => geometry.dispose());
  materials.forEach((material) => material.dispose());
  group.clear();
}
