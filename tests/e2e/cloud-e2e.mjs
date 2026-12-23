// MoFish 阶段 A 的浏览器端到端测试。
//
// 覆盖：guest 模式不发云请求 / 注册-验证-登录 / 去抖写入 / 两台设备（独立浏览器上下文）
//       同账号恢复 / revision 冲突与两种处理 / 旧本地存档与云端并存时的选择 /
//       离线改动与重连 / _headers（CSP）未破坏应用 / 手机与电脑布局。
//
// ⚠️ 后端是本地假 Supabase（tests/fake-supabase），只证明前端与同步逻辑；
//    真实 Supabase 联调见 docs/HANDOFF.md 的「阻塞项」。
//
// 用法：node tests/e2e/cloud-e2e.mjs            （需要本机 Chrome）
//      node tests/e2e/cloud-e2e.mjs --keep     （保留本轮截图与结果，浏览器始终关闭）
//      MOFISH_CHROME_PATH=/path/to/chrome npm run test:e2e

import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, rmSync, mkdtempSync, readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createFakeSupabase, makeAccessToken } from '../fake-supabase/supabase-fake.mjs';
import { startFakeServer } from '../fake-supabase/server.mjs';
import { startPreviewServer } from '../../scripts/serve.mjs';
import { rendererArgs, rendererLabel } from '../helpers/chrome-renderer.mjs';
import { runGalleryRegression } from './gallery-regression.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const CHROME = process.env.MOFISH_CHROME_PATH || [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
  process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Google/Chrome/Application/chrome.exe')
].filter(Boolean).find(p => existsSync(p));
if (!CHROME || !existsSync(CHROME)) throw new Error('未找到 Chrome/Chromium，请通过 MOFISH_CHROME_PATH 指定浏览器。');
const RUN_DIR = mkdtempSync(path.join(os.tmpdir(), 'mofish-e2e-'));
const PROFILE = path.join(RUN_DIR, 'browser-profile');
const SHOTS = path.join(RUN_DIR, 'screenshots');
mkdirSync(SHOTS, { recursive: true });
const sockets = [];

const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}

// ---------------------------------------------------------------- CDP 小工具
let msgId = 0;
async function connect(wsUrl, { pageDomains = true } = {}) {
  const ws = new WebSocket(wsUrl);
  sockets.push(ws);
  const pending = new Map();
  const events = [];
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++msgId;
    const timeout = setTimeout(() => { pending.delete(id); reject(new Error(`CDP 超时：${method}`)); }, 15000);
    pending.set(id, { resolve, reject, timeout });
    ws.send(JSON.stringify({ id, method, params }));
  });
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('CDP 连接超时')), 10000);
    ws.addEventListener('open', () => { clearTimeout(timeout); resolve(); }, { once: true });
    ws.addEventListener('error', () => { clearTimeout(timeout); reject(new Error('CDP 连接失败')); }, { once: true });
  });
  ws.addEventListener('close', () => {
    for (const p of pending.values()) { clearTimeout(p.timeout); p.reject(new Error('CDP 连接已关闭')); }
    pending.clear();
  });
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      clearTimeout(p.timeout);
      m.error ? p.reject(new Error(m.method + ' ' + JSON.stringify(m.error))) : p.resolve(m.result);
    } else if (m.method) events.push(m);
  });
  // 浏览器级连接（Target/Browser 域）不支持 Page/Runtime/Network 域，必须分开处理。
  if (!pageDomains) return { ws, events, send };
  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable'); await send('Network.enable');
  const page = {
    ws, events, send,
    async evaluate(expression) {
      const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error('页面异常: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
      return r.result.value;
    },
    async goto(url) { await send('Page.navigate', { url }); await sleep(1400); },
    async box(selector) {
      return page.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return null;e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,l:r.left,r:r.right,w:r.width,h:r.height};})()`);
    },
    async click(selector) {
      await page.evaluate(`(()=>{let e=document.querySelector(${JSON.stringify(selector)});if(!e)return;for(let p=e.parentElement;p;p=p.parentElement)if(p.tagName==='DETAILS' && !(e.tagName==='SUMMARY' && e.parentElement===p))p.open=true;})()`);
      const b = await page.box(selector);
      if (!b) throw new Error('找不到元素: ' + selector);
      if (!b.w || !b.h) throw new Error('控件尚不可见，请先进入对应操作：' + selector);
      // 和真实鼠标一样先移到位再按下：静静看时淡出的按钮要先被唤回，才点得到。
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: b.x, y: b.y });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: b.x, y: b.y, button: 'left', clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', clickCount: 1 });
      await sleep(320);
    },
    async type(selector, text) {
      // 先清空再输入：否则 insertText 会追加到已有内容后面，导致邮箱变成两遍拼接。
      await page.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.value='';e.focus();return true;})()`);
      await send('Input.insertText', { text });
      await sleep(120);
    },
    async front() {
      // 后台标签页会被 Chrome 节流 setTimeout（去抖写入会长于 2.5 秒），交互前显式置前。
      try { await send('Page.bringToFront'); } catch {}
      await sleep(150);
    },
    async shot(name) {
      const r = await send('Page.captureScreenshot', { format: 'png' });
      const file = path.join(SHOTS, name);
      writeFileSync(file, Buffer.from(r.data, 'base64'));
      return file;
    },
    async setViewport(width, height, mobile = true) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 3 : 1, mobile });
      await send('Emulation.setTouchEmulationEnabled', { enabled: mobile }); // 让「触屏上按钮要大」的样式真的生效
    },
    errors() {
      return events
        .filter(e => (e.method === 'Log.entryAdded' && e.params.entry.level === 'error')
          || (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error')
          || e.method === 'Runtime.exceptionThrown')
        .map(e => e.method === 'Log.entryAdded' ? e.params.entry.text
          : e.method === 'Runtime.exceptionThrown' ? (e.params.exceptionDetails.exception?.description || e.params.exceptionDetails.text)
          : (e.params.args || []).map(a => a.value || a.description).join(' '));
    }
  };
  return page;
}

/** 轮询等待页面条件成立（软件渲染下 3D 初始化可能占用数秒主线程）。 */
async function waitFor(page, expression, { timeoutMs = 15000, intervalMs = 250 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try { last = await page.evaluate(expression); } catch { last = null; }
    if (last) return last;
    await sleep(intervalMs);
  }
  return last;
}

/** 等一次性的进出场动画走完（抽屉升起、侧栏淡出），再量位置、再按坐标点。 */
const settle = (page) => waitFor(page, "document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getComputedTiming().endTime === Infinity)", { timeoutMs: 4000, intervalMs: 40 });

/** 打开小鱼列表：手机上是底部抽屉，电脑上是左侧栏。和用户一样点看得见的那个按钮。 */
async function openList(page) {
  await page.evaluate("document.querySelector('dialog[open]')?.close()");
  const at = await page.evaluate("({panel:window.__mofish.panel,mode:window.__mofish.editMode})");
  if (at.mode === 'decor') { await page.evaluate("document.getElementById('mode-decor').click()"); await sleep(120); }
  const panel = await page.evaluate('window.__mofish.panel');
  if (panel === 'fish') await page.click('#panel-back');
  else if (panel !== 'list') await page.click(await page.evaluate("document.getElementById('panel-button').getClientRects().length ? '#panel-button' : '#panel-button-phone'"));
  await waitFor(page, "window.__mofish.panel === 'list'", { timeoutMs: 4000, intervalMs: 50 });
  await settle(page);
}
async function openAccount(page) {
  await openList(page);
  await page.click('#account-button');
  await settle(page);
}
async function enterDecor(page) {
  if (await page.evaluate("window.__mofish.editMode === 'decor'")) return;
  await page.click(await page.evaluate("document.getElementById('mode-decor').getClientRects().length ? '#mode-decor' : '#mode-decor-phone'"));
  await waitFor(page, "window.__mofish.editMode === 'decor'", { timeoutMs: 4000, intervalMs: 50 });
  await sleep(160);
}
/** 从素材里挑一件放进水里。 */
async function addDecor(page, kind, type) {
  await enterDecor(page);
  if (await page.evaluate("document.getElementById('decor-library-button').getClientRects().length > 0")) { await page.click('#decor-library-button'); await sleep(480); }
  if (await page.evaluate("!document.getElementById('decor-detail').hidden")) await page.click('#decor-back');
  await page.click('[data-decor-kind="' + kind + '"]');
  await page.click('#decor-library [data-decor-type="' + type + '"]');
  await sleep(120);
}
const pickDecor = (page, expression) => page.evaluate("(()=>{const p=document.getElementById('decor-picker');p.value=" + expression + ";p.dispatchEvent(new Event('change',{bubbles:true}));return window.__mofish.selectedDecor;})()");
/** 就地改名：点名字、输入、离开。 */
async function renameFirst(page, name) {
  await openList(page);
  await page.click('.fish-card');
  await page.click('#detail-rename');
  await sleep(120);
  await page.evaluate("(()=>{const i=document.getElementById('fish-name');i.value=" + JSON.stringify(name) + ";i.dispatchEvent(new Event('change',{bubbles:true}));i.blur();})()");
}

async function dispatchWaterGesture(page, kind, pointerId = 71) {
  return page.evaluate(`(()=>{
    const canvas=document.getElementById('tank');
    const rect=canvas.getBoundingClientRect();
    let nx=0.88,ny=0.62;
    if(window.__mofish.renderer==='2d'){
      const fish=window.__mofish.motionInfo.fish;
      const candidates=[[.4,.24],[.5,.18],[.88,.24],[.4,.6],[.88,.6],[.64,.5]];
      candidates.sort((a,b)=>Math.min(...fish.map(f=>Math.hypot(f.x-a[0]*rect.width,f.y-a[1]*rect.height)))
        -Math.min(...fish.map(f=>Math.hypot(f.x-b[0]*rect.width,f.y-b[1]*rect.height))));
      [nx,ny]=candidates.at(-1);
    }
    const x=rect.left+rect.width*nx, y=rect.top+rect.height*ny;
    const inheritedCapture=Object.hasOwn(canvas,'setPointerCapture');
    const ownCapture=canvas.setPointerCapture;
    canvas.setPointerCapture=()=>{};
    const send=(type,px,py,buttons)=>canvas.dispatchEvent(new PointerEvent(type,{
      pointerId:${pointerId},pointerType:'touch',isPrimary:true,button:0,buttons,
      clientX:px,clientY:py,bubbles:true,cancelable:true
    }));
    try {
      send('pointerdown',x,y,1);
      if(${JSON.stringify(kind)}!=='tap') send('pointermove',x+36,y+24,1);
      send(${JSON.stringify(kind)}==='cancel'?'pointercancel':'pointerup',
        ${JSON.stringify(kind)}==='tap'?x:x+36,${JSON.stringify(kind)}==='tap'?y:y+24,0);
    } finally {
      if(inheritedCapture) canvas.setPointerCapture=ownCapture; else delete canvas.setPointerCapture;
    }
    return window.__mofish.motionInfo.foodCount;
  })()`);
}

async function assertWaterDoesNotFeed(page, rendererLabel) {
  for (const [kind, name] of [['tap','轻触'],['drag','拖动'],['cancel','pointercancel']]) {
    const before = await page.evaluate('window.__mofish.motionInfo.foodCount');
    const after = await dispatchWaterGesture(page, kind, 71 + ['tap','drag','cancel'].indexOf(kind));
    check(`${rendererLabel} 水面${name}不投食`, after === before, `食物数=${before} → ${after}`);
  }
  const buttonBefore = await page.evaluate('window.__mofish.motionInfo.foodCount');
  const buttonAfter = await page.evaluate(`(()=>{document.getElementById('feed').click();return window.__mofish.motionInfo.foodCount;})()`);
  check(`${rendererLabel} 投食按钮仍会投食`, buttonAfter > buttonBefore, `食物数=${buttonBefore} → ${buttonAfter}`);
  const spaceBefore = await page.evaluate('window.__mofish.motionInfo.foodCount');
  const spaceAfter = await page.evaluate(`(()=>{const c=document.getElementById('tank');c.focus();c.dispatchEvent(new KeyboardEvent('keydown',{key:' ',code:'Space',bubbles:true,cancelable:true}));return window.__mofish.motionInfo.foodCount;})()`);
  check(`${rendererLabel} 空格仍会投食`, spaceAfter > spaceBefore, `食物数=${spaceBefore} → ${spaceAfter}`);
}

async function sampleQualityPolicy(page, policy) {
  await page.evaluate(`(()=>{const q=document.getElementById('quality');q.value=${JSON.stringify(policy)};q.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await waitFor(page, `window.__mofish.quality === ${JSON.stringify(policy)}`);
  let previous = null;
  let sample = null;
  let stable = false;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const framesBefore = await page.evaluate('window.__mofish.performanceInfo.frames');
    await page.evaluate(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
    await waitFor(page, `window.__mofish.performanceInfo.frames >= ${framesBefore + 2}`, {timeoutMs:3000,intervalMs:50});
    await sleep(100);
    sample = await page.evaluate(`(()=>{
      const r=window.__mofish.resourceInfo;
      return {policy:window.__mofish.quality,sameCanvas:document.getElementById('tank')===window.__qualityCanvas,
        resources:{geometries:r.geometries,textures:r.textures}};
    })()`);
    if (previous && JSON.stringify(previous) === JSON.stringify(sample.resources)) {
      stable = true;
      break;
    }
    previous = sample.resources;
  }
  return { ...sample, stable };
}

async function assertQualityResourceStability(page, screenshotPrefix = 'quality') {
  await page.front();
  await page.evaluate(`window.__qualityCanvas=document.getElementById('tank')`);
  const firstQualityRound = {};
  for (const policy of ['high','low','auto']) {
    const sample = await sampleQualityPolicy(page, policy);
    firstQualityRound[policy] = sample.resources;
    const validResources = Number.isInteger(sample.resources.geometries) && sample.resources.geometries > 0
      && Number.isInteger(sample.resources.textures) && sample.resources.textures >= 0;
    check(`画质 ${policy} 首轮资源有效且 canvas 身份保持`, sample.policy === policy && sample.stable
      && sample.sameCanvas && validResources, JSON.stringify(sample));
    await page.shot(`${screenshotPrefix}-${policy}.png`);
  }
  const firstGeometryCounts = Object.values(firstQualityRound).map(resources => resources.geometries);
  check('high、low、auto 各档几何资源数一致', firstGeometryCounts.length === 3
    && firstGeometryCounts.every(count => Number.isInteger(count) && count > 0 && count === firstGeometryCounts[0]),
    JSON.stringify(firstQualityRound));

  for (const policy of ['high','low','auto']) {
    const sample = await sampleQualityPolicy(page, policy);
    const first = firstQualityRound[policy];
    check(`画质 ${policy} 重复轮换后资源计数回到同档稳定值`, sample.policy === policy && sample.stable
      && sample.sameCanvas && sample.resources.geometries === first.geometries && sample.resources.textures === first.textures,
      `${JSON.stringify(first)} → ${JSON.stringify(sample)}`);
  }
  return firstQualityRound;
}

async function instrumentCanvasTransforms(page) {
  await page.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(()=>{
      const audit={calls:{translate:0,rotate:0,scale:0},invalid:[]};
      Object.defineProperty(window,'__mofishCanvasTransformAudit',{configurable:true,value:audit});
      const proto=CanvasRenderingContext2D.prototype;
      for(const name of ['translate','rotate','scale']){
        const descriptor=Object.getOwnPropertyDescriptor(proto,name);
        if(typeof descriptor?.value!=='function')continue;
        const original=descriptor.value;
        Object.defineProperty(proto,name,{...descriptor,value:function(...args){
          if(this.canvas?.id==='tank'){
            audit.calls[name]+=1;
            if(args.some(value=>typeof value!=='number'||!Number.isFinite(value))){
              audit.invalid.push({method:name,args:args.map(value=>String(value))});
            }
          }
          return original.apply(this,args);
        }});
      }
    })();`
  });
}

