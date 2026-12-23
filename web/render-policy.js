const VALID_POLICIES = new Set(['auto', 'low', 'high']);
const IDLE_FPS = 30;
const ACTIVE_FPS = 60;
const ACTIVE_GRACE_MS = 3000;
// Keep the controller's own backoff below the 250 ms motion catch-up limit.
// A one-off shader stall must not impose multi-second gaps on later frames.
const MAX_IDLE_FRAME_INTERVAL_MS = 200;
const SAMPLE_WINDOW_MS = 3000;
const LEVEL_COOLDOWN_MS = 10000;
// One shader compile, GC pause or tab switch is not a slow device. Pace from the
// median of recent frames: an isolated stall disappears with the next frame,
// while a genuinely slow rasterizer still dominates the window within a few draws.
const RECENT_FRAMES = 9;
// Opening the tank and changing effect tiers both compile shaders. Those frames
// say nothing about sustained cost, so they never count towards a downgrade.
const WARMUP_MS = 1500;
// "Watching" (quiet view / full screen) is the one moment smoothness is the point.
// Only a device whose recent frames leave most of a 60 Hz slot free gets it.
const WATCH_BUDGET_MS = 6;
const WATCH_RELEASE_MS = 11; // Hysteresis: no flicking between 30 and 60 fps.

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function percentile90(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * 0.9) - 1)];
}

function createRecentMedian(size = RECENT_FRAMES) {
  const ring = [];
  let cursor = 0;
  return {
    push(value) {
      if (ring.length < size) ring.push(value);
      else { ring[cursor] = value; cursor = (cursor + 1) % size; }
    },
    clear() { ring.length = 0; cursor = 0; },
    get size() { return ring.length; },
    get value() {
      if (!ring.length) return 0;
      const sorted = [...ring].sort((a, b) => a - b);
      return sorted[Math.floor((sorted.length - 1) / 2)];
    }
  };
}

