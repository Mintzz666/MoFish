import test from 'node:test';
import assert from 'node:assert/strict';
import { composePostcard, encodePNG, photoFilename, createPhotoUI } from '../web/ui/photo.js';
import { createObservationUI } from '../web/ui/observation.js';
import { describeFishType, renderFishArtwork, renderSpeciesPreview, renderFieldGuide } from '../web/ui/fish-art.js';
import { FISH_TYPES } from '../web/catalog.js';

class Node {
  constructor(tag = 'DIV', id = '') {
    this.tagName = tag; this.id = id; this.children = []; this.attrs = new Map(); this.listeners = new Map();
    this.inert = false; this.isConnected = true; this.disabled = false; this.open = false;
    this.props = new Map(); this.style = { getPropertyValue: k => this.props.get(k) || '', setProperty: (k,v) => this.props.set(k,v), removeProperty: k => this.props.delete(k) };
    this.classes = new Set(); this.classList = { toggle: (k,on) => on ? this.classes.add(k) : this.classes.delete(k) };
  }
  append(...nodes) { for (const node of nodes) { this.children.push(node); node.parentElement = this; } }
  get childElementCount() { return this.children.length; }
  addEventListener(type, fn) { this.listeners.set(type, [...(this.listeners.get(type) || []),fn]); }
  emit(type, event = {}) { for (const fn of this.listeners.get(type) || []) fn(event); }
  setAttribute(k,v) { this.attrs.set(k,String(v)); }
  getAttribute(k) { return this.attrs.get(k) ?? null; }
  removeAttribute(k) { this.attrs.delete(k); if (k === 'src' || k === 'href') delete this[k]; }
  focus() { this.focused = true; }
  showModal() { this.open = true; }
  close() { this.open = false; this.emit('close'); }
  getBoundingClientRect() { return {height:540}; }
  closest() { return this.column || null; }
  querySelector() { return this.label || null; }
  querySelectorAll() { return this.controls || []; }
}
function canvas() {
  const calls = [], ctx = { fillRect: (...a) => calls.push(['fillRect',...a]), drawImage: (...a) => calls.push(['drawImage',...a]), fillText: (...a) => calls.push(['text',...a]) };
  return { width:100, height:60, calls, getContext: () => ctx, toBlob: cb => cb(new Blob(['png'], {type:'image/png'})) };
}
function photoHarness(overrides = {}) {
  const ids = ['photo-dialog','photo-preview','photo-download','photo-share','photo-close','photo-retake','photo-status'];
  const nodes = Object.fromEntries(ids.map(id=>[id,new Node('DIV',id)]));
  nodes['photo-share'].hidden = true;
  const doc = { getElementById: id => nodes[id], createElement: () => canvas() };
  const made = [], revoked = []; let scope = 1;
  const api = createPhotoUI({ doc, capture: () => canvas(), getContext: () => ({ fishCount:3,decorCount:8 }), getScope: () => scope,
    urls:{createObjectURL:blob=>{const url=`blob:local-${made.length}`;made.push({url,blob});return url;},revokeObjectURL:url=>revoked.push(url)},
    nav: {}, ...overrides });
  return { api, nodes, made, revoked, setScope(value){scope=value;} };
}