async function assert2dFishPositions(page, label) {
  const sample = await page.evaluate(`(()=>{
    const canvas=document.getElementById('tank');
    const rect=canvas.getBoundingClientRect();
    const fish=window.__mofish.motionInfo.fish;
    const audit=window.__mofishCanvasTransformAudit;
    // 竖屏只看得到一段鱼缸，鱼可以游到画面外；上下必须在水面与沙面之间
    const info=window.__mofish.motionInfo,partial=rect.width<rect.height,bounds={left:partial?-rect.width*3:0,right:partial?rect.width*4:rect.width,top:info.waterTop,bottom:rect.height};
    return {renderer:window.__mofish.renderer,foodCount:window.__mofish.motionInfo.foodCount,
      bounds,size:{width:rect.width,height:rect.height},fish,
      audit:{calls:audit.calls,invalidCount:audit.invalid.length,invalid:audit.invalid.slice(0,4)}};
  })()`);
  const positionsFinite = sample.fish.length > 0
    && sample.fish.every(fish => Number.isFinite(fish.x) && Number.isFinite(fish.y));
  const withinWater = positionsFinite && sample.fish.every(fish => fish.x >= sample.bounds.left - 1
    && fish.x <= sample.bounds.right + 1 && fish.y >= sample.bounds.top - 1 && fish.y <= sample.bounds.bottom + 1);
  check(`${label} 2D 鱼位置有限并处于水层`, sample.renderer === '2d' && withinWater,
    JSON.stringify({size:sample.size,bounds:sample.bounds,fish:sample.fish.map(({id,x,y})=>({id,x,y}))}));
  check(`${label} Canvas 鱼变换没有非有限参数`, sample.renderer === '2d'
    && sample.audit.invalidCount === 0
    && ['translate','rotate','scale'].every(name => sample.audit.calls[name] > 0),
    JSON.stringify(sample.audit));
  return sample;
}

async function run2dCanvasRegression(page) {
  await instrumentCanvasTransforms(page);
  await page.setViewport(1440, 900, false);
  await page.goto(preview.url + '/');
  const ready = await waitFor(page, `(()=>window.__mofish?.renderer==='2d'
    && window.__mofish.motionInfo.fish.length>0 && window.__mofish.performanceInfo.frames>=3)()`);
  await sleep(180);
  check('2D 专项启动时已使用 2D 且鱼已进入首帧', Boolean(ready));
  const initial = await assert2dFishPositions(page, '未互动');
  check('未互动投食数量为零', initial.foodCount === 0, `食物数=${initial.foodCount}`);
  await page.shot('v02-2d-desktop-day.png');

  const foodBeforeTap = await page.evaluate('window.__mofish.motionInfo.foodCount');
  await dispatchWaterGesture(page, 'tap', 129);
  await sleep(150);
  const afterTap = await assert2dFishPositions(page, '轻触后');
  check('2D 水面轻触只产生涟漪、不投食', afterTap.foodCount === foodBeforeTap,
    `食物数=${foodBeforeTap} → ${afterTap.foodCount}`);
  await page.shot('v02-2d-desktop-tap.png');

  await page.click('#play-mode');
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 760, y: 420 });
  const lured = await waitFor(page, "window.__mofish.playMode && window.__mofish.motionInfo.lureActive && document.getElementById('play-mode').getAttribute('aria-pressed') === 'true'", { timeoutMs: 4000, intervalMs: 50 });
  check('平面画面也能逗鱼：小鱼跟着指针，不额外投食', Boolean(lured) && await page.evaluate('window.__mofish.motionInfo.foodCount') === foodBeforeTap);
  await page.click('#play-mode');
  check('再按一次就结束逗鱼', await page.evaluate("!window.__mofish.playMode && document.getElementById('play-mode').getAttribute('aria-pressed') === 'false'"));

  await page.click('#night');
  await waitFor(page, 'window.__mofish.state.night === true');
  await sleep(120);
  const desktopNight = await assert2dFishPositions(page, '桌面夜间');
  check('桌面夜间仍未生成投食', desktopNight.foodCount === foodBeforeTap);
  await page.shot('v02-2d-desktop-night.png');

  await page.setViewport(390, 844, true);
  await page.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  await sleep(150);
  const mobileNight = await assert2dFishPositions(page, '390px 横竖屏调整后');
  check('390px 调整后仍未生成投食', mobileNight.foodCount === foodBeforeTap);
  check('390px 调整后保留夜间状态', await page.evaluate('window.__mofish.state.night === true'));
  await page.shot('v02-2d-390-night.png');

  await page.click('#night');
  await waitFor(page, 'window.__mofish.state.night === false');
  await sleep(120);
  const mobileDay = await assert2dFishPositions(page, '390px 日间');
  check('390px 日间仍未生成投食', mobileDay.foodCount === foodBeforeTap);
  await page.shot('v02-2d-390-day.png');
}

async function aquariumViewportSnapshot(page) {
  return page.evaluate(`(()=>{
    const r=document.getElementById('aquarium').getBoundingClientRect();
    const info=window.__mofish.performanceInfo;
    return {active:info?.active??null,hidden:document.hidden,fullscreen:Boolean(document.fullscreenElement),
      aquarium:{top:r.top,bottom:r.bottom,height:r.height},scrollY,scrollHeight:document.documentElement.scrollHeight,
      documentScrollHeight:document.scrollHeight,
      innerHeight,intersects:r.bottom>0&&r.top<innerHeight,frames:info?.frames??null};
  })()`);
}

/** 整个窗口就是鱼缸，页面本身不滚动；嵌在别的页面里被移出视野时，仍然要停下来省电。 */
async function assertOffscreenPause(page) {
  await page.front();
  const before = await aquariumViewportSnapshot(page);
  check('页面本身不滚动，窗口里只有鱼缸', before.scrollHeight <= before.innerHeight + 1 && before.aquarium.height === before.innerHeight, JSON.stringify(before));
  try {
    await page.evaluate("document.getElementById('aquarium').style.transform='translateY(-200vh)'");
    const paused = await waitFor(page, "window.__mofish.performanceInfo && !window.__mofish.performanceInfo.active ? 'paused' : null", { timeoutMs: 5000, intervalMs: 50 });
    const still = await aquariumViewportSnapshot(page);
    await sleep(650);
    const later = await aquariumViewportSnapshot(page);
    check('鱼缸完全离开视野后停止渲染帧', paused === 'paused' && !later.intersects && later.active === false && later.frames === still.frames, JSON.stringify({ before, still, later }));
    await page.evaluate("document.getElementById('aquarium').style.transform=''");
    const active = await waitFor(page, "window.__mofish.performanceInfo?.active ? 'active' : null", { timeoutMs: 5000, intervalMs: 50 });
    await sleep(150);
    const resumed = await aquariumViewportSnapshot(page);
    check('鱼缸回到视野后恢复渲染', active === 'active' && resumed.intersects && resumed.active === true && resumed.frames > later.frames, JSON.stringify({ later, resumed }));
  } finally {
    await page.evaluate("document.getElementById('aquarium').style.transform=''");
  }
}

async function setRenderer(page, renderer) {
  if (await page.evaluate('window.__mofish.renderer') === renderer) return;
  await page.evaluate(`document.getElementById('toggle-2d').click()`);
  await waitFor(page, `window.__mofish.renderer === ${JSON.stringify(renderer)}`);
}

async function setNight(page, night) {
  if (await page.evaluate('window.__mofish.state.night') === night) return;
  await page.evaluate(`document.getElementById('night').click()`); // 抽屉升起时按钮在它后面，布局检查不依赖点到它
  await waitFor(page, `window.__mofish.state.night === ${JSON.stringify(night)}`);
}

// 工具栏本身透明。只看 CSS 会漏掉白字仍压在日光画面上的时刻，取中间无字处的真实像素。
async function checkLampToolbar(page, mode) {
  const first = await page.evaluate('window.__mofish.performanceInfo.frames');
  const painted = await waitFor(page, `window.__mofish.performanceInfo.frames >= ${first + 2}`, { timeoutMs: 3000, intervalMs: 20 });
  const { x, theme, target, renderer } = await page.evaluate(`({
    x: Math.floor(innerWidth / 2), theme: document.documentElement.dataset.theme,
    target: document.querySelector('meta[name="theme-color"]').content, renderer: window.__mofish.renderer
  })`);
  const { data } = await page.send('Page.captureScreenshot', { format: 'png', clip: { x, y: 20, width: 2, height: 2, scale: 1 } });
  const pixel = await page.evaluate(`(async () => {
    const blob = new Blob([Uint8Array.from(atob('${data}'), c => c.charCodeAt(0))], { type: 'image/png' });
    const image = await createImageBitmap(blob);
    const ctx = new OffscreenCanvas(2, 2).getContext('2d');
    ctx.drawImage(image, 0, 0);
    image.close();
    return Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
  })()`);
  const expected = target.slice(1).match(/../g).map(hex => parseInt(hex, 16));
  check(mode + ' 关灯时工具栏底色与标题栏同步', painted && renderer === mode && theme === 'dark'
    && pixel.every((c, i) => Math.abs(c - expected[i]) <= 4), JSON.stringify({ pixel, target, theme, renderer }));
}

async function assert2dStageTipLayout(page, name, width, height, mobile) {
  await page.setViewport(width, height, mobile);
  await page.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  await sleep(300);
  const sample = await page.evaluate(`(()=>{
    const rect=e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height,cx:r.left+r.width/2,cy:r.top+r.height/2};};
    const controls=rect(document.getElementById('view-controls')),status=rect(document.getElementById('stage-status')),node=document.getElementById('retry-3d'),retry=rect(node);
    const hit=document.elementFromPoint(retry.cx,retry.cy);
    return {renderer:window.__mofish.renderer,inner:{width:innerWidth,height:innerHeight},controls,status,retry,disabled:node.disabled,hit:Boolean(hit&&node.contains(hit))};
  })()`);
  check(`${name} 2D 状态与换回立体的入口可见`, sample.renderer === '2d' && sample.status.width > 0 && sample.retry.width > 0 && !sample.disabled && sample.hit, JSON.stringify(sample));
  check(`${name} 换回立体的入口与操作条互不遮挡且都在窗口内`, sample.retry.bottom + 4 <= sample.controls.top && sample.controls.bottom <= sample.inner.height && sample.retry.left >= 0 && sample.retry.right <= sample.inner.width, JSON.stringify(sample));
  if (mobile) check(`${name} 换回立体的按钮高度至少 44px`, sample.retry.height >= 44, `height=${sample.retry.height.toFixed(1)}px`);
  return sample;
}

async function diagnoseMoreMenuDismissal(page, width, height) {
  await page.setViewport(width, height, true);
  await page.evaluate(`(()=>{window.scrollTo(0,0);document.getElementById('more-settings').open=false;})()`);
  await page.click('#more-button');
  const opened = await page.evaluate(`(()=>{
    const summary=document.getElementById('more-button'),panel=document.querySelector('#more-settings .menu');
    const r=e=>{const b=e.getBoundingClientRect();return {left:b.left,right:b.right,top:b.top,bottom:b.bottom,width:b.width,height:b.height};};
    const s=r(summary),p=r(panel),h=r(document.getElementById('toolbar'));
    return {open:document.getElementById('more-settings').open,summary:s,panel:p,topbar:h,
      overlaps:s.left<p.right&&s.right>p.left&&s.top<p.bottom&&s.bottom>p.top};
  })()`);
  const box = await page.box('#more-button');
  const beforeClick = await page.evaluate(`(()=>{
    const summary=document.getElementById('more-button'),panel=document.querySelector('#more-settings .menu');
    const hit=document.elementFromPoint(${box.x},${box.y});
    const r=e=>{const b=e.getBoundingClientRect();return {left:b.left,right:b.right,top:b.top,bottom:b.bottom,width:b.width,height:b.height};};
    return {scrollY,summary:r(summary),panel:r(panel),hit:hit&&{id:hit.id,tag:hit.tagName,className:String(hit.className),isSummary:hit===summary,insideSummary:summary.contains(hit),insidePanel:panel.contains(hit)}};
  })()`);
  await page.shot(`menu-dismiss-${width}-open.png`);
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await sleep(320);
  const afterClick = await page.evaluate(`(()=>{
    const summary=document.getElementById('more-button'),panel=document.querySelector('#more-settings .menu');
    const hit=document.elementFromPoint(${box.x},${box.y});
    const r=e=>{const b=e.getBoundingClientRect();return {left:b.left,right:b.right,top:b.top,bottom:b.bottom,width:b.width,height:b.height};};
    return {open:document.getElementById('more-settings').open,scrollY,summary:r(summary),panel:r(panel),
      hit:hit&&{id:hit.id,tag:hit.tagName,className:String(hit.className),isSummary:hit===summary,insideSummary:summary.contains(hit),insidePanel:panel.contains(hit)}};
  })()`);
  check(`${width}×${height} 更多菜单可通过 summary 收起`, afterClick.open === false,
    JSON.stringify({opened,beforeClick,afterClick}));
  await page.evaluate(`document.getElementById('more-settings').open=false`);
}

async function assertResponsiveMoreMenu(page, width, height) {
  await page.setViewport(width, height, true);
  await page.evaluate(`(()=>{window.scrollTo(0,0);document.getElementById('more-settings').open=false;})()`);
  await page.click('#more-button');
  const opened = await page.evaluate(`(()=>{
    const summary=document.getElementById('more-button'),panel=document.querySelector('#more-settings .menu');
    const s=summary.getBoundingClientRect(),p=panel.getBoundingClientRect();
    return {open:document.getElementById('more-settings').open,scrollWidth:document.documentElement.scrollWidth,
      innerWidth,summary:{left:s.left,right:s.right,top:s.top,bottom:s.bottom},
      panel:{left:p.left,right:p.right,top:p.top,bottom:p.bottom,scrollHeight:panel.scrollHeight,clientHeight:panel.clientHeight},
      overlaps:s.left<p.right&&s.right>p.left&&s.top<p.bottom&&s.bottom>p.top};
  })()`);
  check(`${width}×${height} 更多面板不遮住收起摘要`, opened.open && !opened.overlaps,
    JSON.stringify(opened));
  check(`${width}×${height} 更多面板无横向溢出`, opened.scrollWidth <= opened.innerWidth,
    `scrollWidth=${opened.scrollWidth}, innerWidth=${opened.innerWidth}`);
  const endState = await page.evaluate(`(()=>{
    const panel=document.querySelector('#more-settings .menu'),last=document.getElementById('app-version');
    panel.scrollTop=panel.scrollHeight;
    const p=panel.getBoundingClientRect(),r=last.getBoundingClientRect();
    return {scrollTop:panel.scrollTop,maxScroll:panel.scrollHeight-panel.clientHeight,
      panel:{top:p.top,bottom:p.bottom,scrollHeight:panel.scrollHeight,clientHeight:panel.clientHeight},
      last:{top:r.top,bottom:r.bottom,visible:last.getClientRects().length>0,
        withinPanel:r.top>=p.top&&r.bottom<=p.bottom}};
  })()`);
  check(`${width}×${height} 滚动设置面板可到达最后一项`, endState.last.visible && endState.last.withinPanel
    && endState.scrollTop >= 0 && endState.maxScroll >= 0, JSON.stringify(endState));
  if (height <= 430) {
    check(`${width}×${height} 横屏菜单内容可内部滚动`, endState.maxScroll > 0
      && endState.scrollTop === endState.maxScroll, JSON.stringify(endState));
  }
  await page.click('#more-button');
  const closed = await page.evaluate(`!document.getElementById('more-settings').open`);
  check(`${width}×${height} 同一摘要可以收起更多面板`, closed, JSON.stringify(opened));
  await page.evaluate(`(()=>{document.getElementById('more-settings').open=false;window.scrollTo(0,0);})()`);
  if (width === 390 && height === 844) await page.shot('v02-390-layout-final.png');
}

