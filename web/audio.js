// 柔和分层水声合成器：本地实时生成，不加载外部音频、不发起网络请求。
//
// 声音层次：
//   1. 无缝交叉淡化 10 秒立体声底流（低通温润水底氛围 + 轻柔中频细流声）
//   2. 两个非整倍低频调制（0.09Hz / 0.14Hz），形成自然呼吸起伏而不机械循环
//   3. 偶发极轻水草微气泡音，开关与切后台均做平滑淡入淡出，避免爆音与叠音
const LOOP_SECONDS = 10;
const XFADE_SECONDS = 1.2;
const TARGET_GAIN = 0.28;
const DEFAULT_VOLUME = 0.55;
const FADE_IN_S = 0.45;
const FADE_OUT_S = 0.32;

/** 生成带余弦等功率无缝首尾衔接的立体声柔和噪声缓冲。 */
export function buildSeamlessWaterBuffer(ctx, random = Math.random) {
  const rate = ctx.sampleRate || 44100;
  const length = Math.max(rate * 2, Math.round(rate * LOOP_SECONDS));
  const xfade = Math.min(Math.floor(length / 4), Math.round(rate * XFADE_SECONDS));
  const channels = 2;
  const buffer = ctx.createBuffer(channels, length, rate);

  for (let ch = 0; ch < channels; ch += 1) {
    const raw = new Float32Array(length + xfade);
    let brown = 0;
    let pink = 0;
    for (let i = 0; i < raw.length; i += 1) {
      const white = random() * 2 - 1;
      brown = (brown + white * 0.032) / 1.022;
      pink = pink * 0.94 + white * 0.06;
      raw[i] = Math.max(-0.95, Math.min(0.95, brown * 2.4 + pink * 0.55));
    }
    const out = buffer.getChannelData(ch);
    for (let i = 0; i < length; i += 1) out[i] = raw[i];
    // 把末尾溢出段以等功率余弦曲线柔化叠回开头，彻底消除循环接缝
    for (let i = 0; i < xfade; i += 1) {
      const t = i / xfade;
      const fadeIn = Math.sin(t * Math.PI * 0.5);
      const fadeOut = Math.cos(t * Math.PI * 0.5);
      out[i] = Math.max(-1, Math.min(1, raw[i] * fadeIn + raw[length + i] * fadeOut));
    }
  }
  return buffer;
}

