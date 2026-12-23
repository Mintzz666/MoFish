// Real browser checks for the user-facing gallery redesign; isolated generated aquarium only.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export async function runGalleryRegression({ page, browserWs, runDir, check, setRenderer: setRendererOriginal, setNight: setNightOriginal, waitFor, settle, openList, enterDecor, addDecor }) {
  const visible = id => `(()=>{const e=document.getElementById(${JSON.stringify(id)}),r=e.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(e).visibility!=='hidden';})()`;
  const key = async value => { const virtual={Escape:27,ArrowRight:39,Enter:13}[value]??value.toUpperCase().charCodeAt(0);const fields={key:value,code:value.length>1?value:'Key'+value.toUpperCase(),windowsVirtualKeyCode:virtual,nativeVirtualKeyCode:virtual};await page.send('Input.dispatchKeyEvent',{type:'keyDown',...fields});await page.send('Input.dispatchKeyEvent',{type:'keyUp',...fields}); };
  const useRenderer = async renderer => {await setRendererOriginal(page,renderer);if(await page.evaluate('window.__mofish.renderer')!==renderer)throw Error(`Renderer did not become ${renderer}; stop dependent checks.`);};
  const useNight = async night => {await setNightOriginal(page,night);if(await page.evaluate('window.__mofish.state.night')!==night)throw Error('Lighting did not switch; stop dependent checks.');};
  const closeMenu = () => page.evaluate(`document.getElementById('more-settings').open=false;window.scrollTo(0,0)`);
  check('打开就是看鱼：鱼缸铺满窗口，没有对话框、没有编辑工具',await page.evaluate(`(()=>{const r=document.getElementById('tank').getBoundingClientRect();return window.__mofish.editMode==='view'&&r.width===innerWidth&&r.height===innerHeight&&!document.querySelector('dialog[open]')&&document.getElementById('decor-float').hidden;})()`));
  check('全页交互ID唯一',await page.evaluate(`(()=>{const ids=[...document.querySelectorAll('[id]')].map(e=>e.id);return new Set(ids).size===ids.length;})()`));
  check('每个按钮都有名字，图标都真的画得出来',await page.evaluate(`[...document.querySelectorAll('button, summary, a[download]')].every(e=>(e.textContent.trim()||e.getAttribute('aria-label')))&&[...document.querySelectorAll('use')].every(u=>document.querySelector(u.getAttribute('href')))`));
  for (const night of [false,true]) {
    await useNight(night);
    for (const [width,height] of [[320,568],[390,844],[430,932],[699,900],[700,900],[1024,900],[1440,900],[844,390]]) {
      const mobile=width<1024,phone=width<700;
      await page.setViewport(width,height,mobile);await closeMenu();await new Promise(r=>setTimeout(r,260));
      const ids=phone?['panel-button-phone','mode-decor-phone','feed','play-mode','night','sound','take-photo','focus-view','more-button']:['panel-button','mode-decor','feed','aim-feed','play-mode','night','sound','take-photo','focus-view','more-button'];
      const layout=await page.evaluate(`(()=>{const rect=e=>{const r=e.getBoundingClientRect();return {l:r.left,r:r.right,t:r.top,b:r.bottom,w:r.width,h:r.height};};return {width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth,scrollHeight:document.documentElement.scrollHeight,tank:rect(document.getElementById('tank')),targets:${JSON.stringify(ids)}.map(id=>({id,...rect(document.getElementById(id))}))};})()`);
      check(`${width}×${height} ${night?'月光':'日光'}一屏放下、互不溢出${mobile?'且常用操作至少44px':''}`,layout.scrollWidth<=width&&layout.scrollHeight<=height&&layout.tank.w===width&&layout.tank.h===height&&layout.targets.every(r=>r.w>=(mobile?43.5:28)&&r.h>=(mobile?43.5:26)&&r.l>=0&&r.r<=width&&r.t>=0&&r.b<=height),JSON.stringify(layout));
      if(width===390)await page.shot(`gallery-390-${night?'night':'day'}-2d.png`);
    }
  }
  await page.setViewport(1440,900,false);await useNight(false);await useRenderer('3d');await closeMenu();
  const ready=await waitFor(page,`window.__mofish.renderer==='3d'&&window.__mofish.resourceInfo?.geometries>0`);
  check('展台为真实3D画面',Boolean(ready));
  await waitFor(page,`Math.abs(window.__mofish.lightingMix)<.012`,{timeoutMs:20000});await page.shot('gallery-desktop-day.png');
  await openList(page);await page.click('.fish-card');
  const detail=await page.evaluate(`(()=>{const r=document.getElementById('panel').getBoundingClientRect(),tag=document.getElementById('name-tag');return {panel:window.__mofish.panel,left:r.left,right:r.right,name:document.getElementById('fish-name').value,actual:window.__mofish.state.fish[0].name,tag:tag.hidden?null:tag.textContent};})()`);
  check('点鱼后侧栏翻到它的近况，只占窗口一角',detail.panel==='fish'&&detail.left>=8&&detail.right<320&&detail.name===detail.actual,JSON.stringify(detail));
  check('它的名字同时浮在水里那条鱼的头顶',await waitFor(page,`(()=>{const t=document.getElementById('name-tag');return !t.hidden&&t.textContent===window.__mofish.state.fish[0].name&&/translate/.test(t.style.transform);})()`,{timeoutMs:4000}));
  await closeMenu();await page.shot('gallery-desktop-fish-detail.png');
  const origName=await page.evaluate(`window.__mofish.state.fish[0].name`);
  await page.click('#follow-fish');
  check('跟随选中的鱼',await page.evaluate("window.__mofish.observing && window.__mofish.framing==='fish'"));
  await page.shot('gallery-follow.png');
  await page.click('#lens');
  check('不跟了以后留在近处',await page.evaluate("window.__mofish.framing==='close'"));
  await page.click('#lens');
  check('近处可切回整缸',await page.evaluate("window.__mofish.framing==='tank'"));
  await page.click('#focus-view');
  await page.click('#detail-rename');
  check('改名就在原处：名字变成可输入并全选',await page.evaluate(`(()=>{const i=document.getElementById('fish-name');return document.activeElement===i&&i.selectionStart===0&&i.selectionEnd===i.value.length;})()`));
  await key('Enter');
  check('未改动名字直接回车不产生修改',await page.evaluate(`document.activeElement?.id!=='fish-name'&&window.__mofish.state.fish[0].name===${JSON.stringify(origName)}`));
  await page.click('#detail-rename');
  await page.send('Input.insertText',{text:'小圆'});await key('Enter');
  check('输入新名字按回车就保存，列表同步更新',await page.evaluate(`window.__mofish.state.fish[0].name==='小圆'&&document.getElementById('fish-name').value==='小圆'&&document.querySelector('.fish-card b').textContent==='小圆'`));
  await page.click('#detail-rename');
  await page.send('Input.insertText',{text:'写错了'});await key('Escape');
  check('输到一半按 Esc 就放弃，原名还在',await page.evaluate(`window.__mofish.state.fish[0].name==='小圆'&&document.getElementById('fish-name').value==='小圆'&&window.__mofish.panel==='fish'`));
  await page.click('#inspector-close');
  check('收起侧栏后只剩水景，偏好会记住',await page.evaluate(`window.__mofish.panel===null&&JSON.parse(localStorage.getItem('mofish.prefs')).panel===false`));
  await key('s');
  check('按 S 又能叫出小鱼列表',await page.evaluate(`window.__mofish.panel==='list'`));
  await enterDecor(page);check('点布景才出现素材与完成按钮',await page.evaluate(`window.__mofish.editMode==='decor'&&window.__mofish.panel==='decor'&&document.getElementById('decor-library').getClientRects().length>0&&document.getElementById('float-confirm').getClientRects().length>0&&document.getElementById('focus-view').disabled&&document.getElementById('take-photo').disabled`));
  const undo="document.querySelector('[data-decor-action=\"undo\"]')";
  const undoEmpty=await page.evaluate(undo+'.disabled');
  await addDecor(page,'rock','seiryu');
  const tapOpenWater = async () => {
    const box = await page.box('#tank');
    for (const type of ['mousePressed','mouseReleased']) {
      await page.send('Input.dispatchMouseEvent', {type,x:box.w*.65,y:box.h*.14,button:'left',clickCount:1});
    }
  };
  await tapOpenWater();
  check('待放置时点空处不弄丢选中环或取消入口', await page.evaluate(`Boolean(window.__mofish.selectedDecor)
    && window.__mofish.selectionFeedback.id===window.__mofish.selectedDecor && !document.getElementById('float-cancel').hidden`));
  const inHand=await page.evaluate("window.__mofish.selectedDecor");
  await page.click('#more-button');
  await key('Escape');
  check('布景中 Esc 只关闭更多，保留未放下的素材', Boolean(inHand) && await page.evaluate(`
    !document.getElementById('more-settings').open && document.activeElement.id==='more-button'
    && window.__mofish.editMode==='decor' && window.__mofish.selectedDecor===${JSON.stringify(inHand)}`));
  const rockSwitch=await page.evaluate(`(()=>{const chips=[...document.querySelectorAll('#decor-types [data-decor-type]')];const other=chips.find(c=>c.getAttribute('aria-pressed')==='false');if(!other)return null;const target=other.dataset.decorType;other.click();return {count:chips.length,target,actual:window.__mofish.state.decor.at(-1).type,pressed:document.querySelector('#decor-types [aria-pressed="true"]')?.dataset.decorType};})()`);
  check('布景中可直接切换同类造景款式且即时生效',Boolean(rockSwitch&&rockSwitch.count===5&&rockSwitch.actual===rockSwitch.target&&rockSwitch.pressed===rockSwitch.target),JSON.stringify(rockSwitch));
  await page.shot('gallery-decor.png');
  await page.click('#float-confirm');
  await page.evaluate(`(() => {
    const picker=document.getElementById('decor-picker');
    picker.value=window.__mofish.state.decor.at(-1).id;
    picker.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  check('已放置的造景有明确选中反馈',await page.evaluate('Boolean(window.__mofish.selectedDecor) && window.__mofish.selectionFeedback.id===window.__mofish.selectedDecor'));
  await tapOpenWater();
  check('点空处同时取消选中环与变换工具',await page.evaluate(`window.__mofish.selectedDecor===null
    && window.__mofish.selectionFeedback.id===null && document.getElementById('decor-transform').hidden`));
  const undoReady=await page.evaluate('!'+undo+'.disabled');
  await page.evaluate("document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Z',metaKey:true,shiftKey:true,bubbles:true,cancelable:true}))");
  check('Mac 的重做快捷键不会被当成又一次撤销',await page.evaluate('!'+undo+'.disabled'));
  await page.click('[data-decor-action="undo"]');
  const undoReset=await page.evaluate(undo+'.disabled');
  check('布景撤销按钮随历史状态正确禁用与恢复',undoEmpty&&undoReady&&undoReset,JSON.stringify({undoEmpty,undoReady,undoReset}));
  await page.click('#float-confirm');
  // Real keyboard look-around and real reset button, not a mutation-capable debug API.
  await page.evaluate(`document.getElementById('tank').focus()`);await key('ArrowRight');
  const moved=await page.evaluate(`window.__mofish.cameraInfo`);await page.click('#more-button');await page.click('#camera-reset');
  const camera=await page.evaluate(`window.__mofish.cameraInfo`);
  check('镜头确实能转动，「回到默认视角」真的恢复整窗构图',!moved.isDefault&&camera.isDefault&&camera.zoom===1&&camera.x===0&&camera.lookX===0,JSON.stringify({moved,camera}));await closeMenu();
  const spot=await page.box('#tank');
  await page.send('Input.dispatchMouseEvent',{type:'mouseWheel',x:spot.l+spot.w*.7,y:spot.y,deltaX:0,deltaY:-240});
  check('滚轮直接朝指针处拉近，页面不跟着滚',await waitFor(page,'window.__mofish.cameraInfo.zoom>1.05&&window.__mofish.cameraInfo.x>0&&scrollY===0',{timeoutMs:3000}));
  await page.click('#camera-reset');await closeMenu();
  // 右键菜单：点在哪里就对哪里做事
  await page.send('Input.dispatchMouseEvent',{type:'mousePressed',x:spot.l+spot.w*.8,y:spot.y-spot.h*.2,button:'right',clickCount:1});
  await page.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:spot.l+spot.w*.8,y:spot.y-spot.h*.2,button:'right',clickCount:1});
  const menu=await waitFor(page,`(()=>{const m=document.getElementById('context-menu');if(m.hidden)return null;const r=m.getBoundingClientRect();return {items:[...m.querySelectorAll('button')].map(b=>b.firstChild.textContent),inside:r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight,focused:m.contains(document.activeElement)};})()`,{timeoutMs:3000});
  check('水里点右键弹出快捷菜单并接管键盘',Boolean(menu)&&menu.inside&&menu.focused&&['在这里喂食','拍照','静静看','关灯'].every(t=>menu.items.includes(t)),JSON.stringify(menu));
  await page.shot('gallery-context-menu.png');
  await page.evaluate("[...document.querySelectorAll('#context-menu button')].find(b=>b.textContent.includes('在这里喂食')).click()");
  check('「在这里喂食」只在那一处撒一份',await page.evaluate("document.getElementById('context-menu').hidden&&window.__mofish.motionInfo.foodCount===6"));
  await waitFor(page,"window.__mofish.motionInfo.foodCount===0",{timeoutMs:40000,intervalMs:300});
  await openList(page);await page.click('#add-fish');
  check('选鱼：九种都在，右边已经有一条在等，不必先选',await page.evaluate(`document.querySelectorAll('#species-options .species-card svg').length===9&&document.querySelector('#species-options [aria-pressed="true"]')&&document.querySelector('#new-fish-art svg')&&document.getElementById('new-fish-name').textContent.length>0`));
  await page.shot('gallery-field-guide.png');
  const priorIds=await page.evaluate("window.__mofish.state.fish.map(f=>f.id).join(',')");
  await page.click('[data-species="moon"]');
  check('选择鱼种先看它的样子和习性，不立刻入缸',await page.evaluate("document.getElementById('new-fish-kind').textContent==='月光银' && /水层/.test(document.getElementById('new-fish-habit').textContent) && window.__mofish.state.fish.map(f=>f.id).join(',')")===priorIds);
  await page.shot('gallery-new-fish.png');
  const firstArt=await page.evaluate("document.getElementById('new-fish-art').innerHTML");
  await page.click('#species-random');
  check('「换一条」给出同种的另一条，花色不同',await page.evaluate("document.getElementById('new-fish-kind').textContent==='月光银' && document.getElementById('new-fish-art').innerHTML")!==firstArt);
  await page.click('#adopt');
  check('确认后添鱼',await page.evaluate("window.__mofish.state.fish.map(f=>f.id).join(',')")!==priorIds);
  await page.click('#undo-fish');
  check('撤销只影响刚添加的那条鱼',await page.evaluate("window.__mofish.state.fish.map(f=>f.id).join(',')")===priorIds);
  const texBeforeBackdrop=await page.evaluate(`window.__mofish.resourceInfo?.textures`);
  await page.click('#more-button');await page.click('#backdrop-button');
  const backdropOpen=await page.evaluate(`(()=>{const d=document.getElementById('backdrop-dialog'),cards=[...document.querySelectorAll('#backdrop-presets .backdrop-card')];return {open:d.open,count:cards.length,tall:cards.every(c=>c.getBoundingClientRect().height>=44)&&getComputedStyle(d,'::backdrop').backgroundColor==='rgba(0, 0, 0, 0)'};})()`);
  check('背景面板展示五款内置候选，且不压暗正在看的水景',backdropOpen.open&&backdropOpen.count===5&&backdropOpen.tall,JSON.stringify(backdropOpen));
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
    const sample=await page.evaluate(`(async()=>{const img=document.getElementById('photo-preview');if(!img.src)return {};const blob=window.__galleryLastBlob,bytes=new Uint8Array(await blob.arrayBuffer());const canvas=document.createElement('canvas');canvas.width=img.naturalWidth;canvas.height=img.naturalHeight;const ctx=canvas.getContext('2d');ctx.drawImage(img,0,0);const p=ctx.getImageData(0,0,canvas.width,canvas.height).data;let lo=255,hi=0;const colors=new Set();for(let y=Math.round(canvas.height*.12);y<canvas.height*.72;y+=Math.max(1,Math.round(canvas.height/30))){for(let x=Math.round(canvas.width*.12);x<canvas.width*.88;x+=Math.max(1,Math.round(canvas.width/30))){const i=(y*canvas.width+x)*4;lo=Math.min(lo,p[i]);hi=Math.max(hi,p[i]);colors.add(p[i]+','+p[i+1]+','+p[i+2]);}}const inset=Math.max(12,Math.round(canvas.width/1.044*.022)),pictureWidth=canvas.width-inset*2,pictureHeight=canvas.height-inset*2-Math.max(64,Math.round(pictureWidth*.065)),viewRect=document.getElementById('tank').getBoundingClientRect();return {width:canvas.width,height:canvas.height,capturedAspect:pictureWidth/pictureHeight,viewAspect:viewRect.width/(viewRect.height-document.getElementById('toolbar').offsetHeight+8),bytes:blob.size,type:blob.type,signature:[...bytes.slice(0,8)],range:hi-lo,contentColors:colors.size,live:window.__galleryURLLive.size,visible:getComputedStyle(document.getElementById('photo-dialog')).visibility};})()`);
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
  await page.click('#more-button');await page.click('#fullscreen-menu');
  const fullscreen=await waitFor(page,`Boolean(document.fullscreenElement)`,{timeoutMs:5000});
  check('原生全屏入口仍能进入鱼缸',Boolean(fullscreen));
  if (fullscreen) {
    const full = await page.box('#tank');
    for (const type of ['mousePressed','mouseReleased']) {
      await page.send('Input.dispatchMouseEvent', {type, x:full.x, y:full.y, button:'right', clickCount:1});
    }
    await settle(page);
    check('全屏右键菜单在最上层，按钮能被点到', await page.evaluate(`(()=>{
      const menu=document.getElementById('context-menu');
      const button=menu.querySelector('button:not(:disabled)');
      if (menu.hidden || !button || !menu.contains(document.activeElement)) return false;
      const r=button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    })()`));
    const nightBefore=await page.evaluate('window.__mofish.state.night');
    await page.click('#context-menu button:last-child');
    check('全屏菜单可以开关灯并收起', await page.evaluate("document.getElementById('context-menu').hidden && !!document.fullscreenElement") && await page.evaluate('window.__mofish.state.night')!==nightBefore);
    await useNight(nightBefore);
  }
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
  await page.click('#focus-view');await settle(page);
  const immersed=await page.evaluate(`(()=>{const r=document.getElementById('tank').getBoundingClientRect();return {on:window.__mofish.observing,viewport:innerWidth,canvas:r.width,focus:document.activeElement.id,headerInert:document.getElementById('more-button').inert&&document.getElementById('feed').inert,gone:['panel','view-controls','more-button'].every(id=>document.getElementById(id).getClientRects().length===0),caption:getComputedStyle(document.getElementById('ambient-caption')).visibility};})()`);
  check('静静看占满视口且外部操作不进入键盘焦点',immersed.on&&immersed.canvas===immersed.viewport&&immersed.focus==='focus-view'&&immersed.headerInert&&immersed.gone,JSON.stringify(immersed));await page.shot('gallery-observation.png');
  await page.click('#take-photo');await waitFor(page,`document.getElementById('photo-preview').complete&&document.getElementById('photo-preview').naturalWidth>0`);check('沉浸状态中的图片预览真正可见',await page.evaluate(`getComputedStyle(document.getElementById('photo-dialog')).visibility==='visible'`));await key('Escape');
  const photoClosed=await waitFor(page,`!document.getElementById('photo-dialog').open`);if(!photoClosed)throw Error('Native Escape did not close photo; stop dependent checks.');check('摄影里的Esc只关图片，不意外退出观赏',await page.evaluate(`window.__mofish.observing&&!document.getElementById('photo-dialog').open`));
  await key('Escape');check('再次Esc回原页面，恢复焦点与可操作性',await page.evaluate(`!window.__mofish.observing&&!document.getElementById('more-button').inert&&document.activeElement.id==='focus-view'`));
  if(await page.evaluate('window.__mofish.observing'))throw Error('Observation did not exit; stop dependent checks.');
  await page.click('#focus-view');
  const warning=await page.evaluate(`(()=>{const original=Storage.prototype.setItem;Storage.prototype.setItem=function(){throw Error('isolated quota fixture');};try{document.dispatchEvent(new Event('visibilitychange'));}finally{Storage.prototype.setItem=original;}return {observing:window.__mofish.observing,warning:!document.getElementById('persistence-warning').hidden,visible:getComputedStyle(document.getElementById('persistence-warning')).visibility,menuInert:document.getElementById('more-button').inert};})()`);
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
    await page.setViewport(390,844,true);
    const phoneBox=await page.box('#tank');
    await openList(page);await settle(page);
    const lifted = "document.getElementById('toolbar').classList.contains('is-floating')";
    check(mode+' 竖屏抽屉展开时托起水景',await waitFor(page,lifted));
    await page.click('#focus-view');
    check(mode+' 抽屉隐藏后静静看恢复整缸',await waitFor(page,"window.__mofish.observing && !"+lifted));
    await page.click('#focus-view');await settle(page);
    check(mode+' 退出静静看时抽屉重新让出水景',await waitFor(page,"window.__mofish.panel==='list' && "+lifted));
    await page.setViewport(844,390,true);await settle(page);
    check(mode+' 带抽屉转横屏，侧栏保留而水面回到工具栏下',await waitFor(page,"window.__mofish.panel==='list' && !"+lifted));
    await page.setViewport(390,844,true);await settle(page);
    check(mode+' 再转竖屏，抽屉重新托起水景',await waitFor(page,lifted));
    await page.click('#list-panel [data-panel-close]');await settle(page);
    await waitFor(page,'!'+lifted);
    for (const restored of [false, true]) {
      await key('h');await settle(page);
      const tucked = await page.evaluate("window.__mofish.observing && window.__mofish.panel==="+(restored ? "'list'" : "null")+" && !"+visible('list-panel'));
      await key('s');await settle(page);
      check(mode+' 静静看按 S 打开可见列表，进入时抽屉'+(restored?'已开':'已关'),tucked && await page.evaluate(
        "!window.__mofish.observing && window.__mofish.panel==='list' && "+visible('list-panel')
        +" && document.getElementById('list-panel').contains(document.activeElement)"));
    }
    await key('s');await settle(page);
    await key('h');
    const wasQuiet = await page.evaluate('window.__mofish.observing && !window.__mofish.playMode');
    await key('t');
    check(mode+' 静静看按 T 进入逗鱼并显示已开启的按钮',wasQuiet && await page.evaluate(
      "!window.__mofish.observing && window.__mofish.playMode && document.getElementById('play-mode').getAttribute('aria-pressed')==='true' && "+visible('play-mode')));
    await key('Escape');
    check(mode+' Esc 退出逗鱼，回到无抽屉的整缸',await waitFor(page,
      "!window.__mofish.playMode && !window.__mofish.observing && !window.__mofish.panel && !"+lifted));
    // 手机上长按等于右键：真的发触摸，等菜单弹出来
    await page.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:phoneBox.x+60,y:phoneBox.y-120}]});
    const held=await waitFor(page,`(()=>{const m=document.getElementById('context-menu');return !m.hidden&&[...m.querySelectorAll('button')].some(b=>b.textContent.includes('在这里喂食'))&&[...m.querySelectorAll('button')].every(b=>b.getBoundingClientRect().height>=43.5);})()`,{timeoutMs:4000,intervalMs:60});
    await page.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    check(mode+' 手机上长按水面弹出同一份菜单，松手后还在',Boolean(held)&&await page.evaluate("!document.getElementById('context-menu').hidden"));
    await key('Escape');
    await page.setViewport(1440,900,false);await new Promise(r=>setTimeout(r,300));
    await waitFor(page,"window.__mofish.motionInfo.foodCount===0",{timeoutMs:40000,intervalMs:300});
    await page.click('#aim-feed');
    await key('Escape');
    check(mode+' 取消定点不投食',await page.evaluate("document.getElementById('aim-feed').getAttribute('aria-pressed')==='false' && window.__mofish.motionInfo.foodCount===0"));
    await page.click('#aim-feed');
    const box=await page.box('#tank');
    for(const type of ['mousePressed','mouseReleased']) {
      await page.send('Input.dispatchMouseEvent',{type,x:box.l+box.w*.62,y:box.y-box.h*.1,button:'left',clickCount:1});
    }
    check(mode+' 点击指定位置仅撒一份鱼食并退出定点',await page.evaluate("document.getElementById('aim-feed').getAttribute('aria-pressed')==='false' && window.__mofish.motionInfo.foodCount===6"));
  }
  await useRenderer('3d');await closeMenu();
  // 嵌在别处、被移出视野时停下来；窗口本身不滚动
  await page.evaluate("document.getElementById('aquarium').style.transform='translateY(-200vh)'");
  await waitFor(page,`window.__mofish.performanceInfo.active===false`,{timeoutMs:5000});
  const offscreen=await page.evaluate(`({active:window.__mofish.performanceInfo.active,rect:document.getElementById('tank').getBoundingClientRect().bottom})`);
  check('画面完全离开视野后停止渲染',offscreen.rect<=0&&!offscreen.active,JSON.stringify(offscreen));
  await page.evaluate("document.getElementById('aquarium').style.transform=''");await closeMenu();
  await page.evaluate(`Date.now=window.__galleryRealNow;URL.createObjectURL=window.__galleryCreate;URL.revokeObjectURL=window.__galleryRevoke;`);
  const errors=page.errors().filter(e=>!/Failed to load resource/.test(e));check('整体升级没有前端或CSP异常',errors.length===0,errors.slice(0,3).join(' | '));
  const cloudCalls=page.events.filter(e=>e.method==='Network.requestWillBeSent'&&/\/rest\/v1|\/auth\/v1/.test(e.params.request.url));check('游客观赏/摄影/选鱼不发云请求',cloudCalls.length===0,String(cloudCalls.length));
  writeFileSync(path.join(runDir,'gallery-resource-check.json'),JSON.stringify({resourcesBefore,resourceSample,offscreen,photoDownloads:readdirSync(downloads).filter(f=>f.endsWith('.png'))},null,2));
}
