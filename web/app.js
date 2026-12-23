// MoFish 单人完整体验（阶段 B）：把领域状态、云同步、2D/3D 渲染与布景编辑接在一起。
//
// 分工：
// - 领域与持久化：web/model.js（v2 存档、四阶段成长、造景增删改）
// - 同步：web/cloud/*（A 的账号/冲突/离线保留不变，新增进食记账）
// - 渲染：web/aquarium/view3d.js（Three.js）与 web/view2d.js（降级），两者读同一份存档
// - 本文件只做接线、界面状态与用户操作，不自己算成长公式。
import {
  MAX_FISH, STATE_VERSION, STAGES, GROWTH, DECOR_KINDS, DECOR_MAX, FISH_TYPES,
  initial, makeFish, validate, catchUp, eat, canonicalState, cloneState,
  addDecor, removeDecor, reshuffleDecor, changeDecorType, updateDecor, stageOf, ageDays, growthToNextStage,
  fishAppearance, decorAppearance, temperament
} from './model.js';
import { DECOR_KINDS as KIND_META } from './catalog.js';
import { createAmbientAudio } from './audio.js';
import { createLocalStore, keys } from './storage.js';
import { readCloudConfig } from './cloud/config.js';
import { createCloudStack } from './cloud/client.js';
import { createSyncEngine, STATUS } from './cloud/sync.js';
import { parseAuthCallback } from './cloud/auth.js';
import { createAccountUI } from './ui/account.js';
import { renderGrowthJournal } from './ui/growth-journal.js';
import { createNowLine } from './ui/now-line.js';
import { createPhotoUI } from './ui/photo.js';
import { createObservationUI } from './ui/observation.js';
import { renderFishArtwork, renderSpeciesPreview, renderFieldGuide } from './ui/fish-art.js';
import {
  BACKDROP_PRESETS, DEFAULT_BACKDROP, isDefaultBackdrop, normalizeBackdrop,
  paintPresetBackdrop, prepareCustomBackdrop, readBackdropPref, writeBackdropPref
} from './aquarium/backdrop.js';
// Three.js is downloaded only when 3D is actually requested.
let createView3D = null;
let rendererModulePromise = null;
let rendererImportFailed = false;
let rendererRetry = 0;
import { createView2D } from './view2d.js';
import { createDecorHistory } from './decor-history.js';
import { createGuestGrowthClock } from './guest-growth.js';
import { dateStamp, isLampOff, sceneCaption } from './almanac.js';
import { describeDurability, readDurability } from './durability.js';
import { anniversaries, createFootprints, describeBond } from './milestones.js';
import { createSharingApi } from './cloud/sharing-api.js';
import { createSharedSyncEngine } from './cloud/shared-sync.js';
import { createCollaborationRouter } from './cloud/collaboration-router.js';
import { createSharingUI } from './ui/sharing.js';

const $ = (id) => document.getElementById(id);
const APP_VERSION = typeof __MOFISH_VERSION__ === 'string' ? __MOFISH_VERSION__ : '0.3.0';
const SOURCE_SHA = typeof __MOFISH_SOURCE_SHA__ === 'string' ? __MOFISH_SOURCE_SHA__ : 'development';
const BUILD_ENTRY = import.meta.url;
const bootAt = typeof performance !== 'undefined' ? performance.now() : 0;
let canvas = $('tank');
const floatBar = $('decor-float');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const PREFS_KEY = 'mofish.prefs';
// Safari private settings may reject even the localStorage getter.
let storage = null;
try { storage = window.localStorage; } catch { /* keep the aquarium usable in memory */ }

// ------------------------------------------------------------------ 本机偏好（不进存档/不上云）
function readPrefs() {
  try {
    const raw = storage.getItem(PREFS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch { return {}; }
}
function writePrefs(patch) {
  try { storage.setItem(PREFS_KEY, JSON.stringify({ ...readPrefs(), ...patch })); } catch { /* 隐私模式忽略 */ }
}
const prefs = readPrefs();
let backdropPref = readBackdropPref(storage);
const isPhone = matchMedia('(max-width: 720px)').matches || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
let quality = ['auto','low','high'].includes(prefs.quality) ? prefs.quality : 'auto';
// 「灯光跟随时间」只改变这台设备看到的光，不改动存档里（共养时大家共用）的昼夜。
let lampAuto = prefs.lampAuto === true;
const lampOff = () => lampAuto ? isLampOff() : state.night;
let stageVisible = true;
let rendererUsed3d = false;
let rendererCacheRequestedFor = null;
let updateRequested = false;
let updateInProgress = false;
let serviceWorkerRegistration = null;
let updateAvailable = false;

function supportsWebGL() {
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') || probe.getContext('webgl');
    if (!gl) return false;
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    return true;
  } catch { return false; }
}

// ------------------------------------------------------------------ 本地状态与云栈
const store = createLocalStore(storage);
const config = readCloudConfig(globalThis.__MOFISH_CONFIG__ || {});
const stack = createCloudStack({ config, store, emailRedirectTo: location.origin + location.pathname });
let accountUI = null;
let sharingUI = null;
let collaboration = null;
let sharedSignature = '';
const collaborationEnabled = globalThis.__MOFISH_CONFIG__?.phase === 'c';

let state;
// Engine flags can change before async sign-out restores the guest snapshot.
// Only the explicitly loaded guest state may ever be written to the guest key.
let guestStateActive = true;
let loadWarning = false;
{
  state = store.openGuest() || initial();
  loadWarning = Boolean(store.guestIssue);
}

let viewMode = '3d';                 // '3d' | '2d'（渲染器）
let editMode = 'view';               // 'view' | 'decor'（交互模式）
let view = null;
const fishCards = new Map();
let decorPickerSignature = '';
let activeFishId = null;
let adoption=null, recentlyAdded=null, undoFishTimer=null;
let lens='tank', feedPoint=false;
function setLens(mode) {
  lens = viewMode==='3d' ? mode : 'tank';
  view?.frameView?.(lens,activeFishId);
  document.body.dataset.lens=viewMode==='3d' ? lens : '';
  $('lens').hidden=!observationUI?.active||viewMode!=='3d';
  $('lens').textContent=lens==='tank'?'水下近景':lens==='fish'?'退出跟随':'看整缸';
}
function clearNewFish(){
  recentlyAdded=null;
  clearTimeout(undoFishTimer);
  $('undo-fish').hidden=true;
}
function targetFood(enabled) {
  feedPoint=Boolean(enabled&&canEditAquarium()&&editMode==='view'&&!observationUI?.active);
  $('aim-feed').setAttribute('aria-pressed',String(feedPoint));
  canvas.classList.toggle('aiming',feedPoint);
  if(feedPoint) {
    view?.setPlayMode?.(false);
    $('play-mode').setAttribute('aria-pressed','false');
    showTip('点一下想撒食的位置，再点「定点」可取消。');
  } else showTip('轻触水面打个招呼，点小鱼看看。');
}
function placeFood(x,y){
  if(!feedPoint)return false;
  targetFood(false);
  if(canEditAquarium())view?.feedAt?.(x,y);
  return true;
}

let selectedDecorId = null;
let pendingDecorId = null;
let pendingScope = null;             // 预览中的造景属于哪个鱼缸；换号、换缸后不能带过去
let dragOrigin = null;
function committedState() {
  if (pendingDecorId) return {...state, decor:state.decor.filter(d=>d.id!==pendingDecorId)};
  if (dragOrigin) return {...state, decor:state.decor.map(d=>d.id===dragOrigin.id ? dragOrigin : d)};
  return state;
}
function cancelDrag(){
  if (!dragOrigin) return;
  state={...state, decor:state.decor.map(d=>d.id===dragOrigin.id ? dragOrigin : d)};
  dragOrigin=null;
  view?.setState(state);
  refreshDecorPanel();
}
let toastTimer;
const undoStack = createDecorHistory({ getScope: () => engine.generation });
let lastStatusMessage = '';
let resizeObserver = null;
let visibilityObserver = null;
let switchingRenderer = false;
let photoUI = null;
let observationUI = null;
let inspectorReturnFocus = null;

function toast(text) {
  $('toast').textContent = text;
  $('toast').classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('visible'), Math.min(8000, Math.max(3400, 1500 + text.length * 120))); // 长句子多留一会儿，读得完
}

// ------------------------------------------------------------------ 渲染器
/**
 * 同一个 canvas 元素不能同时拥有 2D 与 WebGL 上下文（先取 2d 就再也拿不到 webgl，反之亦然）。
 * 切换渲染器时换一块全新的 canvas，旧的一块连同它的上下文一起丢弃。
 */
function replaceCanvas() {
  const next = document.createElement('canvas');
  next.id = 'tank';
  next.tabIndex = 0;
  next.setAttribute('aria-label', canvas.getAttribute('aria-label') || '鱼缸');
  canvas.replaceWith(next);
  canvas = next;
  resizeObserver?.disconnect();
  resizeObserver?.observe(canvas);
  visibilityObserver?.disconnect();
  visibilityObserver?.observe(canvas);
  return next;
}

function disposeView() {
  if (view) {
    try { view.dispose(); } catch { /* 忽略释放异常，继续切换 */ }
    view = null;
  }
}

