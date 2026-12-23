// 水的着色代码是往 three 自带的着色器里插进去的：three 升级后对不上号时，这里先报出来。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { SHADOW_PARS, createWater, submerge } from '../web/aquarium/underwater.js';

/** 和渲染器做的事一样：拿材质自带的着色器，交给 onBeforeCompile 改写。 */
function compile(material, shader) {
  const program = { uniforms: {}, vertexShader: shader.vertexShader, fragmentShader: shader.fragmentShader };
  material.onBeforeCompile(program);
  return program;
}

test('the soft shadow edge is only worked out where there is an edge', () => {
  const quick = SHADOW_PARS.indexOf('float mofishLit'), full = SHADOW_PARS.indexOf('shadow = (', quick);
  assert.ok(quick > 0, 'three still filters soft shadows the way this shortcut expects');
  assert.match(SHADOW_PARS.slice(quick, full), /shadow = mofishLit \* 0\.25;\s*if \( mofishLit > 0\.5 && mofishLit < 3\.5 \)[^;{}]*$/, 'the full filter is the statement right after the check');
  assert.match(SHADOW_PARS, /textureLod\( depths, uv, 0\.0 \)/);
});

test('everything under water shares one light: caustics, absorption, shadows and the beams on the far wall', () => {
  const water = createWater({ waterY: 2.6, frontZ: 1.1, level: 1 });
  const lit = compile(submerge(new THREE.MeshStandardMaterial(), water, { key: 'test', leaf: 0.4, bump: 'float mofishH = 0.0;' }), THREE.ShaderLib.standard);
  for (const piece of ['mofishThroughWater( gl_FragColor.rgb', 'mofishSun *=', 'directLight.color *= mofishSun', 'mofishBump( - vViewPosition', 'float mofishLit', 'saturate( dot( - geometryNormal']) {
    assert.ok(lit.fragmentShader.includes(piece), piece);
  }
  assert.ok(lit.vertexShader.includes('vMofishWorld = ( modelMatrix * mofishWorld ).xyz'));
  assert.equal(lit.uniforms.uWaterTex.value, water.texture);
  const wall = submerge(new THREE.MeshBasicMaterial({ dithering: true }), water, { key: 'wall', lit: false, glow: 'gl_FragColor.rgb += vec3( 0.1 );' });
  assert.match(compile(wall, THREE.ShaderLib.basic).fragmentShader, /#include <colorspace_fragment>[\s\S]*gl_FragColor\.rgb \+= vec3\( 0\.1 \);\s*#include <dithering_fragment>/, 'beams are added on top of the finished picture');
  water.setLevel(0);
  const plain = compile(wall, THREE.ShaderLib.basic).fragmentShader;
  assert.ok(!plain.includes('vec3( 0.1 )') && plain.includes('mofishThroughWater( gl_FragColor.rgb'), 'the power-saving picture drops the beams but stays under water');
  assert.notEqual(wall.customProgramCacheKey(), (water.setLevel(2), wall.customProgramCacheKey()));
  water.dispose();
});
