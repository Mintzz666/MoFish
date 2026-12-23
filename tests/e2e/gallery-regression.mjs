// Real browser checks for the user-facing gallery redesign; isolated generated aquarium only.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export async function runGalleryRegression({ page, browserWs, runDir, check, setRenderer: setRendererOriginal, setNight: setNightOriginal, waitFor }) {
  const visible = id => `(()=>{const e=document.getElementById(${JSON.stringify(id)}),r=e.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(e).visibility!=='hidden';})()`;
  const key = async value => { const virtual={Escape:27,ArrowRight:39,Enter:13}[value];const fields={key:value,code:value,windowsVirtualKeyCode:virtual,nativeVirtualKeyCode:virtual};await page.send('Input.dispatchKeyEvent',{type:'keyDown',...fields});await page.send('Input.dispatchKeyEvent',{type:'keyUp',...fields}); };
  const useRenderer = async renderer => {await setRendererOriginal(page,renderer);if(await page.evaluate('window.__mofish.renderer')!==renderer)throw Error(`Renderer did not become ${renderer}; stop dependent checks.`);};
  const useNight = async night => {await setNightOriginal(page,night);if(await page.evaluate('window.__mofish.state.night')!==night)throw Error('Lighting did not switch; stop dependent checks.');};
  const closeMenu = () => page.evaluate(`document.getElementById('more-settings').open=false;window.scrollTo(0,0)`);
  check('默认打开就是看鱼，没有常驻空资料栏',await page.evaluate(`window.__mofish.editMode==='view'&&!document.getElementById('inspector').open&&document.getElementById('inspector').getClientRects().length===0`));
  check('全页交互ID唯一',await page.evaluate(`(()=>{const ids=[...document.querySelectorAll('[id]')].map(e=>e.id);return new Set(ids).size===ids.length;})()`));
  check('观赏不铺开三个添景工具',await page.evaluate(`['add-plant','add-rock','add-wood'].every(id=>document.getElementById(id).getClientRects().length===0)`));
  for (const night of [false,true]) {
    await useNight(night);
    for (const [width,height] of [[320,568],[390,844],[430,932],[720,900],[721,900],[1024,900],[1440,900],[844,390]]) {
      await page.setViewport(width,height,width<1024);await closeMenu();
      const layout=await page.evaluate(`(()=>{const ids=['mode-view','mode-decor','play-mode','focus-view','take-photo','feed','add-fish','account-button','more-button'];const rect=e=>{const r=e.getBoundingClientRect();return {l:r.left,r:r.right,t:r.top,b:r.bottom,w:r.width,h:r.height};};return {width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth,tank:rect(document.getElementById('tank')),feed:rect(document.getElementById('feed')),targets:ids.map(id=>({id,...rect(document.getElementById(id))}))};})()`);
      check(`${width}×${height} ${night?'月光':'日光'}无溢出且主控件至少44px`,layout.scrollWidth<=width&&layout.targets.every(r=>r.w>=44&&r.h>=44&&r.l>=0&&r.r<=width),JSON.stringify(layout));
      if (height>=568) check(`${width}px 第一屏见鱼缸与喂食入口`,layout.tank.t<220&&layout.tank.h>160&&layout.feed.t<height&&layout.feed.b<=height,JSON.stringify({tank:layout.tank,feed:layout.feed}));
      if(width===390)await page.shot(`gallery-390-${night?'night':'day'}-2d.png`);
    }
  }
  await page.setViewport(1440,900,false);await useNight(false);await useRenderer('3d');await closeMenu();
  const ready=await waitFor(page,`window.__mofish.renderer==='3d'&&window.__mofish.resourceInfo?.geometries>0`);
  check('展台为真实3D画面',Boolean(ready));
  await waitFor(page,`Math.abs(window.__mofish.lightingMix)<.012`,{timeoutMs:20000});await page.shot('gallery-desktop-day.png');
  await page.evaluate(`document.getElementById('fish-list-details').open=true`);await page.click('.fish-card');
  const detail=await page.evaluate(`(()=>{const i=document.getElementById('inspector'),a=document.querySelector('.scene-viewport').getBoundingClientRect(),r=i.getBoundingClientRect();return {open:i.open,close:document.getElementById('inspector-close').getClientRects().length>0,right:a.right,left:r.left,edge:r.right};})()`);
  check('点鱼才出现右侧资料，且不遮水景',detail.open&&detail.close&&detail.left>=detail.right-1&&detail.edge<=1440,JSON.stringify(detail));
  await closeMenu();await page.shot('gallery-desktop-fish-detail.png');
  const origName=await page.evaluate(`window.__mofish.state.fish[0].name`);
  await page.click('#follow-fish');
  check('跟随选中的鱼并能退出跟随',await page.evaluate("window.__mofish.observing && window.__mofish.framing==='fish'"));
  await page.shot('gallery-follow.png');
  await page.click('#lens');
  check('退出跟随后保留水下近景',await page.evaluate("window.__mofish.framing==='close'"));
  await page.click('#lens');
  check('近景可切回整缸',await page.evaluate("window.__mofish.framing==='tank'"));
  await page.click('#focus-view');
  await page.click('#detail-rename');
  check('改名弹窗打开后自动聚焦输入框',await page.evaluate(`document.getElementById('fish-dialog').open&&document.activeElement?.id==='fish-name'`));
  await key('Enter');
  check('未改动名字直接回车安静关闭不修改原名',await page.evaluate(`!document.getElementById('fish-dialog').open&&window.__mofish.state.fish[0].name===${JSON.stringify(origName)}`));
  await page.click('#detail-rename');
  await page.send('Input.insertText',{text:'小圆'});await key('Enter');
  check('改名弹窗支持直接输入并按回车保存',await page.evaluate(`!document.getElementById('fish-dialog').open&&window.__mofish.state.fish[0].name==='小圆'&&document.getElementById('detail-name').textContent==='小圆'`));
  await page.click('#inspector-close');
  check('关闭资料恢复完整水景，不取消所选鱼',await page.evaluate(`!document.getElementById('inspector').open&&document.querySelector('.fish-card[aria-current="true"]')!==null`));
  await page.click('#mode-decor');check('点击布景才出现添加与调整工具',await page.evaluate(`window.__mofish.editMode==='decor'&&['add-plant','add-rock','add-wood'].every(id=>document.getElementById(id).getClientRects().length>0)&&document.getElementById('focus-view').disabled&&document.getElementById('take-photo').disabled`));
  const undoEmpty=await page.evaluate(`document.getElementById('decor-undo').disabled`);
  await page.click('#add-rock');
  const rockSwitch=await page.evaluate(`(()=>{const chips=[...document.querySelectorAll('#decor-types [data-decor-type]')];const other=chips.find(c=>c.getAttribute('aria-pressed')==='false');if(!other)return null;const target=other.dataset.decorType;other.click();return {count:chips.length,target,actual:window.__mofish.state.decor.at(-1).type,pressed:document.querySelector('#decor-types [aria-pressed="true"]')?.dataset.decorType};})()`);
  check('布景中可直接切换同类造景款式且即时生效',Boolean(rockSwitch&&rockSwitch.count===5&&rockSwitch.actual===rockSwitch.target&&rockSwitch.pressed===rockSwitch.target),JSON.stringify(rockSwitch));
  await page.click('#float-confirm');
  const undoReady=await page.evaluate(`!document.getElementById('decor-undo').disabled`);
  await page.click('#decor-undo');
  const undoReset=await page.evaluate(`document.getElementById('decor-undo').disabled`);
  check('布景撤销按钮随历史状态正确禁用与恢复',undoEmpty&&undoReady&&undoReset,JSON.stringify({undoEmpty,undoReady,undoReset}));
  await page.click('#mode-view');
  // Real keyboard orbit and real reset button, not a mutation-capable debug API.
  await page.evaluate(`document.getElementById('tank').focus()`);await key('ArrowRight');
  const moved=await page.evaluate(`window.__mofish.cameraInfo.yaw`);await page.click('#more-button');await page.click('#camera-reset');
  const camera=await page.evaluate(`window.__mofish.cameraInfo`);
  check('相机确实能转动，回正按钮真的恢复默认构图',Math.abs(moved)>.001&&Math.abs(camera.yaw)<1e-9&&Math.abs(camera.pitch-.21)<1e-9&&Math.abs(camera.distance-5.1)<1e-9,JSON.stringify({moved,camera}));await closeMenu();
  await page.click('#field-guide');check('观察册九种鱼型只读、没有添鱼或解锁操作',await page.evaluate(`document.getElementById('guide-dialog').open&&document.querySelectorAll('.guide-card').length===9&&document.querySelectorAll('#guide-grid button, #guide-grid input').length===0`));await page.shot('gallery-field-guide.png');await page.click('#guide-close');
  await page.click('#add-fish');
  check('选鱼弹窗与观察册的九种成年鱼轮廓一致',await page.evaluate(`(()=>{const g=[...document.querySelectorAll('#guide-grid .guide-art svg')].map(s=>s.outerHTML),s=[...document.querySelectorAll('#species-options .species-card svg')].map(e=>e.outerHTML);return g.length===9&&s.length===9&&g.every((v,i)=>v===s[i]);})()`));
  const priorIds=await page.evaluate("window.__mofish.state.fish.map(f=>f.id).join(',')");
  await page.click('.species-card');
  check('选择鱼种先看预览，不立刻入缸',await page.evaluate("!document.getElementById('adoption').hidden && window.__mofish.state.fish.map(f=>f.id).join(',')")===priorIds);
  await page.shot('gallery-new-fish.png');
  await page.click('#choose-again');
  await page.click('#species-random');
  await page.click('#adopt');
  check('确认后添鱼',await page.evaluate("window.__mofish.state.fish.map(f=>f.id).join(',')")!==priorIds);
  await page.click('#undo-fish');
  check('撤销只影响刚添加的那条鱼',await page.evaluate("window.__mofish.state.fish.map(f=>f.id).join(',')")===priorIds);
  const texBeforeBackdrop=await page.evaluate(`window.__mofish.resourceInfo?.textures`);
  await page.click('#more-button');await page.click('#backdrop-button');
  const backdropOpen=await page.evaluate(`(()=>{const d=document.getElementById('backdrop-dialog'),cards=[...document.querySelectorAll('#backdrop-presets .backdrop-card')];return {open:d.open,count:cards.length,tall:cards.every(c=>c.getBoundingClientRect().height>=44)};})()`);
  check('鱼缸背景弹窗展示五款内置候选且触控尺寸达标',backdropOpen.open&&backdropOpen.count===5&&backdropOpen.tall,JSON.stringify(backdropOpen));
  await page.click('[data-backdrop-preset="mist"]');
  const mistOk=await page.evaluate(`window.__mofish.backdrop==='mist'&&JSON.parse(localStorage.getItem('mofish.backdrop')||'{}').presetId==='mist'`);
  check('切换内置背景即时生效并保存在本机',mistOk);
  await page.click('#backdrop-close');await page.shot('gallery-backdrop-mist.png');
  await page.click('#more-button');await page.click('#backdrop-button');
  await page.click('[data-backdrop-preset="deep"]');await page.click('#backdrop-close');await page.shot('gallery-backdrop-deep.png');
  await page.click('#more-button');await page.click('#backdrop-button');
  await page.evaluate(`(async()=>{const c=document.createElement('canvas');c.width=96;c.height=54;const ctx=c.getContext('2d');ctx.fillStyle='#5c8fa6';ctx.fillRect(0,0,96,54);ctx.fillStyle='#f4c67a';ctx.beginPath();ctx.arc(72,18,12,0,Math.PI*2);ctx.fill();const blob=await new Promise(r=>c.toBlob(r,'image/png'));const file=new File([blob],'sunset-window.png',{type:'image/png'});const dt=new DataTransfer();dt.items.add(file);const input=document.getElementById('backdrop-file');input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  const customReady=await waitFor(page,`window.__mofish.backdrop==='custom'&&!document.getElementById('backdrop-custom-card').hidden&&document.getElementById('backdrop-custom-thumb').complete&&document.getElementById('backdrop-custom-thumb').naturalWidth>0`,{timeoutMs:6000});
  const texAfterBackdrop=await page.evaluate(`window.__mofish.resourceInfo?.textures`);
  check('支持本机上传自定义背景图且不增WebGL贴图泄漏',Boolean(customReady)&&texAfterBackdrop===texBeforeBackdrop,JSON.stringify({customReady,texBeforeBackdrop,texAfterBackdrop}));
  await page.click('#backdrop-clear');
  const cleared=await page.evaluate(`window.__mofish.backdrop==='default'&&localStorage.getItem('mofish.backdrop')===null&&document.getElementById('backdrop-custom-card').hidden`);
  check('一键恢复默认水色并清理本机自定义背景',cleared);
  await page.click('#backdrop-close');
  // Freeze only the isolated guest clock so normal 15s growth cannot masquerade as a photo edit.
  await page.evaluate(`window.__galleryRealNow=Date.now;const stamp=Date.now();Date.now=()=>stamp;document.dispatchEvent(new Event('visibilitychange'));window.__galleryURLLive=new Set();window.__galleryCreate=URL.createObjectURL;window.__galleryRevoke=URL.revokeObjectURL;URL.createObjectURL=function(blob){const u=window.__galleryCreate.call(URL,blob);window.__galleryLastBlob=blob;window.__galleryURLLive.add(u);return u;};URL.revokeObjectURL=function(u){window.__galleryURLLive.delete(u);return window.__galleryRevoke.call(URL,u);}`);
  const downloads=path.join(runDir,'downloads');mkdirSync(downloads);
  await browserWs.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:downloads,browserContextId:page.contextId,eventsEnabled:true});
  async function photo(label,{download=false}={}) {
    const before=await page.evaluate(`JSON.stringify(window.__mofish.state)`);
    await page.click('#take-photo');const ready=await waitFor(page,`(()=>{const img=document.getElementById('photo-preview');return document.getElementById('photo-dialog').open&&img.complete&&img.naturalWidth>0&&document.getElementById('photo-download').getAttribute('aria-disabled')==='false';})()`);
    const sample=await page.evaluate(`(async()=>{const img=document.getElementById('photo-preview');if(!img.src)return {};const blob=window.__galleryLastBlob,bytes=new Uint8Array(await blob.arrayBuffer());const canvas=document.createElement('canvas');canvas.width=img.naturalWidth;canvas.height=img.naturalHeight;const ctx=canvas.getContext('2d');ctx.drawImage(img,0,0);const p=ctx.getImageData(0,0,canvas.width,canvas.height).data;let lo=255,hi=0;const colors=new Set();for(let y=Math.round(canvas.height*.12);y<canvas.height*.72;y+=Math.max(1,Math.round(canvas.height/30))){for(let x=Math.round(canvas.width*.12);x<canvas.width*.88;x+=Math.max(1,Math.round(canvas.width/30))){const i=(y*canvas.width+x)*4;lo=Math.min(lo,p[i]);hi=Math.max(hi,p[i]);colors.add(p[i]+','+p[i+1]+','+p[i+2]);}}const inset=Math.max(12,Math.round(canvas.width/1.044*.022)),pictureWidth=canvas.width-inset*2,pictureHeight=canvas.height-inset*2-Math.max(64,Math.round(pictureWidth*.065)),viewRect=document.getElementById('tank').getBoundingClientRect();return {width:canvas.width,height:canvas.height,capturedAspect:pictureWidth/pictureHeight,viewAspect:viewRect.width/viewRect.height,bytes:blob.size,type:blob.type,signature:[...bytes.slice(0,8)],range:hi-lo,contentColors:colors.size,live:window.__galleryURLLive.size,visible:getComputedStyle(document.getElementById('photo-dialog')).visibility};})()`);
    check(`${label} 真实非空PNG预览且尺寸受限`,Boolean(ready)&&sample.type==='image/png'&&sample.bytes>10000&&sample.width<=1600&&sample.height<=1400&&sample.range>40&&sample.contentColors>16&&Math.abs(sample.capturedAspect-sample.viewAspect)<.03&&sample.signature?.join(',')==='137,80,78,71,13,10,26,10'&&sample.visible==='visible',JSON.stringify(sample));
    const after=await page.evaluate(`JSON.stringify(window.__mofish.state)`);
    check(`${label} 留影不改鱼缸、成长、投食或夜间`,before===after,before===after?'':JSON.stringify({before:JSON.parse(before),after:JSON.parse(after)}));
    if(download){
      await page.shot('gallery-photo-preview.png');await page.click('#photo-download');
      let files=[];for(let i=0;i<40;i++){files=readdirSync(downloads).filter(f=>/^mofish-.*\.png$/.test(f));if(files.length)break;await new Promise(r=>setTimeout(r,100));}
      check('真实点击保存后浏览器下载完整PNG',files.length>0&&readFileSync(path.join(downloads,files[0])).subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])));
    }
    await page.click('#photo-close');check(`${label} 关闭清空预览并释放Blob URL`,await page.evaluate(`!document.getElementById('photo-dialog').open&&!document.getElementById('photo-preview').hasAttribute('src')&&window.__galleryURLLive.size===0`));
  }
  await photo('桌面3D日光',{download:true});
  await page.click('#fullscreen');
  const fullscreen=await waitFor(page,`Boolean(document.fullscreenElement)`,{timeoutMs:5000});
  check('原生全屏入口仍能进入鱼缸',Boolean(fullscreen));
  if(fullscreen){await photo('全屏后留影');check('全屏留影自动回到可操作预览，不把用户困在顶层',await page.evaluate(`!document.fullscreenElement`));}
  await useNight(true);await closeMenu();await waitFor(page,`Math.abs(window.__mofish.lightingMix-1)<.012`,{timeoutMs:20000});await page.shot('gallery-desktop-night.png');await photo('桌面3D月光');
  const resourcesBefore=await page.evaluate(`window.__mofish.resourceInfo`);
  const readyPhoto = "document.getElementById('photo-preview').naturalWidth>0 && document.getElementById('photo-download').getAttribute('aria-disabled')==='false'";
  const photoRatios = [];
  for(let i=0;i<30;i++) {
    await page.click('#take-photo');
    if(!await waitFor(page,readyPhoto)) throw Error('第'+(i+1)+'轮拍照失败');
    if (i<3) {
      const aspect=['portrait','square','landscape'][i];
      await page.evaluate(`(()=>{const s=document.getElementById('photo-aspect'),c=document.getElementById('photo-caption');if(c.checked)c.click();s.value='${aspect}';s.dispatchEvent(new Event('change'));})()`);
      if(!await waitFor(page,readyPhoto))throw Error('无法切换照片画幅');
      photoRatios.push(await page.evaluate("(()=>{const i=document.getElementById('photo-preview');return i.naturalWidth/i.naturalHeight;})()"));
      if(!i)await page.shot('gallery-print-portrait.png');
    }
    await page.click('#photo-retake');
    if(!await waitFor(page,readyPhoto))throw Error('第'+(i+1)+'轮重拍失败');
    await page.click('#photo-close');
  }
  check('无字照片三种取景比例正确',photoRatios.every((v,i)=>Math.abs(v-[.75,1,4/3][i])<.01),JSON.stringify(photoRatios));
  await page.evaluate("(()=>{const s=document.getElementById('photo-aspect'),c=document.getElementById('photo-caption');s.value='original';c.checked=true;})()");
  const resourceSample=await page.evaluate(`({resources:window.__mofish.resourceInfo,live:window.__galleryURLLive.size})`);
  check('连续拍摄/重拍不增WebGL资源且无遗留图片URL',resourceSample.live===0&&resourceSample.resources.geometries===resourcesBefore.geometries&&resourceSample.resources.textures===resourcesBefore.textures,JSON.stringify({before:resourcesBefore,after:resourceSample}));
  await page.evaluate(`document.getElementById('focus-view').addEventListener('click',()=>{window.__galleryScrollBefore=scrollY;},{capture:true,once:true});`);await page.click('#focus-view');
  const immersed=await page.evaluate(`(()=>{const r=document.getElementById('tank').getBoundingClientRect();return {on:window.__mofish.observing,viewport:innerWidth,canvas:r.width,focus:document.activeElement.id,headerInert:document.querySelector('.topbar').inert};})()`);
  check('静静看占满视口且外部操作不进入键盘焦点',immersed.on&&immersed.canvas>immersed.viewport*.9&&immersed.focus==='focus-view'&&immersed.headerInert,JSON.stringify(immersed));await page.shot('gallery-observation.png');
  await page.click('#take-photo');await waitFor(page,`document.getElementById('photo-preview').complete&&document.getElementById('photo-preview').naturalWidth>0`);check('沉浸状态中的图片预览真正可见',await page.evaluate(`getComputedStyle(document.getElementById('photo-dialog')).visibility==='visible'`));await key('Escape');
  const photoClosed=await waitFor(page,`!document.getElementById('photo-dialog').open`);if(!photoClosed)throw Error('Native Escape did not close photo; stop dependent checks.');check('摄影里的Esc只关图片，不意外退出观赏',await page.evaluate(`window.__mofish.observing&&!document.getElementById('photo-dialog').open`));
  await key('Escape');check('再次Esc回原页面，恢复滚动/焦点/可操作性',await page.evaluate(`!window.__mofish.observing&&!document.querySelector('.topbar').inert&&document.activeElement.id==='focus-view'&&Math.abs(scrollY-window.__galleryScrollBefore)<=1`));
  if(await page.evaluate('window.__mofish.observing'))throw Error('Observation did not exit; stop dependent checks.');
  await page.click('#focus-view');
  const warning=await page.evaluate(`(()=>{const original=Storage.prototype.setItem;Storage.prototype.setItem=function(){throw Error('isolated quota fixture');};try{document.dispatchEvent(new Event('visibilitychange'));}finally{Storage.prototype.setItem=original;}return {observing:window.__mofish.observing,warning:!document.getElementById('persistence-warning').hidden,visible:getComputedStyle(document.getElementById('persistence-warning')).visibility,menuInert:document.querySelector('.topbar').inert};})()`);
  check('保存失败时自动退出沉浸，真实警告与备份入口不会被藏住',!warning.observing&&warning.warning&&warning.visible==='visible'&&!warning.menuInert,JSON.stringify(warning));
  await page.evaluate(`document.dispatchEvent(new Event('visibilitychange'))`);
  await useNight(false);await useRenderer('2d');await page.setViewport(390,844,true);await closeMenu();await waitFor(page,`window.__mofish.performanceInfo.frames>2`);await photo('390px 2D日光');
  await useNight(true);await closeMenu();await waitFor(page,`Math.abs(window.__mofish.lightingMix-1)<.012`,{timeoutMs:20000});await photo('390px 2D月光');
  await useRenderer('3d');await closeMenu();await waitFor(page,`window.__mofish.resourceInfo?.geometries>0`);await photo('390px 3D月光');await page.shot('gallery-390-night-3d.png');
  await useNight(false);await closeMenu();await waitFor(page,`Math.abs(window.__mofish.lightingMix)<.012`,{timeoutMs:20000});await page.shot('gallery-390-day-3d.png');
  await page.click('#focus-view');
  await new Promise(resolve=>setTimeout(resolve,1100));
  await page.shot('gallery-390-close.png');
  await page.click('#focus-view');
  for(const mode of ['3d','2d']) {
    await useRenderer(mode);await closeMenu();
    await page.click('#aim-feed');
    await key('Escape');
    check(mode+' 取消定点不投食',await page.evaluate("document.getElementById('aim-feed').getAttribute('aria-pressed')==='false' && window.__mofish.motionInfo.foodCount===0"));
    await page.click('#aim-feed');
    const box=await page.box('#tank');
    for(const type of ['mousePressed','mouseReleased']) {
      await page.send('Input.dispatchMouseEvent',{type,x:box.l+box.w*.31,y:box.y,button:'left',clickCount:1});
    }
    check(mode+' 点击指定位置仅撒一份鱼食并退出定点',await page.evaluate("document.getElementById('aim-feed').getAttribute('aria-pressed')==='false' && window.__mofish.motionInfo.foodCount===6"));
  }
  await useRenderer('3d');await closeMenu();
  // The canvas, not a tall inspector wrapper, controls offscreen rendering.
  await page.evaluate(`const spacer=document.createElement('div');spacer.id='gallery-scroll-fixture';spacer.style.height='300vh';document.body.append(spacer);window.scrollTo(0,document.documentElement.scrollHeight)`);
  await waitFor(page,`window.__mofish.performanceInfo.active===false`,{timeoutMs:5000});
  const offscreen=await page.evaluate(`({active:window.__mofish.performanceInfo.active,rect:document.getElementById('tank').getBoundingClientRect().bottom})`);
  check('画面完全离屏后停止渲染',offscreen.rect<=0&&!offscreen.active,JSON.stringify(offscreen));await closeMenu();
  await page.evaluate(`Date.now=window.__galleryRealNow;URL.createObjectURL=window.__galleryCreate;URL.revokeObjectURL=window.__galleryRevoke;`);
  const errors=page.errors().filter(e=>!/Failed to load resource/.test(e));check('整体升级没有前端或CSP异常',errors.length===0,errors.slice(0,3).join(' | '));
  const cloudCalls=page.events.filter(e=>e.method==='Network.requestWillBeSent'&&/\/rest\/v1|\/auth\/v1/.test(e.params.request.url));check('游客观赏/摄影/观察册不发云请求',cloudCalls.length===0,String(cloudCalls.length));
  writeFileSync(path.join(runDir,'gallery-resource-check.json'),JSON.stringify({resourcesBefore,resourceSample,offscreen,photoDownloads:readdirSync(downloads).filter(f=>f.endsWith('.png'))},null,2));
}