/** 滚轮先让给页面；第一次在鱼缸上滚动时，说一声怎样拉近。 */
let zoomHinted = false;
function hintZoom() {
  if (zoomHinted || feedPoint || editMode !== 'view') return;
  zoomHinted = true;
  showTip('按住 ' + (/Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘' : 'Ctrl') + ' 滚动，或双指捏合，可以拉近看。');
}

function createView(kind) {
  if (kind === '2d') {
    return createView2D({
      canvas,
      quality,
      night: lampOff(),
      backdrop: backdropPref,
      reduceMotion,
      canFeed: canEditAquarium, placeFood,
      onPickFish: (id) => selectFish(id),
      onEat: (fishId) => handleEat(fishId),
      onFeed: () => showTip('小鱼正在赶来，今天也有好好吃饭。')
    });
  }
  return createView3D({
    canvas,
    quality,
    night: lampOff(),
    backdrop: backdropPref,
    reduceMotion,
    canFeed: canEditAquarium, placeFood,
    wheelZooms: () => Boolean(observationUI?.active || document.fullscreenElement) || document.documentElement.scrollHeight <= innerHeight + 2,
    onWheelPassed: hintZoom,
    onEat: (fishId) => handleEat(fishId),
    onPickFish: (id) => selectFish(id),
    onPickDecor: (id) => { if (id && editMode==='decor') selectDecor(id); },
    onDecorMove: (id, transform, commit) => moveDecorFromView(id, transform, commit),
    onDecorCancel: cancelDrag,
    onDecorCommit: (id, transform) => moveDecorFromView(id, transform, true),
    onFeed: () => showTip('小鱼正在赶来，今天也有好好吃饭。'),
    onError: (code) => { if (code === 'context-lost' && !switchingRenderer && viewMode === '3d') handleLost3D(); }
  });
}

/**
 * 系统有时会收回显卡（切到后台、内存紧张）。先用 2D 顶上，页面可见后自动换回；
 * 十分钟里断了三次就不再折腾，停在 2D 等用户自己切。
 */
const lost3D = [];
let awaiting3D = false, recoverTimer = null;
function handleLost3D() {
  const at = performance.now();
  while (lost3D.length && at - lost3D[0] > 600000) lost3D.shift();
  awaiting3D = lost3D.push(at) < 3;
  toast(awaiting3D ? '3D 画面断了一下，先用 2D 顶着，稍后自动换回；鱼缸和存档都没有受影响。'
    : '3D 画面连续中断，先用 2D 继续；鱼缸和存档都没有受影响，可以稍后再切回 3D。');
  setRenderer('2d', { silent: true }).then(recover3D);
}
function recover3D() {
  clearTimeout(recoverTimer);
  if (!awaiting3D || document.hidden) return; // 切回前台时会再来一次
  recoverTimer = setTimeout(() => {
    if (!awaiting3D || document.hidden || viewMode !== '2d') return;
    awaiting3D = false;
    setRenderer('3d', { silent: true });
  }, 2500);
}

/** remember：只有用户亲手切换才记住。临时故障退到 2D 不改偏好，下次打开仍会先试 3D。 */
async function setRenderer(kind, { silent = false, remember = false } = {}) {
  if (switchingRenderer || (kind === viewMode && view)) return;
  if (remember) { awaiting3D = false; writePrefs({ renderer: kind }); }
  switchingRenderer = true;
  $('toggle-2d').disabled = true;
  $('retry-3d').disabled = true;
  if (kind === '3d' && !createView3D) {
    $('stage-status').textContent = '正在打开 3D…';
    try {
      rendererModulePromise ||= (async () => {
        if (!rendererImportFailed) return import('./aquarium/view3d.js');
        // Browsers remember a failed module fetch for the lifetime of a page.
        // Retry the same build through a fresh module URL, preserving all state.
        const response = await fetch('./asset-manifest.json',{cache:'no-cache'});
        if (!response.ok) throw new Error('Renderer manifest unavailable');
        const manifest = await response.json();
        const file = manifest.lazy?.find(name => /^assets\/view3d-[\w-]+\.js$/.test(name));
        if (!file || new URL(manifest.entry,location.href).href !== BUILD_ENTRY) {
          const error = new Error('当前页面有新版本，请先完成同步并更新，再打开 3D。');
          error.needsUpdate = true; throw error;
        }
        const moduleUrl = new URL(file,location.href);
        moduleUrl.searchParams.set('retry',String(++rendererRetry));
        return import(moduleUrl.href);
      })();
      createView3D = (await rendererModulePromise).createView3D;
      rendererImportFailed = false;
    } catch (error) {
      rendererModulePromise = null;
      rendererImportFailed = true;
      kind = '2d';
      toast(error.needsUpdate ? error.message : '3D 资源暂时未能加载，先用 2D 继续；联网后可以重试。');
    }
  }
  targetFood(false);
  disposeView();
  replaceCanvas();
  viewMode = kind;
  try {
    view = createView(kind);
  } catch (err) {
    if (kind === '3d') {
      replaceCanvas();
      viewMode = '2d';
      view = createView('2d');
      if (!silent) toast('这台设备暂时无法使用 3D，已用 2D 模式打开。');
    } else {
      throw err;
    }
  }
  view.setState(state);
  view.setNight(lampOff());
  updateRendererChrome();
  applyEditMode(editMode === 'decor' && viewMode === '3d' ? 'decor' : 'view');
  if (selectedDecorId) view.selectDecor?.(selectedDecorId);
  switchingRenderer = false;
  refreshPanels();
  $('toggle-2d').disabled = false;
  $('retry-3d').disabled = false;
  view?.setQualityPolicy?.(quality);
  nowLine.tick();
  if (!welcomed) { welcomed = true; setTimeout(() => view?.welcome?.(), 1400); }
  applyRuntimeActivity();
  if (viewMode === '3d') { rendererUsed3d = true; cacheUsedRenderer(); }
}

function applyRuntimeActivity() {
  const visible = !document.hidden && (stageVisible || Boolean(document.fullscreenElement));
  if (view?.setActivity) view.setActivity({visible, watching: Boolean(observationUI?.active || document.fullscreenElement)});
  else if (visible) view?.resume?.(); else view?.pause?.();
}
function cacheUsedRenderer() {
  const worker = serviceWorkerRegistration?.active;
  if (rendererUsed3d && worker && rendererCacheRequestedFor !== worker) {
    rendererCacheRequestedFor = worker;
    worker.postMessage({type:'MOFISH_CACHE_3D'});
  }
}
function markInteraction() { view?.notifyInteraction?.(); }

/** 换一块新 canvas 重建 3D 视图：同一个 canvas 无法同时/重复申请 WebGL 上下文。 */
function recreate3D() {
  if (viewMode !== '3d') return;
  // Reuse the guarded initialization/fallback path, with a fresh canvas.
  viewMode = null;
  setRenderer('3d');
}

function updateRendererChrome() {
  const is2d = viewMode === '2d';
  $('toggle-2d').setAttribute('aria-pressed', String(is2d));
  $('toggle-2d').textContent = is2d ? '换回立体画面' : '换成平面画面';
  $('toggle-2d').setAttribute('title', is2d ? '立体画面可以布景、转动视角' : '平面画面更省电；布景需要立体画面');
  $('renderer-note').hidden = !is2d;
  $('renderer-note').textContent = is2d ? '2D 模式 · 更多互动请切回 3D' : '';
  $('retry-3d').hidden = !is2d;
  $('mode-decor').disabled = is2d;
  $('camera-reset').disabled = is2d;
  $('quality').disabled = false; // Frame pacing and resolution apply to 2D too.
  $('play-mode').disabled = is2d;
  $('play-mode').title = is2d ? '逗鱼需要 3D 模式' : '让小鱼跟随手指或鼠标';
  $('play-mode').setAttribute('aria-pressed', String(Boolean(view?.playMode)));
  canvas.setAttribute('aria-label', is2d ? '鱼缸：轻触水面看涟漪，点鱼查看成长；喂一点按钮或空格投食，布景请切回3D' : '鱼缸：轻触水面打招呼，喂一点按钮或空格投食；布景时可拖动造景');
}

function applyEditMode(next) {
  // 新造景仅在点「放在这里」时提交。
  if (next === 'view' && pendingDecorId && state.decor.some(item => item.id === pendingDecorId) && canEditAquarium()) {
    cancelPendingDecor();
    toast('已取消还没放下的造景。');
  }
  if(feedPoint)targetFood(false);
  const wasDecor = editMode === 'decor';
  if (next === 'decor') { observationUI?.setActive(false); openInspector(); }
  else if (wasDecor) $('inspector').open = false;
  editMode = next;
  $('aquarium').dataset.mode = next;
  $('mode-view').setAttribute('aria-pressed', String(next === 'view'));
  $('mode-decor').setAttribute('aria-pressed', String(next === 'decor'));
  view?.setMode?.(next);
  $('play-mode').setAttribute('aria-pressed', String(Boolean(view?.playMode)));
  if (next === 'view') {
    selectedDecorId = null;
    pendingDecorId = null;
    view?.selectDecor?.(null);
  }
  $('decor-panel').classList.toggle('editing', next === 'decor');
  showTip(next === 'decor'
    ? '点选水草、石头或沉木；拖动换位置，松手即保存。'
    : viewMode === '2d' ? '轻触水面看涟漪，点小鱼看成长。' : '轻触水面打个招呼，点小鱼看看。');
  refreshPanels();
}

let tipTimer;
/** 提示只停留几秒，不长期盖在水景上；定点投喂与布景这类「正在进行」的提示会一直留着。 */
function showTip(text) {
  const tip = $('tank-tip');
  tip.textContent = text;
  tip.classList.remove('is-quiet');
  clearTimeout(tipTimer);
  tipTimer = setTimeout(() => { if (!feedPoint && editMode === 'view') tip.classList.add('is-quiet'); }, 6500);
}

// ------------------------------------------------------------------ 同步引擎
const legacyEngine = createSyncEngine({
  api: stack.api,
  store,
  getState: committedState,
  setState: (next) => { applyState(next); },
  initialState: () => initial(),
  isOnline: () => navigator.onLine !== false,
  onStatus: (s) => {
    const label = {
      [STATUS.GUEST]: '本机存档',
      [STATUS.CLOUD_OFF]: '本机存档',
      [STATUS.SYNCING]: '同步中…',
      [STATUS.SYNCED]: '已同步到云端',
      [STATUS.OFFLINE]: '离线 · 已存本机',
      [STATUS.ERROR]: '同步失败 · 已存本机',
      [STATUS.CONFLICT]: '有冲突待处理',
      [STATUS.SIGNED_OUT]: '登录已失效 · 已存本机'
    }[s.status] || '本机存档';
    $('save-status').textContent = label;
    if (s.message && s.message !== lastStatusMessage && s.status !== STATUS.SYNCED && s.status !== STATUS.SYNCING) {
      lastStatusMessage = s.message;
      toast(s.message);
    }
    if (collaboration?.engine.isShared) return;
    if (s.cacheFailed || (!s.user && guestStateActive && store.guestIssue)) showSaveProblem();
    if (accountUI) accountUI.render();
    refreshPanels();
    refreshSharedAccess();
  },
  onNotice: (message) => toast(message)
});

const sharingApi = createSharingApi({ url: config.url, anonKey: config.anonKey, auth: stack.auth });
const sharedEngine = createSharedSyncEngine({
  api: sharingApi, store, getState: committedState, setState: next => applyState(next),
  isOnline: () => navigator.onLine !== false,
  onStatus: snap => {
    if (!collaboration?.engine.isShared) return;
    $('save-status').textContent = ({synced:'已同步到共享鱼缸',syncing:'正在与伙伴同步…',offline:'离线 · 改动已保留',conflict:'同一物件有不同改动',signed_out:snap.role?'登录已过期 · 已存本机':'共享权限已变更',error:'同步暂未完成'})[snap.status] || '连接共享鱼缸中…';
    accountUI?.render(); refreshAll();
    if (snap.cacheFailed) showSaveProblem();
    if (snap.message && snap.message !== lastStatusMessage) { lastStatusMessage = snap.message; toast(snap.message); }
  }, onNotice: toast,
  onRevoked: ({backedUp}) => collaboration?.goPersonal({ force: true }).then(result => {
    if(result?.ok)toast(backedUp ? '已回到个人鱼缸，共享缸的改动已备份。' : '已回到个人鱼缸。');
    else toast('尚未回到个人鱼缸，请打开账号重试。');
  }).catch(() => toast('请打开账号重试。'))
});
collaboration = createCollaborationRouter({legacy:legacyEngine, shared:sharedEngine, store, autoShared:collaborationEnabled, preparePersonal:async()=>{
  const userId=collaboration.context().user?.id;
  const result=await sharingApi.preparePersonal(store.readGuest() || initial());
  if(result.ok&&userId)store.writeCurrent(userId,{aquariumId:result.data.aquarium_id});
  if(!result.ok&&result.code==='network_error'&&userId){
    const cached=store.readCurrent(userId);
    if(cached?.aquariumId&&store.readMeta(userId,cached.aquariumId)?.kind==='shared-v1')return {ok:true,data:{aquarium_id:cached.aquariumId}};
  }
  return result;
}, onModeChange:()=>{
  photoUI?.clear(); observationUI?.setActive(false);
  clearNewFish();
  if($('storage-dialog').open)$('storage-dialog').close();
  $('guest-copies').replaceChildren();
  adoption=null;
  if($('species-dialog').open)$('species-dialog').close();
  dragOrigin=null;undoStack.clear(); selectedDecorId=null; pendingDecorId=null; activeFishId=null; applyEditMode('view');
}});
const engine = collaboration.engine;
function canEditAquarium() {
  return !updateInProgress && engine.canEdit &&
    (engine.isCloud || (!engine.session && guestStateActive)) &&
    (engine.isCloud || !['unreadable','changed'].includes(store.guestIssue));
}
function refreshSharedAccess() {
  // During an update body.inert already blocks interaction. Preserve the
  // current selection and layout in case the pending save needs a retry.
  if (updateInProgress || !$('sharing-button')) return;
  $('sharing-button').hidden = !collaborationEnabled;
  const ctx = collaboration?.context();
  const names = {owner:'主人',editor:'一起照看',viewer:'仅观看'};
  $('room-label').textContent = ctx?.isShared && ctx.role !== 'owner' ? `${names[ctx.role] || '正在连接'} · 朋友的水下花园` : '我的水下花园';
  $('collaboration-banner').hidden = !ctx?.isShared || ctx.role === 'owner';
  $('collaboration-copy').textContent = ctx?.role === 'viewer' ? '你正在安静观赏朋友的鱼缸，鱼儿和造景会随伙伴的更新而变化。' : '和伙伴一起照看。不同物件的改动会合并，同一物件有分歧时保留两份。';
  const signature = JSON.stringify([ctx?.user?.id,ctx?.aquariumId,ctx?.role,ctx?.isShared]);
  if (signature !== sharedSignature) { sharedSignature=signature; sharingUI?.render(); }
  const readonly = !canEditAquarium();
  $('aim-feed').disabled=readonly;
  if(readonly&&feedPoint)targetFood(false);
  $('aquarium').dataset.readonly = String(Boolean(readonly));
  for (const id of ['feed','night','detail-rename','rename']) $(id).disabled = readonly;
  $('import').disabled = Boolean(ctx?.isShared || engine.openingPersonal || (engine.session && !engine.canEdit));
  $('import').title = ctx?.isShared ? '协作存档不能整缸覆盖；可先导出备份，退出账号后在游客模式导入。' : '';
  const importNote=$('import-note');
  if(importNote)importNote.textContent=ctx?.isShared ? '为保护伙伴的改动，云端协作存档不接受整缸导入。请先导出备份；需要查看旧存档时，退出账号后在游客模式导入。' : '导入会替换当前鱼缸，请先导出备份。旧版存档会自动升级，鱼的名字、成长和喂食记录都会保留。';
  if (readonly && editMode !== 'view') applyEditMode('view');
  $('mode-decor').disabled = readonly || viewMode === '2d';
}

// 未登录（游客）时保留本机离线成长；已登录时成长由服务端按时间结算。
const hasSession = Boolean(store.readSession());
const absent = hasSession ? 0 : catchUp(state);
const guestGrowthClock = createGuestGrowthClock(state);

// ------------------------------------------------------------------ 成长足迹与「此刻」
const footprints = createFootprints(storage);
let welcomed = false;
let hiddenAt = 0;
let awayUntil = performance.now() + 6000; // 刚打开或刚回来时发现的长大，都算「你不在的时候」
/** 有鱼进入下一个阶段时轻轻庆祝一次。只认真实的成长变化。 */
function noteGrowth() {
  const grown = footprints.observe(state.fish);
  if (!grown.length) return;
  const names = grown.map(({ fish }) => fish.name).join('、');
  const stage = grown[0].stage.name.replace(/期$/, '');
  const what = grown.every((g) => g.stage.key === grown[0].stage.key) ? `长成${stage}了` : '都长大了一点';
  toast(performance.now() < awayUntil ? `你不在的时候，${names}${what}。` : `${names}${what}。`);
  setTimeout(() => grown.forEach(({ fish }) => view?.celebrate?.(fish.id)), 300);
}
const nowLine = createNowLine({
  node: $('stage-status'), getMoments: () => view?.moments, getFish: () => state.fish, getNight: lampOff,
  isQuiet: () => document.hidden || !stageVisible || switchingRenderer || !view
});
/** 纪念日一天只提一次。 */
function noteAnniversary() {
  const [first] = anniversaries(state.fish), today = new Date().toDateString();
  if (!first || readPrefs().anniversary === today) return;
  writePrefs({ anniversary: today });
  toast(`今天是${first.fish.name}来到鱼缸的第 ${first.day} 天。`);
  view?.celebrate?.(first.fish.id);
}

/** 养了两天以上、却只存在这个浏览器里：提醒一次怎样长久留住，之后不再打扰。 */
async function noteKeepsake() {
  if (document.hidden || readPrefs().keepsake || engine.isCloud || engine.session || location.protocol === 'file:') return;
  if (!state.fish.some((fish) => ageDays(fish.born, Date.now()) >= 2) || (await readDurability()).safe) return;
  writePrefs({ keepsake: true });
  toast('想长久留住小鱼？「更多 → 存档与恢复」里有几种办法。');
}

// ------------------------------------------------------------------ 状态应用
let persistedCanonical = canonicalState(state);

/** 伙伴的更新到来时，手上还没放下的那件造景接着留在手上；真的没有位置了才取消。 */
function carryPendingDecor(next) {
  const held = state.decor.find((d) => d.id === pendingDecorId);
  if (!held || pendingScope !== engine.generation || !canEditAquarium()) return null;
  if (next.decor.length >= DECOR_MAX || next.decor.filter((d) => d.kind === held.kind).length >= KIND_META[held.kind].max) return null;
  return { ...next, decor: [...next.decor, held] };
}

function applyState(next) {
  if (engine.isCloud || engine.isShared) guestStateActive = false;
  dragOrigin=null;
  if (pendingDecorId && !next.decor.some(item=>item.id===pendingDecorId)) {
    const carried = carryPendingDecor(next);
    if (carried) next = carried;
    else {
      undoStack.discardObject(pendingDecorId);pendingDecorId=null; selectedDecorId=null;
      toast('鱼缸有了变化，还没放下的造景已取消；可以重新摆放。');
    }
  }
  state = next;
  if(lens==='fish'&&!state.fish.some(f=>f.id===activeFishId))setLens('close');
  if(recentlyAdded&&!state.fish.some(f=>f.id===recentlyAdded.id&&f.name===recentlyAdded.name&&!f.meals))clearNewFish();
  view?.setState(state);
  view?.setNight(lampOff());
  refreshAll();
}

function persistLocal() {
  if (!engine.isCloud && (!guestStateActive || engine.isShared || engine.session)) return false;
  if (engine.isCloud) {
    const ok = engine.persistLocal();
    if ($('persistence-warning')) $('persistence-warning').hidden = ok;
    if (!ok) observationUI?.setActive(false);
    if (ok) persistedCanonical = canonicalState(committedState());
    else $('save-status').textContent = '本机缓存暂不可用，请用导出备份';
    return ok;
  }
  // A stale background page must not accumulate a second growth timeline.
  if (['changed','unreadable'].includes(store.checkGuest())) {
    showSaveProblem();
    return false;
  }
  if (guestGrowthClock.settle(state, Date.now()) > 0) {
    view?.setState(state);
    refreshAll();
  }
  const ok = store.writeGuest(committedState());
  if (!ok) showSaveProblem();
  if ($('persistence-warning')) $('persistence-warning').hidden = ok;
  if (!ok) observationUI?.setActive(false);
  if (ok) persistedCanonical = canonicalState(committedState());
  return ok;
}

function hasLocalChanges() { return canonicalState(committedState()) !== persistedCanonical; }

function save({ silent = false } = {}) {
  state.savedAt = Date.now();
  const ok = engine.isShared ? engine.markDirty() : persistLocal();
  if (engine.isCloud && !engine.isShared) engine.markDirty();
  if (engine.isShared && ok) persistedCanonical=canonicalState(committedState());
  if (engine.isCloud && !ok) showSaveProblem();
  if (ok && engine.isShared) $('persistence-warning').hidden=true;
  if (!silent) {
    if (ok && !engine.isCloud) $('save-status').textContent = '已保存到本机';
    if (!ok && !engine.isCloud) $('save-status').textContent = '未能保存，请导出';
  }
  return ok;
}

// ------------------------------------------------------------------ 喂食与进食
let pendingBiteHint = 0;
function handleEat(fishId) {
  if (!canEditAquarium()) return;
  const fish = state.fish.find((f) => f.id === fishId);
  if (!fish) return;
  if (engine.isCloud) {
    const res = engine.queueFeed(fishId, 1);
    if (!res.ok) {
      // 还没完成首次对账时无法可靠记账：提示一下，不本地加分（避免云端重复计算）。
      if(res.skipped==='storage'){showSaveProblem();showTip('这口进食没有保存，请释放空间后再喂。');return;}
      if (res.skipped === 'guest') showTip('云端仍在连接，这一口没有记录。');
      return;
    }
    pendingBiteHint += 1;
    showTip('吃到了，正在记进云端…');
    refreshPanels();
    return;
  }
  const result = eat(fish, Date.now());
  save({ silent: true });
  showTip(result.credited ? `${fish.name} 吃到了，正在慢慢长大。` : `${fish.name} 已经吃饱了，还是很开心。`);
  refreshAll();
}

function feed() {
  if (!canEditAquarium()) { toast('当前仅可观看，小鱼会由主人和伙伴照看。'); return; }
  view?.feedRandom?.();
}

// ------------------------------------------------------------------ 布景编辑
function editDecor(next, id) {
  undoStack.record(state,next,id);
  applyState(next);
  if(!pendingDecorId)save();
}

function restoreFromUndo() {
  if (!canEditAquarium()) return;
  try {
    const next = undoStack.restore(state);
    if (!next) { refreshDecorPanel(); toast('没有可以撤销的操作了。'); return; }
    if(!next.decor.some(d=>d.id===pendingDecorId)) pendingDecorId=null;
    dragOrigin=null;
    applyState(next);
    save();
    toast('已撤销上一步布景操作。');
  } catch { refreshDecorPanel();toast('这件造景已变化或没有空位，已保留当前布置。'); }
}

function openInspector() {
  const inspector = $('inspector');
  if (!inspector.contains(document.activeElement)) inspectorReturnFocus = document.activeElement;
  inspector.open = true;
}

function selectDecor(id) {
  if (!canEditAquarium()) return;
  if (pendingDecorId && pendingDecorId !== id) cancelPendingDecor();
  selectedDecorId = id;
  if (pendingDecorId !== id) pendingDecorId = null;
  applyEditMode('decor');
  view?.selectDecor?.(id);
  refreshDecorPanel();
}

function addDecorObject(kind) {
  if (!canEditAquarium()) return;
  if (viewMode === '2d') { toast('布景编辑需要 3D 模式，请先切回 3D。'); return; }
  if (pendingDecorId) { toast('请先放下或取消正在预览的造景。'); return; }
  const types = KIND_META[kind].types;
  const type = types[Math.floor(Math.random() * types.length)];
  try {
    const { state: next, object } = addDecor(state, kind, type.id);
    undoStack.record(state,next,object.id);
    state = next;
    pendingDecorId = object.id;
    pendingScope = engine.generation;
    selectedDecorId = object.id;
    applyState(next);
    view?.setMode?.('decor');
    applyEditMode('decor');
    view?.selectDecor?.(object.id);
    // 3D 视图需要把新对象加进场景（setState 已经做了，这里只同步选中环）。
    refreshDecorPanel();
    toast(`${object.type && KIND_META[kind].types.find((t) => t.id === object.type)?.name || KIND_META[kind].name}正在预览，点「放在这里」保存。`);
  } catch (err) {
    toast(err.message || '暂时放不下了。');
  }
}

function moveDecorFromView(id, transform, commit) {
  if (!canEditAquarium()) return;
  if (!state.decor.some((d) => d.id === id)) return;
  if(!dragOrigin)dragOrigin=state.decor.find(d=>d.id===id);
  const next=updateDecor(state,id,transform).state;
  if(commit){
    const before={...state,decor:state.decor.map(d=>d.id===id?dragOrigin:d)};
    dragOrigin=null;
    undoStack.record(before,next,id);
  }
  state=next;
  view?.setState(state);
  refreshDecorPanel();
  if(commit&&!pendingDecorId)save();
}

function rotateDecor() {
  if (!canEditAquarium()) return;
  const item = state.decor.find((d) => d.id === selectedDecorId);
  if (!item) return;
  const { state: next } = updateDecor(state, item.id, { rot: item.rot + Math.PI / 12 });
  editDecor(next,item.id);
}

function scaleDecor(delta) {
  if (!canEditAquarium()) return;
  const item = state.decor.find((d) => d.id === selectedDecorId);
  if (!item) return;
  const { state: next } = updateDecor(state, item.id, { scale: item.scale + delta });
  editDecor(next,item.id);
}

function reshuffleSelectedDecor() {
  if (!canEditAquarium()) return;
  const item = state.decor.find((d) => d.id === selectedDecorId);
  if (!item) return;
  const { state: next } = reshuffleDecor(state, item.id);
  editDecor(next,item.id);
  toast('换了个造型；位置和大小保持不变。');
}

function changeSelectedDecorType(typeId) {
  if (!canEditAquarium()) return;
  const item = state.decor.find((d) => d.id === selectedDecorId);
  if (!item || item.type === typeId) return;
  const { state: next } = changeDecorType(state, item.id, typeId);
  editDecor(next,item.id);
  const label = KIND_META[item.kind]?.types.find((t) => t.id === typeId)?.name;
  if (label) toast(`已换为「${label}」，位置和大小保持不变。`);
}

function deleteSelectedDecor() {
  if (!canEditAquarium()) return;
  const item = state.decor.find((d) => d.id === selectedDecorId);
  if (!item) return;
  const { state: next } = removeDecor(state, item.id);
  selectedDecorId = null;
  pendingDecorId = null;
  view?.selectDecor?.(null);
  editDecor(next,item.id);
  toast('已经移走了。可以用「撤销」找回来。');
}

function confirmPendingDecor() {
  if (!canEditAquarium()) return;
  if (!pendingDecorId) return;
  const id=pendingDecorId;
  undoStack.discardObject(id);
  undoStack.record(committedState(),state,id);
  pendingDecorId=null;
  const ok=save();
  refreshDecorPanel();
  toast(ok?'摆好了。':'造景尚未保存，请保留此页并导出。');
}

function cancelPendingDecor() {
  if (!canEditAquarium()) return;
  if (!pendingDecorId) return;
  const id = pendingDecorId;
  const { state: next } = removeDecor(state, id);
  undoStack.discardObject(id, next);
  pendingDecorId = null;
  selectedDecorId = null;
  view?.selectDecor?.(null);
  applyState(next);
  save();
  refreshDecorPanel();
}

// ------------------------------------------------------------------ 界面刷新
function fishSVG(fish) { return renderFishArtwork(fish); }

function selectedFish() {
  return activeFishId ? state.fish.find((f) => f.id === activeFishId) : null;
}

function selectFish(id) {
  if(observationUI?.active){
    activeFishId=id;
    refreshFishList();
    if(viewMode==='3d')setLens('fish');
    return;
  }
  if (editMode === 'decor') applyEditMode('view');
  activeFishId = id;
  openInspector();
  refreshPanels();
  refreshFishList();
  if (!matchMedia('(max-width: 1023px)').matches) { // 从下方卡片点开时，资料在鱼缸旁边：把它带回视野
    const stage = $('aquarium');
    if (stage.getBoundingClientRect().top < 0) stage.scrollIntoView({ block: 'start', behavior: reduceMotion ? 'instant' : 'smooth' });
  } else requestAnimationFrame(() => {
    const inspector = $('inspector');
    if (activeFishId === id && inspector.open) inspector.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  });
}

function describeStage(growth) {
  const stage = stageOf(growth);
  return stage;
}

function refreshAll() {
  photoUI?.invalidateIfScopeChanged();
  noteGrowth();
  const night = lampOff(), caption = sceneCaption();
  $('aquarium').dataset.night = String(night);
  refreshCounters();
  refreshFishList();
  refreshPanels();
  if ($('scene-label').textContent !== caption.title) $('scene-label').textContent = caption.title;
  if ($('scene-sub').textContent !== caption.line) $('scene-sub').textContent = caption.line;
  labelToggle('night', night, night ? '开灯，回到日光' : '关灯，换成月光');
  labelToggle('sound', ambientAudio.isRunning, ambientAudio.isRunning ? '关掉水声' : '打开水声');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', night ? '#162527' : '#f6f4ed');
  refreshSharedAccess();
}

function labelToggle(id, on, label) {
  $(id).setAttribute('aria-pressed', String(on));
  $(id).setAttribute('aria-label', label);
  $(id).title = label;
}

function refreshCounters() {
  const plants = state.decor.filter((d) => d.kind === 'plant').length;
  const rocks = state.decor.filter((d) => d.kind === 'rock').length;
  const woods = state.decor.filter((d) => d.kind === 'wood').length;
  $('aquarium-count').textContent = `${state.fish.length} 条小鱼 · ${state.decor.length} 件造景`;
  $('fish-counter').textContent = state.fish.length >= MAX_FISH ? '已经住满啦' : `${state.fish.length} 位小伙伴`;
  $('add-fish').disabled = !canEditAquarium() || state.fish.length >= MAX_FISH;
  $('plant-counter').textContent = `水草 ${plants} / ${KIND_META.plant.max}`;
  $('add-plant').disabled = !canEditAquarium() || plants >= KIND_META.plant.max || state.decor.length >= DECOR_MAX;
  $('rock-counter').textContent = `石头 ${rocks} / ${KIND_META.rock.max}`;
  $('add-rock').disabled = !canEditAquarium() || rocks >= KIND_META.rock.max || state.decor.length >= DECOR_MAX;
  $('wood-counter').textContent = `沉木 ${woods} / ${KIND_META.wood.max}`;
  $('add-wood').disabled = !canEditAquarium() || woods >= KIND_META.wood.max || state.decor.length >= DECOR_MAX;
}

function refreshFishList() {
  const list = $('fish-list');
  const now = Date.now();
  const keep = new Set();
  let cursor = list.firstElementChild;
  for (const fish of state.fish) {
    keep.add(fish.id);
    let record = fishCards.get(fish.id);
    if (!record) {
      const card = document.createElement('button');
      card.type = 'button'; card.className = 'fish-card';
      const art = document.createElement('span'); art.className = 'fish-card-art';
      const name = document.createElement('b');
      const detail = document.createElement('small');
      const bar = document.createElement('div'); bar.className = 'growth';
      const fill = document.createElement('i'); bar.append(fill);
      card.append(art, name, detail, bar);
      card.onclick = () => { selectFish(fish.id); view?.greetFish?.(fish.id); markInteraction(); };
      record = {card,art,name,detail,fill,artKey:''};
      fishCards.set(fish.id,record);
    }
    const {card,art,name,detail,fill} = record;
    const stage = describeStage(fish.growth);
    const artKey = JSON.stringify([fish.species,fish.look?.v,fish.look?.seed,Math.round(fish.growth*60)]); // 每 15 秒的细微成长不必重画插画
    if (record.artKey !== artKey) { art.innerHTML = fishSVG(fish); record.artKey = artKey; }
    if (name.textContent !== fish.name) name.textContent = fish.name;
    const description = `${stage.name} · ${Math.max(1, Math.floor(ageDays(fish.born, now)) + 1)} 天`;
    if (detail.textContent !== description) detail.textContent = description;
    fill.style.width = `${Math.max(3, fish.growth * 100)}%`;
    card.setAttribute('aria-current',String(fish.id === activeFishId));
    card.setAttribute('aria-label', `查看 ${fish.name} 的信息`);
    if (card !== cursor) list.insertBefore(card,cursor);
    cursor = card.nextElementSibling;
  }
  for (const [id,record] of fishCards) if (!keep.has(id)) { record.card.remove(); fishCards.delete(id); }
}

function refreshPanels() {
  $('focus-view').disabled = (editMode === 'decor' || switchingRenderer || !view) && !observationUI?.active;
  $('focus-view').title = editMode === 'decor' ? '先完成布景，再静静观赏' : '收起界面，静静看一会儿；Esc 返回';
  $('take-photo').disabled = editMode === 'decor' || switchingRenderer || !view;
  $('take-photo').title = editMode === 'decor' ? '先完成布景，再留下这一刻' : '拍下当前画面，只在本机生成图片';
  $('inspector-title').textContent = editMode === 'decor' ? '水底布景' : '成长手记';
  $('fish-panel').hidden = editMode === 'decor';
  $('decor-panel').hidden = editMode !== 'decor';
  refreshFishPanel();
  refreshDecorPanel();
}

function refreshFishPanel() {
  const fish = selectedFish();
  $('fish-detail').hidden = !fish;
  $('panel-empty').hidden = Boolean(fish);
  $('panel-title').textContent = '小鱼的成长手记';
  if (!fish) return;
  const a = fishAppearance(fish);
  const stage = describeStage(fish.growth);
  const now = Date.now();
  $('detail-name').textContent = fish.name;
  $('detail-type').textContent = `${a.name} · ${stage.name}`;
  renderGrowthJournal(document, fish, temperament(fish).note);
  const portraitKey = `${fish.id}:${Math.round(fish.growth*60)}`;
  if ($('detail-art').dataset.key !== portraitKey) { $('detail-art').dataset.key = portraitKey; $('detail-art').innerHTML = fishSVG(fish); }
  $('detail-bond').textContent = describeBond(fish.meals);
  const dates = footprints.datesOf(fish.id);
  for (const node of document.querySelectorAll('[data-stage-date]')) {
    const key = node.dataset.stageDate, at = key === 'fry' ? fish.born : dates[key];
    node.textContent = Number.isFinite(at) ? new Date(at).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' }) : '';
  }
  $('follow-fish').hidden=viewMode!=='3d';
  $('detail-age').textContent = `${Math.max(1, Math.floor(ageDays(fish.born, now)) + 1)} 天`;
  $('detail-meals').textContent = `${fish.meals} 口`;
  $('detail-growth').textContent = `${Math.round(fish.growth * 100)}%`;
  $('detail-growth-bar').style.width = `${Math.max(3, fish.growth * 100)}%`;
  const remain = growthToNextStage(fish.growth);
  const nextStage = STAGES[stage.index + 1] || null;
  if (!nextStage) {
    $('detail-next').textContent = '已经成年。之后还会慢慢变得更舒展一些。';
  } else if (remain === 0) {
    $('detail-next').textContent = `马上进入${nextStage.name}。`;
  } else {
    const days = remain / GROWTH.naturalPerDay;
    $('detail-next').textContent = `再长 ${Math.max(1, Math.ceil(days))} 天左右（正常喂食会更快）进入${nextStage.name}。`;
  }
  if (!engine.isCloud) { // 游客的进食记录就在本机；云端由服务端结算，不在这里猜
    const eaten = (fish.fedAt || []).filter((t) => now - t < 86400000).length;
    $('detail-next').textContent += eaten >= GROWTH.bitesPerDay ? ' 今天已经吃饱了。' : ` 今天还能吃 ${GROWTH.bitesPerDay - eaten} 口长身体。`;
  }
  const pending = engine.isCloud ? engine.pendingFeeds : 0;
  $('detail-pending').hidden = !pending;
  $('detail-pending').textContent = pending ? `还有 ${pending} 口进食待云端确认；等待同步后更新。` : '';
}

function refreshDecorPanel() {
  const canUndo = canEditAquarium() && viewMode !== '2d' && undoStack.length > 0;
  const undoBtn = $('decor-undo');
  if (undoBtn) {
    undoBtn.disabled = !canUndo;
    undoBtn.title = canUndo ? '撤销上一步布景操作（Ctrl/⌘+Z）' : '暂无可撤销的布景操作';
  }
  const floatUndo = floatBar.querySelector('[data-decor-action="undo"]');
  if (floatUndo) floatUndo.disabled = !canUndo;
  const picker = $('decor-picker');
  if (picker) {
    const signature = state.decor.map(d=>`${d.id}:${d.type}`).join('|');
    if (signature !== decorPickerSignature) {
      picker.replaceChildren(new Option('点选物件，或从这里选择',''));
      for (const [i,d] of state.decor.entries()) {
        const meta=KIND_META[d.kind];
        const name=meta.types.find(t=>t.id===d.type)?.name || meta.name;
        picker.add(new Option(`${name} · ${i+1}`, d.id));
      }
      decorPickerSignature=signature;
    }
    picker.value=selectedDecorId || '';
    picker.disabled=!canEditAquarium() || viewMode==='2d';
  }
  const item = state.decor.find((d) => d.id === selectedDecorId);
  const isPending = Boolean(item && item.id === pendingDecorId);
  $('decor-detail').hidden = !item;
  $('decor-empty').hidden = Boolean(item);
  if (!item) {
    $('decor-title').textContent = editMode === 'decor' ? '点一件水草或石头开始摆。' : '摆一摆，让水底更自然。';
    floatBar.hidden = true;
    // 取消/移走后要清掉所有「待确认」痕迹，否则按钮会残留一行
    $('decor-pending-actions').hidden = true;
    $('float-confirm').hidden = true;
    $('float-cancel').hidden = true;
    $('decor-state').textContent = '';
    return;
  }
  const meta = KIND_META[item.kind];
  const typeName = meta.types.find((t) => t.id === item.type)?.name || meta.name;
  const index = state.decor.filter((d) => d.kind === item.kind).findIndex((d) => d.id === item.id) + 1;
  $('decor-name').textContent = typeName;
  $('decor-kind').textContent = `${meta.name} · 第 ${index} 件`;
  $('decor-state').textContent = isPending ? '待确认' : '已选中';
  $('decor-title').textContent = isPending ? '这个造型可以吗？' : '正在编辑这一件。';
  $('decor-pending-actions').hidden = !isPending;
  const typesBox = $('decor-types');
  if (typesBox && meta?.types?.length) {
    if (typesBox.dataset.kind !== item.kind) {
      typesBox.dataset.kind = item.kind;
      typesBox.replaceChildren();
      for (const t of meta.types) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'decor-type-chip';
        chip.dataset.decorType = t.id;
        chip.textContent = t.name;
        chip.onclick = () => changeSelectedDecorType(t.id);
        typesBox.append(chip);
      }
    }
    const disabled = !canEditAquarium() || viewMode === '2d';
    for (const chip of typesBox.querySelectorAll('[data-decor-type]')) {
      chip.setAttribute('aria-pressed', String(chip.dataset.decorType === item.type));
      chip.disabled = disabled;
    }
  }
  // 浮动工具条位于鱼缸内底部：小屏上面板可能在折叠区，确认/取消也必须看得见。
  floatBar.hidden = !(editMode === 'decor' && item);
  if (item) $('decor-float-name').textContent = `${typeName} · ${isPending ? '待确认' : '已选中'}`;
  $('float-confirm').hidden = false;
  $('float-confirm').textContent = isPending ? '放在这里' : '完成布景';
  $('float-cancel').hidden = !isPending;
  floatBar.querySelector('[data-decor-action="delete"]').disabled = isPending;
  for (const id of ['decor-rotate', 'decor-scale-down', 'decor-scale-up', 'decor-reshuffle', 'decor-delete']) {
    $(id).disabled = isPending && id === 'decor-delete';
  }
}

// ------------------------------------------------------------------ 声音
const ambientAudio = createAmbientAudio();
function setVolume(level){
  const value=Math.max(0, Math.min(100, Math.round(level)));
  ambientAudio.setVolume(value/100);
  $('water-volume').value=String(value);
  $('water-level').textContent=value+'%';
}
setVolume(Number.isFinite(prefs.volume)?prefs.volume:55);
$('water-volume').oninput=e=>setVolume(Number(e.target.value));
$('water-volume').onchange=e=>writePrefs({volume:Number(e.target.value)});
// 供导入存档流程统一挂起声音，避免覆盖期间出现杂音
const audioCtx = { suspend: () => ambientAudio.suspendNow() };
async function setSound(on) {
  try {
    const active = await ambientAudio.setEnabled(on);
    writePrefs({ sound: active });
    labelToggle('sound', active, active ? '关掉水声' : '打开水声');
  } catch {
    writePrefs({ sound: false });
    labelToggle('sound', false, '打开水声');
    toast('当前浏览器暂时无法播放水声。');
  }
}

// ------------------------------------------------------------------ 本机观赏与留影（不写入鱼缸存档）
async function prepareGalleryDialog() {
  if (document.fullscreenElement) await document.exitFullscreen();
  if (document.hidden) throw new Error('请回到鱼缸画面后再试。');
  markInteraction();
}
observationUI = createObservationUI({
  canEnter: () => editMode === 'view' && Boolean(view) && !switchingRenderer && !updateInProgress,
  onChange: active => {
    if(feedPoint)targetFood(false);
    view?.resize?.();
    setLens(active?'close':'tank');
    wakeControls();
    markInteraction();refreshPanels();applyRuntimeActivity();
  }
});
// 静静看时，几秒没有操作就把按钮也收起来；动一下鼠标、点一下屏幕或按键就回来。
let idleTimer;
function wakeControls() {
  document.body.classList.remove('is-idle');
  clearTimeout(idleTimer);
  if (observationUI?.active) idleTimer = setTimeout(() => document.body.classList.add('is-idle'), 4500);
}
for (const type of ['pointermove', 'pointerdown', 'keydown', 'focusin']) document.addEventListener(type, wakeControls, { passive: true });
photoUI = createPhotoUI({
  capture: () => {
    if (editMode !== 'view' || switchingRenderer || !view?.captureFrame) throw new Error('先回到观赏画面，再留下这一刻。');
    return view.captureFrame();
  },
  getContext: () => ({ night: lampOff(), fishCount: state.fish.length, decorCount: state.decor.length, when: dateStamp() }),
  getScope: () => engine.generation,
  beforeOpen: prepareGalleryDialog,
  beforeCapture: async () => {
    // A resize clears Canvas2D. Let its existing loop paint one real frame;
    // never advance fish/food/time or introduce a second render loop for a photo.
    const target = view, generation = engine.generation;
    target?.resize?.(); // Read the current CSS size before copying, including a just-rotated phone.
    for (let attempt = 0; target?.captureReady === false && attempt < 30; attempt++) {
      if (view !== target || engine.generation !== generation || !$('photo-dialog').open) return;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
  },
  onNotice: toast
});
$('lens').onclick=()=>setLens(lens==='fish'?'close':lens==='tank'?'close':'tank');
$('follow-fish').onclick=()=>{
  if(!selectedFish()||viewMode!=='3d')return;
  if(observationUI.setActive(true))setLens('fish');
};
$('take-photo').onclick = () => photoUI.open();
$('field-guide').onclick = async () => {
  try {
    await prepareGalleryDialog();
    renderFieldGuide(document);
    $('guide-dialog').showModal();
  } catch { toast('暂时无法打开观察册，请退出全屏后重试。'); }
};
$('guide-close').onclick = () => $('guide-dialog').close();
$('inspector-close').onclick = () => {
  $('inspector').open = false;
  const target = inspectorReturnFocus?.isConnected && !inspectorReturnFocus.disabled && inspectorReturnFocus.getClientRects().length ? inspectorReturnFocus : canvas;
  target.focus();
};

// ------------------------------------------------------------------ 交互接线
$('feed').onclick = () => {if(feedPoint)targetFood(false);feed();};
$('aim-feed').onclick=()=>targetFood(!feedPoint);
document.addEventListener('keydown',event=>{if(feedPoint&&event.key==='Escape')targetFood(false);});
$('add-fish').onclick = () => openSpeciesPicker();
$('add-plant').onclick = () => addDecorObject('plant');
$('add-rock').onclick = () => addDecorObject('rock');
$('add-wood').onclick = () => addDecorObject('wood');
$('night').onclick = () => {
  if (!canEditAquarium()) return;
  const next = !lampOff();
  if (lampAuto) { lampAuto = false; $('lamp-auto').checked = false; writePrefs({ lampAuto }); } // 亲手开关过，就以手动为准
  if (state.night !== next) { state.night = next; save(); }
  view?.setNight(lampOff());
  refreshAll();
};
$('lamp-auto').checked = lampAuto;
$('lamp-auto').onchange = (event) => {
  lampAuto = event.target.checked;
  writePrefs({ lampAuto });
  view?.setNight(lampOff());
  refreshAll();
  toast(lampAuto ? '灯光会跟着这里的时间亮起和暗下。' : '灯光改回手动。');
};
$('sound').onclick = () => setSound(!ambientAudio.isRunning);
$('fullscreen').hidden = !document.fullscreenEnabled;
$('fullscreen').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else if ($('aquarium').requestFullscreen) await $('aquarium').requestFullscreen();
    else toast('可以将网页添加到主屏幕，获得更沉浸的体验。');
  } catch { toast('此浏览器暂不支持全屏。'); }
};
$('camera-reset').onclick = () => {
  if (viewMode === '2d') { toast('2D 模式不需要相机操作。'); return; }
  view?.resetCamera?.();
  closeSettings();
};
/** 选了会改变画面的设置就收起菜单：手机上它正好盖着鱼缸，不收起来看不到变化。 */
function closeSettings() {
  if (!$('more-settings').open) return;
  $('more-settings').open = false;
  $('more-button').focus({ preventScroll: true });
}
$('toggle-2d').onclick = () => { closeSettings(); setRenderer(viewMode === '3d' ? '2d' : '3d', { remember: true }); };
$('retry-3d').onclick = () => {
  if (!supportsWebGL()) { toast('这个浏览器环境没有可用的 WebGL。'); return; }
  setRenderer('3d', { remember: true });
};
$('quality').onchange = (event) => {
  quality = ['auto','low','high'].includes(event.target.value) ? event.target.value : 'auto';
  writePrefs({ quality });
  view?.setQualityPolicy?.(quality);
  markInteraction();
  toast(({auto:'已启用自动省电，会按运行情况调整效果。',low:'已切到省电模式。',high:'已切到精致模式。'})[quality]);
};
$('mode-view').onclick = () => applyEditMode('view');
$('play-mode').onclick = () => {
  if (viewMode !== '3d') return;
  applyEditMode('view');
  const enabled = view?.setPlayMode?.(!view?.playMode);
  $('play-mode').setAttribute('aria-pressed', String(Boolean(enabled)));
  showTip(enabled ? '移动鼠标或按住水面轻轻滑动，小鱼会慢慢跟过来。' : '轻触水面打招呼，用「喂一点」或空格投食。');
};
$('mode-decor').onclick = () => {
  if (!canEditAquarium()) return;
  if (viewMode === '2d') { toast('布景编辑需要 3D 模式。'); return; }
  applyEditMode('decor');
};
$('decor-picker')?.addEventListener('change', event => { if (event.target.value && canEditAquarium()) selectDecor(event.target.value); });
$('decor-rotate').onclick = () => rotateDecor();
$('decor-scale-down').onclick = () => scaleDecor(-0.08);
$('decor-scale-up').onclick = () => scaleDecor(0.08);
$('decor-reshuffle').onclick = () => reshuffleSelectedDecor();
$('decor-delete').onclick = () => deleteSelectedDecor();
$('decor-undo').onclick = () => restoreFromUndo();
$('decor-confirm').onclick = () => confirmPendingDecor();
$('decor-cancel').onclick = () => cancelPendingDecor();

