import test from 'node:test';
import assert from 'node:assert/strict';
import { composePostcard, createPhotoUI } from '../web/ui/photo.js';

class Node {
  constructor(id = '') {
    this.id = id;
    this.listeners = new Map();
    this.attrs = new Map();
    this.open = false;
    this.checked = false;
    this.disabled = false;
    this.hidden = false;
  }
  addEventListener(type, fn) { this.listeners.set(type, [...(this.listeners.get(type) || []), fn]); }
  emit(type, event = {}) { for (const fn of this.listeners.get(type) || []) fn(event); }
  setAttribute(key, value) { this.attrs.set(key, String(value)); }
  getAttribute(key) { return this.attrs.get(key) ?? null; }
  removeAttribute(key) { this.attrs.delete(key); if (key === 'src' || key === 'href') delete this[key]; }
  showModal() { this.open = true; }
  close() { this.open = false; this.emit('close'); }
}

function makeCanvas(width = 400, height = 300) {
  const calls = [];
  const context = {
    fillRect: (...args) => calls.push(['fillRect', ...args]),
    drawImage: (...args) => calls.push(['drawImage', ...args]),
    fillText: (...args) => calls.push(['fillText', ...args])
  };
  return { width, height, calls, getContext: () => context, toBlob: callback => callback(new Blob(['png'], { type: 'image/png' })) };
}

function makeDoc(withOptions = true) {
  const ids = ['photo-dialog', 'photo-preview', 'photo-download', 'photo-share', 'photo-close', 'photo-retake', 'photo-status'];
  if (withOptions) ids.push('photo-aspect', 'photo-caption');
  const nodes = Object.fromEntries(ids.map(id => [id, new Node(id)]));
  nodes['photo-aspect'] && (nodes['photo-aspect'].value = 'original');
  nodes['photo-caption'] && (nodes['photo-caption'].checked = true);
  const doc = { getElementById: id => nodes[id] ?? null, createElement: () => makeCanvas() };
  return { doc, nodes };
}

test('framing crops around the center without stretching, and caption-off exports only the image', () => {
  const frame = makeCanvas(400, 300);
  const doc = { createElement: () => makeCanvas(10, 10) };
  const portrait = composePostcard(frame, { doc, aspect: 'portrait', caption: false });
  assert.equal(portrait.width, 225);
  assert.equal(portrait.height, 300);
  assert.deepEqual(portrait.calls.find(call => call[0] === 'drawImage'), ['drawImage', frame, 87.5, 0, 225, 300, 0, 0, 225, 300]);
  assert.equal(portrait.calls.some(call => call[0] === 'fillText'), false);
  assert.equal(portrait.calls.some(call => call[0] === 'fillRect'), false);

  const landscape = composePostcard(makeCanvas(300, 400), { doc, aspect: 'landscape', caption: false });
  assert.equal(landscape.width / landscape.height, 4 / 3);
  assert.deepEqual(landscape.calls.find(call => call[0] === 'drawImage').slice(2, 6), [0, 87.5, 300, 225]);
});

test('original ratio and caption remain the defaults, including when option controls are absent', () => {
  const frame = makeCanvas(400, 300);
  const card = composePostcard(frame, { doc: { createElement: () => makeCanvas(10, 10) } });
  assert.deepEqual(card.calls.find(call => call[0] === 'drawImage'), ['drawImage', frame, 12, 12, 400, 300]);
  assert.equal(card.calls.filter(call => call[0] === 'fillText').length, 2);

  const { doc, nodes } = makeDoc(false);
  let options;
  const api = createPhotoUI({
    doc,
    capture: () => makeCanvas(),
    getContext: () => ({}),
    getScope: () => 1,
    compose: (_frame, value) => { options = value; return makeCanvas(); },
    encode: async () => new Blob(['png'], { type: 'image/png' }),
    urls: { createObjectURL: () => 'blob:default', revokeObjectURL() {} },
    nav: {}
  });
  return api.open().then(() => {
    assert.equal(options.aspect, 'original');
    assert.equal(options.caption, true);
    nodes['photo-dialog'].close();
  });
});

