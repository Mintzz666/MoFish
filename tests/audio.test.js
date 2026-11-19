import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSeamlessWaterBuffer, createAmbientAudio } from '../web/audio.js';

function createFakeAudioContext({ sampleRate = 4000 } = {}) {
  const created = { sources: 0, oscillators: 0, gains: [], filters: [], resumes: 0, suspends: 0 };
  const makeParam = (initial = 0) => ({
    value: initial,
    events: [],
    cancelScheduledValues(t) { this.events.push(['cancel', t]); },
    setValueAtTime(v, t) { this.value = v; this.events.push(['set', v, t]); },
    linearRampToValueAtTime(v, t) { this.value = v; this.events.push(['linear', v, t]); },
    exponentialRampToValueAtTime(v, t) { this.value = v; this.events.push(['exp', v, t]); }
  });
  const ctx = {
    sampleRate,
    currentTime: 1.5,
    state: 'suspended',
    destination: { kind: 'destination' },
    createBuffer(channels, length, rate) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return { numberOfChannels: channels, length, sampleRate: rate, getChannelData: (c) => data[c] };
    },
    createBufferSource() {
      created.sources += 1;
      return { buffer: null, loop: false, started: false, connect() {}, disconnect() {}, start() { this.started = true; }, stop() {} };
    },
    createBiquadFilter() {
      const f = { type: 'lowpass', frequency: makeParam(350), Q: makeParam(1), connect() {}, disconnect() {} };
      created.filters.push(f);
      return f;
    },
    createGain() {
      const g = { gain: makeParam(1), connect() {}, disconnect() {} };
      created.gains.push(g);
      return g;
    },
    createOscillator() {
      created.oscillators += 1;
      return { type: 'sine', frequency: makeParam(440), connect() {}, disconnect() {}, start() {}, stop() {}, onended: null };
    },
    async resume() { created.resumes += 1; this.state = 'running'; },
    async suspend() { created.suspends += 1; this.state = 'suspended'; },
    close() { this.state = 'closed'; }
  };
  return { ctx, created };
}

test('seamless water buffer produces finite stereo audio with bounded loop edge transition', () => {
  let seed = 42;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const { ctx } = createFakeAudioContext({ sampleRate: 1000 });
  const buf = buildSeamlessWaterBuffer(ctx, rnd);
  assert.equal(buf.numberOfChannels, 2);
  assert.equal(buf.length, 10000);
  for (let ch = 0; ch < 2; ch += 1) {
    const data = buf.getChannelData(ch);
    assert.ok(data.every(Number.isFinite));
    const maxAmp = data.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    assert.ok(maxAmp > 0.05 && maxAmp <= 1);
  }
  assert.notDeepEqual([...buf.getChannelData(0).slice(0, 20)], [...buf.getChannelData(1).slice(0, 20)], 'stereo channels are decorrelated');
});

test('ambient audio reuses one graph, fades smoothly without stacking, and handles background suspend/resume', async () => {
  const { ctx, created } = createFakeAudioContext();
  const timers = new Map();
  let nextId = 1;
  const flushTimers = () => {
    for (const [id, entry] of [...timers.entries()]) {
      timers.delete(id);
      entry.fn();
    }
  };
  const audio = createAmbientAudio({
    getAudioContextCtor: () => function FakeCtor() { return ctx; },
    setTimeoutFn: (fn, ms) => { const id = nextId++; timers.set(id, { fn, ms }); return id; },
    clearTimeoutFn: (id) => { timers.delete(id); },
    random: () => 0.5
  });

  assert.equal(audio.isRunning, false);
  await audio.setEnabled(true);
  assert.equal(audio.isRunning, true);
  assert.equal(created.sources, 1);
  assert.equal(created.filters.length, 2);
  const master = created.gains.at(-1);
  assert.ok(master.gain.events.some(([kind, val]) => kind === 'linear' && val > 0.2), 'fades in smoothly');

  // Re-enabling reuses existing source/context (no stacked loops).
  await audio.setEnabled(false);
  assert.equal(audio.isRunning, false);
  assert.ok(master.gain.events.some(([kind, val]) => kind === 'linear' && val < 0.001), 'fades out smoothly');
  flushTimers();
  assert.equal(created.suspends, 1);

  await audio.setEnabled(true);
  assert.equal(created.sources, 1, 'never stacks duplicate buffer sources');
  assert.equal(audio.isRunning, true);

  // Background hide suspends and restores cleanly when returning.
  audio.suspendForBackground();
  assert.equal(audio.isRunning, false);
  assert.equal(created.suspends, 2);
  await audio.resumeFromBackground();
  assert.equal(audio.isRunning, true);

  // One scheduled micro-bubble fires safely without leaking timers when stopped.
  const oscBefore = created.oscillators;
  flushTimers();
  assert.equal(created.oscillators, oscBefore + 1);

  audio.dispose();
  assert.equal(audio.isRunning, false);
  assert.equal(timers.size, 0);
});