// 布景浮动工具条：动作转交给面板里的同名按钮，逻辑只有一份（面板在小屏上可能在折叠区）。
const FLOAT_ACTION_TARGETS = {
  rotate: 'decor-rotate',
  'scale-down': 'decor-scale-down',
  'scale-up': 'decor-scale-up',
  reshuffle: 'decor-reshuffle',
  undo: 'decor-undo',
  delete: 'decor-delete'
};
for (const btn of floatBar.querySelectorAll('[data-decor-action]')) {
  btn.onclick = () => {
    const target = $(FLOAT_ACTION_TARGETS[btn.dataset.decorAction]);
    if (target && !target.disabled) target.click();
  };
}
document.querySelectorAll('[data-decor-nudge]').forEach(button => {
  button.onclick = () => {
    if (!canEditAquarium()) return;
    const item = state.decor.find(d => d.id === selectedDecorId);
    if (!item) return;
    const [dx, dz] = button.dataset.decorNudge.split(',').map(Number);
    editDecor(updateDecor(state, item.id, { x: item.x + dx, z: item.z + dz }).state,item.id);
  };
});
$('float-confirm').onclick = () => {
  if (!canEditAquarium()) return;
  if (pendingDecorId) {
    if (!$('decor-confirm').disabled) $('decor-confirm').click();
    return;
  }
  save();
  applyEditMode('view');
  toast('布景已完成。');
};
$('float-cancel').onclick = () => $('decor-cancel').click();
$('detail-rename').onclick = () => openFishDialog(activeFishId);