/** Shared, clock-injected frame pacing and adaptive effect controller. */
export function createRenderPolicy({ now = () => globalThis.performance?.now?.() ?? Date.now() } = {}) {
  let qualityPolicy = 'auto';
  let effectsLevel = 1;
  let visible = true;
  let interacting = false;
  let watching = false;
  let watchFast = false;
  let lastInteractionAt = -Infinity;
  let lastRenderedAt = null;
  let windowStart = null;
  let windowSamples = [];
  let overloadedWindows = 0;
  let fastWindows = 0;
  let lastLevelChangeAt = -Infinity;
  let frames = 0;
  let totalWorkMs = 0;
  let lastWorkMs = 0;
  let presentationLagMs = 0;
  let awaitingPresentation = false;
  let warmUntil = null;
  const recentWork = createRecentMedian();
  const recentLag = createRecentMedian();

  function resetWindow(ts = null) {
    windowStart = ts;
    windowSamples = [];
    overloadedWindows = 0;
    fastWindows = 0;
  }

  /** Sustained cost of a frame: JS work or GPU back-pressure, whichever is worse. */
  function frameCost() { return Math.max(recentWork.value, recentLag.value); }

  function currentTargetFps(ts = now()) {
    if (qualityPolicy === 'high') return ACTIVE_FPS;
    if (interacting || ts - lastInteractionAt < ACTIVE_GRACE_MS) return ACTIVE_FPS;
    return watching && watchFast && qualityPolicy === 'auto' ? ACTIVE_FPS : IDLE_FPS;
  }

  function restartSampling() {
    lastRenderedAt = null;
    awaitingPresentation = false;
    presentationLagMs = 0;
    recentWork.clear();
    recentLag.clear();
    watchFast = false;
    warmUntil = null;
    resetWindow();
  }

  function setQualityPolicy(policy) {
    qualityPolicy = VALID_POLICIES.has(policy) ? policy : 'auto';
    const nextLevel = qualityPolicy === 'high' ? 2 : qualityPolicy === 'low' ? 0 : 1;
    if (nextLevel !== effectsLevel) lastLevelChangeAt = now();
    effectsLevel = nextLevel;
    restartSampling();
  }

  function setActivity(activity = {}) {
    const t = now();
    if (Object.hasOwn(activity, 'visible')) {
      const nextVisible = Boolean(activity.visible);
      if (nextVisible !== visible) {
        visible = nextVisible;
        restartSampling();
      }
    }
    if (Object.hasOwn(activity, 'watching')) watching = Boolean(activity.watching);
    if (Object.hasOwn(activity, 'interacting')) {
      const nextInteracting = Boolean(activity.interacting);
      if (nextInteracting !== interacting) {
        interacting = nextInteracting;
        lastInteractionAt = t;
      }
    }
  }

  function notifyInteraction() {
    lastInteractionAt = now();
  }

  function shouldRender(ts) {
    if (!visible) return false;
    // WebGL submits work asynchronously: a short JS call can still saturate a
    // rasterizer. Observe the next callback after our draw as well as JS work.
    if (awaitingPresentation && lastRenderedAt !== null) {
      recentLag.push(Math.max(0, ts - lastRenderedAt - 1000 / ACTIVE_FPS));
      presentationLagMs = recentLag.value;
      awaitingPresentation = false;
    }
    if (lastRenderedAt === null) {
      lastRenderedAt = ts;
      awaitingPresentation = true;
      warmUntil ??= ts + WARMUP_MS;
      if (windowStart === null) windowStart = ts;
      return true;
    }
    const targetFps = currentTargetFps(ts);
    // When even 30 fps is beyond the device, don't keep a CPU/software rasterizer
    // saturated forever. Idle observation gets a work budget; interaction stays responsive.
    const budget = frameCost();
    let frameInterval = 1000 / targetFps;
    if (targetFps === IDLE_FPS) {
      if (budget > frameInterval) frameInterval = Math.min(MAX_IDLE_FRAME_INTERVAL_MS, budget * 1.6);
      // At the lowest effects tier, allow a slow rasterizer to finish before
      // queuing more work. Recovery and active input bypass this limit.
      if (effectsLevel === 0 && budget > 28) frameInterval = Math.max(frameInterval, 100);
    }
    if (ts - lastRenderedAt + 0.25 < frameInterval) return false;
    lastRenderedAt = ts;
    awaitingPresentation = true;
    if (windowStart === null) windowStart = ts;
    return true;
  }

  function evaluateWindow(ts) {
    if (!windowSamples.length) return; // Still warming up: no evidence either way.
    const p90 = percentile90(windowSamples);
    if (qualityPolicy === 'auto') {
      if (p90 > 28) {
        overloadedWindows += 1;
        fastWindows = 0;
      } else if (p90 < 16) {
        fastWindows += 1;
        overloadedWindows = 0;
      } else {
        overloadedWindows = 0;
        fastWindows = 0;
      }
      if (ts - lastLevelChangeAt >= LEVEL_COOLDOWN_MS) {
        if (effectsLevel === 1 && overloadedWindows >= 2) {
          effectsLevel = 0;
          warmUntil = ts + WARMUP_MS;
          lastLevelChangeAt = ts;
          overloadedWindows = 0;
          fastWindows = 0;
        } else if (effectsLevel === 0 && fastWindows >= 5) {
          effectsLevel = 1;
          warmUntil = ts + WARMUP_MS;
          lastLevelChangeAt = ts;
          overloadedWindows = 0;
          fastWindows = 0;
        }
      }
    }
    windowSamples = [];
  }

  function recordWork(workMs, ts) {
    const duration = Number.isFinite(workMs) ? Math.max(0, workMs) : 0;
    frames += 1;
    totalWorkMs += duration;
    lastWorkMs = duration;
    recentWork.push(duration);
    if (recentWork.size >= RECENT_FRAMES) watchFast = frameCost() < (watchFast ? WATCH_RELEASE_MS : WATCH_BUDGET_MS);
    if (windowStart === null) windowStart = ts;
    if (warmUntil === null || ts >= warmUntil) windowSamples.push(Math.max(duration, presentationLagMs));
    if (ts - windowStart >= SAMPLE_WINDOW_MS) {
      evaluateWindow(ts);
      windowStart = ts;
    }
  }

  function getPerformanceInfo() {
    return Object.freeze({
      frames,
      totalWorkMs,
      lastWorkMs,
      presentationLagMs,
      targetFps: currentTargetFps(),
      effectsLevel,
      active: visible,
      policy: qualityPolicy
    });
  }

  return {
    setQualityPolicy,
    setActivity,
    notifyInteraction,
    shouldRender,
    recordWork,
    get effectsLevel() { return effectsLevel; },
    get performanceInfo() { return getPerformanceInfo(); }
  };
}
