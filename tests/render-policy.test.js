import test from 'node:test';
import assert from 'node:assert/strict';
import { createRenderPolicy } from '../web/render-policy.js';

test('auto and low pace idle at 30 fps, keep 60 fps for interaction grace, and high stays at 60 fps', () => {
  let now = 0;
  const policy = createRenderPolicy({ now: () => now });
  assert.equal(policy.performanceInfo.policy, 'auto');
  assert.equal(policy.performanceInfo.effectsLevel, 1);
  assert.equal(policy.performanceInfo.targetFps, 30);
  assert.equal(policy.shouldRender(0), true);
  assert.equal(policy.shouldRender(16), false);
  assert.equal(policy.shouldRender(34), true);

  now = 100;
  policy.notifyInteraction();
  assert.equal(policy.performanceInfo.targetFps, 60);
  assert.equal(policy.shouldRender(50), false);
  assert.equal(policy.shouldRender(51), true);
  now = 3100;
  assert.equal(policy.performanceInfo.targetFps, 30);

  policy.setQualityPolicy('low');
  assert.equal(policy.performanceInfo.effectsLevel, 0);
  assert.equal(policy.performanceInfo.targetFps, 30);
  now = 3200;
  policy.setActivity({ interacting: true });
  assert.equal(policy.performanceInfo.targetFps, 60);
  policy.setActivity({ interacting: false });
  now += 3001;
  assert.equal(policy.performanceInfo.targetFps, 30);

  policy.setQualityPolicy('high');
  assert.equal(policy.performanceInfo.effectsLevel, 2);
  assert.equal(policy.performanceInfo.targetFps, 60);
});

test('visibility pauses rendering and resets the next frame timestamp', () => {
  const policy = createRenderPolicy({ now: () => 0 });
  assert.equal(policy.shouldRender(100), true);
  policy.setActivity({ visible: false });
  assert.equal(policy.shouldRender(116), false);
  assert.equal(policy.performanceInfo.active, false);
  policy.setActivity({ visible: true });
  assert.equal(policy.shouldRender(5000), true);
  assert.equal(policy.performanceInfo.active, true);
});

test('a slow first presentation cannot leave a recovered aquarium almost frozen', () => {
  for (const quality of ['auto', 'low']) {
    const policy = createRenderPolicy({ now: () => 0 });
    policy.setQualityPolicy(quality);
    assert.equal(policy.shouldRender(0), true);
    policy.recordWork(350, 0);
    // First presentation stalls for shader setup. Further callbacks arrive normally.
    const frames = [];
    for (let t = 2500; t <= 4500; t += 1000 / 60) {
      if (!policy.shouldRender(t)) continue;
      frames.push(t);
      policy.recordWork(2, t);
    }
    assert.ok(frames.length >= 55, quality + ' resumes normal idle pacing at once, not after seconds of slideshow');
    assert.ok(frames.length <= 61, 'idle pacing still applies');
    policy.setActivity({ visible: false });
    assert.equal(policy.shouldRender(7000), false);
  }
});

test('auto lowers one effect tier after two overloaded windows and restores after five fast windows plus cooldown', () => {
  const policy = createRenderPolicy({ now: () => 0 });
  policy.shouldRender(0);
  policy.recordWork(30, 3000);
  assert.equal(policy.effectsLevel, 1);
  policy.recordWork(30, 6000);
  assert.equal(policy.effectsLevel, 0);

  for (const ts of [9000, 12000, 15000, 18000]) policy.recordWork(10, ts);
  assert.equal(policy.effectsLevel, 0, 'cooldown prevents rapid recovery');
  policy.recordWork(10, 21000);
  assert.equal(policy.effectsLevel, 1);
  assert.deepEqual(
    Object.keys(policy.performanceInfo).sort(),
    ['active', 'effectsLevel', 'frames', 'lastWorkMs', 'policy', 'presentationLagMs', 'targetFps', 'totalWorkMs'].sort()
  );
});

test('invalid quality policies fall back to auto without exposing controller methods in diagnostics', () => {
  const policy = createRenderPolicy({ now: () => 0 });
  policy.setQualityPolicy('ultra');
  const info = policy.performanceInfo;
  assert.equal(info.policy, 'auto');
  assert.equal(Object.isFrozen(info), true);
  assert.equal('setQualityPolicy' in info, false);
});