// 键盘：Ctrl/⌘+Z 撤销布景编辑；Esc 退出布景选择
document.addEventListener('keydown', (event) => {
  if (event.target.closest?.('input, textarea, select, [contenteditable="true"], dialog[open]')) return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z' && editMode === 'decor') {
    event.preventDefault();
    restoreFromUndo();
  }
  if (event.key === 'Escape' && editMode === 'decor') applyEditMode('view');
});

// ------------------------------------------------------------------ 鱼：添加 / 改名
function openSpeciesPicker() {
  if (!canEditAquarium()) return;
  if (state.fish.length >= MAX_FISH) return;
  const box = $('species-options');
  box.replaceChildren();
  FISH_TYPES.forEach((type) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'species-card';
    btn.innerHTML = renderSpeciesPreview(type.id);
    const name = document.createElement('b');
    name.textContent = type.name;
    const note = document.createElement('small');
    note.textContent = type.note;
    btn.append(name, note);
    btn.onclick = () => previewFish(type.id);
    box.append(btn);
  });
  resetPicker();
  $('species-dialog').showModal();
}

function resetPicker(){
  adoption=null;
  $('adoption').hidden=true;
  $('species-options').hidden=false;
  $('species-random').hidden=false;
}
function previewFish(species){
  const fish=makeFish(state.fish.length,Date.now(),{species,taken:state.fish.map(f=>f.name)});
  adoption={fish,scope:engine.generation};
  $('species-options').hidden=true;
  $('species-random').hidden=true;
  $('adoption').hidden=false;
  $('new-fish-art').innerHTML=renderFishArtwork(fish);
  $('new-fish-name').textContent=fish.name+' · '+fishAppearance(fish).name;
  $('new-fish-note').textContent=temperament(fish).note+'。入缸后也可以给它改名。';
  $('adopt').focus();
}
$('species-random').onclick=()=>previewFish(FISH_TYPES[Math.floor(Math.random()*FISH_TYPES.length)].id);
$('choose-again').onclick=()=>{resetPicker();$('species-options').querySelector('button')?.focus();};
$('adopt').onclick=()=>{
  if(!adoption||adoption.scope!==engine.generation||!canEditAquarium()||state.fish.length>=MAX_FISH){
    $('species-dialog').close();toast('鱼缸已变化，请重新选择小鱼。');return;
  }
  const fish={...adoption.fish,born:Date.now()};
  adoption=null;
  $('species-dialog').close();
  clearNewFish();
  activeFishId=fish.id;
  applyState({...state,fish:[...state.fish,fish]});
  const saved=save();
  recentlyAdded={id:fish.id,name:fish.name,scope:engine.generation};
  $('undo-fish').hidden=false;
  undoFishTimer=setTimeout(clearNewFish,20000);
  view?.greetFish?.(fish.id);
  toast(saved?fish.name+' 游进了你的水世界。':'已经入缸，尚未保存。请先导出。');
};
$('undo-fish').onclick=()=>{
  const last=recentlyAdded;clearNewFish();
  if(!last||last.scope!==engine.generation||!canEditAquarium()||state.fish.length<=1)return;
  const fish=state.fish.find(f=>f.id===last.id);
  if(!fish||fish.meals||fish.name!==last.name||engine.pendingFeeds){toast('鱼缸已有新互动，已保留小鱼。');return;}
  if(activeFishId===last.id)activeFishId=null;
  applyState({...state,fish:state.fish.filter(f=>f.id!==last.id)});
  if(save())toast('已撤销这次添鱼。');
};

