// 水面、光柱、浮游微粒与气泡的着色器。只有字符串，不依赖 Three.js。

export const SURFACE_VERT = `
  varying vec3 vWorld;
  varying vec2 vSlope;
  varying float vRing;
  uniform float uTime;
  uniform float uMotion;
  uniform vec4 uRipples[8];
  void wave(vec2 p, vec2 dir, float k, float w, float a, inout float lift, inout vec2 slope) {
    float phase = dot(p, dir) * k + uTime * w;
    lift += sin(phase) * a;
    slope += dir * k * a * cos(phase);
  }
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    float lift = 0.0;
    vec2 slope = vec2(0.0);
    wave(world.xz, vec2(0.94, 0.34), 2.3, 0.85, 0.0064, lift, slope);
    wave(world.xz, vec2(-0.5, 0.87), 3.7, 1.15, 0.0040, lift, slope);
    wave(world.xz, vec2(0.2, -0.98), 6.1, 1.70, 0.0021, lift, slope);
    wave(world.xz, vec2(-0.9, -0.42), 9.7, 2.30, 0.0010, lift, slope);
    lift *= uMotion; slope *= uMotion;
    vRing = 0.0;
    for (int i = 0; i < 8; i++) {
      float age = max(0.0, uTime - uRipples[i].z);
      vec2 delta = world.xz - uRipples[i].xy;
      float d = length(delta);
      // 波前之外还没有动静；波圈向外走、越走越弱
      float reached = smoothstep(0.0, 0.16, age * 0.62 + 0.06 - d);
      float power = uRipples[i].w * exp(-d * 1.1 - age * 0.95) * reached;
      float phase = d * 24.0 - age * 9.0;
      lift += sin(phase) * power * 0.016;
      slope += delta / max(0.03, d) * cos(phase) * power * 0.3;
      vRing += abs(cos(phase)) * power;
    }
    world.y += lift;
    vWorld = world.xyz;
    vSlope = slope;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

export const SURFACE_FRAG = `
  varying vec3 vWorld;
  varying vec2 vSlope;
  varying float vRing;
  uniform float uTime;
  uniform float uSparkle;
  uniform vec2 uTank;
  uniform vec3 uKey;
  uniform vec3 uSheen;
  uniform vec3 uShallow;
  uniform sampler2D uWaterTex;
  float height(vec2 p) {
    return texture2D(uWaterTex, p * 0.34 + uTime * vec2(0.013, 0.009), 2.2).g * 0.62
      + texture2D(uWaterTex, p * 0.77 - uTime * vec2(0.011, 0.016), 1.6).g * 0.38;
  }
  void main() {
    vec2 p = vWorld.xz;
    const float e = 0.03;
    vec2 micro = vec2(height(p + vec2(e, 0.0)) - height(p - vec2(e, 0.0)), height(p + vec2(0.0, e)) - height(p - vec2(0.0, e)));
    vec3 n = normalize(vec3(-vSlope.x - micro.x, 1.0, -vSlope.y - micro.y));
    vec3 view = normalize(cameraPosition - vWorld);
    float light = min(texture2D(uWaterTex, p * 0.42 + n.xz * 0.4 + uTime * vec2(0.012, 0.009)).r,
      texture2D(uWaterTex, p * 0.57 - n.xz * 0.3 - uTime * vec2(0.01, 0.014)).r);
    float spark = smoothstep(0.42, 0.95, light) * uSparkle + vRing * 0.5;
    float far = smoothstep(uTank.y, -uTank.y, vWorld.z);
    vec3 color;
    float alpha;
    if (gl_FrontFacing) { // 眼睛高过水面时（布景）：几乎透明，只剩一点天光
      float fres = pow(1.0 - clamp(dot(view, n), 0.0, 1.0), 3.0);
      color = mix(uShallow, uSheen, 0.3 + fres * 0.6) + uKey * spark * 0.25;
      alpha = clamp(0.05 + fres * 0.45 + spark * 0.2, 0.0, 0.8);
    } else { // 从水下望上去：一整片会晃动的银色天花板，近处最亮，越远越融进背景
      float tilt = (n.x * 0.8 + n.z * 1.2) * mix(1.1, 0.35, far);
      color = mix(uSheen, uShallow, clamp(0.3 + far * 0.5 - tilt, 0.0, 1.0)) + uKey * spark * mix(0.14, 0.02, far);
      alpha = 0.94 * (1.0 - smoothstep(0.3, 0.98, far)); // 往远处化开，看不出水面在哪里结束
    }
    gl_FragColor = vec4(color, alpha);
    #include <colorspace_fragment>
  }