export function createAmbientAudio({
  getAudioContextCtor = () => globalThis.AudioContext || globalThis.webkitAudioContext,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  random = Math.random
} = {}) {
  let ctx = null;
  let master = null;
  let nodes = [];
  let running = false;
  let mutedByVisibility = false;
  let desiredRunning = false;
  let stopMode = 'fade';
  let transition = 0;
  let volume = DEFAULT_VOLUME;
  let suspendTimer = null;
  let bubbleTimer = null;

  function clearTimers() {
    if (suspendTimer !== null) { clearTimeoutFn(suspendTimer); suspendTimer = null; }
    if (bubbleTimer !== null) { clearTimeoutFn(bubbleTimer); bubbleTimer = null; }
  }

  function scheduleBubble() {
    if (!running || !ctx || !master) return;
    const delayMs = Math.round((2.8 + random() * 3.8) * 1000);
    bubbleTimer = setTimeoutFn(() => {
      bubbleTimer = null;
      if (!running || !ctx || !master || ctx.state !== 'running') return;
      try {
        const now = ctx.currentTime;
        const osc = ctx.createOscillator();
        const env = ctx.createGain();
        const startFreq = 310 + random() * 190;
        const duration = 0.075 + random() * 0.045;
        osc.type = 'sine';
        osc.frequency.setValueAtTime(startFreq, now);
        osc.frequency.exponentialRampToValueAtTime(startFreq * (1.75 + random() * 0.4), now + duration);
        env.gain.setValueAtTime(0.0001, now);
        env.gain.linearRampToValueAtTime(0.016 + random() * 0.01, now + duration * 0.35);
        env.gain.exponentialRampToValueAtTime(0.0001, now + duration);
        osc.connect(env);
        env.connect(master);
        osc.onended = () => {
          try { osc.disconnect(); env.disconnect(); } catch { /* 已断开 */ }
        };
        osc.start(now);
        osc.stop(now + duration + 0.015);
      } catch { /* 忽略单次微气泡异常 */ }
      scheduleBubble();
    }, delayMs);
  }

  function ensureGraph() {
    if (ctx) return;
    const Ctor = getAudioContextCtor();
    if (typeof Ctor !== 'function') throw new Error('AudioContext unavailable');
    ctx = new Ctor();

    const buffer = buildSeamlessWaterBuffer(ctx, random);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;

    // 层次一：温润水底暗流（低通）
    const deepFilter = ctx.createBiquadFilter();
    deepFilter.type = 'lowpass';
    deepFilter.frequency.value = 240;
    deepFilter.Q.value = 0.7;
    const deepGain = ctx.createGain();
    deepGain.gain.value = 0.62;

    // 层次二：轻柔水面细流（带通 + 缓慢呼吸调制）
    const streamFilter = ctx.createBiquadFilter();
    streamFilter.type = 'bandpass';
    streamFilter.frequency.value = 880;
    streamFilter.Q.value = 1.1;
    const streamGain = ctx.createGain();
    streamGain.gain.value = 0.24;

    // 两个非整倍缓慢 LFO，让水流自然起伏不单调
    const lfoDeep = ctx.createOscillator();
    lfoDeep.type = 'sine';
    lfoDeep.frequency.value = 0.09;
    const lfoDeepDepth = ctx.createGain();
    lfoDeepDepth.gain.value = 0.08;
    lfoDeep.connect(lfoDeepDepth);
    lfoDeepDepth.connect(deepGain.gain);

    const lfoStream = ctx.createOscillator();
    lfoStream.type = 'sine';
    lfoStream.frequency.value = 0.14;
    const lfoFreqDepth = ctx.createGain();
    lfoFreqDepth.gain.value = 180;
    const lfoAmpDepth = ctx.createGain();
    lfoAmpDepth.gain.value = 0.06;
    lfoStream.connect(lfoFreqDepth);
    lfoFreqDepth.connect(streamFilter.frequency);
    lfoStream.connect(lfoAmpDepth);
    lfoAmpDepth.connect(streamGain.gain);

    master = ctx.createGain();
    master.gain.value = 0.0001;

    source.connect(deepFilter);
    deepFilter.connect(deepGain);
    deepGain.connect(master);

    source.connect(streamFilter);
    streamFilter.connect(streamGain);
    streamGain.connect(master);

    master.connect(ctx.destination);

    source.start();
    lfoDeep.start();
    lfoStream.start();
    nodes = [source, deepFilter, deepGain, streamFilter, streamGain, lfoDeep, lfoDeepDepth, lfoStream, lfoFreqDepth, lfoAmpDepth, master];
  }

  function rampGain(target, durationS) {
    if (!ctx || !master) return;
    const now = ctx.currentTime;
    try {
      if (typeof master.gain.cancelAndHoldAtTime === 'function') master.gain.cancelAndHoldAtTime(now);
      else {
        const current = Number.isFinite(master.gain.value) ? master.gain.value : 0.0001;
        master.gain.cancelScheduledValues?.(now);
        master.gain.setValueAtTime(Math.max(0.0001, current), now);
      }
      master.gain.linearRampToValueAtTime(target, now + durationS);
    } catch {
      master.gain.value = target;
    }
  }

  function targetGain() {
    return volume <= 0 ? 0.0001 : TARGET_GAIN * (volume / DEFAULT_VOLUME);
  }

  function scheduleSuspend(context, revision, delayMs = Math.round(FADE_OUT_S * 1000) + 30) {
    if (suspendTimer !== null) clearTimeoutFn(suspendTimer);
    suspendTimer = setTimeoutFn(() => {
      suspendTimer = null;
      if (ctx === context && transition === revision && !desiredRunning) context?.suspend?.().catch?.(() => {});
    }, delayMs);
  }

  function settleStaleResume(context) {
    if (ctx !== context || desiredRunning) return;
    if (stopMode === 'fade') {
      rampGain(0.0001, FADE_OUT_S);
      scheduleSuspend(context, transition);
      return;
    }
    try { context?.suspend?.().catch?.(() => {}); } catch { /* 关闭期间忽略 */ }
  }

  async function setEnabled(on) {
    const next = Boolean(on);
    const revision = ++transition;
    clearTimers();
    if (!next) {
      desiredRunning = false;
      stopMode = 'fade';
      running = false;
      mutedByVisibility = false;
      if (!ctx) return false;
      rampGain(0.0001, FADE_OUT_S);
      scheduleSuspend(ctx, revision);
      return false;
    }
    desiredRunning = true;
    stopMode = 'fade';
    ensureGraph();
    const activeContext = ctx;
    try {
      await activeContext.resume();
    } catch (error) {
      if (revision === transition && activeContext === ctx) {
        desiredRunning = false;
        running = false;
      }
      throw error;
    }
    if (revision !== transition || activeContext !== ctx || !desiredRunning) {
      settleStaleResume(activeContext);
      return Boolean(running && ctx === activeContext && activeContext.state === 'running');
    }
    running = true;
    mutedByVisibility = false;
    rampGain(targetGain(), FADE_IN_S);
    scheduleBubble();
    return true;
  }

  function suspendForBackground() {
    if ((!running && !desiredRunning) || !ctx) return;
    transition += 1;
    desiredRunning = false;
    stopMode = 'immediate';
    mutedByVisibility = true;
    running = false;
    clearTimers();
    rampGain(0.0001, 0.12);
    ctx.suspend?.().catch?.(() => {});
  }

  async function resumeFromBackground() {
    if (!mutedByVisibility || !ctx) return false;
    const revision = ++transition;
    desiredRunning = true;
    stopMode = 'fade';
    mutedByVisibility = false;
    const activeContext = ctx;
    try {
      await activeContext.resume();
    } catch (error) {
      if (revision === transition && activeContext === ctx) {
        desiredRunning = false;
        running = false;
      }
      throw error;
    }
    if (revision !== transition || activeContext !== ctx || !desiredRunning) {
      settleStaleResume(activeContext);
      return Boolean(running && ctx === activeContext && activeContext.state === 'running');
    }
    running = true;
    rampGain(targetGain(), FADE_IN_S);
    scheduleBubble();
    return true;
  }

  async function suspendNow() {
    transition += 1;
    desiredRunning = false;
    stopMode = 'immediate';
    clearTimers();
    running = false;
    mutedByVisibility = false;
    if (!ctx) return;
    rampGain(0.0001, 0.05);
    await ctx.suspend?.();
  }

  function dispose() {
    transition += 1;
    desiredRunning = false;
    stopMode = 'immediate';
    clearTimers();
    running = false;
    mutedByVisibility = false;
    for (const node of nodes) {
      try { node.stop?.(); } catch { /* 已停止 */ }
      try { node.disconnect?.(); } catch { /* 已断开 */ }
    }
    nodes = [];
    try { ctx?.close?.(); } catch { /* 忽略 */ }
    ctx = null;
    master = null;
  }

  return {
    setEnabled,
    setVolume(value) {
      if (Number.isFinite(value)) volume = Math.min(1, Math.max(0, value));
      if (running && !mutedByVisibility && ctx?.state === 'running') rampGain(targetGain(), 0.18);
      return volume;
    },
    suspendForBackground,
    resumeFromBackground,
    suspendNow,
    dispose,
    get volume() { return volume; },
    get isRunning() { return running && Boolean(ctx && ctx.state === 'running'); }
  };
}