function openFishDialog(id) {
  const fish = state.fish.find((f) => f.id === id);
  if (!fish) return;
  activeFishId = fish.id;
  const a = fishAppearance(fish);
  const stage = describeStage(fish.growth);
  $('fish-title').textContent = fish.name;
  $('fish-info').textContent = `${a.name} · ${stage.name} · 陪伴第 ${Math.max(1, Math.floor(ageDays(fish.born) + 1))} 天 · 已吃 ${fish.meals} 口 · 成长 ${Math.round(fish.growth * 100)}%`;
  const input = $('fish-name');
  input.value = fish.name;
  $('fish-dialog').showModal();
  input.focus?.({ preventScroll: true });
  input.select?.();
}
function submitFishRename() {
  if (!canEditAquarium()) return;
  const fish = state.fish.find((f) => f.id === activeFishId);
  if (!fish) return;
  const input = $('fish-name');
  const nextName = input.value.trim().slice(0, 16);
  if (!nextName) {
    input.value = fish.name;
    input.focus?.({ preventScroll: true });
    input.select?.();
    toast('请输入一个名字，原名字没有改动。');
    return;
  }
  if (nextName === fish.name) {
    $('fish-dialog').close();
    return;
  }
  fish.name = nextName;
  applyState(state);
  save();
  $('fish-dialog').close();
  toast('名字记住啦。');
}
$('rename').onclick = () => submitFishRename();
$('fish-name').addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  submitFishRename();
});

