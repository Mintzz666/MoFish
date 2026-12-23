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
  fishAppearance, temperament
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
import { createPanel } from './ui/panel.js';
import { createContextMenu } from './ui/context-menu.js';
import { createDecorLibrary } from './ui/decor-library.js';
import { describeFishType, renderFishArtwork, renderSpeciesPreview } from './ui/fish-art.js';
import {
  BACKDROP_PRESETS, DEFAULT_BACKDROP, isDefaultBackdrop, normalizeBackdrop,
  paintPresetBackdrop, prepareCustomBackdrop, readBackdropPref, writeBackdropPref
} from './aquarium/backdrop.js';
import { roomColor } from './aquarium/scene-palette.js';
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
const APP_VERSION = typeof __MOFISH_VERSION__ === 'string' ? __MOFISH_VERSION__ : '0.3.1';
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
let quality = ['auto','low','high'].includes(prefs.quality) ? prefs.quality : 'auto';
// 「灯光跟随时间」只改变这台设备看到的光，不改动存档里（共养时大家共用）的昼夜。
let lampAuto = prefs.lampAuto === true;
const lampOff = () => lampAuto ? isLampOff() : state.night;
let stageVisible = true;
let rendererUsed3d = false;
let offlineCache = null;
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
/** tank：自己拖、自己缩放的整窗；close：静静看时稍近一点；fish：跟着一条鱼。 */
function setLens(mode) {
  lens = mode;
  view?.frameView?.(lens,activeFishId);
  document.body.dataset.lens=lens;
  $('lens').hidden=!observationUI?.active;
  $('lens').textContent=lens==='tank'?'近一点':lens==='fish'?'不跟了':'看整缸';
}
function clearNewFish(){
  recentlyAdded=null;
  clearTimeout(undoFishTimer);
  $('undo-fish').hidden=true;
}
function targetFood(enabled) {
  const next=Boolean(enabled&&canEditAquarium()&&editMode==='view'&&!observationUI?.active);
  if(next===feedPoint&&!next)return;
  feedPoint=next;
  $('aim-feed').setAttribute('aria-pressed',String(feedPoint));
  canvas.classList.toggle('aiming',feedPoint);
  if(feedPoint) {
    setPlay(false);
    showTip('点一下想撒食的地方。');
  } else hideTip();
}
function placeFood(x,y){
  if(!feedPoint)return false;
  targetFood(false);
  if(canEditAquarium())view?.feedAt?.(x,y);
  return true;
}
/** 逗鱼：小鱼跟着指针走。再按一次、布景或静静看时结束。 */
function setPlay(on) {
  const active=Boolean(view?.setPlayMode?.(on));
  $('play-mode').setAttribute('aria-pressed',String(active));
  return active;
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
let decorLibrary = null;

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
  showNameTag(null);
  next.setAttribute('aria-label', canvas.getAttribute('aria-label') || '鱼缸');
  canvas.replaceWith(next);
  canvas = next;
  resizeObserver?.disconnect();
  resizeObserver?.observe(canvas);
  resizeObserver?.observe($('toolbar'));
  resizeObserver?.observe($('panel'));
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
      air: airHeight,
      onContext: openContextMenu,
      onTag: showNameTag, onSurface: floatToolbar,
      onFeed: afterFeed
    });
  }
  return createView3D({
    canvas,
    quality,
    night: lampOff(),
    backdrop: backdropPref,
    reduceMotion,
    canFeed: canEditAquarium, placeFood,
    air: airHeight,
    onContext: openContextMenu,
    onTag: showNameTag, onSurface: floatToolbar,
    onEat: (fishId) => handleEat(fishId),
    onPickFish: (id) => selectFish(id),
    onPickDecor: (id) => {
      if (editMode !== 'decor') return;
      if (id) selectDecor(id);
      else if (!pendingDecorId) deselectDecor(); // 待放置的素材保留选中，交给「放在这里」或「取消」。
    },
    onDecorMove: (id, transform, commit) => moveDecorFromView(id, transform, commit),
    onDecorCancel: cancelDrag,
    onDecorCommit: (id, transform) => moveDecorFromView(id, transform, true),
    onFeed: afterFeed,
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
  setLens(lens === 'fish' ? 'tank' : lens);
  makeRoom();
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
  if (rendererUsed3d && offlineCache?.stage === 'shell') {
    offlineCache.stage = 'checking3d';
    offlineCache.worker.postMessage({type:'MOFISH_CACHE_3D'});
  }
}
function markInteraction() { view?.notifyInteraction?.(); }

function updateRendererChrome() {
  const is2d = viewMode === '2d';
  $('toggle-2d').setAttribute('aria-pressed', String(is2d));
  $('toggle-2d').textContent = is2d ? '换回立体画面' : '换成平面画面';
  $('toggle-2d').setAttribute('title', is2d ? '立体画面可以布景、转动视角' : '平面画面更省电；布景需要立体画面');
  $('renderer-note').hidden = !is2d;
  $('renderer-note').textContent = is2d ? '正在使用平面画面' : '';
  $('retry-3d').hidden = !is2d;
  $('quality').disabled = false; // Frame pacing and resolution apply to 2D too.
  $('play-mode').setAttribute('aria-pressed', String(Boolean(view?.playMode)));
  refreshDecorAccess();
  canvas.setAttribute('aria-label', is2d ? '鱼缸：点水面看涟漪，点鱼查看成长；喂食按钮或空格投食，布景请换回立体画面' : '鱼缸：点水面打招呼，喂食按钮或空格投食；布景时可拖动造景');
}
function refreshDecorAccess() {
  const blocked = !canEditAquarium() || viewMode === '2d';
  for (const id of ['mode-decor', 'mode-decor-phone']) {
    $(id).disabled = blocked;
    $(id).title = viewMode === '2d' ? '布景需要立体画面' : '布景（B）';
  }
}

/** 工具栏有多高，水面就画在它下面多低。 */
function airHeight() { return $('toolbar').offsetHeight || 52; }

function applyEditMode(next) {
  // 新造景仅在点「放在这里」时提交。
  if (next === 'view' && pendingDecorId && state.decor.some(item => item.id === pendingDecorId) && canEditAquarium()) {
    cancelPendingDecor();
    toast('已取消还没放下的造景。');
  }
  if(feedPoint)targetFood(false);
  const wasDecor = editMode === 'decor';
  editMode = next;
  $('aquarium').dataset.mode = next;
  for (const id of ['mode-decor', 'mode-decor-phone']) $(id).setAttribute('aria-pressed', String(next === 'decor'));
  view?.setMode?.(next);
  setPlay(false);
  if (next === 'view') {
    selectedDecorId = null;
    pendingDecorId = null;
    view?.selectDecor?.(null);
  }
  if (next === 'decor' && !wasDecor) {
    observationUI?.setActive(false);
    hideTip();
    // 电脑上素材就放在旁边；手机上先让出画面，需要时再从底部拉起来
    if (panel.isPhone) panel.close({ restore: false }); else panel.show('decor');
    prepareThumbnails();
    if (!panel.isPhone || state.decor.length) showTip(panel.isPhone ? '拖动水草和石头换位置，点「素材」添新的。' : '点左边的素材放进水里，或者直接拖动水里的造景。');
  } else if (wasDecor && next === 'view') {
    if (!panel.isPhone && panelWanted) panel.show('list'); else panel.close();
    hideTip();
  }
  refreshPanels();
}

let tipTimer;
/** 提示只停留几秒，不长期盖在水景上；定点投喂这种「正在进行」的提示会一直留着。 */
function showTip(text) {
  const tip = $('tank-tip');
  tip.textContent = text;
  tip.classList.remove('is-quiet');
  clearTimeout(tipTimer);
  tipTimer = setTimeout(() => { if (!feedPoint) hideTip(); }, 5200);
}
function hideTip() { clearTimeout(tipTimer); $('tank-tip').classList.add('is-quiet'); }

/** 撒完食：先让人看鱼。前几次顺带告诉一声，可以自己挑地方。 */
function afterFeed({ source } = {}) {
  const told = readPrefs().feedHint || 0;
  if (source === 'point' || told >= 2) { hideTip(); return; }
  writePrefs({ feedHint: told + 1 });
  showTip(matchMedia('(pointer: coarse)').matches ? '想喂在别处，长按那里就行。' : '想喂在别处，在那里点右键就行。');
}

// ------------------------------------------------------------------ 侧栏、名牌与右键菜单
// 宽屏上小鱼列表默认就在旁边；收起过一次就记住。
let panelWanted = innerWidth >= 1100 && readPrefs().panel !== false;
const panel = createPanel({
  onChange: ({ open, page }) => {
    $('panel-button').setAttribute('aria-label', open ? '收起小鱼列表' : '显示小鱼列表');
    if (!open || page !== 'fish') { if (activeFishId && editMode === 'view') { activeFishId = null; refreshFishList(); } }
    if (!open && editMode === 'view') view?.spotlight?.(null);
    makeRoom();
  }
});
/** 手机上抽屉升起来，镜头就往上让一让，正在看的那条鱼留在露出来的水里。 */
function makeRoom() {
  const drawer = panel?.open && panel.isPhone && !observationUI?.active;
  const covered = drawer ? $('panel').offsetHeight / Math.max(1, innerHeight) : 0;
  view?.makeRoom?.(covered, panel?.page === 'fish' ? activeFishId : null);
}
function togglePanel() {
  if (editMode === 'decor') { panel.toggle('decor'); return; }
  if (observationUI?.active) {
    // 静静看暂时藏起面板。即使进来前列表已开，按 S 也应该看到它。
    observationUI.setActive(false);
    panel.show('list', { focus: true });
  } else panel.toggle('list');
  if (!panel.isPhone) { panelWanted = panel.open; writePrefs({ panel: panelWanted }); }
}

/** 指针停在鱼上，或刚从列表里点到它时，名字浮在它头顶。 */
let taggedFish = null;
/** 画面拉近或托起、水面移出窗口时，工具栏浮在水上：垫一层薄薄的空气色，字才看得清。 */
function floatToolbar(floating) { $('toolbar').classList.toggle('is-floating', floating); }
function showNameTag(id, x = 0, y = 0) {
  const tag = $('name-tag');
  if (id !== taggedFish) {
    taggedFish = id;
    const fish = id && state.fish.find((f) => f.id === id);
    tag.hidden = !fish;
    if (fish) tag.textContent = fish.name;
    canvas.classList.toggle('over-fish', Boolean(fish) && editMode === 'view' && !feedPoint);
  }
  if (id) tag.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) translate(-50%, -100%)`;
}

const contextMenu = createContextMenu();
/** 点在哪里，菜单里就是对那里能做的事。每一项都能在别处找到，这里只是近路。 */
function openContextMenu({ kind, id, u, v, x, y }) {
  if (switchingRenderer || document.querySelector('dialog[open]')) return;
  closeSettings({ focus: false });
  const editable = canEditAquarium(), items = [];
  const fish = kind === 'fish' && state.fish.find((f) => f.id === id);
  const decor = kind === 'decor' && state.decor.find((d) => d.id === id);
  if (editMode === 'decor') {
    if (!decor) return;
    selectDecor(id);
    items.push({ label: '换个造型', run: reshuffleSelectedDecor }, { label: '转个方向', run: rotateDecor }, '-', { label: '移走', danger: true, disabled: id === pendingDecorId, run: deleteSelectedDecor });
    contextMenu.open(x, y, items);
    return;
  }
  if (fish) {
    // 静静看时直接点鱼只切换跟随对象，明确选「看看」或「改名」才打开近况。
    const inspect = () => { observationUI.setActive(false); selectFish(id); };
    items.push(
      { label: `看看${fish.name}`, run: inspect },
      { label: '跟着它', run: () => followFish(id) },
      { label: '改名', disabled: !editable, run: () => { inspect(); openFishDialog(id); } },
      '-'
    );
  }
  if (decor) items.push({ label: '调整它', disabled: !editable || viewMode === '2d', run: () => selectDecor(id) }, '-');
  items.push(
    { label: '在这里喂食', disabled: !editable, run: () => view?.feedAt?.(u, v) },
    { label: '拍照', hint: 'P', run: () => photoUI.open() },
    { label: observationUI?.active ? '退出静静看' : '静静看', hint: 'H', run: () => observationUI.setActive(!observationUI.active) },
    { label: lampOff() ? '开灯' : '关灯', hint: 'L', disabled: !editable, run: () => $('night').click() }
  );
  contextMenu.open(x, y, items);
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
  contextMenu.close();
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
  $('room-label').textContent = ctx?.isShared && ctx.role !== 'owner' ? `朋友的水下花园 · ${names[ctx.role] || '正在连接'}` : '我的水下花园';
  $('collaboration-banner').hidden = !ctx?.isShared || ctx.role === 'owner';
  $('collaboration-copy').textContent = ctx?.role === 'viewer' ? '你正在安静观赏朋友的鱼缸，鱼儿和造景会随伙伴的更新而变化。' : '和伙伴一起照看。不同物件的改动会合并，同一物件有分歧时保留两份。';
  const signature = JSON.stringify([ctx?.user?.id,ctx?.aquariumId,ctx?.role,ctx?.isShared]);
  if (signature !== sharedSignature) { sharedSignature=signature; sharingUI?.render(); }
  const readonly = !canEditAquarium();
  $('aim-feed').disabled=readonly;
  if(readonly&&feedPoint)targetFood(false);
  $('aquarium').dataset.readonly = String(Boolean(readonly));
  for (const id of ['feed','night','detail-rename','fish-name']) $(id).disabled = readonly;
  $('import').disabled = Boolean(ctx?.isShared || engine.openingPersonal || (engine.session && !engine.canEdit));
  $('import').title = ctx?.isShared ? '协作存档不能整缸覆盖；可先导出备份，退出账号后在游客模式导入。' : '';
  const importNote=$('import-note');
  if(importNote)importNote.textContent=ctx?.isShared ? '为保护伙伴的改动，云端协作存档不接受整缸导入。请先导出备份；需要查看旧存档时，退出账号后在游客模式导入。' : '导入会替换当前鱼缸，请先导出备份。旧版存档会自动升级，鱼的名字、成长和喂食记录都会保留。';
  if (readonly && editMode !== 'view') applyEditMode('view');
  refreshDecorAccess();
  // 选鱼时伙伴也能改权限或占用最后一个位置。只更新确认按钮，别重抽眼前的鱼。
  if ($('species-dialog').open) refreshAdoptionAccess();
}

function refreshAdoptionAccess() {
  const full = state.fish.length >= MAX_FISH;
  $('adopt').disabled = full || !canEditAquarium() || !adoption || adoption.scope !== engine.generation;
  $('adopt').textContent = full ? '鱼缸住满了' : '请它入缸';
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
const fedUpHint = new Set(); // 吃饱了每条鱼只提一次，不每一口都弹字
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
    refreshPanels();
    return;
  }
  const result = eat(fish, Date.now());
  save({ silent: true });
  if (!result.credited && !fedUpHint.has(fish.id)) { fedUpHint.add(fish.id); showTip(`${fish.name}今天已经吃饱了，还是很开心。`); }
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
    toast('已撤销。');
  } catch { refreshDecorPanel();toast('这件造景已变化或没有空位，已保留当前布置。'); }
}

function selectDecor(id) {
  if (!canEditAquarium()) return;
  if (pendingDecorId && pendingDecorId !== id) cancelPendingDecor();
  selectedDecorId = id;
  if (pendingDecorId !== id) pendingDecorId = null;
  applyEditMode('decor');
  hideTip(); // 已经会选了，提示别再挡着水里的东西
  view?.selectDecor?.(id);
  refreshDecorPanel();
}
/** 放开手上选中的这件，回到素材页。还没放下的先取消。 */
function deselectDecor() {
  if (pendingDecorId) cancelPendingDecor();
  selectedDecorId = null;
  view?.selectDecor?.(null);
  refreshDecorPanel();
}

function addDecorObject(kind, typeId = null) {
  if (!canEditAquarium()) return;
  if (viewMode === '2d') { toast('布景需要立体画面，请先换回立体。'); return; }
  if (pendingDecorId) { // 还没放下就又挑了一件：同类的直接换成新款式，不同类的先收回手上这件
    const held = state.decor.find((d) => d.id === pendingDecorId);
    if (held?.kind === kind && typeId) { changeSelectedDecorType(typeId); return; }
    cancelPendingDecor();
  }
  const types = KIND_META[kind].types;
  const type = types.find((t) => t.id === typeId) || types[Math.floor(Math.random() * types.length)];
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
    if (panel.isPhone) panel.close({ restore: false }); // 手机上素材盖着鱼缸，挑好就让开
    showTip('拖到喜欢的位置，再点「放在这里」。');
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
}

function changeSelectedDecorType(typeId) {
  if (!canEditAquarium()) return;
  const item = state.decor.find((d) => d.id === selectedDecorId);
  if (!item || item.type === typeId) return;
  const { state: next } = changeDecorType(state, item.id, typeId);
  editDecor(next,item.id);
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
  toast('已经移走了，按撤销可以找回来。');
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
  if(!ok)toast('造景尚未保存，请保留此页并导出。');
  if(editMode==='decor')deselectDecor(); // 放下就松手，可以接着挑下一件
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
    setLens('fish');
    return;
  }
  if (editMode === 'decor') applyEditMode('view');
  activeFishId = id;
  panel.show('fish');
  view?.spotlight?.(id); // 让它的名字在水里亮几秒，一眼就找得到是哪一条
  refreshPanels();
  refreshFishList();
  makeRoom();
}
/** 镜头跟着一条鱼：收起界面，只剩它和水。 */
function followFish(id = activeFishId) {
  if (!state.fish.some((f) => f.id === id)) return;
  if (!observationUI.setActive(true)) return;
  activeFishId = id;
  setLens('fish');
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
  document.documentElement.dataset.theme = night ? 'dark' : 'light';
  refreshCounters();
  refreshFishList();
  refreshPanels();
  if ($('scene-label').textContent !== caption.title) $('scene-label').textContent = caption.title;
  if ($('scene-sub').textContent !== caption.line) $('scene-sub').textContent = caption.line;
  labelToggle('night', night, night ? '开灯，回到日光' : '关灯，换成月光', 'L');
  labelToggle('sound', ambientAudio.isRunning, ambientAudio.isRunning ? '关掉水声' : '打开水声', 'M');
  const room = roomColor(backdropPref.presetId, night ? 1 : 0); // 浏览器标题栏、工具栏和画面里水面以上的那一条是同一个颜色
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', room);
  document.documentElement.style.setProperty('--room', room);
  refreshSharedAccess();
}

function labelToggle(id, on, label, key = '') {
  $(id).setAttribute('aria-pressed', String(on));
  $(id).setAttribute('aria-label', label);
  $(id).title = key ? `${label}（${key}）` : label;
}

function decorCounts() {
  const counts = { plant: 0, rock: 0, wood: 0 };
  for (const item of state.decor) counts[item.kind] = (counts[item.kind] || 0) + 1;
  return counts;
}
function refreshCounters() {
  $('aquarium-count').textContent = `${state.fish.length} 条小鱼 · ${state.decor.length} 件造景`;
  $('fish-counter').textContent = `${state.fish.length} / ${MAX_FISH}`;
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
      const bar = document.createElement('i'); bar.className = 'growth';
      card.append(art, name, detail, bar);
      card.onclick = () => { selectFish(fish.id); view?.greetFish?.(fish.id); markInteraction(); };
      record = {card,art,name,detail,bar,artKey:''};
      fishCards.set(fish.id,record);
    }
    const {card,art,name,detail,bar} = record;
    const stage = describeStage(fish.growth);
    const artKey = JSON.stringify([fish.species,fish.look?.v,fish.look?.seed,Math.round(fish.growth*60)]); // 每 15 秒的细微成长不必重画插画
    if (record.artKey !== artKey) { art.innerHTML = fishSVG(fish); record.artKey = artKey; }
    if (name.textContent !== fish.name) name.textContent = fish.name;
    const description = stage.name.replace(/期$/, '');
    if (detail.textContent !== description) detail.textContent = description;
    bar.style.setProperty('--grown', String(Math.max(0.03, Math.min(1, fish.growth))));
    card.setAttribute('aria-current',String(fish.id === activeFishId));
    card.setAttribute('aria-label', `${fish.name}，${stage.name}，来了 ${Math.max(1, Math.floor(ageDays(fish.born, now)) + 1)} 天，成长 ${Math.round(fish.growth * 100)}%`);
    if (card !== cursor) list.insertBefore(card,cursor);
    cursor = card.nextElementSibling;
  }
  for (const [id,record] of fishCards) if (!keep.has(id)) { record.card.remove(); fishCards.delete(id); }
}

function refreshPanels() {
  $('focus-view').disabled = (editMode === 'decor' || switchingRenderer || !view) && !observationUI?.active;
  $('focus-view').title = editMode === 'decor' ? '先完成布景，再静静看' : '静静看（H）';
  $('take-photo').disabled = editMode === 'decor' || switchingRenderer || !view;
  $('take-photo').title = editMode === 'decor' ? '先完成布景，再拍照' : '拍照（P）';
  refreshFishPanel();
  refreshDecorPanel();
}

function refreshFishPanel() {
  const fish = selectedFish();
  $('fish-detail').hidden = !fish;
  $('panel-empty').hidden = Boolean(fish);
  if (!fish) return;
  const a = fishAppearance(fish);
  const stage = describeStage(fish.growth);
  const now = Date.now();
  if (document.activeElement !== $('fish-name')) $('fish-name').value = fish.name;
  $('panel-title').textContent = `${fish.name}的近况`;
  $('detail-type').textContent = `${a.name} · ${stage.name.replace(/期$/, '')}`;
  renderGrowthJournal(document, fish, temperament(fish).note);
  const portraitKey = `${fish.id}:${Math.round(fish.growth*60)}`;
  if ($('detail-art').dataset.key !== portraitKey) { $('detail-art').dataset.key = portraitKey; $('detail-art').innerHTML = fishSVG(fish); }
  $('detail-bond').textContent = describeBond(fish.meals);
  const dates = footprints.datesOf(fish.id);
  for (const node of document.querySelectorAll('[data-stage-date]')) {
    const key = node.dataset.stageDate, at = key === 'fry' ? fish.born : dates[key];
    node.textContent = Number.isFinite(at) ? new Date(at).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' }) : '';
  }
  $('detail-age').textContent = `${Math.max(1, Math.floor(ageDays(fish.born, now)) + 1)} 天`;
  $('detail-meals').textContent = `${fish.meals} 口`;
  $('detail-growth').textContent = `${Math.round(fish.growth * 100)}%`;
  $('detail-growth-bar').style.width = `${Math.max(3, fish.growth * 100)}%`;
  const remain = growthToNextStage(fish.growth);
  const nextStage = STAGES[stage.index + 1] || null;
  if (!nextStage) {
    $('detail-next').textContent = '已经长大了，陪伴还在继续。';
  } else if (remain === 0) {
    $('detail-next').textContent = `马上进入${nextStage.name}。`;
  } else {
    const days = remain / GROWTH.naturalPerDay;
    $('detail-next').textContent = `再有 ${Math.max(1, Math.ceil(days))} 天左右进入${nextStage.name}，喂食会快一些。`;
  }
  if (!engine.isCloud) { // 游客的进食记录就在本机；云端由服务端结算，不在这里猜
    const eaten = (fish.fedAt || []).filter((t) => now - t < 86400000).length;
    $('detail-next').textContent += eaten >= GROWTH.bitesPerDay ? '今天已经吃饱了。' : `今天还能吃 ${GROWTH.bitesPerDay - eaten} 口长身体。`;
  }
  const pending = engine.isCloud ? engine.pendingFeeds : 0;
  $('detail-pending').hidden = !pending;
  $('detail-pending').textContent = pending ? `还有 ${pending} 口进食待云端确认；等待同步后更新。` : '';
}

function refreshDecorPanel() {
  const editable = canEditAquarium() && viewMode !== '2d';
  const undo = floatBar.querySelector('[data-decor-action="undo"]');
  undo.disabled = !(editable && undoStack.length > 0);
  undo.title = undo.disabled ? '还没有可以撤销的操作' : '撤销（Ctrl/⌘+Z）';
  const picker = $('decor-picker');
  const signature = state.decor.map(d=>`${d.id}:${d.type}`).join('|');
  if (signature !== decorPickerSignature) {
    picker.replaceChildren(new Option(state.decor.length ? `${state.decor.length} 件` : '还没有',''));
    for (const [i,d] of state.decor.entries()) {
      const meta=KIND_META[d.kind];
      const name=meta.types.find(t=>t.id===d.type)?.name || meta.name;
      picker.add(new Option(`${i+1}. ${name}`, d.id));
    }
    decorPickerSignature=signature;
  }
  picker.value=selectedDecorId || '';
  picker.disabled=!editable || !state.decor.length;
  const item = state.decor.find((d) => d.id === selectedDecorId);
  const isPending = Boolean(item && item.id === pendingDecorId);
  decorLibrary?.refresh({ counts: decorCounts(), full: state.decor.length >= DECOR_MAX, editable, selected: item || null });
  $('decor-detail').hidden = !item;
  $('decor-empty').hidden = Boolean(item);
  $('decor-back').hidden = !item;
  // 底部那一条：选中了才有方向和大小；还没放下的要先确认或取消。
  floatBar.hidden = editMode !== 'decor';
  $('decor-transform').hidden = !item;
  $('float-confirm').firstElementChild.textContent = isPending ? '放在这里' : '完成';
  $('float-cancel').hidden = !isPending;
  $('decor-delete').disabled = !editable || isPending;
  $('decor-reshuffle').disabled = !editable;
  if (!item) {
    $('decor-title').textContent = '布景';
    $('decor-state').textContent = '';
    $('decor-float-name').textContent = '还没有选中造景';
    return;
  }
  const meta = KIND_META[item.kind];
  const typeName = meta.types.find((t) => t.id === item.type)?.name || meta.name;
  const index = state.decor.filter((d) => d.kind === item.kind).findIndex((d) => d.id === item.id) + 1;
  $('decor-title').textContent = typeName;
  $('decor-kind').textContent = isPending ? '还没放下，换个款式也可以' : `${meta.name} · 第 ${index} 件`;
  $('decor-state').textContent = isPending ? '待确认' : '已选中';
  $('decor-float-name').textContent = `${typeName}，${isPending ? '待确认' : '已选中'}`;
}

decorLibrary = createDecorLibrary({ onAdd: (kind, type) => addDecorObject(kind, type), onSwitch: (type) => changeSelectedDecorType(type) });
/** 素材小样由 3D 场景现场画一次；没有 3D 时布景本来就进不去。 */
function prepareThumbnails() {
  if (decorLibrary.hasThumbnails || !view?.decorThumbnails) return;
  setTimeout(() => { try { decorLibrary.setThumbnails(view?.decorThumbnails?.() || {}); } catch { /* 小样画不出来时仍有名字可选 */ } }, 60);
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
    labelToggle('sound', active, active ? '关掉水声' : '打开水声', 'M');
  } catch {
    writePrefs({ sound: false });
    labelToggle('sound', false, '打开水声', 'M');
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
    if(active)setPlay(false);
    contextMenu.close();
    setLens('tank'); // 画面不跳：收起的只是界面，想近一点再点「近一点」
    makeRoom();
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
/** 照片从水面开始：工具栏那条空气裁掉，只留一线天光。拉近了看不到水面时原样保留。 */
function trimAir(frame) {
  const info = view?.cameraInfo, cut = Math.round((airHeight() - 8) * frame.height / Math.max(1, canvas.clientHeight));
  if (!info || info.shownZoom > 1.02 || cut < 8 || frame.height - cut < 40) return frame;
  const photo = document.createElement('canvas');
  photo.width = frame.width; photo.height = frame.height - cut;
  photo.getContext('2d').drawImage(frame, 0, -cut);
  frame.width = frame.height = 1;
  return photo;
}
photoUI = createPhotoUI({
  capture: () => {
    if (editMode !== 'view' || switchingRenderer || !view?.captureFrame) throw new Error('先回到观赏画面，再留下这一刻。');
    return trimAir(view.captureFrame());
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
$('follow-fish').onclick=()=>followFish();
$('take-photo').onclick = () => photoUI.open();
$('panel-button').onclick = togglePanel;
$('panel-button-phone').onclick = togglePanel;
$('panel-back').onclick = () => { panel.show('list', { focus: true }); };
for (const button of document.querySelectorAll('.panel [data-panel-close]')) button.addEventListener('click', () => {
  if (!panel.isPhone && editMode === 'view') { panelWanted = false; writePrefs({ panel: false }); }
});
for (const button of document.querySelectorAll('dialog [data-close]')) button.onclick = () => button.closest('dialog').close();

// ------------------------------------------------------------------ 交互接线
$('feed').onclick = () => {if(feedPoint)targetFood(false);feed();};
$('aim-feed').onclick=()=>targetFood(!feedPoint);
$('add-fish').onclick = () => openSpeciesPicker();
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
$('fullscreen').hidden = $('fullscreen-menu').hidden = !document.fullscreenEnabled;
$('fullscreen-menu').onclick = () => { closeSettings(); $('fullscreen').click(); };
$('fullscreen').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    // 快捷菜单和鱼缸是同级元素，单独全屏鱼缸会把菜单挡在后面。
    else if (document.documentElement.requestFullscreen) await document.documentElement.requestFullscreen();
    else toast('可以将网页添加到主屏幕，获得更沉浸的体验。');
  } catch { toast('此浏览器暂不支持全屏。'); }
};
$('camera-reset').onclick = () => {
  view?.resetCamera?.();
  closeSettings();
};
/** 选了会改变画面的设置就收起菜单：手机上它正好盖着鱼缸，不收起来看不到变化。 */
function closeSettings({ focus = true } = {}) {
  if (!$('more-settings').open) return;
  $('more-settings').open = false;
  if (focus) $('more-button').focus({ preventScroll: true });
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
$('play-mode').onclick = () => {
  if (observationUI.active) observationUI.setActive(false);
  const next = !view?.playMode;
  if (feedPoint) targetFood(false);
  if (setPlay(next)) showTip(matchMedia('(pointer: coarse)').matches ? '按住水面慢慢划，小鱼会跟过来。' : '在水里慢慢移动鼠标，小鱼会跟过来。');
  else hideTip();
};
function toggleDecor() {
  if (editMode === 'decor') { applyEditMode('view'); return; }
  if (!canEditAquarium()) return;
  if (viewMode === '2d') { toast('布景需要立体画面，请先换回立体。'); return; }
  applyEditMode('decor');
}
$('mode-decor').onclick = toggleDecor;
$('mode-decor-phone').onclick = toggleDecor;
$('decor-library-button').onclick = () => panel.toggle('decor');
$('decor-back').onclick = () => { deselectDecor(); $('decor-kinds').querySelector('[aria-pressed="true"]')?.focus(); };
$('decor-picker')?.addEventListener('change', event => { if (event.target.value && canEditAquarium()) selectDecor(event.target.value); });
$('decor-reshuffle').onclick = () => reshuffleSelectedDecor();
$('decor-delete').onclick = () => deleteSelectedDecor();
const DECOR_ACTIONS = { undo: restoreFromUndo, rotate: rotateDecor, 'scale-down': () => scaleDecor(-0.08), 'scale-up': () => scaleDecor(0.08) };
for (const button of floatBar.querySelectorAll('[data-decor-action]')) button.onclick = () => DECOR_ACTIONS[button.dataset.decorAction]?.();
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
  if (pendingDecorId) { confirmPendingDecor(); return; }
  save();
  applyEditMode('view');
};
$('float-cancel').onclick = () => cancelPendingDecor();
$('detail-rename').onclick = () => openFishDialog(activeFishId);

// 键盘。单个字母就能用，正在打字、菜单或对话框打开时不抢。
const SHORTCUTS = {
  s: togglePanel, b: toggleDecor, t: () => $('play-mode').click(), p: () => $('take-photo').click(), h: () => $('focus-view').click(),
  l: () => $('night').click(), m: () => $('sound').click(), f: () => $('fullscreen').click()
};
document.addEventListener('keydown', (event) => {
  if (event.defaultPrevented || document.querySelector('dialog[open]') || contextMenu.isOpen) return;
  // 先退最上面一层。不能顺手取消手里的造景、定点投喂或逗鱼。
  if ($('more-settings').open) {
    if (event.key === 'Escape') { event.preventDefault(); closeSettings(); }
    return;
  }
  if (event.target.closest?.('input:not([type="checkbox"]):not([type="range"]), textarea, select, [contenteditable="true"]')) return;
  if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'z') {
    if (editMode !== 'decor' || event.shiftKey) return; // Mac 上 ⇧⌘Z 是「重做」，不能当成又一次撤销
    event.preventDefault();
    restoreFromUndo();
    return;
  }
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.key === 'Escape') {
    if (feedPoint || view?.playMode) { targetFood(false); setPlay(false); hideTip(); }
    else if (editMode === 'decor') { if (selectedDecorId) deselectDecor(); else applyEditMode('view'); }
    else if (panel.open && panel.page === 'fish') { if (panelWanted && !panel.isPhone) panel.show('list'); else panel.close(); }
    return;
  }
  const typing = event.target.closest?.('button, summary, input') && (event.key === ' ' || event.key === 'Enter');
  if (typing || event.repeat) return;
  if (event.key === ' ' && event.target !== canvas) { event.preventDefault(); if (editMode === 'view') feed(); return; }
  const run = SHORTCUTS[event.key.toLowerCase()];
  if (run) { event.preventDefault(); run(); }
});

// Mac 的 Safari 里，在工具栏或侧栏上捏合会把整个窗口放大；鱼缸自己会接住捏合，别处直接拦下。触屏保留系统的放大手势。
for (const type of ['gesturestart', 'gesturechange']) document.addEventListener(type, (event) => { if (!matchMedia('(pointer: coarse)').matches) event.preventDefault(); }, { passive: false });

// ------------------------------------------------------------------ 鱼：添加 / 改名
/** 选鱼：左边挑种类，右边就是会来到家里的那一条；不满意可以换一条同种的看看。 */
function openSpeciesPicker() {
  const box = $('species-options');
  if (!box.childElementCount) {
    for (const type of FISH_TYPES) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'tile species-card';
      button.dataset.species = type.id;
      const art = document.createElement('span');
      art.className = 'tile-art';
      art.innerHTML = renderSpeciesPreview(type.id);
      const name = document.createElement('span');
      name.textContent = type.name;
      button.append(art, name);
      button.onclick = () => previewFish(type.id);
      box.append(button);
    }
  }
  const absent = FISH_TYPES.filter((type) => !state.fish.some((fish) => fish.species === type.id));
  const pool = absent.length ? absent : FISH_TYPES; // 先介绍缸里还没有的种类
  previewFish(pool[Math.floor(Math.random() * pool.length)].id);
  $('species-dialog').showModal();
}

function previewFish(species){
  const fish=makeFish(state.fish.length,Date.now(),{species,taken:state.fish.map(f=>f.name)});
  adoption={fish,scope:engine.generation};
  const info=describeFishType(species);
  for(const tile of $('species-options').children)tile.setAttribute('aria-pressed',String(tile.dataset.species===species));
  // 图里画它长大以后的样子：花色已经定了，刚来时会小一点、淡一点
  $('new-fish-art').innerHTML=renderFishArtwork({...fish,growth:1});
  $('new-fish-name').textContent=fish.name;
  $('new-fish-kind').textContent=fishAppearance(fish).name;
  $('new-fish-note').textContent=`${info.note}。${temperament(fish).note}。`;
  $('new-fish-habit').textContent=`${info.shape}；${info.motion}`;
  refreshAdoptionAccess();
}
$('species-random').onclick=()=>previewFish(adoption?.fish.species||FISH_TYPES[0].id);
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
  if(panel.open&&panel.page!=='decor')panel.show('list');
  view?.spotlight?.(fish.id);
  toast(saved?`${fish.name}游进来了。`:'已经入缸，尚未保存。请先导出。');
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

/** 改名：直接在名字上改，和访达里改文件名一样。回车确认，Esc 放弃。 */
function openFishDialog(id) {
  const fish = state.fish.find((f) => f.id === id);
  if (!fish || !canEditAquarium()) return;
  activeFishId = fish.id;
  const input = $('fish-name');
  input.value = fish.name;
  input.focus?.({ preventScroll: true });
  input.select?.();
}
function submitFishRename() {
  if (!canEditAquarium()) return;
  const fish = state.fish.find((f) => f.id === activeFishId);
  if (!fish) return;
  const input = $('fish-name');
  const nextName = input.value.trim().slice(0, 16);
  if (!nextName || nextName === fish.name) { input.value = fish.name; return; }
  fish.name = nextName;
  applyState(state);
  save();
  toast('名字记住啦。');
}
$('fish-name').addEventListener('change', () => submitFishRename());
$('fish-name').addEventListener('blur', () => { const fish = selectedFish(); if (fish) $('fish-name').value = fish.name; });
$('fish-name').addEventListener('keydown', (event) => {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); $('fish-name').value = selectedFish()?.name || ''; $('fish-name').blur(); }
  if (event.key !== 'Enter') return;
  event.preventDefault();
  $('fish-name').blur();
});

// ------------------------------------------------------------------ 鱼缸背景
function ensureBackdropPresetsRendered() {
  const grid = $('backdrop-presets');
  if (!grid || grid.childElementCount) return;
  for (const preset of BACKDROP_PRESETS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tile backdrop-card';
    btn.dataset.backdropPreset = preset.id;
    btn.setAttribute('aria-pressed', 'false');
    const preview = document.createElement('canvas');
    const art = document.createElement('span');
    art.className = 'tile-art';
    preview.width = 192;
    preview.height = 108;
    preview.setAttribute('aria-hidden', 'true');
    const pctx = preview.getContext('2d');
    if (pctx) paintPresetBackdrop(preset.id, pctx, preview.width, preview.height);
    const title = document.createElement('span');
    title.textContent = preset.name;
    btn.title = preset.note;
    art.append(preview);
    btn.append(art, title);
    btn.onclick = () => {
      applyBackdrop({ kind: 'preset', presetId: preset.id }, {
        statusText: `已换上「${preset.name}」。`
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
  refreshAll(); // 空气色跟着背景变，工具栏和浏览器标题栏一起换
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
  closeSettings();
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
    statusText: '已恢复默认的「清浅水色」。'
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
      toastText: '背景换好了。'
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
  $('persistence-copy').textContent=issue==='unreadable'?'旧存档无法读取，已保护原件。可以导出原件，或恢复一份备份。':
    issue==='changed'?'另一页已保存新进度，本页暂停保存。可以导出这一页，或打开最新存档。':
    '本机保存未完成。请先别关这一页，导出一份备份。';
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
$('storage-button').onclick=()=>{ closeSettings();refreshRescue();$('storage-dialog').showModal();refreshDurability(); };
$('persistence-open').onclick=()=>$('storage-button').click();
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
    // 本页写入不会收到 storage 事件，导入后立即显示刚保留的原件。
    if (!engine.isCloud && $('storage-dialog').open) refreshRescue();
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

$('sharing-button').addEventListener('click', () => closeSettings()); // 先收起菜单，关掉面板后焦点才有地方可回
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
if (panelWanted) panel.show('list');
if (readPrefs().greeted) $('tank-tip').classList.add('is-quiet');
else { writePrefs({ greeted: true }); showTip('点一下水面打个招呼，点小鱼看看它。'); }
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
  resizeObserver = new ResizeObserver(entries => {
    if (entries.some(entry => entry.target !== $('panel'))) view?.resize?.();
    // 横竖屏切换、抽屉高度变化和静静看隐藏侧栏都会改变实际遮挡。
    makeRoom();
  });
  resizeObserver.observe($('panel'));
  resizeObserver.observe(canvas);
  resizeObserver.observe($('toolbar')); // 工具栏变高变矮，水面跟着走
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
document.addEventListener('fullscreenchange', applyRuntimeActivity);

function reportBuild() { (navigator.serviceWorker?.controller || serviceWorkerRegistration?.active)?.postMessage({type:'MOFISH_BUILD_STATUS',entry:BUILD_ENTRY}); }
function showUpdate() {
  updateAvailable = Boolean(navigator.serviceWorker?.controller && serviceWorkerRegistration?.waiting);
  if (!$('update-banner')) return;
  $('update-banner').hidden = !updateAvailable;
  $('update-copy').textContent = '有新版本，保存后就可以更新。';
}
async function offlineRegistration() {
  const workers = navigator.serviceWorker;
  // 断网重开时重复注册可能一直悬着。先找当前路径已经在用的注册，再让它核对构建和缓存。
  const controller = workers.controller;
  if (controller?.scriptURL === new URL('./sw.js', location.href).href) {
    const current = await workers.getRegistration().catch(() => null);
    if (current?.active === controller && current.scope === new URL('./', location.href).href) return current;
  }
  return workers.register('./sw.js');
}
if ('serviceWorker' in navigator && location.protocol!=='file:') {
  navigator.serviceWorker.addEventListener('message', event => {
    const { type, entry } = event.data || {};
    if (type === 'MOFISH_BUILD_QUERY') return reportBuild();
    if (!event.source || event.source !== (navigator.serviceWorker.controller || serviceWorkerRegistration?.active)) return;
    if (type === 'MOFISH_SHELL_CACHED') {
      if (entry !== BUILD_ENTRY) {
        offlineCache = null;
        $('offline-status').textContent = '离线缓存属于另一构建，请完成更新后再离线使用。';
        return;
      }
      // 同一版本先确认基础资源再查 3D，重复的基础回执不能盖掉已经确认的 3D。
      if (offlineCache?.worker !== event.source) offlineCache = { worker: event.source, stage: 'shell' };
      if (offlineCache.stage !== 'ready3d') $('offline-status').textContent = '当前版本的离线 2D 资源已就绪；使用过的 3D 将另外缓存。';
      cacheUsedRenderer();
    }
    if (type === 'MOFISH_3D_CACHED' && entry === BUILD_ENTRY
        && offlineCache?.worker === event.source && offlineCache.stage === 'checking3d') {
      offlineCache.stage = 'ready3d';
      $('offline-status').textContent = '2D 与已用过的 3D 资源均已就绪，可离线打开。';
    }
  });
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    offlineCache = null;
    reportBuild();
    showUpdate();
    if (updateRequested) location.reload();
  });
  offlineRegistration().then(async registration => {
    serviceWorkerRegistration = registration;
    showUpdate();
    registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      worker?.addEventListener('statechange', () => { if (['installed', 'activated', 'redundant'].includes(worker.state)) showUpdate(); });
    });
    await navigator.serviceWorker.ready;
    if (!offlineCache) $('offline-status').textContent = '正在核对当前版本的离线资源；首次准备需要联网。';
    reportBuild();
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
if ($('app-version')) { $('app-version').textContent = `V${APP_VERSION.replace(/\.0$/, '')} 测试版${SOURCE_SHA === 'offline' ? ' · 离线版' : ''}`; $('app-version').title = `${APP_VERSION} · ${SOURCE_SHA.slice(0,12)}`; }
for (const note of document.querySelectorAll('[data-qa-note]')) note.hidden = !collaborationEnabled;

// 供端到端测试与排障使用的只读探针（不暴露修改能力）。
window.__mofish = {
  get state() { return cloneState(state); },
  get renderer() { return viewMode; },
  get backdrop() { return backdropPref.kind === 'custom' ? 'custom' : backdropPref.presetId; },
  get lightingMix() { return view?.lightingMix ?? null; },
  get cameraInfo() { return view?.cameraInfo ?? null; },
  get framing(){return lens;},
  get panel() { return panel.open ? panel.page : null; },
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
