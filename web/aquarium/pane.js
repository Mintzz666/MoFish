// 前玻璃：鱼缸的前脸就是窗口本身，所以不画玻璃盒子，只画三样东西：
// 水面以上的空气、那条会动的水线，以及手机上缩小看整缸时露出来的缸沿。
import * as THREE from 'three';
import { TANK } from './tank.js';

const VERT = `
  varying vec2 vAt;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vAt = world.xy;
    gl_Position = projectionMatrix * viewMatrix * world;
  }`;

// 水线：几道长短不一的慢波叠在一起，幅度只有两三个像素；亮线下面压一道极细的暗线，才像水贴着玻璃。
const LINE_FRAG = `
  varying vec2 vAt;
  uniform vec3 uRoom;
  uniform vec3 uGlint;
  uniform vec3 uUnder;
  uniform float uLevel;
  uniform float uTime;
  uniform float uMotion;
  void main() {
    float px = max(fwidth(vAt.y), 0.00001);
    float swell = (sin(vAt.x * 1.7 + uTime * 0.8) * 0.5 + sin(vAt.x * 3.1 - uTime * 1.15 + 1.7) * 0.32 + sin(vAt.x * 6.7 + uTime * 1.7) * 0.13) * 0.0095 * uMotion;
    float y = vAt.y - uLevel - swell;
    float air = smoothstep(-0.6 * px, 0.6 * px, y);
    float glint = exp(-pow(y / (1.25 * px), 2.0));
    float under = exp(-max(0.0, -y) / (6.0 * px)) * (1.0 - air);
    vec3 color = mix(uUnder, uRoom, air);
    color = mix(color, uGlint, glint * 0.85);
    gl_FragColor = vec4(color, max(max(air, glint * 0.85), under * 0.3));
    #include <colorspace_fragment>
  }`;

const EDGE_FRAG = `
  varying vec2 vAt;
  uniform vec3 uRoom;
  uniform vec3 uGlass;
  uniform vec4 uPane; // 半宽, 底, 顶, 夜
  void main() {
    vec2 mid = vec2(0.0, (uPane.y + uPane.z) * 0.5), half2 = vec2(uPane.x, (uPane.z - uPane.y) * 0.5);
    vec2 q = abs(vAt - mid) - half2 + 0.035;
    float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - 0.035;
    float px = max(fwidth(d), 0.00001);
    if (d < -px) discard;
    // 缸底落在台面上的一小片影子，和玻璃的一圈细边
    float ground = smoothstep(0.0, -0.05, vAt.y - uPane.y);
    float shade = ground * exp(-abs(vAt.y - uPane.y) * 5.5) * smoothstep(half2.x + 0.5, half2.x - 0.5, abs(vAt.x));
    vec3 color = uRoom * (1.0 - shade * mix(0.2, 0.5, uPane.w));
    float rim = smoothstep(0.03 + px, 0.03, d) * smoothstep(-px, 0.0, d);
    color = mix(color, uGlass, rim);
    gl_FragColor = vec4(color, smoothstep(-px, 0.0, d));
    #include <colorspace_fragment>
  }`;

export function createPane({ reduceMotion = false } = {}) {
  const group = new THREE.Group();
  group.name = 'pane';
  const room = { value: new THREE.Color('#f5f8f8') };
  const line = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: LINE_FRAG, transparent: true, depthWrite: false, depthTest: false,
    uniforms: { uRoom: room, uGlint: { value: new THREE.Color('#ffffff') }, uUnder: { value: new THREE.Color('#7fb0b8') }, uLevel: { value: TANK.waterY }, uTime: { value: 0 }, uMotion: { value: reduceMotion ? 0.2 : 1 } }
  }));
  line.name = 'waterline';
  line.renderOrder = 20;
  line.frustumCulled = false;
  const edge = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: EDGE_FRAG, transparent: true, depthWrite: false, depthTest: false,
    uniforms: { uRoom: room, uGlass: { value: new THREE.Color('#ffffff') }, uPane: { value: new THREE.Vector4(TANK.width / 2, -0.06, TANK.height, 0) } }
  }));
  edge.name = 'edge';
  edge.renderOrder = 21;
  edge.visible = false;
  line.position.z = edge.position.z = TANK.front;
  group.add(line, edge);
  const dayGlass = new THREE.Color('#d3e6e6'), nightGlass = new THREE.Color('#3d5b6b');
  return {
    group, line, edge,
    /** frame 见 frame.js：水线只画到窗口用得着的范围，不浪费填充。 */
    layout(frame) {
      const top = Math.max(frame.level + 0.2, frame.top + 0.1), bottom = frame.level - 0.14;
      line.scale.set(Math.max(TANK.width + 0.4, frame.right - frame.left + 0.4), top - bottom, 1);
      line.position.set((frame.left + frame.right) / 2, (top + bottom) / 2, TANK.front);
      line.material.uniforms.uLevel.value = frame.level;
      line.visible = frame.top > bottom;
      edge.material.uniforms.uPane.value.z = frame.level + 0.16;
      edge.visible = frame.zoom < 0.999 && frame.left < -TANK.width / 2 + 0.02;
    },
    setTime(value) { line.material.uniforms.uTime.value = value; },
    setLight({ roomColor, glint, under, night }) {
      room.value.copy(roomColor);
      line.material.uniforms.uGlint.value.copy(glint);
      line.material.uniforms.uUnder.value.copy(under);
      edge.material.uniforms.uGlass.value.copy(dayGlass).lerp(nightGlass, night);
      edge.material.uniforms.uPane.value.w = night;
    }
  };
}