// ------------------------------------------------------------------ 鱼缸背景
function ensureBackdropPresetsRendered() {
  const grid = $('backdrop-presets');
  if (!grid || grid.childElementCount) return;
  for (const preset of BACKDROP_PRESETS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'backdrop-card';
    btn.dataset.backdropPreset = preset.id;
    btn.setAttribute('aria-pressed', 'false');
    const preview = document.createElement('canvas');
    preview.className = 'backdrop-swatch';
    preview.width = 192;
    preview.height = 108;
    preview.setAttribute('aria-hidden', 'true');
    const pctx = preview.getContext('2d');
    if (pctx) paintPresetBackdrop(preset.id, pctx, preview.width, preview.height);
    const title = document.createElement('b');
    title.textContent = preset.name;
    const note = document.createElement('small');
    note.textContent = preset.note;
    btn.append(preview, title, note);
    btn.onclick = () => {
      applyBackdrop({ kind: 'preset', presetId: preset.id }, {
        statusText: `已换上「${preset.name}」背景。`,
        toastText: `鱼缸背景已换为「${preset.name}」。`
      });
    };
    grid.append(btn);
  }
}

function syncBackdropDialog(statusText) {
  const grid = $('backdrop-presets');
  if (grid) {
    for (const btn of grid.querySelectorAll('[data-backdrop-preset]')) {
      const active = backdropPref.kind === 'preset' && btn.dataset.backdropPreset === backdropPref.presetId;
      btn.setAttribute('aria-pressed', String(active));
    }
  }
  const customCard = $('backdrop-custom-card');
  const customThumb = $('backdrop-custom-thumb');
  const customName = $('backdrop-custom-name');
  if (customCard && customThumb && customName) {
    if (backdropPref.kind === 'custom') {
      customCard.hidden = false;
      customThumb.src = backdropPref.dataUrl;
      customName.textContent = backdropPref.name || '自定义图片';
    } else {
      customCard.hidden = true;
      customThumb.removeAttribute('src');
    }
  }
  const clearBtn = $('backdrop-clear');
  if (clearBtn) clearBtn.hidden = isDefaultBackdrop(backdropPref);
  const statusEl = $('backdrop-status');
  if (statusEl && statusText !== undefined) statusEl.textContent = statusText;
}