test('changing framing recomposes one frozen capture, revokes the old preview, and retake/close release resources', async () => {
  const { doc, nodes } = makeDoc();
  const frames = [makeCanvas(), makeCanvas()];
  let captures = 0;
  const optionsSeen = [];
  const urlsMade = [];
  const revoked = [];
  const api = createPhotoUI({
    doc,
    capture: () => frames[captures++],
    getContext: () => ({ fishCount: 3, decorCount: 8 }),
    getScope: () => 1,
    compose: (source, options) => { assert.equal(source, frames[captures - 1]); optionsSeen.push({ aspect: options.aspect, caption: options.caption }); return makeCanvas(); },
    encode: async () => new Blob(['png'], { type: 'image/png' }),
    urls: { createObjectURL: () => { const value = `blob:${urlsMade.length}`; urlsMade.push(value); return value; }, revokeObjectURL: value => revoked.push(value) },
    nav: {}
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));

  await api.open();
  assert.equal(captures, 1);
  assert.deepEqual(optionsSeen[0], { aspect: 'original', caption: true });

  nodes['photo-aspect'].value = 'square';
  nodes['photo-aspect'].emit('change');
  await settle();
  assert.equal(captures, 1, 'framing changes never capture the live tank again');
  assert.deepEqual(optionsSeen[1], { aspect: 'square', caption: true });
  assert.deepEqual(revoked, ['blob:0']);

  nodes['photo-caption'].checked = false;
  nodes['photo-caption'].emit('change');
  await settle();
  assert.deepEqual(optionsSeen[2], { aspect: 'square', caption: false });
  assert.deepEqual(revoked, ['blob:0', 'blob:1']);

  nodes['photo-retake'].emit('click');
  await settle();
  assert.equal(captures, 2);
  assert.equal(frames[0].width, 1);
  assert.equal(frames[1].width, 400, 'retake holds the new frozen frame until the dialog is closed');
  nodes['photo-close'].emit('click');
  assert.equal(frames[1].width, 1);
  assert.deepEqual(revoked, ['blob:0', 'blob:1', 'blob:2', 'blob:3']);
  assert.equal(nodes['photo-preview'].src, undefined);
});

test('rapid framing changes keep only one temporary image encode active and render the latest choices', async () => {
  const { doc, nodes } = makeDoc();
  let captures = 0;
  const encoded = [];
  const optionsSeen = [];
  const api = createPhotoUI({
    doc,
    capture: () => { captures += 1; return makeCanvas(); },
    getContext: () => ({}),
    getScope: () => 1,
    compose: (_frame, options) => { optionsSeen.push({ aspect: options.aspect, caption: options.caption }); return makeCanvas(); },
    encode: () => new Promise(resolve => encoded.push(resolve)),
    urls: { createObjectURL: () => `blob:${encoded.length}`, revokeObjectURL() {} },
    nav: {}
  });
  const opened = api.open();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(encoded.length, 1);

  nodes['photo-aspect'].value = 'landscape';
  nodes['photo-aspect'].emit('change');
  nodes['photo-aspect'].value = 'square';
  nodes['photo-aspect'].emit('change');
  nodes['photo-caption'].checked = false;
  nodes['photo-caption'].emit('change');
  assert.equal(encoded.length, 1, 'changes queue one replacement instead of stacking canvas encodes');

  encoded[0](new Blob(['old'], { type: 'image/png' }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(encoded.length, 2);
  assert.deepEqual(optionsSeen.at(-1), { aspect: 'square', caption: false });
  encoded[1](new Blob(['new'], { type: 'image/png' }));
  await opened;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(captures, 1);
  nodes['photo-close'].emit('click');
});