test('idle slow-device budget leaves CPU headroom without capping active interaction', () => {
  let now=0;
  const policy=createRenderPolicy({now:()=>now});
  assert.equal(policy.shouldRender(0),true);
  policy.recordWork(100,0);
  assert.equal(policy.shouldRender(100),false,'a saturated slow renderer receives idle breathing room');
  assert.equal(policy.shouldRender(160),true);
  now=170; policy.notifyInteraction();
  assert.equal(policy.shouldRender(180),true,'interaction bypasses the idle work budget');
});

test('asynchronous rasterizer delay participates in adaptive budget without reporting it as JS CPU work',()=>{
 const policy=createRenderPolicy({now:()=>0});
 assert.equal(policy.shouldRender(0),true);policy.recordWork(.5,0);
 assert.equal(policy.shouldRender(100),false);
 assert.ok(policy.performanceInfo.presentationLagMs>80);
 assert.equal(policy.performanceInfo.lastWorkMs,.5);
 assert.equal(policy.shouldRender(150),true);
});

test('low effects leave room for a slow display while taps and recovery restore normal pacing', () => {
  let now = 0;
  const policy = createRenderPolicy({ now: () => now });
  policy.setQualityPolicy('low');
  assert.equal(policy.shouldRender(0), true);
  policy.recordWork(1, 0);
  assert.equal(policy.shouldRender(50), false);
  assert.equal(policy.shouldRender(100), true);
  now = 105;
  policy.notifyInteraction();
  assert.equal(policy.shouldRender(120), true);
  for (now = 140; now < 3200; now += 20) {
    if (policy.shouldRender(now)) policy.recordWork(1, now);
  }
  assert.equal(policy.performanceInfo.targetFps, 30);
  let recovered = 0;
  for (; now < 4200; now += 20) {
    if (policy.shouldRender(now)) { recovered++; policy.recordWork(1, now); }
  }
  assert.ok(recovered >= 24 && recovered <= 26, 'normal idle pacing on 50 Hz callbacks');
});

test('one isolated stall in the middle of watching never throttles the following second', () => {
  const policy = createRenderPolicy({ now: () => 0 });
  let t = 0;
  for (; t < 4000; t += 1000 / 60) if (policy.shouldRender(t)) policy.recordWork(2, t);
  t += 900; // garbage collection, a new shader, another app grabbing the GPU
  let frames = 0;
  for (const end = t + 1000; t < end; t += 1000 / 60) if (policy.shouldRender(t)) { frames += 1; policy.recordWork(2, t); }
  assert.ok(frames >= 27, `expected about 30 frames in the second after a stall, got ${frames}`);
  assert.equal(policy.effectsLevel, 1);
});

test('shader compilation while opening the tank is not mistaken for a slow device', () => {
  const policy = createRenderPolicy({ now: () => 0 });
  assert.equal(policy.shouldRender(0), true);
  policy.recordWork(700, 0);
  for (let t = 650; t < 13000; t += 1000 / 60) if (policy.shouldRender(t)) policy.recordWork(1, t);
  assert.equal(policy.effectsLevel, 1, 'no quality drop, hence no second round of shader compilation');
});

test('a genuinely slow device is still paced down and loses one effect tier', () => {
  const policy = createRenderPolicy({ now: () => 0 });
  let frames = 0, last = 0;
  for (let t = 0; t < 14000; t += 90) if (policy.shouldRender(t)) { frames += 1; last = t; policy.recordWork(60, t); }
  assert.equal(policy.effectsLevel, 0);
  assert.ok(last > 13000 && frames < 14000 / 95, 'idle rendering leaves the rasterizer room to breathe');
});

test('quiet watching earns 60 fps only on hardware that has proved it is fast', () => {
  const run = (work, quality = 'auto') => {
    const policy = createRenderPolicy({ now: () => 1e6 });
    policy.setQualityPolicy(quality);
    policy.setActivity({ watching: true });
    for (let t = 0; t < 3000; t += 1000 / 60) if (policy.shouldRender(t)) policy.recordWork(work, t);
    return policy;
  };
  assert.equal(run(1.5).performanceInfo.targetFps, 60);
  assert.equal(run(15).performanceInfo.targetFps, 30);
  assert.equal(run(1.5, 'low').performanceInfo.targetFps, 30, 'power saving always wins');
  const policy = run(1.5);
  policy.setActivity({ watching: false });
  assert.equal(policy.performanceInfo.targetFps, 30);
});