function applyBackdrop(nextPref, { statusText, toastText } = {}) {
  const normalized = normalizeBackdrop(nextPref);
  backdropPref = normalized;
  view?.setBackdrop?.(backdropPref);
  const saved = writeBackdropPref(backdropPref, storage);
  if (!saved.ok && normalized.kind === 'custom') {
    syncBackdropDialog(`已应用「${normalized.name}」；浏览器存储空间不足，刷新页面后会恢复默认水色。`);
    toast('已换上背景图片（本机空间不足，刷新后将恢复默认）。');
    return;
  }
  syncBackdropDialog(statusText ?? '');
  if (toastText) toast(toastText);
}

function openBackdropDialog() {
  if ($('more-settings')) $('more-settings').open = false;
  ensureBackdropPresetsRendered();
  const activeName = backdropPref.kind === 'custom'
    ? `当前使用自定义图片「${backdropPref.name || '自定义图片'}」。`
    : `当前使用「${BACKDROP_PRESETS.find((p) => p.id === backdropPref.presetId)?.name || '清浅水色'}」。`;
  syncBackdropDialog(activeName);
  $('backdrop-dialog')?.showModal();
}

$('backdrop-button')?.addEventListener('click', openBackdropDialog);
$('decor-backdrop-button')?.addEventListener('click', openBackdropDialog);
$('backdrop-close')?.addEventListener('click', () => $('backdrop-dialog')?.close());
$('backdrop-clear')?.addEventListener('click', () => {
  applyBackdrop(DEFAULT_BACKDROP, {
    statusText: '已恢复默认的「清浅水色」背景。',
    toastText: '鱼缸背景已恢复默认。'
  });
});
$('backdrop-upload')?.addEventListener('click', () => $('backdrop-file')?.click());
$('backdrop-file')?.addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  const uploadBtn = $('backdrop-upload');
  const statusEl = $('backdrop-status');
  if (uploadBtn) uploadBtn.disabled = true;
  if (statusEl) statusEl.textContent = '正在准备图片…';
  try {
    const custom = await prepareCustomBackdrop(file);
    applyBackdrop(custom, {
      statusText: `已换上「${custom.name}」背景，仅保存在本机浏览器。`,
      toastText: '鱼缸背景图片已换好。'
    });
  } catch (error) {
    const message = error?.message || '这张图片暂时无法作为鱼缸背景，请换一张试试。';
    if (statusEl) statusEl.textContent = message;
    toast(message);
  } finally {
    if (uploadBtn) uploadBtn.disabled = false;
    event.target.value = '';
  }
});

// ------------------------------------------------------------------ 存档面板
function showSaveProblem(){
  const alert=$('persistence-warning');
  const issue=engine.isCloud?'':store.guestIssue;
  alert.textContent=issue==='unreadable'?'旧存档无法读取，已保护原件。请从「更多 → 存档与恢复」导出原件或恢复备份。':
    issue==='changed'?'另一页已保存新进度，本页暂停保存。请在「存档与恢复」导出本页或打开最新存档。':
    '本机保存未完成。请保留这一页，在「更多 → 存档与恢复」导出备份。';
  alert.hidden=false;
  $('save-status').textContent=issue==='changed'||issue==='unreadable'?'已暂停保存':'本机保存未完成';
  observationUI?.setActive(false);
}
function exportSave(raw, label){
  const url=URL.createObjectURL(new Blob([raw],{type:'application/json'}));
  const link=document.createElement('a');
  link.href=url;
  link.download='mofish-'+label+'-'+new Date().toISOString().slice(0,10)+'.json';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function refreshRescue(){
  const rows=store.guestBackups();
  const issue=store.guestIssue;
  $('guest-rescue').hidden=Boolean(engine.session||engine.isCloud||(!['changed','unreadable'].includes(issue)&&!rows.length));
  $('original-save').hidden=issue!=='unreadable';
  $('open-latest').hidden=issue!=='changed';
  $('rescue-message').textContent=issue==='unreadable'?'原件未被覆盖。可导出原件，再导入一份可读存档。':
    issue==='changed'?'请先导出本页想保留的内容，再打开最新存档。':'导入前的原件保留在本机。';
  const list=$('guest-copies');list.replaceChildren();
  for(const row of rows){
    const button=document.createElement('button');
    button.className='link-button';button.type='button';
    button.textContent='导出 '+new Date(row.stamp).toLocaleString('zh-CN')+(row.state?' · '+row.state.fish.length+' 条鱼':' · 原件');
    const line=document.createElement('div');
    const remove=document.createElement('button');
    remove.type='button';
    remove.className='link-button danger';
    remove.textContent='移除';
    remove.setAttribute('aria-label','移除这份备份 '+new Date(row.stamp).toLocaleString('zh-CN'));
    button.onclick=()=>{if(!engine.session)exportSave(row.raw,'backup');};
    remove.onclick=()=>{
      if(engine.session||!confirm('只移除这份旧备份，当前鱼缸不会变化。请确认已另存需要的原件。'))return;
      if(!store.removeGuestBackup(row.key,row.raw))toast('备份已变化或暂时无法移除。');
      refreshRescue();
    };
    line.append(button,remove);
    list.append(line);
  }
}
async function refreshDurability() {
  const node = $('durable-status');
  if (location.protocol === 'file:') { node.hidden = true; return; }
  const cloud = Boolean(engine.isCloud);
  node.textContent = describeDurability({ cloud, ...await readDurability({ request: !cloud }) });
  node.hidden = false;
}
$('storage-button').onclick=()=>{ $('more-settings').open=false;refreshRescue();$('storage-dialog').showModal();refreshDurability(); };
$('original-save').onclick=()=>{if(!engine.session&&store.guestOriginal!=null)exportSave(store.guestOriginal,'original');};
$('open-latest').onclick=()=>{
  if(engine.session || !confirm('将打开另一页保存的鱼缸，本页未保存的改动会丢失。继续吗？'))return;
  location.reload();
};
$('export').onclick=()=>{
  if(!engine.session && !engine.isCloud && store.guestIssue==='unreadable')return exportSave(store.guestOriginal,'original');
  exportSave(JSON.stringify(committedState(),null,2),'aquarium');
  toast('已导出当前鱼缸。');
};
window.addEventListener('storage',event=>{
  if((event.key===null||event.key===keys.guest())&&guestStateActive&&!engine.session&&store.checkGuest()){
    showSaveProblem();refreshAll();
    if($('storage-dialog').open)refreshRescue();
  }
});
$('import').onclick = () => $('import-file').click();
$('import-file').onchange = async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  if (engine.isShared || engine.openingPersonal || (engine.session && engine.canEdit === false)) { toast('请先导出备份，退出账号后可在游客模式导入旧存档。'); event.target.value=''; return; }
  const generation = engine.generation;
  try {
    if (file.size > 400000) throw new Error('too large');
    const next = validate(JSON.parse(await file.text()));
    // Reading a file yields to login/logout and aquarium switches. Never apply
    // an import authorized for a previous identity to the new aquarium.
    if (generation !== engine.generation || engine.isShared) {
      toast('账号或鱼缸已变化，请在当前鱼缸重新选择存档。');
      return;
    }
    if (!confirm('导入将替换当前鱼缸。确认已经备份，并继续导入吗？')) return;
    if (audioCtx) await audioCtx.suspend();
    if (generation !== engine.generation || engine.isShared) {
      toast('账号或鱼缸已变化，请在当前鱼缸重新选择存档。');
      return;
    }
    if (!engine.isCloud) {
      catchUp(next);
      if (!store.writeGuest(next,{replace:true})) {
        showSaveProblem();
        toast('无法安全备份或另一页已有更新，已保留原缸。');
        return;
      }
      guestGrowthClock.reset(next);
    }
    photoUI?.clear();
    clearNewFish(); activeFishId=null;
    selectedDecorId = null;
    pendingDecorId = null;
    undoStack.clear();
    applyState(next);
    const persisted = save();
    toast(persisted ? '鱼缸已搬过来，小鱼也都在。' : '已导入，但无法自动保存，请保留导出的存档。');
  } catch {
    toast('这份存档无法读取，请选择 MoFish 导出的 JSON 文件。');
  } finally {
    event.target.value = '';
  }
};

// ------------------------------------------------------------------ 账号界面
accountUI = createAccountUI({
  auth: stack.auth,
  engine,
  store,
  config,
  onSessionChange: () => {
    photoUI?.clear(); observationUI?.setActive(false);
    if (!engine.isCloud && !engine.session) {
      const guest = store.openGuest() || initial();
      catchUp(guest);
      guestGrowthClock.reset(guest);
      guestStateActive = true;
      applyState(guest);
      if (store.guestIssue) showSaveProblem();
      else $('persistence-warning').hidden=true;
    }
    undoStack.clear();
    selectedDecorId = null;
    pendingDecorId = null;
    activeFishId = null;
    refreshAll();
  }
});

if (collaborationEnabled) sharingUI = createSharingUI({button:$('sharing-button'),controller:{
  context:collaboration.context,
  listAquariums:sharingApi.listAquariums, openAquarium:collaboration.openAquarium, goPersonal:()=>collaboration.goPersonal(),
  listMembers:sharingApi.listMembers,listInvites:sharingApi.listInvites,createInvite:sharingApi.createInvite,
  revokeInvite:sharingApi.revokeInvite,setMemberRole:sharingApi.setMemberRole,removeMember:sharingApi.removeMember,
  acceptInvite:sharingApi.acceptInvite,leaveAquarium:sharingApi.leaveAquarium
},onNotice:toast});
$('return-personal').onclick=()=>collaboration.goPersonal().then(r=>{if(!r.ok)toast(r.error||'请先处理未同步改动。');});

const callback = parseAuthCallback({ hash: location.hash, search: location.search });
if (callback.kind !== 'none') {
  try { history.replaceState(null, '', location.pathname); } catch { /* 忽略 */ }
  accountUI.handleCallback(callback).catch(() => toast('链接处理失败，请重新申请邮件。'));
}

if (config.mode === 'ready' && callback.kind !== 'session') {
  stack.auth.getSession().then(async (restored) => {
    if (restored.ok) await engine.setSession(restored.session);
    else if (restored.session) await engine.setSession(restored.session);
    else if (restored.reason === 'invalid_grant') accountUI.setNotice('登录状态已失效，请重新登录。', 'warn');
  }).catch(() => {});
}