// 测量目标元素的最终布局。CPU 忙时，计时器可能先于首个动画帧触发。
// 转屏或 display:none 会取消旧的 transform。逐帧检查当前动画，停滞仍由原有超时拦下。
async function finishLayoutMotion(page, selector) {
  await page.evaluate(`(async () => {
    const target = document.querySelector(${JSON.stringify(selector)});
    const moving = () => target.getAnimations().some(a =>
      Number.isFinite(a.effect.getComputedTiming().endTime) && !['finished', 'idle'].includes(a.playState));
    while (moving()) await new Promise(requestAnimationFrame);
  })()`);
}

async function assertResponsiveLayout(page, name, width, height, mobile, renderer, night, captureShot = true) {
  await page.setViewport(width, height, mobile);
  await setRenderer(page, renderer);
  await setNight(page, night);
  await openList(page);
  await page.click('.fish-card');
  await finishLayoutMotion(page, '#panel');
  const phone = width < 700;
  const layout = await page.evaluate(`(()=>{
    const rect=e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height,visible:e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden'};};
    const $=id=>document.getElementById(id);
    return {scrollWidth:document.documentElement.scrollWidth,innerWidth,innerHeight,page:window.__mofish.panel,theme:document.documentElement.dataset.theme,
      tank:rect($('tank')),toolbar:rect($('toolbar')),panel:rect($('panel')),close:rect($('inspector-close')),name:rect($('fish-name')),controls:rect($('view-controls'))};
  })()`);
  const inside = r => r.left >= -1 && r.right <= layout.innerWidth + 1 && r.top >= -1 && r.bottom <= layout.innerHeight + 1;
  check(`${name} 无横向溢出，鱼缸铺满整个窗口`, layout.scrollWidth <= layout.innerWidth && layout.tank.width === layout.innerWidth && layout.tank.height === layout.innerHeight, JSON.stringify(layout));
  check(`${name} 点鱼打开它的近况，面板在窗口内且有明确的关闭入口`, layout.page === 'fish' && layout.panel.visible && inside(layout.panel) && layout.close.visible && inside(layout.close) && layout.name.visible, JSON.stringify(layout));
  check(`${name} ${phone ? '资料是底部抽屉，上方仍看得到水' : '资料在左侧，不压住工具栏与底部操作条'}`, phone
    ? Math.abs(layout.panel.bottom - layout.innerHeight) < 2 && layout.panel.width >= layout.innerWidth - 1 && layout.panel.top > layout.innerHeight * 0.3
    : layout.panel.left >= 8 && layout.panel.right < layout.innerWidth * 0.5 && layout.panel.top >= layout.toolbar.bottom && layout.controls.visible && layout.panel.right <= layout.controls.left + 1 || layout.panel.bottom <= layout.controls.top, JSON.stringify(layout));
  check(`${name} 界面明暗跟着灯走`, layout.theme === (night ? 'dark' : 'light'), layout.theme);
  await page.click('#inspector-close');
  await finishLayoutMotion(page, '#panel');
  check(`${name} 资料可以收起`, await page.evaluate("window.__mofish.panel === null && document.getElementById('panel').getClientRects().length === 0"));
  const touchIds = phone ? ['panel-button-phone','mode-decor-phone','feed','play-mode','night','sound','take-photo','focus-view','more-button'] : ['panel-button','mode-decor','feed','aim-feed','play-mode','night','sound','take-photo','focus-view','more-button'];
  const targets = await page.evaluate(`(()=>{const out=${JSON.stringify(touchIds)}.map(id=>{const e=document.getElementById(id),r=e.getBoundingClientRect();return {id,l:r.left,r:r.right,t:r.top,b:r.bottom,w:r.width,h:r.height};});
    return {out,overlaps:out.flatMap((a,i)=>out.slice(i+1).filter(b=>Math.min(a.r,b.r)-Math.max(a.l,b.l)>1&&Math.min(a.b,b.b)-Math.max(a.t,b.t)>1).map(b=>[a.id,b.id]))};})()`);
  check(`${name} 常用操作都在窗口内且互不遮挡`, targets.overlaps.length === 0 && targets.out.every(r => r.w > 0 && r.l >= 0 && r.r <= width && r.t >= 0 && r.b <= height), JSON.stringify(targets));
  if (mobile) {
    const small = targets.out.filter(r => r.w < 43.5 || r.h < 43.5).map(r => `${r.id}:${r.w.toFixed(1)}x${r.h.toFixed(1)}`);
    check(`${name} 常用操作至少 44px`, small.length === 0, small.join(' '));
  }
  await page.click('#more-button');
  await finishLayoutMotion(page, '#more-settings > .menu');
  const settings = await page.evaluate("(()=>{const ids=['backdrop-button','storage-button','water-volume','lamp-auto','quality','toggle-2d','camera-reset'];return {open:document.getElementById('more-settings').open,items:ids.map(id=>{const r=document.getElementById(id).closest('.menu-item').getBoundingClientRect();return {id,w:r.width,h:r.height};})};})()");
  check(`${name} 更多菜单及设置项可达`, settings.open && settings.items.every(item => item.w > 0 && (!mobile || item.h >= 43.5)), JSON.stringify(settings));
  await page.click('#more-button');
  check(`${name} 更多菜单可以收起`, await page.evaluate("!document.getElementById('more-settings').open"));
  if (captureShot) {
    // State switches immediately, rendered light eases over time. Do not review a half-day/half-night screenshot.
    const settled = await waitFor(page, `typeof window.__mofish.lightingMix === 'number' && Math.abs(window.__mofish.lightingMix - ${night ? 1 : 0}) < 0.012`,
      {timeoutMs:20000,intervalMs:100});
    check(`${name} 截图前日夜光感已落稳`, Boolean(settled), String(await page.evaluate('window.__mofish.lightingMix')));
    await page.shot(`v02-${name}.png`);
  }
}