test('postcard keeps all pixels, bounded dimensions and only non-identifying metadata', () => {
  const frame = {width:6000,height:4000}, result = composePostcard(frame,{doc:{createElement:canvas},fishCount:3,decorCount:8,night:true,email:'not-in-photo@example.invalid',roomId:'private-room'});
  assert.ok(result.width<=1600&&result.height<=1400);
  assert.equal(result.calls.find(c=>c[0]==='drawImage')[1],frame);
  const text = result.calls.filter(c=>c[0]==='text').map(c=>c[1]).join(' ');
  assert.match(text,/3 位小伙伴/);assert.match(text,/月光/);assert.doesNotMatch(text,/private-room|example|email/);
  assert.deepEqual(frame,{width:6000,height:4000});
  const dated = composePostcard(frame,{doc:{createElement:canvas},when:'2026.12.22 · 冬至'});
  const stamp = dated.calls.find(c=>c[0]==='text'&&c[1].includes('冬至'));
  assert.ok(stamp[2]<=dated.width&&stamp[2]>dated.width/2,'the date sits on the right, inside the card');
});
test('postcard rejects empty and non-finite source frames', () => {
  for(const frame of [null,{width:0,height:3},{width:NaN,height:100}])assert.throws(()=>composePostcard(frame,{doc:{createElement:canvas}}),/画面/);
});
test('PNG encoder handles success, null, exception and bounded timeout', async () => {
  assert.equal((await encodePNG(canvas())).type,'image/png');
  await assert.rejects(encodePNG({toBlob:cb=>cb(null)}),/PNG/);
  await assert.rejects(encodePNG({toBlob(){throw Error('blocked');}}),/导出/);
  await assert.rejects(encodePNG({toBlob(){}},{timeoutMs:5}),/超时/);
});
test('photo filename uses neutral local timestamp, never account or room names', () => {
  assert.equal(photoFilename(new Date(2026,10,9,11,8,5)),'mofish-20261109-110805.png');
});
test('photography produces a preview and releases every URL on retake and close', async () => {
  const h=photoHarness();await h.api.open();assert.equal(h.made.length,1);assert.equal(h.nodes['photo-download'].getAttribute('aria-disabled'),'false');
  await h.api.open();assert.equal(h.made.length,2);assert.deepEqual(h.revoked,['blob:local-0']);
  h.nodes['photo-close'].emit('click');assert.deepEqual(h.revoked,['blob:local-0','blob:local-1']);assert.equal(h.nodes['photo-preview'].src,undefined);assert.equal(h.nodes['photo-dialog'].open,false);
});
test('failed capture leaves a clear retry path and does not enable empty download', async () => {
  const h=photoHarness({capture(){throw Error('画面尚未准备好');}});await h.api.open();
  assert.equal(h.made.length,0);assert.match(h.nodes['photo-status'].textContent,/尚未准备好/);assert.equal(h.nodes['photo-retake'].disabled,false);
  let prevented=false;h.nodes['photo-download'].emit('click',{preventDefault(){prevented=true;}});assert.ok(prevented);
});
test('identity change discards in-flight image and clears old preview', async () => {
  let finish;const h=photoHarness({encode:()=>new Promise(resolve=>{finish=resolve;})});
  const pending=h.api.open();await Promise.resolve();h.setScope(2);h.api.invalidateIfScopeChanged();finish(new Blob(['png'],{type:'image/png'}));await pending;
  assert.equal(h.made.length,0);assert.equal(h.nodes['photo-dialog'].open,false);
});
test('closing while encoding discards the result and releases independent canvases', async () => {
  let finish;const frame=canvas(),card=canvas();const h=photoHarness({capture:()=>frame,compose:()=>card,encode:()=>new Promise(r=>{finish=r;})});
  const pending=h.api.open();await Promise.resolve();h.nodes['photo-close'].emit('click');finish(new Blob(['png'],{type:'image/png'}));await pending;
  assert.equal(h.made.length,0);assert.equal(frame.width,1);assert.equal(card.width,1);
});
test('queued old close cannot erase a newly reopened preview', async () => {
  const h=photoHarness();await h.api.open();h.api.clear();await h.api.open();h.nodes['photo-dialog'].emit('close');
  assert.equal(h.nodes['photo-dialog'].open,true);assert.equal(h.nodes['photo-preview'].src,'blob:local-1');
});
test('scope changed while leaving fullscreen prevents old-context capture', async () => {
  let finish,captures=0;const h=photoHarness({beforeOpen:()=>new Promise(r=>{finish=r;}),capture:()=>{captures++;return canvas();}});
  const pending=h.api.open();h.setScope(2);finish();await pending;assert.equal(captures,0);assert.equal(h.nodes['photo-dialog'].open,false);
});
test('old fullscreen rejection is silent after identity change or close', async () => {
  let fail;const notices=[];const h=photoHarness({beforeOpen:()=>new Promise((_,reject)=>{fail=reject;}),onNotice:message=>notices.push(message)});
  const pending=h.api.open();h.setScope(2);h.api.clear();fail(Error('旧上下文全屏失败'));await pending;
  assert.equal(notices.length,0);assert.equal(h.nodes['photo-status'].textContent,undefined);assert.equal(h.nodes['photo-dialog'].open,false);
});
test('closing during first-frame readiness never captures or allocates an old image', async () => {
  let ready,captures=0;const h=photoHarness({beforeCapture:()=>new Promise(r=>{ready=r;}),capture:()=>{captures++;return canvas();}});
  const pending=h.api.open();await Promise.resolve();h.api.clear();ready();await pending;
  assert.equal(captures,0);assert.equal(h.made.length,0);
});
test('photo share stays hidden when unsupported and shares a neutral PNG file when supported', async () => {
  const unsupported = photoHarness({ nav: { canShare: () => false, share: async () => { throw Error('should not call'); } } });
  await unsupported.api.open();
  assert.equal(unsupported.nodes['photo-share'].hidden, true);
  assert.equal(unsupported.nodes['photo-share'].disabled, true);

  const sharedPayloads = [];
  class FakeFile {
    constructor(parts, name, opts) { this.parts = parts; this.name = name; this.type = opts?.type; }
  }
  const supported = photoHarness({
    FileCtor: FakeFile,
    nav: {
      canShare: payload => Array.isArray(payload?.files) && payload.files.length === 1,
      share: async payload => { sharedPayloads.push(payload); }
    }
  });
  await supported.api.open();
  assert.equal(supported.nodes['photo-share'].hidden, false);
  assert.equal(supported.nodes['photo-share'].disabled, false);
  await supported.nodes['photo-share'].listeners.get('click')[0]();
  assert.equal(sharedPayloads.length, 1);
  assert.match(sharedPayloads[0].files[0].name, /^mofish-\d{8}-\d{6}\.png$/);
  assert.equal(sharedPayloads[0].files[0].type, 'image/png');
  assert.equal(sharedPayloads[0].title, 'MoFish 留影');
  assert.match(supported.nodes['photo-status'].textContent, /系统分享/);

  supported.nodes['photo-close'].emit('click');
  assert.equal(supported.nodes['photo-share'].hidden, true);
  assert.equal(supported.nodes['photo-share'].disabled, true);
});
test('photo share handles user cancel, share failure, and scope switch while share sheet is open', async () => {
  class FakeFile { constructor(parts, name, opts) { this.parts = parts; this.name = name; this.type = opts?.type; } }
  let mode = 'abort';
  const h = photoHarness({
    FileCtor: FakeFile,
    nav: {
      canShare: () => true,
      share: async () => {
        if (mode === 'abort') { const e = new Error('cancelled'); e.name = 'AbortError'; throw e; }
        throw new Error('system failure');
      }
    }
  });
  await h.api.open();
  await h.nodes['photo-share'].listeners.get('click')[0]();
  assert.match(h.nodes['photo-status'].textContent, /已取消分享/);
  assert.equal(h.nodes['photo-share'].disabled, false);

  mode = 'fail';
  await h.nodes['photo-share'].listeners.get('click')[0]();
  assert.match(h.nodes['photo-status'].textContent, /保存图片/);
  assert.equal(h.nodes['photo-share'].disabled, false);

  // Scope changes while native share sheet is open must not overwrite the cleared status.
  let resolveShare;
  const scoped = photoHarness({
    FileCtor: FakeFile,
    nav: { canShare: () => true, share: () => new Promise(r => { resolveShare = r; }) }
  });
  await scoped.api.open();
  const statusBefore = scoped.nodes['photo-status'].textContent;
  const sharingPromise = scoped.nodes['photo-share'].listeners.get('click')[0]();
  assert.equal(scoped.nodes['photo-share'].disabled, true);
  scoped.setScope(2);
  scoped.api.invalidateIfScopeChanged();
  resolveShare();
  await sharingPromise;
  assert.equal(scoped.nodes['photo-dialog'].open, false);
  assert.equal(scoped.nodes['photo-status'].textContent, statusBefore);
});
test('species picker preview matches read-only guide adult silhouettes for all nine types', () => {
  const grid = new Node();
  const doc = { getElementById: () => grid, createElement: tag => new Node(tag.toUpperCase()) };
  renderFieldGuide(doc);
  assert.equal(grid.children.length, FISH_TYPES.length);
  for (let i = 0; i < FISH_TYPES.length; i++) {
    assert.equal(renderSpeciesPreview(FISH_TYPES[i].id), grid.children[i].children[0].innerHTML);
  }
});
test('artwork is deterministic, read-only, safe and gives all nine distinct body outlines', () => {
  const paths=new Set();
  for(const type of FISH_TYPES){
    const fish=Object.freeze({species:type.id,growth:.7,name:'<script>secret</script>',look:Object.freeze({seed:12345,v:1})});
    const svg=renderFishArtwork(fish);assert.equal(svg,renderFishArtwork(fish));assert.doesNotMatch(svg,/NaN|Infinity|script|secret|onload/);assert.match(svg,/aria-hidden="true"/);
    paths.add([...svg.matchAll(/ d="([^"]+)"/g)][2][1]);
  }
  assert.equal(paths.size,9);
});
test('catalog observations derive from the actual catalog and describe habits every renderer shares', () => {
  for(const type of FISH_TYPES){const info=describeFishType(type.id);assert.equal(info.note,type.note);assert.equal(info.name,type.name);assert.match(info.motion,/喜欢.+水层/);assert.doesNotMatch(info.motion,/2D|3D/);assert.ok(info.shape.length>3);}
  assert.equal(describeFishType('unknown').id,'sunset');
});
test('read-only guide is constructed once and has no add-fish action', () => {
  const grid=new Node();const doc={getElementById:()=>grid,createElement:tag=>new Node(tag.toUpperCase())};
  renderFieldGuide(doc);renderFieldGuide(doc);assert.equal(grid.children.length,9);assert.ok(grid.children.every(card=>card.tagName==='ARTICLE'&&card.children.length===5));
  assert.ok(grid.children.every(card=>card.children.every(child=>child.listeners.size===0)));
});
function observationHarness() {
  const body=new Node('BODY'),header=new Node('HEADER'),main=new Node('MAIN'),column=new Node(),stage=new Node('SECTION','aquarium'),dialog=new Node('DIALOG'),other=new Node(),button=new Node('BUTTON','focus-view'),photo=new Node('BUTTON','take-photo'),feed=new Node('BUTTON','feed');
  body.append(header,main,dialog);main.append(column,other);column.append(stage);stage.append(button,photo,feed);stage.column=column;stage.controls=[button,photo,feed];button.label=new Node('SPAN');
  const doc={body,activeElement:button,getElementById:id=>id==='aquarium'?stage:button,querySelector:()=>dialog.open?dialog:null,addEventListener:(t,f)=>body.addEventListener(t,f)};
  let canEnter=true,restored=null;const win={scrollX:0,scrollY:380,scrollTo:point=>{restored=point;}};
  const api=createObservationUI({doc,win,canEnter:()=>canEnter});
  return{api,body,header,other,button,photo,feed,column,dialog,get restored(){return restored;},forbid(){canEnter=false;}};
}
test('observation hides surrounding focus targets, retains exits, restores prior inert and scroll', () => {
  const h=observationHarness();h.other.inert=true;assert.ok(h.api.setActive(true));assert.ok(h.header.inert&&h.feed.inert);assert.equal(h.photo.inert,false);assert.equal(h.button.inert,false);assert.equal(h.dialog.inert,false);
  assert.equal(h.column.props.get('--observing-stage-height'),'540px');assert.equal(h.button.label.textContent,'退出观赏');
  h.api.setActive(false);assert.equal(h.header.inert,false);assert.equal(h.feed.inert,false);assert.equal(h.other.inert,true);assert.equal(h.restored.top,380);assert.equal(h.column.props.has('--observing-stage-height'),false);assert.equal(h.button.label.textContent,'静静看');
});
test('observation refuses editing and does not consume modal Escape', () => {
  const h=observationHarness();h.forbid();assert.equal(h.api.setActive(true),false);
  const g=observationHarness();g.api.setActive(true);g.dialog.open=true;g.body.emit('keydown',{key:'Escape',preventDefault(){throw Error('modal Escape stolen');}});assert.ok(g.api.active);
  g.dialog.open=false;let prevented=false;g.body.emit('keydown',{key:'Escape',preventDefault(){prevented=true;}});assert.equal(g.api.active,false);assert.ok(prevented);
});