// ------------------------------------------------------------------ 生命周期
function startViews() {
  const preferred = prefs.renderer === '2d' ? '2d' : '3d';
  if (preferred === '3d' && !supportsWebGL()) {
    toast('这台设备没有可用的 WebGL，已用 2D 模式打开鱼缸。');
    setRenderer('2d', { silent: true });
    return;
  }
  setRenderer(preferred, { silent: true });
}

$('quality').value = quality;
refreshAll();
updateRendererChrome();
// 3D 初始化（编译着色器）放到下一帧：先把界面、账号回调与同步请求跑起来，
// 避免低端设备/软件渲染下首屏被 WebGL 初始化卡住。
requestAnimationFrame(() => startViews());

setTimeout(noteAnniversary, 9000);
setTimeout(noteKeepsake, 20000);
if (loadWarning) showSaveProblem();
else if (absent > 0.1) toast(`欢迎回来！离开的 ${Math.round(absent * 10) / 10} 小时里，小鱼又长大了一点。`);

// 前台每15秒结算游客成长并存本机；账号仅落盘实质变更，不触发上传。
setInterval(() => {
  // Guest time advances while watching too, even with no clicks or food.
  // Cloud growth remains server-authoritative and uploads only real edits.
  if (!document.hidden && (!engine.isCloud || hasLocalChanges())) persistLocal();
  if (!document.hidden && lampAuto && $('aquarium').dataset.night !== String(lampOff())) { view?.setNight(lampOff()); refreshAll(); }
  // 登录后的成长由云端结算。一直开着看的人半小时也对一次，不必离开再回来才看见小鱼长大。
  if (!document.hidden && engine.isCloud && performance.now() - lastCloudCheck > 30 * 60000) requestForegroundSync('watching');
}, 15000);

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    hiddenAt = performance.now();
    save({ silent: true });
    applyRuntimeActivity();
    if (engine.isCloud) engine.flush({ reason: 'hidden', keepalive: true }).catch(() => {});
    ambientAudio.suspendForBackground();
  } else {
    const away = hiddenAt ? performance.now() - hiddenAt : 0;
    if (away > 60000) awayUntil = performance.now() + 6000;
    applyRuntimeActivity();
    recover3D();
    if (lampAuto) view?.setNight(lampOff());
    if (away > 300000) setTimeout(() => view?.welcome?.(), 900); // 离开一阵再回来，熟悉的鱼会游过来看你
    if (engine.isCloud || engine.openingPersonal) requestForegroundSync('visible');
    else persistLocal();
    ambientAudio.resumeFromBackground().then(refreshAll).catch(() => {});
    refreshAll();
  }
});

window.addEventListener('focus', () => {
  if (!document.hidden && (engine.isCloud || engine.openingPersonal)) requestForegroundSync('focus');
});
window.addEventListener('pagehide', () => {
  photoUI?.clear();
  if (engine.isCloud) {
    engine.persistLocal();
    engine.flush({ reason: 'pagehide', keepalive: true }).catch(() => {});
  } else save({ silent: true });
});
window.addEventListener('online', () => { requestForegroundSync('online'); refreshAll(); });
window.addEventListener('offline', () => { engine.handleOffline(); refreshAll(); });

if ('ResizeObserver' in window) {
  resizeObserver = new ResizeObserver(() => view?.resize?.());
  resizeObserver.observe(canvas);
}

// Coalesce visible/focus/online events from one foreground transition.
let foregroundSyncTimer = null;
let lastCloudCheck = performance.now();
function requestForegroundSync(reason) {
  if (foregroundSyncTimer !== null) return;
  foregroundSyncTimer = setTimeout(() => {
    foregroundSyncTimer = null;
    if (navigator.onLine === false || document.hidden || (!engine.isCloud && !engine.openingPersonal)) return;
    lastCloudCheck = performance.now();
    if (reason === 'online') engine.handleOnline();
    else engine.syncNow({reason:'foreground'}).catch(() => {});
  }, 200);
}
if ('IntersectionObserver' in window) {
  visibilityObserver = new IntersectionObserver(entries => {
    stageVisible = entries.some(entry => entry.isIntersecting);
    applyRuntimeActivity();
  }, {threshold:0.01});
  visibilityObserver.observe(canvas);
}
$('aquarium').addEventListener('pointerdown', markInteraction, {passive:true});
$('aquarium').addEventListener('pointermove', event => { if (event.buttons || view?.playMode) markInteraction(); }, {passive:true});
$('aquarium').addEventListener('keydown', markInteraction);

document.addEventListener('pointerdown', event => { const menu=$('more-settings'); if(menu?.open && !menu.contains(event.target)) menu.open=false; });
document.addEventListener('keydown', event => { if(event.key==='Escape' && $('more-settings')?.open && !document.querySelector('dialog[open]')) { $('more-settings').open=false; $('more-button').focus(); event.preventDefault(); } });
document.addEventListener('fullscreenchange', applyRuntimeActivity);

function reportBuild() { (navigator.serviceWorker?.controller || serviceWorkerRegistration?.active)?.postMessage({type:'MOFISH_BUILD_STATUS',entry:BUILD_ENTRY}); }
function showUpdate() {
  updateAvailable = Boolean(navigator.serviceWorker?.controller && serviceWorkerRegistration?.waiting);
  if (!$('update-banner')) return;
  $('update-banner').hidden = !updateAvailable;
  $('update-copy').textContent = '有新的测试版本。当前改动保存后，可以更新。';
}
if ('serviceWorker' in navigator && location.protocol!=='file:') {
  navigator.serviceWorker.addEventListener('message', event => {
    if (event.data?.type === 'MOFISH_BUILD_QUERY') reportBuild();
    if (event.data?.type === 'MOFISH_SHELL_CACHED') {
      $('offline-status').textContent = event.data.entry === BUILD_ENTRY
        ? '当前版本的离线 2D 资源已就绪；使用过的 3D 将另外缓存。'
        : '离线缓存属于另一构建，请完成更新后再离线使用。';
      if (event.data.entry === BUILD_ENTRY) cacheUsedRenderer();
    }
    if (event.data?.type === 'MOFISH_3D_CACHED' && event.data.entry === BUILD_ENTRY) $('offline-status').textContent = '2D 与已用过的 3D 资源均已就绪，可离线打开。';
  });
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    reportBuild();
    showUpdate();
    if (updateRequested) location.reload();
  });
  navigator.serviceWorker.register('./sw.js').then(async registration => {
    serviceWorkerRegistration = registration;
    showUpdate();
    registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      worker?.addEventListener('statechange', () => { if (['installed', 'activated', 'redundant'].includes(worker.state)) showUpdate(); });
    });
    await navigator.serviceWorker.ready;
    $('offline-status').textContent = '正在核对当前版本的离线资源；首次准备需要联网。';
    reportBuild(); cacheUsedRenderer();
    registration.update().catch(() => {});
  }).catch(() => { $('offline-status').textContent = '离线资源暂未就绪，请联网使用。'; });
} else $('offline-status').textContent = location.protocol==='file:'
  ? '本机体验版可直接离线打开。换设备前请导出存档。'
  : '此浏览器不支持离线缓存，请联网使用。';
$('update-button')?.addEventListener('click', async () => {
  if (!serviceWorkerRegistration?.waiting || updateInProgress) return;
  const generation = engine.generation;
  const wasInert = document.body.inert;
  const previousFocus = document.activeElement;
  $('update-button').disabled = true;
  try {
    if (pendingDecorId) throw new Error('请先确认或取消当前造景，再更新版本。');
    updateInProgress = true;
    document.body.inert = true;
    $('update-copy').textContent = '正在保存并核对当前鱼缸，请稍候…';
    $('update-banner').setAttribute('aria-busy','true');
    // A clean, superseded guest page can update without writing anything.
    // A failed local edit, a drag, or an unreadable newer save still blocks it.
    const cleanStaleGuest = guestStateActive && !engine.session && !engine.isCloud &&
      !dragOrigin && store.checkGuest()==='changed' && !hasLocalChanges() && Boolean(store.readGuest());
    if (!cleanStaleGuest && !persistLocal()) throw new Error('本机保存未完成，请先导出备份。');
    if (engine.isCloud) await engine.flush({reason:'app-update'});
    if (generation !== engine.generation) throw new Error('账号或鱼缸已变化，请确认当前内容后重新更新。');
    const snap = engine.snapshot;
    if (snap?.dirty || snap?.conflict || engine.isDirty || Number(engine.pendingFeeds || 0) > 0) throw new Error('还有未同步改动，请先完成同步或处理冲突后更新。');
    updateRequested = true;
    await new Promise((resolve,reject) => {
      const changed = () => { clearTimeout(timer); resolve(); };
      const timer = setTimeout(() => {
        navigator.serviceWorker.removeEventListener('controllerchange',changed);
        reject(new Error('更新尚未完成，请稍后重试；当前鱼缸继续保留。'));
      },15000);
      navigator.serviceWorker.addEventListener('controllerchange',changed,{once:true});
      serviceWorkerRegistration.waiting.postMessage({type:'MOFISH_USE_UPDATE'});
    });
  } catch (error) { updateRequested = false; toast(error.message || '更新暂未完成，当前鱼缸继续保留。'); }
  finally {
    updateInProgress = false;
    document.body.inert = wasInert;
    $('update-button').disabled = false;
    $('update-banner').removeAttribute('aria-busy');
    showUpdate(); refreshAll();
    if (!updateRequested && previousFocus?.isConnected) previousFocus.focus();
  }
});
if ($('app-version')) { $('app-version').textContent = `V${APP_VERSION.replace(/\.0$/, '')} 测试版`; $('app-version').title = `${APP_VERSION} · ${SOURCE_SHA.slice(0,12)}`; }
for (const note of document.querySelectorAll('[data-qa-note]')) note.hidden = !collaborationEnabled;

// 供端到端测试与排障使用的只读探针（不暴露修改能力）。
window.__mofish = {
  get state() { return cloneState(state); },
  get renderer() { return viewMode; },
  get backdrop() { return backdropPref.kind === 'custom' ? 'custom' : backdropPref.presetId; },
  get lightingMix() { return view?.lightingMix ?? null; },
  get cameraInfo() { return view?.cameraInfo ?? null; },
  get framing(){return lens;},
  get observing() { return Boolean(observationUI?.active); },
  get quality() { return quality; },
  get editMode() { return editMode; },
  get selectedDecor() { return selectedDecorId; },
  get selectionFeedback() { return view?.selectionFeedback || null; },
  get pendingFeeds() { return engine.pendingFeeds; },
  get version() { return STATE_VERSION; },
  get decorCounts() {
    return state.decor.reduce((acc, d) => { acc[d.kind] = (acc[d.kind] || 0) + 1; return acc; }, {});
  },
  get bootMs() { return Math.round(bootAt); },
  get renderInfo() { return view?.rendererInfo || null; },
  get playMode() { return Boolean(view?.playMode); },
  get motionInfo() { return view?.motionInfo || null; },
  get resourceInfo() { return view?.resourceInfo || null; },
  get performanceInfo() { return view?.performanceInfo || null; },
  get appVersion() { return APP_VERSION; },
  get sourceSha() { return SOURCE_SHA; },
  get updateAvailable() { return updateAvailable; }
};