`;

// 光柱。顺着阳光的斜度往回找到它穿过水面的位置，和沙面上的光网、影子同一个方向；
// 取噪声图里模糊的一级，所以是宽而软的几道，不是一帘细条。背板和近处那一层共用。
export const BEAM = `
  float mofishBeam(vec3 at, float seed, float time) {
    float x = at.x + uSun.x * max(0.0, uTank.x - at.y);
    float a = texture2D(uWaterTex, vec2(x * 0.17 + time * 0.0026, seed), 3.4).g;
    float b = texture2D(uWaterTex, vec2(x * 0.33 - time * 0.0034, seed + 0.37), 2.6).g;
    return smoothstep(0.49, 0.68, a * 0.7 + b * 0.3);
  }
  float mofishBeamFade(vec3 at) {
    float depth = max(0.0, uTank.x - at.y);
    return exp(-depth * 0.75) * smoothstep(0.0, 0.5, depth) * smoothstep(3.3, 2.3, depth) * smoothstep(0.05, 0.9, at.y) * smoothstep(4.3, 2.4, abs(at.x));
  }
`;
export const SHAFT_FRAG = `
  varying vec3 vWorld;
  uniform float uBeamTime;
  uniform float uBeamPower;
  uniform vec3 uBeamTint;
  uniform vec2 uTank;
  uniform vec2 uSun;
  uniform sampler2D uWaterTex;
  ${BEAM}
  void main() {
    float beam = mofishBeam(vWorld, 0.46, uBeamTime) + mofishBeam(vWorld, 0.79, uBeamTime);
    gl_FragColor = vec4(uBeamTint, beam * mofishBeamFade(vWorld) * uBeamPower);
    #include <colorspace_fragment>
  }
`;

export const PLAIN_VERT = `
  varying vec3 vWorld;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

// 浮游微粒：位置全在着色器里算，不再每帧改写并上传缓冲区。夜里会像夜光藻一样微微明灭。
export const MOTE_VERT = `
  attribute float aSeed;
  uniform float uTime;
  uniform float uTop;
  uniform float uHalf;
  uniform float uPixel;
  uniform float uNight;
  varying float vGlow;
  void main() {
    vec3 p = position;
    float a = fract(aSeed * 7.13), b = fract(aSeed * 3.71);
    p.y = 0.12 + mod(p.y + uTime * (0.006 + 0.012 * a), uTop - 0.2);
    p.x = clamp(p.x + sin(uTime * 0.19 + aSeed * 40.0) * 0.12 + sin(uTime * 0.061 + aSeed * 11.0) * 0.2, -uHalf, uHalf);
    p.z += cos(uTime * 0.16 + aSeed * 23.0) * 0.1;
    vec4 view = modelViewMatrix * vec4(p, 1.0);
    vGlow = mix(0.3 + 0.35 * b, pow(0.5 + 0.5 * sin(uTime * (0.35 + a * 0.6) + aSeed * 60.0), 3.0) * step(0.45, b), uNight);
    gl_PointSize = mix(0.008 + 0.009 * a, 0.012 + 0.014 * a, uNight) * uPixel / -view.z;
    gl_Position = projectionMatrix * view;
  }
`;
export const MOTE_FRAG = `
  uniform vec3 uTint;
  varying float vGlow;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    gl_FragColor = vec4(uTint, vGlow * smoothstep(0.5, 0.06, d));
    #include <colorspace_fragment>
  }
`;

export const BUBBLE_VERT = `
  attribute vec3 aBorn; // 出生时刻, 半径, 种子
  uniform float uTime;
  uniform float uTop;
  uniform float uPixel;
  varying float vAlive;
  void main() {
    float age = uTime - aBorn.x;
    vec3 p = position;
    p.y += age * (0.2 + aBorn.y * 9.0) * smoothstep(0.0, 0.5, age + 0.15);
    p.x += sin(age * (3.4 + aBorn.z * 2.0) + aBorn.z * 40.0) * 0.012 * min(1.0, age * 2.0);
    p.z += cos(age * (2.9 + aBorn.z * 2.0) + aBorn.z * 17.0) * 0.01 * min(1.0, age * 2.0);
    vAlive = step(0.0, age) * step(aBorn.x, 1.0e8) * step(p.y, uTop - 0.01) * min(1.0, age * 5.0);
    vec4 view = modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = vAlive > 0.0 ? aBorn.y * 2.0 * uPixel / -view.z : 0.0;
    gl_Position = vAlive > 0.0 ? projectionMatrix * view : vec4(2.0, 2.0, 2.0, 1.0);
  }
`;
export const BUBBLE_FRAG = `
  uniform vec3 uTint;
  varying float vAlive;
  void main() {
    vec2 q = gl_PointCoord - 0.5;
    float d = length(q);
    float rim = smoothstep(0.5, 0.43, d) * smoothstep(0.24, 0.46, d);
    float glint = smoothstep(0.15, 0.02, length(q - vec2(-0.15, -0.17)));
    gl_FragColor = vec4(mix(uTint, vec3(1.0), glint), (rim * 0.62 + glint * 0.95 + smoothstep(0.5, 0.42, d) * 0.07) * vAlive);
    #include <colorspace_fragment>
  }
`;