async function newContextPage(browserWs, label) {
  const { browserContextId } = await browserWs.send('Target.createBrowserContext', { disposeOnDetach: false });
  const { targetId } = await browserWs.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
  const target = list.find(t => t.id === targetId);
  const page = await connect(target.webSocketDebuggerUrl);
  // 同步用例使用 2D，避免多个后台软件 WebGL 场景争抢 CPU；E 独立验证真正 3D。
  if (label !== 'portable') await page.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { localStorage.setItem('mofish.prefs', JSON.stringify(${JSON.stringify(label === 'E' ? {quality:'low'} : {renderer:'2d',quality:'low'})})); } catch {}`
  });
  page.label = label;
  page.contextId = browserContextId;
  return page;
}

async function runGuestLifecycleRegression() {
  const page = await newContextPage(browserWs, 'guest-lifecycle');
  await page.setViewport(390, 844, true);
  await page.goto(preview.url + '/');
  await waitFor(page, `window.__mofish?.renderer === '2d'`);
  const before = await page.evaluate(`(()=>{
    window.__testNow=Date.now(); Date.now=()=>window.__testNow;
    return window.__mofish.state.fish[0].growth;
  })()`);
  await page.evaluate(`window.__testNow+=3600000; document.getElementById('night').click()`);
  const saved = await page.evaluate(`JSON.parse(localStorage.getItem('mofish.v1'))`);
  check('游客前台保存会结算一小时自然成长', Math.abs(saved.fish[0].growth-before-0.05/24)<0.000001);
  await page.evaluate(`window.__testNow+=3600000; document.dispatchEvent(new Event('visibilitychange'))`);
  const afterForeground = await page.evaluate(`window.__mofish.state.fish[0].growth`);
  check('游客回前台只结算新增时间，不重复或漏掉成长', Math.abs(afterForeground-before-0.05*2/24)<0.000001);
  const imported = await page.evaluate(`(async()=>{
    const next=window.__mofish.state;
    const artwork=document.querySelector('.fish-card-art').innerHTML;
    const oldSeed=next.fish[0].look.seed;
    next.fish[0].look.seed=(oldSeed^0x13579bdf)>>>0;
    next.savedAt=Date.now();
    const transfer=new DataTransfer();transfer.items.add(new File([JSON.stringify(next)],'guest-test.json',{type:'application/json'}));
    const input=document.getElementById('import-file');input.files=transfer.files;
    const confirm=window.confirm;window.confirm=()=>true;
    try{await input.onchange({target:input});}finally{window.confirm=confirm;}
    return {seed:window.__mofish.state.fish[0].look.seed,expected:next.fish[0].look.seed,
      changed:artwork!==document.querySelector('.fish-card-art').innerHTML,
      cleared:input.value==='',growth:window.__mofish.state.fish[0].growth};
  })()`);
  check('同一鱼ID导入新外观后鱼卡与存档种子一致', imported.seed===imported.expected && imported.changed);
  check('游客导入重置成长时钟且清理文件选择', imported.cleared && Math.abs(imported.growth-afterForeground)<0.000001);
  check('游客生命周期专项没有前端异常', page.errors().length===0, page.errors().slice(0,3).join(' | '));
  await page.shot('review-guest-lifecycle-390.png');
  await browserWs.send('Target.disposeBrowserContext',{browserContextId:page.contextId});
}

let DEBUG_PORT;
let chrome, fake, fakeServer, preview, browserWs;

// ---------------------------------------------------------------- 主流程
async function main() {
  // 1) 假 Supabase + 构建（把 dist 指向假后端）+ 预览服务器（应用 _headers 的 CSP）
  fake = createFakeSupabase();
  fakeServer = await startFakeServer(fake);
  const ANON = makeAccessToken('anon', { role: 'anon' });

  execFileSync('node', ['build.mjs'], {
    cwd: repo,
    env: { ...process.env, MOFISH_SUPABASE_URL: fakeServer.url, MOFISH_SUPABASE_ANON_KEY: ANON },
    stdio: 'pipe'
  });
  const assetManifest = JSON.parse(readFileSync(path.join(repo, 'dist/asset-manifest.json'), 'utf8'));
  const expectedVersion = JSON.parse(readFileSync(path.join(repo, 'package.json'), 'utf8')).version;
  const expectedLabel = `V${expectedVersion.replace(/\.0$/, '')} 测试版`;
  const lazy3dAssets = assetManifest.lazy.filter(name => /\.js$/i.test(name)
    && readFileSync(path.join(repo, 'dist', name), 'utf8').includes('WebGLRenderer'));
  check('构建清单可识别延迟加载的 3D 资源', lazy3dAssets.length > 0, lazy3dAssets.join(', ') || '未识别到 WebGLRenderer chunk');
  preview = await startPreviewServer({ dir: 'dist', port: 0, allowConnect: [fakeServer.url], redirectIndex: true });
  console.log(`预览 ${preview.url} · 假后端 ${fakeServer.url} · _headers 规则 ${preview.rules.length} 条`);

  // 2) 每轮独立 profile 与由浏览器分配的端口，避免两轮测试互相删除文件或连接到旧进程。
  chrome = spawn(CHROME, ['--headless=new', '--use-mock-keychain', '--password-store=basic', '--disable-sync', '--disable-background-networking', '--mute-audio', '--hide-scrollbars', ...rendererArgs({ disableGpu: true }),
    ...(process.env.MOFISH_CHROME_NO_SANDBOX === '1' ? ['--no-sandbox'] : []),
    // 自动化下必须关掉后台节流，否则隐藏页面的 setTimeout（去抖写入）会被推迟到 3 秒以上，
    // 让「等待去抖窗口」的断言变成随机失败。
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    '--remote-debugging-port=0', `--user-data-dir=${PROFILE}`, 'about:blank'],
    { stdio: ['ignore', 'ignore', 'pipe'], detached: false });
  let startupDiagnostics = '';
  chrome.stderr.on('data', chunk => {
    startupDiagnostics = (startupDiagnostics + chunk.toString()).slice(-8000);
  });
  let spawnError;
  chrome.once('error', error => { spawnError = error; });
  console.log(`本轮临时目录 ${RUN_DIR} · 测试 PID ${process.pid} · Chrome PID ${chrome.pid ?? '启动失败'} · 渲染 ${rendererLabel()}`);
  let version = null;
  for (let i = 0; i < 40 && !version; i++) {
    if (spawnError) throw spawnError;
    if (chrome.exitCode !== null || chrome.signalCode !== null) {
      throw new Error(`Chrome 启动后退出（${chrome.exitCode ?? chrome.signalCode}）：${startupDiagnostics}`);
    }
    await sleep(400);
    try {
      DEBUG_PORT = Number(readFileSync(path.join(PROFILE, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
      version = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`)).json();
    } catch { /* 还没起来 */ }
  }
  if (!version) throw new Error(`Chrome 调试端口不可达：${startupDiagnostics}`);

  // 浏览器级连接（建隔离上下文用）
  const raw = await connect(version.webSocketDebuggerUrl, { pageDomains: false });
  browserWs = { send: raw.send };

  if (process.env.MOFISH_E2E_PORTABLE_ONLY === '1') {
    execFileSync('node', ['scripts/build-portable.mjs'], {cwd: repo});
    const file=pathToFileURL(path.join(repo,'.local/MoFish.html')).href;
    const page=await newContextPage(browserWs,'portable');
    await page.setViewport(1440,900,false);
    await page.send('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
    await page.goto(file);
    const ready=await waitFor(page,"window.__mofish?.renderer==='3d' && window.__mofish?.performanceInfo?.frames>2",{timeoutMs:45000});
    check('本机版双击离线打开，首次进入就是立体鱼缸',ready);
    if(!ready)throw Error('无法打开本机版');
    check('离线版隐藏不可用的账号入口',await page.evaluate("document.getElementById('account-button').getClientRects().length===0"));
    await page.shot('portable-desktop.png');
    const ids=await page.evaluate("window.__mofish.state.fish.map(f=>f.id).join(',')");
    await page.click('#more-button');
    await page.click('#night');
    await page.goto(file);
    await waitFor(page,"window.__mofish?.renderer==='3d' && window.__mofish?.performanceInfo?.frames>2");
    check('重新打开后保留原来小鱼和夜晚',await page.evaluate("window.__mofish.state.night && window.__mofish.state.fish.map(f=>f.id).join(',')")===ids);
    async function checkAfterResize(label) {
      const frames=await page.evaluate('window.__mofish.performanceInfo.frames');
      const drawn=await waitFor(page,`window.__mofish.performanceInfo.frames > ${frames+2}`,{timeoutMs:20000});
      check(label+'调整尺寸后持续绘制',drawn);
      if(!drawn)throw Error('调整尺寸后画面未恢复');
    }
    await page.setViewport(820,1180,true);
    await page.evaluate("window.scrollTo(0,0)");
    await checkAfterResize('平板');
    await page.shot('portable-tablet.png');
    check('平板竖屏没有横向溢出',await page.evaluate('document.documentElement.scrollWidth<=innerWidth'));
    await page.setViewport(390,844,true);
    await checkAfterResize('手机');
    await page.shot('portable-phone.png');
    await page.click('#focus-view');
    await checkAfterResize('竖屏近景');
    await sleep(1600);
    await page.shot('portable-close.png');
    await page.click('#take-photo');
    check('离线静静看看鱼也可以拍照',await waitFor(page,"document.getElementById('photo-preview').naturalWidth>0"));
    await page.click('#photo-close');
    await page.click('#focus-view');
    check('打开本机版和拍照均没有发起联网请求',!page.events.some(e=>e.method==='Network.requestWillBeSent' && /^https?:/.test(e.params.request.url)));
    check('本机版操作没有未捕获错误',!page.events.some(e=>e.method==='Runtime.exceptionThrown'));
    const broken=await newContextPage(browserWs,'rescue');
    const badSave='{"fish":[invalid';
    await broken.send('Page.addScriptToEvaluateOnNewDocument',{source:`localStorage.setItem('mofish.v1',${JSON.stringify(badSave)})`});
    await broken.goto(preview.url+'/');
    await waitFor(broken,'Boolean(window.__mofish)');
    const retained=await broken.evaluate(`(()=>{window.dispatchEvent(new Event('pagehide'));document.dispatchEvent(new Event('visibilitychange'));return {raw:localStorage.getItem('mofish.v1'),warning:!document.getElementById('persistence-warning').hidden,disabled:document.getElementById('feed').disabled}})()`);
    check('损坏存档在离开和返回后逐字保留，明确提醒且禁止覆盖',retained.raw===badSave && retained.warning && retained.disabled);
    await broken.click('#more-button');await broken.click('#storage-button');
    check('提醒不挡住更多菜单，损坏存档可以导出原件',await broken.evaluate("document.getElementById('original-save').getClientRects().length>0"));
    await broken.evaluate("document.getElementById('storage-dialog').close()");
    await broken.click('#persistence-open');
    check('提醒里的按钮直接打开存档与恢复',await broken.evaluate("document.getElementById('storage-dialog').open&&document.getElementById('original-save').getClientRects().length>0"));
    await broken.shot('guest-rescue.png');
    const repaired = await broken.evaluate(`(async () => {
      const input = document.getElementById('import-file');
      const state = window.__mofish.state;
      state.fish[0].name = '恢复测试';
      const transfer = new DataTransfer();
      transfer.items.add(new File([JSON.stringify(state)], 'healthy.json', {type:'application/json'}));
      input.files = transfer.files;
      const confirm = window.confirm;
      window.confirm = () => true;
      try { await input.onchange({target:input}); } finally { window.confirm = confirm; }
      const backups = Object.keys(localStorage).filter(k => k.startsWith('mofish.guest.recovery.'));
      return {
        loaded: window.__mofish.state.fish[0].name === '恢复测试',
        original: backups.length === 1 && localStorage.getItem(backups[0]),
        visible: document.getElementById('storage-dialog').open && document.getElementById('original-save').hidden
          && document.querySelector('#guest-copies button:not(.danger)')?.getClientRects().length > 0
      };
    })()`);
    check('导入后立刻看到备份，原来的损坏存档逐字保留', repaired.loaded && repaired.original === badSave && repaired.visible);
    const denied=await newContextPage(browserWs,'denied');
    await denied.send('Page.addScriptToEvaluateOnNewDocument',{source:"Object.defineProperty(window,'localStorage',{get(){throw Error('denied')}})"});
    await denied.goto(file);
    check('全面禁用存储后仍可打开鱼缸并看到保存提醒',await waitFor(denied,"window.__mofish?.performanceInfo?.frames>1&&!document.getElementById('persistence-warning').hidden",{timeoutMs:30000}));
    const failures=results.filter(r=>!r.ok);
    console.log('Portable and recovery',results.length-failures.length,'/',results.length);
    if(failures.length)process.exitCode=1;
    return;
  }

  const deviceA = await newContextPage(browserWs, 'A');
  await deviceA.setViewport(1440, 900, false);
  await deviceA.goto(preview.url + '/');
  await waitFor(deviceA, `window.__mofish?.renderer === '2d'`);
  const initial3dRequests = deviceA.events.filter(e => e.method === 'Network.requestWillBeSent'
    && lazy3dAssets.some(asset => e.params.request.url.endsWith('/' + asset)));
  check('新建 2D 会话不会请求延迟 3D 文件', lazy3dAssets.length > 0 && initial3dRequests.length === 0,
    initial3dRequests.map(e => e.params.request.url).join(', ') || `监测 ${lazy3dAssets.length} 个 3D 资源`);
  check(`顶栏显示 ${expectedLabel}`, await deviceA.evaluate(`document.getElementById('app-version').textContent.trim()`) === expectedLabel);

  if (process.env.MOFISH_E2E_DIALOG_ESCAPE_ONLY === '1') {
    await deviceA.click('#more-button');
    await deviceA.click('#storage-button');
    const dialogOpened = await deviceA.evaluate(`document.getElementById('storage-dialog').open`);
    await deviceA.evaluate(`(()=>{
      window.__escapeAudit=[];
      document.addEventListener('keydown',e=>{if(e.key==='Escape')window.__escapeAudit.push({phase:'capture',defaultPrevented:e.defaultPrevented,target:e.target?.id||e.target?.tagName});},true);
      document.addEventListener('keydown',e=>{if(e.key==='Escape')window.__escapeAudit.push({phase:'bubble',defaultPrevented:e.defaultPrevented,target:e.target?.id||e.target?.tagName});});
      const dialog=document.getElementById('storage-dialog');
      dialog.addEventListener('cancel',e=>window.__escapeAudit.push({phase:'cancel',defaultPrevented:e.defaultPrevented}));
      dialog.addEventListener('close',()=>window.__escapeAudit.push({phase:'close'}));
    })()`);
    check('从更多菜单打开原生存档对话框',dialogOpened);
    await deviceA.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27});
    await deviceA.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27});
    await sleep(120);
    const escapeState=await deviceA.evaluate(`(()=>({dialogOpen:document.getElementById('storage-dialog').open,
      menuOpen:document.getElementById('more-settings').open,activeElement:{id:document.activeElement?.id||'',tag:document.activeElement?.tagName||'',className:String(document.activeElement?.className||'')},
      audit:window.__escapeAudit}))()`);
    check('按一次真实 Escape 关闭当前原生对话框',dialogOpened&&!escapeState.dialogOpen,JSON.stringify(escapeState));
    const focusRestored=escapeState.activeElement.id==='storage-button'
      || (!escapeState.menuOpen&&escapeState.activeElement.id==='more-button');
    check('Escape 后焦点返回可见的菜单操作入口',focusRestored,JSON.stringify(escapeState));
    const failed=results.filter(r=>!r.ok);
    console.log(`\n=== 原生对话框 Escape 专项：${results.length-failed.length}/${results.length} 通过 ===`);
    if(failed.length)for(const f of failed)console.log(` - ${f.name}${f.detail?` (${f.detail})`:''}`);
    writeFileSync(path.join(RUN_DIR,'result.json'),JSON.stringify(results,null,2));
    return failed.length;
  }

  // 快速专项模式用于单独诊断离屏暂停：滚动空间只存在于本测试页，绝不改产品布局。
  if (process.env.MOFISH_E2E_OFFSCREEN_ONLY === '1') {
    const pausePage = await newContextPage(browserWs, 'E');
    await pausePage.setViewport(1440, 900, false);
    await pausePage.goto(preview.url + '/');
    await waitFor(pausePage, `window.__mofish?.renderer === '3d'`);
    await sleep(400);
    await assertOffscreenPause(pausePage);
    const failed = results.filter(r => !r.ok);
    console.log(`\n=== 离屏专项结果：${results.length - failed.length}/${results.length} 通过 ===`);
    if (failed.length) for (const f of failed) console.log(` - ${f.name}${f.detail ? ` (${f.detail})` : ''}`);
    writeFileSync(path.join(RUN_DIR, 'result.json'), JSON.stringify(results, null, 2));
    return failed.length;
  }
  if (process.env.MOFISH_E2E_QUALITY_ONLY === '1') {
    const qualityPage = await newContextPage(browserWs, 'E');
    await qualityPage.setViewport(1440, 900, false);
    await qualityPage.goto(preview.url + '/');
    await waitFor(qualityPage, `window.__mofish?.renderer === '3d'`);
    await waitFor(qualityPage, `window.__mofish.resourceInfo?.geometries > 0`);
    await sleep(400);
    await assertQualityResourceStability(qualityPage, 'v02-quality-only');
    const failed = results.filter(r => !r.ok);
    console.log(`\n=== 画质专项结果：${results.length - failed.length}/${results.length} 通过 ===`);
    if (failed.length) for (const f of failed) console.log(` - ${f.name}${f.detail ? ` (${f.detail})` : ''}`);
    writeFileSync(path.join(RUN_DIR, 'result.json'), JSON.stringify(results, null, 2));
    return failed.length;
  }
  if (process.env.MOFISH_E2E_2D_ONLY === '1') {
    const canvas2dPage = await newContextPage(browserWs, 'B');
    await run2dCanvasRegression(canvas2dPage);
    const failed = results.filter(r => !r.ok);
    console.log(`\n=== 2D Canvas 专项结果：${results.length - failed.length}/${results.length} 通过 ===`);
    if (failed.length) for (const f of failed) console.log(` - ${f.name}${f.detail ? ` (${f.detail})` : ''}`);
    writeFileSync(path.join(RUN_DIR, 'result.json'), JSON.stringify(results, null, 2));
    return failed.length;
  }
  if (process.env.MOFISH_E2E_STAGE_TIP_ONLY === '1') {
    await setRenderer(deviceA, '2d');
    await setNight(deviceA, false);
    // 手机上抽屉升起时会盖住操作条，这里要看的是收起之后的样子
    await deviceA.evaluate("document.querySelector('.page:not([hidden]) [data-panel-close]')?.click()");
    await settle(deviceA);
    await waitFor(deviceA, `!document.getElementById('renderer-note').hidden
      && !document.getElementById('retry-3d').hidden`);
    const scenarios = [
      {name:'320x568',width:320,height:568,mobile:true},
      {name:'390x844',width:390,height:844,mobile:true},
      {name:'430x932',width:430,height:932,mobile:true},
      {name:'844x390 横屏',width:844,height:390,mobile:true},
      {name:'1440x900 桌面',width:1440,height:900,mobile:false}
    ];
    for (const scenario of scenarios) {
      await assert2dStageTipLayout(deviceA, scenario.name, scenario.width, scenario.height, scenario.mobile);
      if (scenario.width === 390) {
        await deviceA.click('#retry-3d');
        const switchedTo3d = await waitFor(deviceA, `window.__mofish.renderer === '3d'`, {timeoutMs:10000,intervalMs:100});
        check('390px 点击重试 3D 后切换到 3D', Boolean(switchedTo3d),
          `renderer=${await deviceA.evaluate('window.__mofish.renderer')}`);
        if (await deviceA.evaluate(`window.__mofish.renderer === '3d'`)) await setRenderer(deviceA, '2d');
        await deviceA.evaluate(`document.getElementById('more-settings').open=false`);
        const restoredTo2d = await waitFor(deviceA, `window.__mofish.renderer === '2d'
          && !document.getElementById('retry-3d').hidden`, {timeoutMs:10000,intervalMs:100});
        check('390px 重试验证后恢复 2D', Boolean(restoredTo2d),
          `renderer=${await deviceA.evaluate('window.__mofish.renderer')}`);
        await assert2dStageTipLayout(deviceA, '390px 3D重试后恢复', 390, 844, true);
        await deviceA.evaluate('window.scrollTo(0,0);new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
        await deviceA.shot('v02-stage-tip-390-2d.png');
      }
    }
    const failed = results.filter(r => !r.ok);
    console.log(`\n=== 2D 提示与底栏间距专项：${results.length - failed.length}/${results.length} 通过 ===`);
    if (failed.length) for (const f of failed) console.log(` - ${f.name}${f.detail ? ` (${f.detail})` : ''}`);
    writeFileSync(path.join(RUN_DIR, 'result.json'), JSON.stringify(results, null, 2));
    return failed.length;
  }
  if (process.env.MOFISH_E2E_MENU_CLOSE_DIAG_ONLY === '1') {
    for (const [width,height] of [[390,844],[430,932]]) {
      await diagnoseMoreMenuDismissal(deviceA,width,height);
    }
    const failed = results.filter(r => !r.ok);
    console.log(`\n=== 更多菜单收起诊断：${results.length - failed.length}/${results.length} 通过 ===`);
    if (failed.length) for (const f of failed) console.log(` - ${f.name}${f.detail ? ` (${f.detail})` : ''}`);
    writeFileSync(path.join(RUN_DIR, 'result.json'), JSON.stringify(results, null, 2));
    return failed.length;
  }
  if (process.env.MOFISH_E2E_MENU_LAYOUT_ONLY === '1') {
    const layoutPage=deviceA;
    await layoutPage.setViewport(1440,900,false);
    await setRenderer(layoutPage,'3d');
    await waitFor(layoutPage,`window.__mofish.resourceInfo?.geometries > 0`);
    await assertResponsiveLayout(layoutPage,'desktop-1440-final',1440,900,false,'3d',false,true);
    for (const [width,height] of [[320,568],[390,844],[430,932],[844,390]]) {
      if (width === 390) {
        await setRenderer(layoutPage,'3d');
        await setNight(layoutPage,false);
      }
      await assertResponsiveMoreMenu(layoutPage,width,height);
    }
    const failed=results.filter(r=>!r.ok);
    console.log(`\n=== V0.3 菜单布局专项：${results.length-failed.length}/${results.length} 通过 ===`);
    if (failed.length) for (const f of failed) console.log(` - ${f.name}${f.detail ? ` (${f.detail})` : ''}`);
    writeFileSync(path.join(RUN_DIR,'result.json'),JSON.stringify(results,null,2));
    return failed.length;
  }
  if (process.env.MOFISH_E2E_CAPTURE390_ONLY === '1') {
    const capturePage=deviceA;
    await capturePage.setViewport(1440,900,false);
    await setRenderer(capturePage,'3d');
    await waitFor(capturePage,`window.__mofish.resourceInfo?.geometries > 0`);
    await assertResponsiveLayout(capturePage,'desktop-1440-capture',1440,900,false,'3d',false,true);
    for (const renderer of ['3d','2d']) {
      await capturePage.setViewport(390,844,true);
      await setRenderer(capturePage,renderer);
      await setNight(capturePage,false);
      const before=await capturePage.evaluate('window.__mofish.performanceInfo.frames');
      await waitFor(capturePage,`window.__mofish.performanceInfo.frames > ${before}`,{timeoutMs:5000,intervalMs:100});
      await sleep(500);
      const renderState=await capturePage.evaluate(`(()=>({renderer:window.__mofish.renderer,
        frames:window.__mofish.performanceInfo.frames,fish:window.__mofish.motionInfo.fish.length,
        aquarium:(()=>{const r=document.getElementById('aquarium').getBoundingClientRect();return {top:r.top,bottom:r.bottom,width:r.width,height:r.height};})(),
        canvas:(()=>{const r=document.getElementById('tank').getBoundingClientRect();return {width:r.width,height:r.height};})()}))()`);
      check(`390px ${renderer} 截图前渲染状态有效`,renderState.renderer===renderer&&renderState.frames>before&&renderState.fish>0,
        JSON.stringify(renderState));
      await capturePage.evaluate(`(()=>{document.getElementById('more-settings').open=false;window.scrollTo(0,0);})()`);
      await capturePage.shot(`v02-390-layout-final-${renderer}.png`);
    }
    const failed=results.filter(r=>!r.ok);
    console.log(`\n=== V0.3 最终截图专项：${results.length-failed.length}/${results.length} 通过 ===`);
    if (failed.length) for (const f of failed) console.log(` - ${f.name}${f.detail ? ` (${f.detail})` : ''}`);
    writeFileSync(path.join(RUN_DIR,'result.json'),JSON.stringify(results,null,2));
    return failed.length;
  }
  if (process.env.MOFISH_E2E_GALLERY_ONLY === '1') {
    await runGalleryRegression({page:deviceA,browserWs,runDir:RUN_DIR,check,setRenderer,setNight,waitFor,settle,openList,enterDecor,addDecor});
    const failed=results.filter(r=>!r.ok);
    console.log(`\n=== 整体体验升级：${results.length-failed.length}/${results.length} 通过 ===`);
    writeFileSync(path.join(RUN_DIR,'result.json'),JSON.stringify(results,null,2));
    return failed.length;
  }
  if (process.env.MOFISH_E2E_VISUAL_POLISH_ONLY === '1') {
    const page = deviceA;
    const manifestBeforeBuildTest = readFileSync(path.join(repo,'dist/asset-manifest.json'),'utf8');
    const workerBeforeBuildTest = await page.evaluate(`navigator.serviceWorker.getRegistration().then(r=>({active:r?.active?.state,waiting:r?.waiting?.state,installing:r?.installing?.state,available:window.__mofish.updateAvailable,bannerHidden:document.getElementById('update-banner').hidden}))`);
    execFileSync(process.execPath,['--test','tests/asset-build.test.js'],{cwd:repo,stdio:'pipe'});
    const manifestAfterBuildTest = readFileSync(path.join(repo,'dist/asset-manifest.json'),'utf8');
    // 在同一页走完桌面 → 手机 → 桌面。软件渲染大画面时，Chrome 会推迟发送更新请求。
    // 仍要求真实的更新检查完成，并核对控制该页的离线清单，不能只凭没有横幅判定成功。
    await page.setViewport(390, 844, true);
    const servingBuild = await page.evaluate(`(async () => {
      const registration = await navigator.serviceWorker.ready;
      await registration.update();
      const manifest = await (await fetch('./asset-manifest.json')).json();
      return { buildId: manifest.buildId, controlled: Boolean(navigator.serviceWorker.controller) };
    })()`);
    await page.setViewport(1440, 900, false);
    const workerStable = await waitFor(page, `navigator.serviceWorker.getRegistration().then(r=>Boolean(r?.active&&!r.installing&&!r.waiting))`,{timeoutMs:5000,intervalMs:100});
    const workerAfterBuildTest = await page.evaluate(`navigator.serviceWorker.getRegistration().then(r=>({active:r?.active?.state,waiting:r?.waiting?.state,installing:r?.installing?.state,available:window.__mofish.updateAvailable,bannerHidden:document.getElementById('update-banner').hidden}))`);
    check('并行构建测试保留当前预览且不制造更新横幅',manifestBeforeBuildTest===manifestAfterBuildTest&&Boolean(workerStable)
      && servingBuild.controlled && servingBuild.buildId === assetManifest.buildId
      && !workerAfterBuildTest.available && workerAfterBuildTest.bannerHidden,
      JSON.stringify({manifestUnchanged:manifestBeforeBuildTest===manifestAfterBuildTest,workerStable,servingBuild,before:workerBeforeBuildTest,after:workerAfterBuildTest}));
    if (process.env.MOFISH_E2E_BUILD_ISOLATION_ONLY === '1') {
      writeFileSync(path.join(RUN_DIR,'result.json'),JSON.stringify(results,null,2));
      return results.filter(r=>!r.ok).length;
    }
    // Synthetic long labels / sharing visibility test layout only, not real membership or a real session.
    await setRenderer(page, '2d');
    const originalHeader = await page.evaluate(`(()=>{
      const room=document.getElementById('room-label'),status=document.getElementById('cloud-status'),sharing=document.getElementById('sharing-button');
      const original={room:room.textContent,status:status.textContent,sharingHidden:sharing.hidden};
      room.textContent='有很多水草和小鱼的安静共享花园';status.textContent='登录已失效';sharing.hidden=false;return original;
    })()`);
    for (const night of [false,true]) {
      await setNight(page,night);
      if (night) await checkLampToolbar(page, '2d');
      for (const width of [320,390,430,699,700,1023,1100]) {
        await page.setViewport(width,900,width<1100);
        await openList(page);
        // refreshAll on a real theme toggle correctly restores real room/access UI.
        // Reapply the synthetic labels after that refresh, rather than testing hidden fake membership.
        await page.evaluate(`document.getElementById('room-label').textContent='朋友的水下花园 · 有很多水草和小鱼的安静共享花园';document.getElementById('cloud-status').textContent='登录已失效';document.getElementById('sharing-button').hidden=false`);
        const header = await page.evaluate(`(()=>{
          const ids=['room-label','focus-view','take-photo','more-button','cloud-status','account-button'];
          const rects=ids.map(id=>{const r=document.getElementById(id).getBoundingClientRect();return {id,l:r.left,r:r.right,t:r.top,b:r.bottom,w:r.width,h:r.height};});
          const outer=rects.filter(r=>r.id!=='account-button');
          return {w:document.documentElement.scrollWidth,inner:innerWidth,rects,overlaps:outer.flatMap((a,i)=>outer.slice(i+1).filter(b=>Math.min(a.r,b.r)-Math.max(a.l,b.l)>1&&Math.min(a.b,b.b)-Math.max(a.t,b.t)>1).map(b=>[a.id,b.id]))};
        })()`);
        check(`${width}px ${night?'夜':'日'}间长缸名与失效状态不撑破、不互盖`,header.w<=header.inner&&header.overlaps.length===0&&header.rects.every(r=>r.w>0&&r.h>0&&r.l>=0&&r.r<=header.inner),JSON.stringify(header));
      }
    }
    await page.evaluate(`(()=>{const o=${JSON.stringify(originalHeader)};document.getElementById('room-label').textContent=o.room;document.getElementById('cloud-status').textContent=o.status;document.getElementById('sharing-button').hidden=o.sharingHidden;})()`);
    for (const night of [false,true]) {
      await setNight(page,night);
      await page.setViewport(390,844,true);
      await openAccount(page);
      const dialog = await page.evaluate(`(()=>{const d=document.getElementById('account-dialog'),r=d.getBoundingClientRect(),s=getComputedStyle(d);const lum=color=>{const c=color.match(/[\\d.]+/g).slice(0,3).map(Number).map(v=>{v/=255;return v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4;});return c[0]*0.2126+c[1]*0.7152+c[2]*0.0722;};const a=lum(s.color),b=lum(s.backgroundColor);return {open:d.open,t:r.top,b:r.bottom,l:r.left,r:r.right,inner:innerWidth,height:innerHeight,color:s.color,background:s.backgroundColor,contrast:(Math.max(a,b)+0.05)/(Math.min(a,b)+0.05)};})()`);
      check(`390px ${night?'夜':'日'}间账号弹窗在视口内且主文本对比度达4.5`,dialog.open&&dialog.t>=0&&dialog.l>=0&&dialog.r<=dialog.inner&&dialog.b<=dialog.height&&dialog.contrast>=4.5,JSON.stringify(dialog));
      await page.shot(`visual-390-${night?'night':'day'}-account.png`);
      await page.evaluate('document.getElementById("account-dialog").close()');
    }
    // Use the actual starter layout. This is an isolated generated aquarium, never a player's save.
    await page.setViewport(1440,900,false);
    await setRenderer(page,'3d');
    // 上一步已经关灯。创建新画面时直接恢复月光，不能从日光重新过渡一遍。
    const nightFrame = await waitFor(page, `window.__mofish.renderer === '3d' && window.__mofish.performanceInfo.frames > 0
      && ({ night: window.__mofish.state.night, mix: window.__mofish.lightingMix })`);
    check('关灯后切回立体画面，首帧就是月光', nightFrame?.night && nightFrame.mix === 1, JSON.stringify(nightFrame));
    await page.evaluate(`window.__mofish.panel === null || document.getElementById('panel-button').click()`);
    for (const night of [false,true]) {
      await setNight(page,night);
      await page.evaluate('document.getElementById("more-settings").open=false;window.scrollTo(0,0)');
      if (night) await checkLampToolbar(page, '3d');
      const settled=await waitFor(page,`Math.abs(window.__mofish.lightingMix-${night?1:0})<0.012`,{timeoutMs:20000,intervalMs:100});
      check(`默认水草缸${night?'月光':'日光'}落稳且真实3D`,Boolean(settled)&&await page.evaluate(`window.__mofish.renderer==='3d'&&window.__mofish.state.decor.some(d=>d.kind==='plant')`));
      await page.shot(`visual-desktop-${night?'night':'day'}-garden.png`);
    }
    for (const night of [false,true]) {
      await assertResponsiveLayout(page,`visual-390-${night?'night':'day'}-garden`,390,844,true,'3d',night,true);
    }
    const failed=results.filter(r=>!r.ok);
    console.log(`\n=== 视觉升级专项：${results.length-failed.length}/${results.length} 通过 ===`);
    writeFileSync(path.join(RUN_DIR,'result.json'),JSON.stringify(results,null,2));
    return failed.length;
  }
  if (process.env.MOFISH_E2E_LAYOUT_ONLY === '1') {
    const layoutPage = deviceA;
    await layoutPage.setViewport(1440, 900, false);
    await setRenderer(layoutPage, '3d');
    await waitFor(layoutPage, `window.__mofish.resourceInfo?.geometries > 0`);
    await sleep(300);
    const scenarios = [];
    for (const [width,height] of [[320,568],[390,844],[430,932],[844,390]]) {
      for (const night of [false,true]) {
        for (const renderer of ['3d','2d']) {
          scenarios.push({name:`${width}-${height}-${night?'night':'day'}-${renderer}`,
            width,height,mobile:true,renderer,night});
        }
      }
    }
    for (const width of [1024,1440]) {
      for (const night of [false,true]) {
        for (const renderer of ['3d','2d']) {
          scenarios.push({name:`desktop-${width}-${night?'night':'day'}-${renderer}`,
            width,height:900,mobile:false,renderer,night});
        }
      }
    }
    for (const scenario of scenarios) {
      const captureShot = scenario.width === 390
        || ([1024,1440].includes(scenario.width) && !scenario.night && scenario.renderer === '3d');
      await assertResponsiveLayout(layoutPage, scenario.name, scenario.width, scenario.height,
        scenario.mobile, scenario.renderer, scenario.night, captureShot);
    }
    await layoutPage.setViewport(320, 568, true);
    await openList(layoutPage);
    await layoutPage.click('.fish-card');
    await finishLayoutMotion(layoutPage, '#panel');
    // 不走 click() 自带的停顿，在抽屉滑出的途中就转为横屏。
    await layoutPage.evaluate("document.getElementById('inspector-close').click()");
    await Promise.all([finishLayoutMotion(layoutPage, '#panel'), layoutPage.setViewport(844, 390, true)]);
    check('关闭资料途中转横屏，抽屉和侧栏都彻底收起', await layoutPage.evaluate(
      "innerWidth === 844 && window.__mofish.panel === null && document.getElementById('panel').getClientRects().length === 0"));
    const failed = results.filter(r => !r.ok);
    console.log(`\n=== V0.3 布局专项结果：${results.length - failed.length}/${results.length} 通过，覆盖 ${scenarios.length} 种视口/主题/渲染组合 ===`);
    if (failed.length) for (const f of failed) console.log(` - ${f.name}${f.detail ? ` (${f.detail})` : ''}`);
    writeFileSync(path.join(RUN_DIR, 'result.json'), JSON.stringify(results, null, 2));
    return failed.length;
  }

  // ---- 场景 1：游客模式不发云请求 ----
  const guestChip = await deviceA.evaluate(`document.getElementById('cloud-status').textContent`);
  const cloudRequestsInGuest = fakeServer.requests.length;
  check('游客模式状态显示为“游客”', guestChip === '游客', `chip=${guestChip}`);
  check('未登录时不对云后端发出任何请求', cloudRequestsInGuest === 0, `请求数=${cloudRequestsInGuest}`);
  await deviceA.shot('01-desktop-guest.png');

  // ---- 场景 2：注册 → 邮箱验证 → 登录 ----
  await openAccount(deviceA);
  const dialogOpen = await deviceA.evaluate(`document.getElementById('account-dialog').open`);
  check('账号面板可以打开', dialogOpen === true);
  await deviceA.shot('02-desktop-account-dialog.png');

  await deviceA.click('[data-auth-tab="signup"]');
  await deviceA.type('#auth-email', 'alice@example.com');
  await deviceA.type('#auth-password', 'goodpassword123');
  await deviceA.click('#auth-sign-up');
  await sleep(600);
  const signupNotice = await deviceA.evaluate(`document.getElementById('account-notice').textContent`);
  check('注册后提示需要邮箱验证', /验证邮件/.test(signupNotice), signupNotice.slice(0, 40));
  check('假后端记录了注册发信', fake.emails.some(e => e.type === 'signup'));

  const blocked = await deviceA.evaluate(`(async()=>{
    const set=(sel,val)=>{document.querySelector(sel).value=val;};
    set('#auth-email','alice@example.com');set('#auth-password','goodpassword123');
    document.getElementById('auth-sign-in').click();
    await new Promise(r=>setTimeout(r,600));
    return document.getElementById('account-notice').textContent;
  })()`);
  check('未验证邮箱登录被拒绝并给出可操作提示', /还没有验证/.test(blocked), blocked.slice(0, 40));

  fake.users.get('alice@example.com').confirmed = true;
  await deviceA.click('[data-auth-tab="signin"]');
  await deviceA.type('#auth-email', 'alice@example.com');
  await deviceA.type('#auth-password', 'goodpassword123');
  await deviceA.click('#auth-sign-in');
  await sleep(1200);
  const chipAfterLogin = await deviceA.evaluate(`document.getElementById('cloud-status').textContent`);
  const sessionStored = await deviceA.evaluate(`Boolean(localStorage.getItem('mofish.auth.session'))`);
  check('验证后登录成功且状态变为已同步', chipAfterLogin === '已同步', `chip=${chipAfterLogin}`);
  check('会话保存在本机', sessionStored === true);
  check('登录后云端建立了鱼缸', fake.aquariums.size === 1);
  await deviceA.evaluate(`document.getElementById('account-dialog').close()`);

  // ---- 场景 3：改名 → 去抖写入 ----
  const savesBefore = fakeServer.requests.filter(r => r.path.includes('save_aquarium')).length;
  await renameFirst(deviceA, '阿花');
  const pendingChip = await deviceA.evaluate(`document.getElementById('cloud-status').textContent`);
  check('去抖等待期间不提前显示已同步', pendingChip !== '已同步', `chip=${pendingChip}`);
  await openAccount(deviceA);
  const pendingSyncEnabled = await deviceA.evaluate(`!document.getElementById('session-sync-now').disabled`);
  const pendingNotice = await deviceA.evaluate(`document.getElementById('account-notice').textContent`);
  check('等待自动上传时仍可手动立即同步', pendingSyncEnabled === true);
  check('未上传提示提醒更换设备前等待完成', /本机有新改动/.test(pendingNotice) && /换设备/.test(pendingNotice), pendingNotice);
  await deviceA.evaluate(`document.getElementById('account-dialog').close()`);
  await sleep(3200);   // 等过去抖窗口
  const savesAfter = fakeServer.requests.filter(r => r.path.includes('save_aquarium')).length;
  const rowA = [...fake.aquariums.values()][0];
  check('改名后云端存档被更新', rowA.state.fish[0].name === '阿花', `云端=${rowA.state.fish[0].name}`);
  check('一次改名只产生一次云端写入', savesAfter - savesBefore === 1, `差值=${savesAfter - savesBefore}`);

  // ---- 场景 4：第二台设备（独立浏览器上下文）同账号恢复 ----
  const deviceB = await newContextPage(browserWs, 'B');
  await deviceB.setViewport(1440, 900, false);
  await deviceB.goto(preview.url + '/');
  await openAccount(deviceB);
  await deviceB.type('#auth-email', 'alice@example.com');
  await deviceB.type('#auth-password', 'goodpassword123');
  await deviceB.click('#auth-sign-in');
  await sleep(3000);
  const nameOnB = await deviceB.evaluate(`document.querySelector('.fish-card b').textContent`);
  const chipOnB = await deviceB.evaluate(`document.getElementById('cloud-status').textContent`);
  check('设备 B 登录后恢复云端鱼名', nameOnB === '阿花', `B 显示=${nameOnB}`);
  check('设备 B 状态为已同步', chipOnB === '已同步', `chip=${chipOnB}`);
  await deviceB.evaluate(`document.getElementById('account-dialog').close()`);

  // ---- 场景 5：同 revision 冲突与两种处理 ----
  // B 先离线，保留旧基线；正常在线切回窗口现在会自动检查云端新进度。
  await deviceB.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await deviceA.front();
  await renameFirst(deviceA, 'A 改的');
  await sleep(3200);

  await deviceB.front();
  await renameFirst(deviceB, 'B 改的');
  await deviceB.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await deviceB.evaluate(`window.dispatchEvent(new Event('online'))`);
  await sleep(3200);
  const chipConflict = await deviceB.evaluate(`document.getElementById('cloud-status').textContent`);
  const bDiag = await deviceB.evaluate(`JSON.stringify({hidden:document.hidden,vis:document.visibilityState,keys:Object.keys(localStorage).length,pending:Object.keys(localStorage).filter(k=>k.includes('pending')).length,focus:document.hasFocus()})`);
  const saveCalls = fakeServer.requests.filter(r => String(r.path).includes('save_aquarium')).length;
  console.log(`   诊断 B: ${bDiag} | save_aquarium 请求总数=${saveCalls} | 最近请求=${fakeServer.requests.slice(-3).map(r => r.path).join(' , ')}`);
  const conflictVisible = await deviceB.evaluate(`!document.getElementById('conflict-box').hidden`);
  const cloudStillA = [...fake.aquariums.values()][0].state.fish[0].name;
  check('设备 B 遇到冲突并显示冲突状态', chipConflict === '有冲突', `chip=${chipConflict}`);
  await openAccount(deviceB);
  const conflictVisible2 = await deviceB.evaluate(`!document.getElementById('conflict-box').hidden`);
  check('冲突处理界面可见', conflictVisible2 === true);
  const conflictNotice = await deviceB.evaluate(`document.getElementById('account-notice').textContent`);
  check('冲突时账号提示不残留登录成功或已对齐', /各有改动/.test(conflictNotice), conflictNotice);
  check('未处理前云端数据不被覆盖', cloudStillA === 'A 改的', `云端=${cloudStillA}`);
  await deviceB.shot('03-conflict-desktop.png');

  // Simulate quota failure only for backups in this disposable browser context.
  await deviceB.evaluate(`(()=>{
    window.__originalSetItem=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){
      if(String(key).startsWith('mofish.backup.'))throw new DOMException('test quota','QuotaExceededError');
      return window.__originalSetItem.call(this,key,value);
    };
  })()`);
  try {
    for (const selector of ['#conflict-keep-cloud','#conflict-keep-local']) {
      const writesBefore=fakeServer.requests.filter(r=>r.path.includes('save_aquarium')).length;
      await deviceB.click(selector);
      check(`${selector} 备份失败显示明确导出指引`, await waitFor(deviceB,
        `document.getElementById('account-notice').textContent.includes('备份失败') && document.getElementById('account-notice').textContent.includes('导出')`));
      check(`${selector} 备份失败保留冲突与本机改动`, await deviceB.evaluate(`window.__mofish.state.fish[0].name==='B 改的' && !document.getElementById('conflict-box').hidden`));
      check(`${selector} 备份失败不覆盖云端`, [...fake.aquariums.values()][0].state.fish[0].name==='A 改的'
        && fakeServer.requests.filter(r=>r.path.includes('save_aquarium')).length===writesBefore);
    }
  } finally {
    await deviceB.evaluate(`Storage.prototype.setItem=window.__originalSetItem;delete window.__originalSetItem`);
  }
  await deviceB.click('#conflict-keep-local');
  await sleep(1800);
  const afterLocal = [...fake.aquariums.values()][0].state.fish[0].name;
  const chipAfterLocal = await deviceB.evaluate(`document.getElementById('cloud-status').textContent`);
  check('选择“用本机覆盖云端”后云端变为 B 的版本', afterLocal === 'B 改的', `云端=${afterLocal}`);
  check('冲突解决后状态回到已同步', chipAfterLocal === '已同步', `chip=${chipAfterLocal}`);
  const backupCount = await deviceB.evaluate(`(()=>{let n=0;for(let i=0;i<localStorage.length;i++){if(String(localStorage.key(i)).includes('mofish.backup.'))n++;}return n;})()`);
  check('被覆盖的云端版本在本机留有备份', backupCount >= 1, `备份数=${backupCount}`);

  // ---- 场景 6：旧本地存档与云端并存时由用户选择 ----
  const deviceC = await newContextPage(browserWs, 'C');
  await deviceC.setViewport(1440, 900, false);
  // 先在同源的非应用页面写入旧存档，再打开应用：避免上一页 pagehide 保存把它覆盖掉。
  await deviceC.goto(preview.url + '/manifest.webmanifest');
  await deviceC.evaluate(`(()=>{const s={version:1,fish:[{id:'legacy-1',name:'登录前的本地鱼',species:1,born:Date.now()-86400000,growth:0.3,meals:7}],plants:4,night:false,sound:false,savedAt:Date.now()};localStorage.setItem('mofish.v1',JSON.stringify(s));return true;})()`);
  await deviceC.goto(preview.url + '/');
  const guestNameOnC = await deviceC.evaluate(`document.querySelector('.fish-card b').textContent`);
  check('设备 C 先显示本机旧存档', guestNameOnC === '登录前的本地鱼', `显示=${guestNameOnC}`);

  await deviceC.front();
  await openAccount(deviceC);
  await deviceC.type('#auth-email', 'alice@example.com');
  await deviceC.type('#auth-password', 'goodpassword123');
  await deviceC.click('#auth-sign-in');
  await sleep(1600);
  const cConflict = await deviceC.evaluate(`!document.getElementById('conflict-box').hidden`);
  const cSummary = await deviceC.evaluate(`document.getElementById('conflict-summary').textContent`);
  const cloudNameBeforeChoice = [...fake.aquariums.values()][0].state.fish[0].name;
  check('本机旧存档与云端并存时弹出选择', cConflict === true);
  check('选择界面同时列出本机与云端两份',
    /登录前的本地鱼/.test(cSummary) && cSummary.includes(cloudNameBeforeChoice), cSummary.replace(/\n/g, ' | ').slice(0, 80));
  check('用户选择前云端存档未被改动', cloudNameBeforeChoice === 'B 改的', `云端=${cloudNameBeforeChoice}`);
  await deviceC.shot('04-old-save-choice.png');

  await deviceC.click('#conflict-keep-cloud');
  await sleep(1600);
  const cNameAfter = await deviceC.evaluate(`document.querySelector('.fish-card b').textContent`);
  const cGuestKept = await deviceC.evaluate(`Boolean(localStorage.getItem('mofish.v1'))`);
  check('选择保留云端后界面切到云端存档', cNameAfter === cloudNameBeforeChoice, `显示=${cNameAfter}，云端=${cloudNameBeforeChoice}`);
  check('游客存档仍然留在本机（未被删除）', cGuestKept === true);
  const cBackups = await deviceC.evaluate(`(()=>{let n=0;for(let i=0;i<localStorage.length;i++){if(String(localStorage.key(i)).includes('mofish.backup.'))n++;}return n;})()`);
  check('放弃的本机版本已归档为备份（可导出）', cBackups >= 1, `备份数=${cBackups}`);

  // ---- 场景 11：邮箱验证回调必须真正登录（评审 P1-4）----
  const deviceD = await newContextPage(browserWs, 'D');
  await deviceD.setViewport(1440, 900, false);
  await deviceD.goto(preview.url + '/');
  await deviceD.front();
  await openAccount(deviceD);
  await deviceD.click('[data-auth-tab="signup"]');
  await deviceD.type('#auth-email', 'carol@example.com');
  await deviceD.type('#auth-password', 'goodpassword123');
  await deviceD.click('#auth-sign-up');
  await sleep(700);
  await deviceD.evaluate(`document.getElementById('account-dialog').close()`);

  const carol = fake.users.get('carol@example.com');
  carol.confirmed = true;
  const carolSession = fake.issueSession(carol);
  // 注意：只改 hash 属于同文档导航，浏览器不会重新加载页面（也就不会触发回调处理）。
  // 真实用户点邮件链接一定是新开文档，这里用查询参数强制一次真实导航来保持一致。
  const verifyUrl = `${preview.url}/?mail=verify#access_token=${carolSession.access_token}&refresh_token=${carolSession.refresh_token}&type=signup&expires_in=3600`;
  await deviceD.goto(verifyUrl);
  // 3D 初始化在软件渲染下可能占用数秒主线程；轮询等待回调真正完成。
  await waitFor(deviceD, `document.getElementById('cloud-status').textContent === '已同步'`);
  await sleep(300);

  const dChip = await deviceD.evaluate(`document.getElementById('cloud-status').textContent`);
  const dDialogOpen = await deviceD.evaluate(`document.getElementById('account-dialog').open`);
  const dNotice = await deviceD.evaluate(`document.getElementById('account-notice').textContent`);
  const dHashCleared = await deviceD.evaluate(`!location.hash.includes('access_token')`);
  const carolRow = fake.aquariums.get(carol.id);
  check('邮箱验证回调后真正进入已登录状态（不是游客）', dChip === '已同步', `chip=${dChip}`);
  check('验证回调后云端建立了该账号的鱼缸', Boolean(carolRow), `aquarium=${carolRow?.id}`);
  check('验证回调会自动打开账号面板并给出结果', dDialogOpen === true && /验证完成|已登录/.test(dNotice), `notice=${dNotice}`);
  check('回调令牌已从地址栏清除', dHashCleared === true);
  await deviceD.shot('07-verify-callback.png');

  // ---- 场景 12：重置密码回调要显示改密面板，并且跨刷新保持（评审 P1-4）----
  const carolSession2 = fake.issueSession(carol);
  const recoveryUrl = `${preview.url}/?mail=recovery#access_token=${carolSession2.access_token}&refresh_token=${carolSession2.refresh_token}&type=recovery&expires_in=3600`;
  await deviceD.goto(recoveryUrl);
  await waitFor(deviceD, `!document.getElementById('reset-panel').hidden`);
  await sleep(300);

  const resetVisible = await deviceD.evaluate(`!document.getElementById('reset-panel').hidden`);
  const sessionHidden = await deviceD.evaluate(`document.getElementById('session-panel').hidden`);
  const resetHint = await deviceD.evaluate(`document.getElementById('reset-hint').textContent`);
  check('重置密码回调自动打开改密面板', resetVisible === true, `hint=${resetHint}`);
  check('改密期间不显示普通账号面板（避免被顶掉）', sessionHidden === true);
  await deviceD.shot('08-recovery-callback.png');

  // 关掉再手动打开：面板不能被「已登录」视图顶掉
  await deviceD.evaluate(`document.getElementById('account-dialog').close()`);
  await deviceD.front();
  await openAccount(deviceD);
  const resetVisibleAgain = await deviceD.evaluate(`!document.getElementById('reset-panel').hidden`);
  check('手动打开账号面板时改密面板仍然可见', resetVisibleAgain === true);
  await deviceD.evaluate(`document.getElementById('account-dialog').close()`);

  // 刷新页面（不带回调参数）：改密面板仍然要出现
  await deviceD.goto(preview.url + '/');
  await sleep(1500);
  await deviceD.front();
  await openAccount(deviceD);
  const resetAfterReload = await deviceD.evaluate(`!document.getElementById('reset-panel').hidden`);
  check('刷新页面后仍保留待改密状态（不再丢失链接状态）', resetAfterReload === true);

  await deviceD.type('#reset-password', 'brandnewpassword1');
  await deviceD.click('#reset-save');
  await sleep(1600);
  const passwordChanged = fake.users.get('carol@example.com').password === 'brandnewpassword1';
  const dChipAfterReset = await deviceD.evaluate(`document.getElementById('cloud-status').textContent`);
  const resetHiddenAfter = await deviceD.evaluate(`document.getElementById('reset-panel').hidden`);
  const signInAgain = await deviceD.evaluate(`(async()=>{const r=await fetch('${fakeServer.url}/auth/v1/token?grant_type=password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'carol@example.com',password:'brandnewpassword1'})});return r.status;})()`);
  check('改密确实写入了服务端', passwordChanged === true);
  check('改密后新密码可以登录', signInAgain === 200, `HTTP ${signInAgain}`);
  check('改密后回到已登录状态并收起改密面板', dChipAfterReset === '已同步' && resetHiddenAfter === true, `chip=${dChipAfterReset}`);

  // ---- 场景 7：离线改动与重连 ----
  // 账号面板是模态对话框，会挡住页面点击；先关掉再操作鱼缸。
  await deviceC.evaluate(`document.getElementById('account-dialog').open && document.getElementById('account-dialog').close()`);
  await deviceC.front();
  await deviceC.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await renameFirst(deviceC, '离线改的名字');
  await sleep(3600);   // 等过离线状态下的去抖写入尝试
  const offlineChip = await deviceC.evaluate(`document.getElementById('cloud-status').textContent`);
  check('离线时状态显示为离线', offlineChip === '离线', `chip=${offlineChip}`);
  const pendingKeys = await deviceC.evaluate(`(()=>{const out=[];for(let i=0;i<localStorage.length;i++){const k=String(localStorage.key(i));if(k.includes('pending'))out.push(k);}return out;})()`);
  check('离线改动以未同步副本存在本机', pendingKeys.length === 1, `pending 键=${pendingKeys.join(',')}`);
  await openAccount(deviceC);
  const offlineNotice = await deviceC.evaluate(`document.getElementById('account-notice').textContent`);
  check('离线时账号提示本机保留与自动重连', /当前离线/.test(offlineNotice) && /自动同步/.test(offlineNotice), offlineNotice);
  await deviceC.evaluate(`document.getElementById('account-dialog').close()`);

  await deviceC.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await sleep(800);
  await deviceC.front();
  await deviceC.evaluate(`window.dispatchEvent(new Event('online'))`);
  await sleep(3500);
  const onlineName = [...fake.aquariums.values()][0].state.fish[0].name;
  const chipOnline = await deviceC.evaluate(`document.getElementById('cloud-status').textContent`);
  const pendingAfter = await deviceC.evaluate(`(()=>{const out=[];for(let i=0;i<localStorage.length;i++){const k=String(localStorage.key(i));if(k.includes('pending'))out.push(k);}return out;})()`);
  check('重连后离线改动写入云端', onlineName === '离线改的名字', `云端=${onlineName}，pending=${pendingAfter.join(',') || '无'}，chip=${chipOnline}`);
  check('重连后状态回到已同步', chipOnline === '已同步', `chip=${chipOnline}`);

  // ---- 场景 8：成长结算不重复奖励（服务端时间）----
  const beforeGrowth = [...fake.aquariums.values()][0].state.fish[0].growth;
  fake.advance(3600_000);
  await deviceC.evaluate(`document.getElementById('session-sync-now')?.click()`);
  await sleep(2000);
  const afterGrowth = [...fake.aquariums.values()][0].state.fish[0].growth;
  await deviceC.evaluate(`document.getElementById('session-sync-now')?.click()`);
  await sleep(1500);
  const afterSecond = [...fake.aquariums.values()][0].state.fish[0].growth;
  check('服务端结算 1 小时成长（v2：+0.002083）', Math.abs(afterGrowth - (beforeGrowth + 0.05 / 24)) < 1e-6, `${beforeGrowth} → ${afterGrowth}`);
  check('重复同步不会重复奖励', afterSecond === afterGrowth, `${afterGrowth} → ${afterSecond}`);

  // 模拟另一端已提交的新版本：可见窗口重新获得焦点时应拉回，无需重新登录。
  const remoteRow = [...fake.aquariums.values()][0];
  remoteRow.state.fish[0].name = '另一端更新的鱼名';
  remoteRow.revision += 1;
  await deviceC.evaluate(`window.dispatchEvent(new Event('focus'))`);
  await sleep(800);
  const focusedName = await deviceC.evaluate(`document.querySelector('.fish-card b').textContent`);
  check('重新聚焦可见窗口自动恢复云端新进度', focusedName === '另一端更新的鱼名', focusedName);

  // 模拟移动端切后台：不能依赖可能被冻结的 2.5 秒去抖定时器。
  const hiddenSavesBefore = fakeServer.requests.filter(r => r.path.includes('save_aquarium')).length;
  await deviceC.evaluate(`(()=>{
    document.querySelector('.fish-card').click();
    const name=document.getElementById('fish-name');name.value='切后台前的改名';name.dispatchEvent(new Event('change',{bubbles:true}));
    Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});
    try { document.dispatchEvent(new Event('visibilitychange')); }
    finally { delete document.hidden; }
  })()`);
  const hiddenDeadline = Date.now() + 1500;
  while (remoteRow.state.fish[0].name !== '切后台前的改名' && Date.now() < hiddenDeadline) await sleep(25);
  const hiddenSavesAfter = fakeServer.requests.filter(r => r.path.includes('save_aquarium')).length;
  check('切后台立即上传本机改动，不等待去抖定时器',
    remoteRow.state.fish[0].name === '切后台前的改名' && hiddenSavesAfter - hiddenSavesBefore === 1);

  // ---- 场景 9：CSP 与前端错误 ----
  const cspHeader = await deviceC.evaluate(`fetch(location.href,{method:'HEAD'}).then(r=>r.headers.get('content-security-policy'))`);
  check('响应带 CSP（_headers 生效）', typeof cspHeader === 'string' && cspHeader.includes("script-src 'self'"), String(cspHeader).slice(0, 60));

  const rawErrors = [...deviceA.errors(), ...deviceB.errors(), ...deviceC.errors()];
  // 故意触发的失败登录会返回 400，Chrome 会记一条 "Failed to load resource"；这不是前端缺陷。
  const networkNoise = rawErrors.filter(e => /Failed to load resource/.test(e));
  const cspViolations = rawErrors.filter(e => /Content Security Policy/i.test(e));
  const realErrors = rawErrors.filter(e => !/Failed to load resource/.test(e));
  check('没有 CSP 违规', cspViolations.length === 0, cspViolations.slice(0, 2).join(' | '));
  check('没有真实的前端错误（故意失败的登录 400 除外）', realErrors.length === 0,
    `真实错误=${realErrors.slice(0, 3).join(' | ') || '无'}；网络噪声=${networkNoise.length} 条`);

  // ---- 场景 10：手机布局（含账号面板）----
  for (const [name, w, h] of [['05-phone-390', 390, 844], ['06-phone-320', 320, 568], ['07-phone-430', 430, 932], ['08-landscape-844', 844, 390]]) {
    await deviceC.setViewport(w, h, true);
    await deviceC.goto(preview.url + '/');
    await sleep(900);
    const layout = JSON.parse(await deviceC.evaluate(`JSON.stringify({scrollW:document.documentElement.scrollWidth,inner:innerWidth,chip:document.getElementById('cloud-status').textContent,toolbarRight:document.querySelector('.toolbar-trail').getBoundingClientRect().right})`));
    check(`${w}px 无横向溢出`, layout.scrollW <= layout.inner, JSON.stringify(layout));
    await openAccount(deviceC);
    const dialogFits = JSON.parse(await deviceC.evaluate(`(()=>{const r=document.getElementById('account-dialog').getBoundingClientRect();return JSON.stringify({l:r.left,r:r.right,t:r.top,b:r.bottom,w:r.width,scrollW:document.documentElement.scrollWidth,inner:innerWidth,innerH:innerHeight,open:document.getElementById('account-dialog').open})})()`));
    check(`${w}×${h} 账号面板完整可见且不溢出`, dialogFits.open && dialogFits.l >= 0 && dialogFits.r <= dialogFits.inner
      && dialogFits.t >= 0 && dialogFits.b <= dialogFits.innerH, JSON.stringify(dialogFits));
    await deviceC.shot(`${name}-account.png`);
    await deviceC.evaluate(`document.getElementById('account-dialog').close()`);
    await deviceC.shot(`${name}-tank.png`);
  }

  // ---- 场景 11：阶段 B 单人体验（3D / 布景编辑 / 2D 降级 / 四阶段）----
  const devicePhaseB = await newContextPage(browserWs, 'E');
  await devicePhaseB.setViewport(1440, 900, false);
  await devicePhaseB.goto(preview.url + '/');

  // 预置四条不同成长阶段的鱼（加速时钟只用于测试；正式玩家没有这样的入口）
  // 用 addScriptToEvaluateOnNewDocument 在应用启动前写入，避免上一页 pagehide 的自动保存覆盖种子。
  const seeded = {
    version: 2,
    fish: [0.02, 0.22, 0.55, 0.9].map((g, i) => ({
      id: `stage-${i}`, name: `阶段鱼${i}`, species: ['sunset', 'mint', 'moon', 'fan'][i],
      born: Date.now() - 30 * 86400000, growth: g, meals: 10, look: { v: 1, seed: 900 + i }
    })),
    decor: [], layout: { v: 1, seed: 7 }, night: false, sound: false, savedAt: Date.now()
  };
  await devicePhaseB.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `localStorage.setItem('mofish.v1', ${JSON.stringify(JSON.stringify(seeded))});`
  });
  await devicePhaseB.goto(preview.url + '/');
  await waitFor(devicePhaseB, 'Boolean(window.__mofish)');
  await waitFor(devicePhaseB, `window.__mofish.renderer === '3d'`);
  await sleep(400);
  check('阶段 B：存档为 v2', (await devicePhaseB.evaluate('window.__mofish?.version')) === 2);
  check('阶段 B：持久鱼缸存档仍为版本 2', (await devicePhaseB.evaluate(`JSON.parse(localStorage.getItem('mofish.v1')).version`)) === 2);
  check(`阶段 B：顶栏显示 ${expectedLabel}`, await devicePhaseB.evaluate(`document.getElementById('app-version').textContent.trim()`) === expectedLabel);
  check('默认是观赏：布景工具收着，宽屏上小鱼列表在旁边', await devicePhaseB.evaluate(`window.__mofish.editMode === 'view' && document.getElementById('mode-decor').getAttribute('aria-pressed') === 'false' && document.getElementById('decor-float').hidden && window.__mofish.panel === 'list'`));
  check('阶段 B：默认使用 3D 渲染', (await devicePhaseB.evaluate('window.__mofish?.renderer')) === '3d');
  await assertWaterDoesNotFeed(devicePhaseB, '3D');

  const stageLabels = [];
  for (let i = 0; i < 4; i += 1) {
    await devicePhaseB.evaluate(`document.querySelectorAll('.fish-card')[${i}].click()`);
    await sleep(120);
    stageLabels.push(await devicePhaseB.evaluate(`document.getElementById('detail-type').textContent`));
    const journal = await devicePhaseB.evaluate(`(()=>{
      const items=[...document.querySelectorAll('#detail-stages [data-stage]')];
      const track=document.getElementById('detail-growth-track');
      return {states:items.map(e=>e.dataset.state),current:items.findIndex(e=>e.getAttribute('aria-current')==='step'),
        role:track.getAttribute('role'),percent:Number(track.getAttribute('aria-valuenow')),
        expected:Math.round(window.__mofish.state.fish[${i}].growth*100),
        personality:document.getElementById('detail-personality').textContent,
        next:document.getElementById('detail-next').textContent};
    })()`);
    check(`成长手记第${i + 1}阶段与实际鱼一致`, journal.current === i && journal.states.length === 4
      && journal.states.every((value, index) => value === (index < i ? 'complete' : index === i ? 'current' : 'upcoming'))
      && journal.personality.length > 5 && journal.next.length > 8, JSON.stringify(journal));
    check(`成长手记第${i + 1}阶段无障碍进度真实`, journal.role === 'progressbar' && journal.percent === journal.expected,
      JSON.stringify(journal));
  }
  check('四阶段在界面上可辨认', ['鱼苗', '幼鱼', '亚成年', '成年'].every((n, i) => stageLabels[i].endsWith(n)),
    stageLabels.join(' / '));
  check('选鱼会在侧栏里翻到它的近况', await devicePhaseB.evaluate(`window.__mofish.panel === 'fish' && !document.getElementById('fish-detail').hidden && document.getElementById('detail-type').textContent.endsWith('成年')`));

  // 布景编辑：挑石头 → 放下 → 选中 → 转向 → 换造型 → 撤销
  await enterDecor(devicePhaseB);
  check('可以进入布景模式', (await devicePhaseB.evaluate('window.__mofish?.editMode')) === 'decor');
  check('素材面板有这一类的全部款式，且都是现场画出的小样', await waitFor(devicePhaseB, `(()=>{const t=[...document.querySelectorAll('#decor-library .tile')];return t.length===6&&t.every(e=>e.querySelector('img')?.naturalWidth>40);})()`));
  const decorBefore = await devicePhaseB.evaluate('window.__mofish.state.decor.length');
  await addDecor(devicePhaseB, 'rock', 'seiryu');
  const decorAfter = await devicePhaseB.evaluate('window.__mofish.state.decor.length');
  check('挑中的款式进入场景并等待放下', decorAfter === decorBefore + 1 && await devicePhaseB.evaluate(`window.__mofish.state.decor.at(-1).type === 'seiryu' && !document.getElementById('float-cancel').hidden && document.getElementById('float-confirm').textContent.trim() === '放在这里'`));
  check('还没放下时不能移走，只能取消', await devicePhaseB.evaluate(`document.getElementById('decor-delete').disabled`));
  check('新造景立即高亮且只指向当前物件', await devicePhaseB.evaluate(`(()=>{const f=window.__mofish.selectionFeedback;return f.visible && f.id===window.__mofish.state.decor.at(-1).id && f.intensity>0.2;})()`));
  check('造景实际几何底部贴合起伏沙面', await devicePhaseB.evaluate(`(()=>{const f=window.__mofish.selectionFeedback;return Math.abs(f.bottomY-f.sandY)<1e-6;})()`));
  await devicePhaseB.click('#decor-types [data-decor-type="slate"]');
  check('放下之前可以直接换成同类的另一款，不会多出一件', await devicePhaseB.evaluate(`window.__mofish.state.decor.length === ${decorAfter} && window.__mofish.state.decor.at(-1).type === 'slate'`));
  await devicePhaseB.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
  await devicePhaseB.shot('09-selected-rock-desktop.png');
  await devicePhaseB.evaluate("window.dispatchEvent(new Event('pagehide'))");
  check('预览时离开页面也没有把临时物件写入存档', await devicePhaseB.evaluate("JSON.parse(localStorage.getItem('mofish.v1')).decor.length") === decorBefore);
  await devicePhaseB.click('#float-confirm');
  check('放下以后松手，回到素材，可以接着挑', await devicePhaseB.evaluate(`window.__mofish.editMode === 'decor' && window.__mofish.selectedDecor === null && !document.getElementById('decor-empty').hidden`));
  await pickDecor(devicePhaseB, 'window.__mofish.state.decor[0].id');
  const rotBefore = await devicePhaseB.evaluate('window.__mofish.state.decor[0]?.rot');
  await devicePhaseB.click('[data-decor-action="rotate"]');
  const rotAfter = await devicePhaseB.evaluate('window.__mofish.state.decor[0]?.rot');
  check('旋转按钮改变角度', Math.abs(rotAfter - rotBefore) > 0.01);
  const seedBefore = await devicePhaseB.evaluate('window.__mofish.state.decor[0]?.seed');
  await devicePhaseB.click('#decor-reshuffle');
  const seedAfter = await devicePhaseB.evaluate('window.__mofish.state.decor[0]?.seed');
  check('换个造型只改 seed', seedBefore !== seedAfter);
  check('换造型重建后仍高亮当前物件', await devicePhaseB.evaluate(`window.__mofish.selectionFeedback.visible && window.__mofish.selectionFeedback.id === window.__mofish.selectedDecor && window.__mofish.selectionFeedback.intensity > 0.2`));
  // 撤销一次回到「换造型」之前（seed 恢复），再撤销一次回到「旋转」之前（角度恢复）
  await devicePhaseB.click('[data-decor-action="undo"]');
  check('撤销恢复上一个造型', (await devicePhaseB.evaluate('window.__mofish.state.decor[0]?.seed')) === seedBefore);
  await devicePhaseB.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'z', code: 'KeyZ', modifiers: 2 });
  await devicePhaseB.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'z', code: 'KeyZ', modifiers: 2 });
  await sleep(120);
  check('键盘再撤销一次回到旋转前', Math.abs((await devicePhaseB.evaluate('window.__mofish.state.decor[0]?.rot')) - rotBefore) < 1e-6);
  const savedDecor = await devicePhaseB.evaluate(`JSON.parse(localStorage.getItem('mofish.v1')).decor.length`);
  check('布景改动写入本机存档', savedDecor === decorAfter, `存档=${savedDecor}`);

  // 还没放下时也能转向；放下、取消、再选已有的
  await addDecor(devicePhaseB, 'rock', 'pebble');
  const floatCount = await devicePhaseB.evaluate('window.__mofish.state.decor.length');
  const floatRot0 = await devicePhaseB.evaluate('window.__mofish.state.decor.at(-1).rot');
  await devicePhaseB.click('[data-decor-action="rotate"]');
  const floatRot1 = await devicePhaseB.evaluate('window.__mofish.state.decor.at(-1).rot');
  check('放下之前就可以转向', Math.abs(floatRot1 - floatRot0) > 0.01, `${floatRot0} → ${floatRot1}`);
  await devicePhaseB.click('#float-confirm');
  check('「放在这里」生效', await devicePhaseB.evaluate('document.getElementById("float-cancel").hidden === true'));
  await addDecor(devicePhaseB, 'rock', 'lava');
  await devicePhaseB.click('#float-cancel');
  const floatAfterCancel = await devicePhaseB.evaluate('window.__mofish.state.decor.length');
  check('「取消」收回还没放下的物件', floatAfterCancel === floatCount,
    `取消前=${floatCount + 1}，取消后=${floatAfterCancel}`);
  check('取消后待确认按钮不再残留', await devicePhaseB.evaluate('document.getElementById("float-cancel").hidden === true'));
  check('取消新物件后清除高亮', await devicePhaseB.evaluate(`!window.__mofish.selectionFeedback.visible && window.__mofish.selectionFeedback.id === null`));
  const pickerSelection = await devicePhaseB.evaluate(`(()=>{
    const target=window.__mofish.state.decor[0]?.id;
    const picker=document.getElementById('decor-picker');
    if(!target || ![...picker.options].some(option=>option.value===target)) return null;
    picker.value=target;
    picker.dispatchEvent(new Event('change',{bubbles:true}));
    return {target,selected:window.__mofish.selectedDecor,highlight:window.__mofish.selectionFeedback.id,
      visible:window.__mofish.selectionFeedback.visible,option:picker.value};
  })()`);
  check('「已摆放」列表可选已有物件并正确高亮', Boolean(pickerSelection && pickerSelection.target === pickerSelection.selected
    && pickerSelection.target === pickerSelection.highlight && pickerSelection.target === pickerSelection.option
    && pickerSelection.visible), JSON.stringify(pickerSelection));

  const beforeNudge = await devicePhaseB.evaluate('window.__mofish.state.decor[0].x');
  await devicePhaseB.click('[data-decor-nudge="0.025,0"]');
  const nudged = await devicePhaseB.evaluate('window.__mofish.state.decor[0].x');
  check('方向按钮可移动造景', nudged > beforeNudge);
  await devicePhaseB.click('[data-decor-action="undo"]');
  check('方向微调一次撤销即可恢复', Math.abs((await devicePhaseB.evaluate('window.__mofish.state.decor[0].x')) - beforeNudge) < 1e-6);
  check('取消按钮隐藏时不占据可点击布局', await devicePhaseB.evaluate(`document.getElementById('float-cancel').getClientRects().length === 0`));
  check('布景工具条在窗口内', await devicePhaseB.evaluate(`(()=>{const b=document.getElementById('decor-float').getBoundingClientRect();return b.top >= 0 && b.bottom <= innerHeight && b.left >= 0 && b.right <= innerWidth;})()`));
  const beforeFinish = await devicePhaseB.evaluate('JSON.stringify(window.__mofish.state.decor)');
  check('已选中的造景显示「完成」', await devicePhaseB.evaluate(`document.getElementById('float-confirm').textContent.trim() === '完成'`));
  await devicePhaseB.click('#float-confirm');
  check('完成后收起工具条、取消选中并回到观赏，列表也回来了', await devicePhaseB.evaluate(`window.__mofish.editMode === 'view' && window.__mofish.selectedDecor === null && document.getElementById('decor-float').hidden && window.__mofish.panel === 'list'`));
  check('完成布景保留刚才的造景调整', (await devicePhaseB.evaluate('JSON.stringify(window.__mofish.state.decor)')) === beforeFinish);
  check('完成布景后恢复正常外观并隐藏定位圈', await devicePhaseB.evaluate(`!window.__mofish.selectionFeedback.visible && window.__mofish.selectionFeedback.id === null`));

  // 高水草与手机窄屏的实际渲染截图；仍属桌面浏览器仿真，不能当真机验收。
  // 素材只在布景时可见，先按真实用户路径进入，不点击隐藏的工具。
  await addDecor(devicePhaseB, 'plant', 'vallis');
  await devicePhaseB.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
  await devicePhaseB.shot('10-selected-plant-desktop.png');
  await devicePhaseB.setViewport(390, 844);
  await devicePhaseB.evaluate("document.querySelector('#decor-panel [data-panel-close]').click()");
  await sleep(700);
  await devicePhaseB.shot('11-selected-plant-mobile.png');
  check('窄屏新增水草仍保持当前物件高亮', await devicePhaseB.evaluate(`window.__mofish.selectionFeedback.visible && window.__mofish.selectionFeedback.id === window.__mofish.state.decor.at(-1).id`));
  check('窄屏布景工具条贴着底部，上方大半个窗口留给鱼缸', await devicePhaseB.evaluate(`(()=>{const r=document.getElementById('decor-float').getBoundingClientRect();return r.top > innerHeight*0.72 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth;})()`));
  await devicePhaseB.click('#float-cancel');
  await devicePhaseB.click('#float-confirm');
  await devicePhaseB.setViewport(1440, 900, false);

  // 放置取消/退出与纯动画互动的回归：不让临时物件通过撤销复活。
  await addDecor(devicePhaseB, 'rock', 'sandstone');
  const canceledDecorId = await devicePhaseB.evaluate('window.__mofish.selectedDecor');
  await devicePhaseB.click('[data-decor-action="rotate"]');
  await devicePhaseB.click('#float-cancel');
  // Undo belongs to the whole editing session, not the currently selected object.
  await devicePhaseB.click('[data-decor-action="undo"]');
  check('取消后撤销不会复活待放置物件', await devicePhaseB.evaluate(`!window.__mofish.state.decor.some(d=>d.id===${JSON.stringify(canceledDecorId)})`));
  await addDecor(devicePhaseB, 'wood', 'branch');
  const retainedDecorId = await devicePhaseB.evaluate('window.__mofish.selectedDecor');
  await devicePhaseB.click('#mode-decor');
  check('退出时未确认的造景不进入存档', await devicePhaseB.evaluate(`window.__mofish.editMode==='view' && !JSON.parse(localStorage.getItem('mofish.v1')).decor.some(d=>d.id===${JSON.stringify(retainedDecorId)})`));
  // 冻结游客自然成长时钟，避免 15 秒定期结算刚好落入 700ms 逗鱼/声音断言窗口。
  await devicePhaseB.evaluate(`window.__playRealNow=Date.now;const stamp=Date.now();Date.now=()=>stamp;document.dispatchEvent(new Event('visibilitychange'));`);
  const beforePlay = await devicePhaseB.evaluate('JSON.stringify(window.__mofish.state.fish)');
  const foodBeforePlay = await devicePhaseB.evaluate('window.__mofish.motionInfo.foodCount');
  await devicePhaseB.click('#play-mode');
  check('逗鱼按钮与实际互动模式同步', await devicePhaseB.evaluate(`window.__mofish.playMode && document.getElementById('play-mode').getAttribute('aria-pressed')==='true'`));
  const tankBox = await devicePhaseB.box('#tank');
  await devicePhaseB.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:tankBox.x,y:tankBox.y});
  await sleep(700);
  check('鼠标移动启动跟手互动', await devicePhaseB.evaluate('window.__mofish.motionInfo.lureActive'));
  check('逗鱼不额外生成食物或修改鱼的持久状态', await devicePhaseB.evaluate(`window.__mofish.motionInfo.foodCount===${foodBeforePlay} && JSON.stringify(window.__mofish.state.fish)===${JSON.stringify(beforePlay)}`));
  await devicePhaseB.click('#mode-decor');
  check('进入布景会关闭逗鱼且恢复按钮状态', await devicePhaseB.evaluate(`!window.__mofish.playMode && document.getElementById('play-mode').getAttribute('aria-pressed')==='false'`));
  await devicePhaseB.click('#mode-decor');
  const aquariumBeforeSound = await devicePhaseB.evaluate(`JSON.stringify({state:window.__mofish.state,save:localStorage.getItem('mofish.v1')})`);
  const cloudRequestsBeforeSound = devicePhaseB.events.filter(e => e.method === 'Network.requestWillBeSent'
    && e.params.request.url.startsWith(fakeServer.url)).length;
  await devicePhaseB.click('#sound');
  check('水声可由真实按钮点击启用',await devicePhaseB.evaluate(`JSON.parse(localStorage.getItem('mofish.prefs')).sound && document.getElementById('sound').getAttribute('aria-pressed')==='true'`));
  await devicePhaseB.click('#sound');
  check('关闭水声会恢复关闭状态',await devicePhaseB.evaluate(`!JSON.parse(localStorage.getItem('mofish.prefs')).sound && document.getElementById('sound').getAttribute('aria-pressed')==='false'`));
  const aquariumAfterSound = await devicePhaseB.evaluate(`JSON.stringify({state:window.__mofish.state,save:localStorage.getItem('mofish.v1')})`);
  const cloudRequestsAfterSound = devicePhaseB.events.filter(e => e.method === 'Network.requestWillBeSent'
    && e.params.request.url.startsWith(fakeServer.url)).length;
  check('切换水声不改鱼缸状态或持久存档', aquariumAfterSound === aquariumBeforeSound);
  check('切换水声不新增云请求', cloudRequestsAfterSound === cloudRequestsBeforeSound,
    `请求数=${cloudRequestsBeforeSound} → ${cloudRequestsAfterSound}`);
  await devicePhaseB.evaluate(`if(window.__playRealNow){Date.now=window.__playRealNow;delete window.__playRealNow;}`);

  // 2D 降级与画质
  await devicePhaseB.click('#toggle-2d');
  await sleep(900);
  check('可以切到 2D 降级渲染', (await devicePhaseB.evaluate('window.__mofish?.renderer')) === '2d');
  check('2D 下布景编辑按钮被禁用（避免误操作）', await devicePhaseB.evaluate('document.getElementById("mode-decor").disabled'));
  await assertWaterDoesNotFeed(devicePhaseB, '2D');
  await devicePhaseB.shot('07-2d-fallback.png');
  await devicePhaseB.click('#toggle-2d');
  await sleep(1200);
  check('可以切回 3D', (await devicePhaseB.evaluate('window.__mofish?.renderer')) === '3d');
  await waitFor(devicePhaseB, `window.__mofish.resourceInfo?.geometries > 0`);
  await assertQualityResourceStability(devicePhaseB, 'v02-quality');
  await devicePhaseB.evaluate("document.getElementById('more-settings').open=false");
  await sleep(3250);
  check('自动省电在交互结束 3 秒后回到 30 FPS',
    (await devicePhaseB.evaluate('window.__mofish.performanceInfo.targetFps')) === 30);
  await dispatchWaterGesture(devicePhaseB, 'tap', 207);
  const activeFps = await devicePhaseB.evaluate('window.__mofish.performanceInfo.targetFps');
  check('自动省电交互期间升至 60 FPS', activeFps === 60, `目标=${activeFps}`);
  await sleep(3250);
  check('自动省电交互结束后再次回到 30 FPS',
    (await devicePhaseB.evaluate('window.__mofish.performanceInfo.targetFps')) === 30);

  // 夜间
  await devicePhaseB.click('#night');
  check('夜间模式写入存档', (await devicePhaseB.evaluate('window.__mofish.state.night')) === true);
  await devicePhaseB.click('#night');

  // 喂食：鱼真的吃到才算成长（游客模式本机记账）
  const mealsBefore = await devicePhaseB.evaluate('window.__mofish.state.fish.reduce((s,f)=>s+f.meals,0)');
  await devicePhaseB.click('#feed');
  const feedDeadline = Date.now() + 30000;
  let mealsAfter = mealsBefore;
  while (mealsAfter === mealsBefore && Date.now() < feedDeadline) {
    await sleep(400);
    mealsAfter = await devicePhaseB.evaluate('window.__mofish.state.fish.reduce((s,f)=>s+f.meals,0)');
  }
  check('小鱼吃到食物后才记进食', mealsAfter > mealsBefore, `${mealsBefore} → ${mealsAfter}`);
  await devicePhaseB.shot('08-desktop-phase-b.png');

  await assertOffscreenPause(devicePhaseB);

  // 在三种窄屏宽度与桌面尺寸下检查日夜、2D/3D布局及两个折叠面板的可达性。
  await devicePhaseB.evaluate(`(()=>{const q=document.getElementById('quality');q.value='low';q.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  const viewportScenarios = [];
  for (const [width, height] of [[320,568],[390,844],[430,932]]) {
    for (const night of [false,true]) {
      for (const renderer of ['3d','2d']) {
        viewportScenarios.push({name:`${width}-${night?'night':'day'}-${renderer}`,width,height,mobile:true,renderer,night});
      }
    }
  }
  for (const night of [false,true]) {
    for (const renderer of ['3d','2d']) {
      viewportScenarios.push({name:`desktop-${night?'night':'day'}-${renderer}`,width:1440,height:900,mobile:false,renderer,night});
    }
  }
  for (const scenario of viewportScenarios) {
    await assertResponsiveLayout(devicePhaseB, scenario.name, scenario.width, scenario.height,
      scenario.mobile, scenario.renderer, scenario.night);
  }
  await devicePhaseB.setViewport(1440, 900, false);
  await setRenderer(devicePhaseB, '3d');
  await setNight(devicePhaseB, false);

  // 布景撤销只能影响造景，不能撤回后来的改名/成长，更不能跨身份恢复快照。
  await addDecor(devicePhaseB, 'rock', 'slate');
  await devicePhaseB.click('#float-confirm');
  await pickDecor(devicePhaseB, 'window.__mofish.state.decor[0].id');
  await devicePhaseB.click('[data-decor-action="rotate"]');
  await renameFirst(devicePhaseB, '撤销不改鱼名');
  await enterDecor(devicePhaseB);
  await devicePhaseB.click('[data-decor-action="undo"]');
  check('布景撤销保留之后的鱼名和进食记录', await devicePhaseB.evaluate(`window.__mofish.state.fish[0].name === '撤销不改鱼名' && window.__mofish.state.fish.reduce((s,f)=>s+f.meals,0) >= ${mealsAfter}`));

  await openAccount(devicePhaseB);
  await devicePhaseB.type('#auth-email', 'alice@example.com');
  await devicePhaseB.type('#auth-password', 'goodpassword123');
  await devicePhaseB.click('#auth-sign-in');
  await waitFor(devicePhaseB, `!document.getElementById('conflict-box').hidden || document.getElementById('cloud-status').textContent === '已同步'`);
  if (await devicePhaseB.evaluate(`!document.getElementById('conflict-box').hidden`)) {
    await devicePhaseB.click('#conflict-keep-cloud');
  }
  await waitFor(devicePhaseB, `document.getElementById('cloud-status').textContent === '已同步'`);
  await devicePhaseB.evaluate(`document.getElementById('account-dialog').close()`);
  const accountFishIds = await devicePhaseB.evaluate(`window.__mofish.state.fish.map(f=>f.id).join(',')`);
  await enterDecor(devicePhaseB);
  await devicePhaseB.evaluate(`document.querySelector('[data-decor-action="undo"]').click()`);
  check('切换身份后撤销不能恢复上一份鱼缸', (await devicePhaseB.evaluate(`window.__mofish.state.fish.map(f=>f.id).join(',')`)) === accountFishIds);

  const beforeLoss = await devicePhaseB.evaluate('JSON.stringify(window.__mofish.state.fish)');
  await devicePhaseB.evaluate(`(()=>{const gl=document.getElementById('tank').getContext('webgl2');gl.getExtension('WEBGL_lose_context').loseContext();})()`);
  await waitFor(devicePhaseB, `window.__mofish.renderer === '2d'`);
  check('实际触发 WebGL 上下文丢失后切换到 2D', await devicePhaseB.evaluate(`window.__mofish.renderer === '2d'`));
  check('上下文丢失后鱼的持久状态保留', (await devicePhaseB.evaluate('JSON.stringify(window.__mofish.state.fish)')) === beforeLoss);
  check('临时退到 2D 不会被记成用户偏好', (await devicePhaseB.evaluate(`JSON.parse(localStorage.getItem('mofish.prefs')||'{}').renderer`)) !== '2d');
  const recovered = await waitFor(devicePhaseB, `window.__mofish.renderer === '3d' && window.__mofish.performanceInfo?.frames > 0`, { timeoutMs: 30000 });
  check('显卡中断后自动换回 3D', Boolean(recovered));

  const phaseBErrors = devicePhaseB.errors().filter(e => !/Failed to load resource/.test(e));
  check('阶段 B 没有前端异常', phaseBErrors.length === 0, phaseBErrors.slice(0, 3).join(' | '));
  await runGuestLifecycleRegression();

  // 汇总
  const failed = results.filter(r => !r.ok);
  console.log(`\n=== 端到端结果：${results.length - failed.length}/${results.length} 通过 ===`);
  if (failed.length) {
    console.log('失败项：');
    for (const f of failed) console.log(` - ${f.name}${f.detail ? ` (${f.detail})` : ''}`);
  }
  writeFileSync(path.join(RUN_DIR, 'result.json'), JSON.stringify(results, null, 2));
  return failed.length;
}

let cleanupPromise;
function cleanup() {
  if (cleanupPromise) return cleanupPromise;
  cleanupPromise = (async () => {
  try { await browserWs?.send('Browser.close'); } catch {}
  for (const ws of sockets) { try { ws.close(); } catch {} }
  if (chrome?.pid && chrome.exitCode === null && chrome.signalCode === null) {
    chrome.kill('SIGTERM');
    await Promise.race([new Promise(resolve => chrome.once('exit', resolve)), sleep(2000)]);
    if (chrome.exitCode === null && chrome.signalCode === null) {
      chrome.kill('SIGKILL');
      await Promise.race([new Promise(resolve => chrome.once('exit', resolve)), sleep(2000)]);
    }
  }
  try { await preview?.close(); } catch {}
  try { await fakeServer?.close(); } catch {}
  rmSync(PROFILE, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  if (process.argv.includes('--keep') || process.exitCode) {
    console.log(`保留本轮测试证据：${RUN_DIR}（浏览器已关闭，profile 已清理）`);
  } else {
    rmSync(RUN_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    console.log('已关闭本轮浏览器与服务，清理临时目录。');
  }
  })();
  return cleanupPromise;
}
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  process.once(signal, () => {
    process.exitCode = code;
    void cleanup().finally(() => process.exit(code));
  });
}

try {
  const failed = await main();
  process.exitCode = failed ? 1 : 0;
} catch (err) {
  console.error('端到端执行失败：', err);
  process.exitCode = 1;
} finally {
  await cleanup();
}
