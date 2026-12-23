import { validate, cloneState } from '../model.js';
import { STATUS } from './sync.js';
import { diffSharedState, applySharedOperations } from './shared-operations.js';
// A local outbox is scoped to identity + aquarium. No whole-save upload exists on this path.

// 服务端明确拒绝、原样重试也不会成功的改动。它们必须交给用户处理，不能一直堵在队首：
// 例如两人同时放进最后一条鱼，后到的那次永远是 invalid_state。
const REFUSED=new Set(['conflict','invalid_state','invalid_operation','server_growth_only','operation_mismatch']);
const MAX_BITES=8; // 与服务端单条进食记录的上限一致
export function createSharedSyncEngine({api,store,getState,setState,onStatus=()=>{},onNotice=()=>{},onRevoked=()=>{},isOnline=()=>navigator.onLine!==false,setTimeoutFn=setTimeout,clearTimeoutFn=clearTimeout,pollMs=15000}={}){
 let session=null,id=null,role=null,generation=0,revision=null,base=null,shadow=null,queue=[],feeds=[],conflict=null,status=STATUS.GUEST;
 let timer=null,watchdog=null,inFlight=null,again=false,active=false,paused=false,subscriptionBound=false;
 let retryPending=false,cacheFailed=false,checkingAccess=false;
 let known=new Set(); // 本页见过的操作编号，用来分辨哪些是另一个页面留下的
 const bitesOf=list=>list.reduce((sum,item)=>sum+item.bites,0);
 const uid=()=>session?.user?.id;
 const canEdit=()=>active&&!checkingAccess&&['owner','editor'].includes(role);
 function snapshot(){return {user:session?.user||null,aquariumId:id,revision,baseRevision:revision,mode:active?'cloud':'guest',configured:true,status,cacheFailed,dirty:queue.length>0,pendingFeeds:bitesOf(feeds),busy:Boolean(inFlight),role,conflict:conflict?{reason:'pending',cloudRevision:revision}:null,isShared:active};}
 function emit(next=status,message=''){status=next;onStatus({...snapshot(),message});}
 // 同一账号开着两个页面时，它们共用一份本机队列。写入前先看有没有本页从没见过的改动：
 // 那是另一个页面还没送出的，原样留着，不能覆盖掉。
 function keepOthers(field,mine){
  const stored=store.readMeta(uid(),id);
  if(stored?.kind!=='shared-v1'||!Array.isArray(stored[field]))return mine;
  const others=stored[field].filter(item=>typeof item?.id==='string'&&!known.has(item.id));
  return others.length?[...others,...mine]:mine;
 }
 function persistLocal(){
  if(!active||!uid()||!id||!shadow||checkingAccess)return false;
  // The outbox and its shadow are one atomic storage value. Never advance
  // the secondary display copy if the authoritative outbox could not be written.
  const ok=store.writeMeta(uid(),id,{kind:'shared-v1',revision,base,shadow,queue:keepOthers('queue',queue),feeds:keepOthers('feeds',feeds),role,paused})
    &&store.writeAccountState(uid(),id,getState());
  cacheFailed=!ok;
  return ok;
 }
 function schedule(){if(timer!==null)clearTimeoutFn(timer);const gen=generation;timer=setTimeoutFn(()=>{timer=null;if(gen===generation)syncNow({reason:'edit'});},650);}
 function markDirty(){
  if(!active||!shadow||checkingAccess)return false;
  if(!canEdit()){
   if(diffSharedState(shadow,getState()).length){setState(cloneState(shadow));onNotice('当前仅可观看这个鱼缸。');return false;}
   shadow=cloneState(getState());return persistLocal();
  }
  try{
   const ops=diffSharedState(shadow,getState());
   if(ops.length){if(queue.length>=200)throw Error('离线操作较多，请先联网同步；当前改动请导出备份。');const item={id:crypto.randomUUID(),ops};known.add(item.id);queue.push(item);}
   shadow=cloneState(getState());if(conflict)conflict.localState=cloneState(shadow);
   if(!persistLocal())throw Error('本机缓存暂不可用，请先导出保留进度。');
   if(conflict)emit(STATUS.CONFLICT);else if(!isOnline())emit(STATUS.OFFLINE);else if(queue.length){emit(STATUS.SYNCING);schedule();}
   return true;
  }catch(e){store.writeBackup(uid(),id,getState());emit(STATUS.ERROR,e.message);return false;}
 }
 function queueFeed(fishId,bites=1){
  if(!canEdit()||!base)return {ok:false,skipped:'viewer'};
  if(feeds.length>=200){onNotice('进食记录较多，请先联网同步。');return {ok:false,skipped:'limit'};}
  // 还没送出的同一条鱼的进食合并成一条，连喂几下也只是几次请求；口数不变。
  const open=feeds.find(item=>item.fishId===fishId&&!item.tried&&item.bites+bites<=MAX_BITES);
  if(open)open.bites+=bites;
  else{const item={id:crypto.randomUUID(),fishId,bites};known.add(item.id);feeds.push(item);}
  if(!persistLocal()){
   if(open)open.bites-=bites;else feeds.pop();
   emit(STATUS.ERROR,'这口进食没能保存。请释放本机空间后再喂。');
   return {ok:false,skipped:'storage'};
  }
  if(isOnline()){emit(STATUS.SYNCING);schedule();}else emit(STATUS.OFFLINE);
  return {ok:true};
 }
 function raiseConflict(server,reason='conflict'){conflict={localState:cloneState(getState()),cloudState:cloneState(server),cloudRevision:revision};paused=true;persistLocal();emit(STATUS.CONFLICT,reason==='conflict'?'同一物件有了新改动。你的版本已保留，请选择如何处理。':'鱼缸已经满了，或这项改动不再合适。你的版本已保留，请选择如何处理。');}
 // 开关灯没有「两份内容」可比：以最后按下的为准，自动对齐，不打断任何人。
 // 只改确定没有送达过的操作；改过内容就换新编号，避免和旧请求混淆。
 function alignLights(server,refused=null){
  let night=server.night,changed=false;
  queue=queue.map(item=>{
   if(item.tried&&item!==refused){for(const op of item.ops)if(op.kind==='set_night')night=op.value;return item;}
   let touched=false;const ops=[];
   for(const op of item.ops){
    if(op.kind!=='set_night'){ops.push(op);continue;}
    if(op.value===night){touched=true;continue;}
    if(op.before!==night){touched=true;ops.push({...op,before:night});}else ops.push(op);
    night=op.value;
   }
   if(!touched)return item;
   changed=true;const next={id:crypto.randomUUID(),ops};known.add(next.id);return next;
  }).filter(item=>item.ops.length);
  return changed;
 }
 function adopt(data){
  const server=validate(data.state_json);role=data.role||role;revision=Number(data.revision);base=cloneState(server);
  if(queue.length)alignLights(server);
  if(queue.length){
   const projected=applySharedOperations(server,queue.flatMap(q=>q.ops));
   if(!projected.ok){raiseConflict(server);return false;}
   const sound=getState().sound;setState(validate(projected.state));getState().sound=sound;
  }else{const sound=getState().sound;setState(server);getState().sound=sound;}
  shadow=cloneState(getState());persistLocal();return true;
 }
 async function revoke(){
  if(!active)return;const user=uid(),room=id;
  const hasChanges=Boolean(queue.length||feeds.length);
  const backedUp=hasChanges&&Boolean(store.writeBackup(user,room,getState()));
  paused=true;role=null;
  const cached=persistLocal();
  const revokeGen=++generation;subscriptionBound=false;await api.stopRealtime();if(generation!==revokeGen)return;
  if(watchdog!==null)clearTimeoutFn(watchdog);watchdog=null;
  if(hasChanges&&!backedUp&&!cached){
   emit(STATUS.SIGNED_OUT,'共享权限已撤销，改动未能备份。请保留此页，先导出鱼缸。');
   return;
  }
  emit(STATUS.SIGNED_OUT,backedUp?'共享权限已撤销，未上传的改动已备份。':'共享权限已撤销。');
  onRevoked({hasChanges,backedUp,cached});
 }
 // 登录过期不等于被移出鱼缸：画面和改动都留着，重新登录后接着同步。
 function expire(){
  retryPending=false;
  emit(STATUS.SIGNED_OUT,persistLocal()?'登录已过期，改动保存在本机。重新登录后会继续同步。':'登录已过期，本机也没能保存。请先导出鱼缸，再重新登录。');
 }
 async function failed(res,gen){
  if(gen!==generation)return {ok:false,skipped:'stale'};
  if(res.code==='not_authenticated'){expire();return res;}
  if(['forbidden','not_found'].includes(res.code)){await revoke();return res;}
  retryPending=['network_error','timeout','offline','bad_response'].includes(res.code);
  const saved=persistLocal();
  emit(isOnline()?STATUS.ERROR:STATUS.OFFLINE,saved?(res.error||'连接中断，改动已保存在本机。'):'本机保存也未完成，请保留此页并导出。');return res;
 }
 async function syncWork({reason='manual',settle=true}={},gen){
  if(checkingAccess)return {ok:false,skipped:'checking'};
  if(!active||!isOnline()){if(active){retryPending=true;emit(STATUS.OFFLINE);}return {ok:false,skipped:'offline'};}
  if(conflict)return {ok:false,skipped:'conflict'};
  retryPending=false;emit(STATUS.SYNCING);
  const checked=await api.probe(id);if(gen!==generation)return {ok:false,skipped:'stale'};
  if(!checked.ok)return failed(checked,gen);
  role=checked.data.role;
  if(!canEdit()&&(queue.length||feeds.length)){const latest=await api.get(id);if(gen!==generation)return {ok:false,skipped:'stale'};if(!latest.ok)return failed(latest,gen);raiseConflict(latest.data.state_json);return {ok:false,skipped:'role_changed'};}
  while(queue.length){
   const item=queue[0];item.tried=true;const result=await api.apply(id,item.id,item.ops);
   if(gen!==generation)return {ok:false,skipped:'stale'};
   if(!result.ok){
    if(REFUSED.has(result.code)){
     const fresh=await api.get(id);if(gen!==generation)return {ok:false,skipped:'stale'};if(!fresh.ok)return failed(fresh,gen);
     revision=Number(fresh.data.revision);
     if(result.code==='conflict'&&alignLights(fresh.data.state_json,item)){persistLocal();continue;}
     raiseConflict(fresh.data.state_json,result.code);return result;
    }
    return failed(result,gen);
   }
   queue=queue.filter(q=>q!==item);if(!adopt(result.data))return {ok:false,skipped:'conflict'};
  }
  while(feeds.length){
   const item=feeds[0];item.tried=true;const r=await api.feed(id,item.id,item.fishId,item.bites);if(gen!==generation)return {ok:false,skipped:'stale'};
   if(!r.ok){
    if(r.code==='rate_limited'){ // 今天的营养早已到上限，多出来的不影响成长；不能因此让整缸一天都同步失败
     feeds=[];persistLocal();onNotice('今天喂得够多了，多出来的就不记啦，小鱼已经很饱。');break;
    }
    if(r.code==='not_found'){
     const latest=await api.get(id);if(gen!==generation)return {ok:false,skipped:'stale'};
     if(!latest.ok)return failed(latest,gen);
     role=latest.data.role;
     if(!canEdit()){revision=Number(latest.data.revision);raiseConflict(latest.data.state_json);return {ok:false,skipped:'role_changed'};}
     if(!latest.data.state_json.fish.some(fish=>fish.id===item.fishId)){
      feeds.shift();persistLocal();onNotice('伙伴已移走这条鱼，它的待同步进食已结束。');continue;
     }
     emit(STATUS.ERROR,'这口进食暂未确认，已留在本机稍后重试。');return r;
    }
    return failed(r,gen);
   }
   feeds.shift();persistLocal();
  }
  if(canEdit()&&settle){const r=await api.settle(id);if(gen!==generation)return {ok:false,skipped:'stale'};if(!r.ok)return failed(r,gen);}
  // Always read a fresh authorized snapshot after writes/settlement and on reconnection.
  const fresh=await api.get(id);if(gen!==generation)return {ok:false,skipped:'stale'};
  if(!fresh.ok)return failed(fresh,gen);
  if(!adopt(fresh.data))return {ok:false,skipped:'conflict'};
  emit(queue.length||feeds.length?STATUS.SYNCING:STATUS.SYNCED);await bindRealtime(gen);return {ok:true,reason};
 }
 function syncNow(options={}){
  if(inFlight){again=true;return inFlight;}
  const gen=generation;
  const job=syncWork(options,gen).catch(()=>{if(gen===generation){retryPending=true;emit(STATUS.ERROR,persistLocal()?'暂时未能同步，改动仍在本机。':'未能保存，请保留此页并导出。');}return {ok:false};});
  inFlight=job;
  job.finally(()=>{if(inFlight===job){inFlight=null;if(gen===generation&&active){emit();if(again&&!conflict){again=false;schedule();}}}});
  return job;
 }
 function watch(gen){
  if(gen!==generation||!active||watchdog!==null)return;
  watchdog=setTimeoutFn(async()=>{
   watchdog=null;if(gen!==generation||!active)return;
   try{
    if(isOnline()&&!(typeof document!=='undefined'&&document.hidden)){
     const probe=await api.probe(id);if(gen!==generation)return;
     if(!probe.ok&&probe.code==='not_authenticated'){expire();return;}
     if(!probe.ok&&probe.code==='forbidden'){await revoke();return;}
     if(probe.ok&&retryPending&&!conflict&&!inFlight)await syncNow({reason:'retry'});
     else if(probe.ok&&(probe.data.role!==role||Number(probe.data.revision)!==revision))syncNow({reason:'watchdog',settle:false});
     else if(probe.ok&&!subscriptionBound)await bindRealtime(gen);
    }
   }catch{
    if(gen===generation&&active){emit(STATUS.ERROR,persistLocal()?'权限检查暂时中断，改动仍在本机，稍后自动重试。':'权限检查中断，未能在本机保存。请先导出。');}
   }finally{watch(gen);}
  },pollMs);
 }
 async function bindRealtime(gen){
  if(subscriptionBound||gen!==generation||!active||!isOnline())return;
  // Permission checks must not depend on a successful WebSocket handshake.
  watch(gen);subscriptionBound=true;
  try{
   await api.subscribe(id,()=>{if(gen===generation&&active&&!conflict)syncNow({reason:'realtime',settle:false});},state=>{
    if(gen===generation&&active){onStatus({...snapshot(),realtime:state});if(state==='READY'&&!conflict)syncNow({reason:'realtime-ready',settle:false});}
   });
  }catch{
   if(gen===generation&&active){subscriptionBound=false;onStatus({...snapshot(),realtime:'CHANNEL_ERROR'});}
  }
 }
 async function start(nextSession,aquariumId){
  const stopping=stop();const gen=generation;const stopped=await stopping;if(stopped?.ok===false)return stopped;if(gen!==generation)return {ok:false,skipped:'stale'};
  active=true;session=nextSession;id=aquariumId;
  const cached=store.readMeta(uid(),id);
  queue=[];feeds=[];paused=false;conflict=null;base=null;shadow=null;revision=null;role=null;
  known=new Set();checkingAccess=true;
  if(cached?.kind==='shared-v1'){
   try{
    const saved=validate(cached.shadow);
    const savedBase=validate(cached.base);
    if(!Array.isArray(cached.queue)||!Array.isArray(cached.feeds)
      ||!cached.queue.every(q=>typeof q?.id==='string'&&Array.isArray(q.ops)&&q.ops.every(op=>typeof op?.kind==='string'))
      ||!cached.feeds.every(f=>typeof f?.id==='string'&&typeof f.fishId==='string'&&Number.isInteger(f.bites)&&f.bites>0))
      throw Error('Invalid offline queue');
    // 上次可能已经送出、只是没等到回音：标记为试过，之后不再合并或改写它们。
    base=savedBase;shadow=saved;queue=cached.queue.map(q=>({...q,tried:true}));feeds=cached.feeds.map(f=>({...f,tried:true}));
    for(const item of [...queue,...feeds])known.add(item.id);
    revision=cached.revision;paused=Boolean(cached.paused);
   }catch{
    // Archive the broken queue with its readable aquarium before replacement.
    let saved;
    try{saved=validate(cached.shadow);}catch{saved=store.readAccountState(uid(),id);}
    if(!saved||!store.writeBackup(uid(),id,{...saved,recovery:cached})){
     cacheFailed=true;
     if(saved)setState(cloneState(saved));
     emit(STATUS.ERROR,'共享记录受损，未能另存原件。请先导出存档，释放空间后再打开。');
     return {ok:false,code:'backup_failed'};
    }
    onNotice('共享记录不完整，已将本机副本留在账号备份中。');
   }
   if(shadow)setState(cloneState(shadow));
  }
  else {
   const legacyPending=store.readPending?.(uid(),id)?.state;
   if(legacyPending){
    if(!store.writeBackup(uid(),id,legacyPending)){emit(STATUS.ERROR,'旧版未上传存档暂时无法备份，请先导出后再打开。');return {ok:false};}
    onNotice('旧版未上传副本已保留在账号备份中，当前恢复云端；可先导出备份查看。');
   }
   feeds=(store.readFeeds?.(uid(),id)||[]).map(item=>({id:item.op,fishId:item.fishId,bites:item.bites,tried:true}));
   for(const item of feeds)known.add(item.id);
  }
  emit(STATUS.SYNCING);
  let res;
  try{res=await api.get(id);}catch{res={ok:false,code:'network_error'};}
  if(gen!==generation)return {ok:false,skipped:'stale'};
  checkingAccess=false;
  if(!res.ok){
   if(shadow&&['network_error','timeout','offline'].includes(res.code)){
    role=paused?null:cached.role;
    retryPending=true;emit(STATUS.OFFLINE,res.error);watch(gen);return {ok:true,offline:true};
   }
   const failure=await failed(res,gen);
   if(gen===generation&&retryPending)watch(gen);
   return failure;
  }
  if(paused&&(queue.length||feeds.length)){role=res.data.role;revision=Number(res.data.revision);raiseConflict(res.data.state_json);}
  else if(queue.length){
   // A queued operation may already have committed before its response was lost.
   // Retry its original UUID before comparing its `before` fields to the server.
   role=res.data.role;
  }else adopt(res.data);
  if(!conflict)await syncNow({reason:'open'});
  if(gen!==generation)return {ok:false,skipped:'stale'};
  await bindRealtime(gen);
  return {ok:true};
 }
 async function stop({discard=false}={}){
  if(active&&shadow&&!checkingAccess&&!persistLocal()&&(queue.length||feeds.length)&&!discard){
   emit(STATUS.ERROR,'改动尚未在本机保存。请先导出或恢复同步，再切换鱼缸。');
   return {ok:false,code:'storage'};
  }
  retryPending=false;cacheFailed=false;checkingAccess=false;generation++;active=false;subscriptionBound=false;
  if(timer!==null)clearTimeoutFn(timer);if(watchdog!==null)clearTimeoutFn(watchdog);timer=null;watchdog=null;inFlight=null;again=false;
  session=null;id=null;role=null;base=null;shadow=null;queue=[];feeds=[];conflict=null;paused=false;status=STATUS.GUEST;
  await api.stopRealtime();
 }
 async function resolveConflict(choice){
  if(!conflict)return {ok:true};if(choice==='later')return {ok:true,skipped:'later'};
  const gen=generation,fresh=await api.get(id);if(gen!==generation)return {ok:false,skipped:'stale'};if(!fresh.ok)return failed(fresh,gen);
  if(choice!=='cloud'&&(choice!=='local'||!canEdit()))return {ok:false};
  const backup=(state,stamp)=>{
   try{if(store.writeBackup(uid(),id,state,stamp))return true;}catch{ /* Keep the conflict intact if local storage rejects a backup. */ }
   emit(STATUS.CONFLICT,'备份暂时无法保存，请先导出需要保留的存档，再重试处理冲突。');return false;
  };
  if(!backup(getState()))return {ok:false,code:'backup_failed'};
  if(choice==='cloud'){
   queue=[];feeds=[];paused=false;conflict=null;adopt(fresh.data);emit(STATUS.SYNCED);return {ok:true};
  }
  if(choice!=='local'||!canEdit())return {ok:false};
  // Reapply only this device's intended fields. Never replace unrelated remote changes.
  // 一项一项放：放不下的（缸满了、同编号已被占用）留在备份里，其余照常保留。
  const server=validate(fresh.data.state_json);
  let merged=server,left=0;
  for(const op of queue.flatMap(q=>q.ops)){
   const next=applySharedOperations(merged,[op],{strict:false});
   if(!next.ok){left+=1;continue;}
   try{merged=validate(next.state);}catch{left+=1;}
  }
  if(!backup(server,Date.now()+1))return {ok:false,code:'backup_failed'};
  const ops=diffSharedState(server,merged);
  queue=[];if(ops.length){const item={id:crypto.randomUUID(),ops};known.add(item.id);queue.push(item);}
  conflict=null;paused=false;base=server;revision=Number(fresh.data.revision);setState(merged);shadow=cloneState(getState());persistLocal();
  onNotice(left?`鱼缸已经满了，有 ${left} 项改动没有放进去，完整的一份留在账号备份里。`:'保留了你的目标物件改动，其余伙伴的新内容也会留下。');return syncNow({reason:'resolve'});
 }
 // 页面随时会被系统冻结（锁屏、切走）：直接送出改动本身，不先往返确认权限。
 // 编号不变，之后的正常同步会认出它已经送达，不会重复生效。
 function sendOff(){
  if(!active||conflict||!canEdit()||!isOnline())return Promise.resolve({ok:false,skipped:'idle'});
  persistLocal();
  const leaving=queue.slice(0,6);
  for(const item of leaving){item.tried=true;Promise.resolve(api.apply(id,item.id,item.ops,{keepalive:true})).catch(()=>{});}
  if(leaving.length||feeds.length)schedule();
  return Promise.resolve({ok:true,sent:leaving.length});
 }
 return {start,stop,dispose:stop,markDirty,persistLocal,syncNow,flush:(options={})=>options.keepalive?sendOff():syncNow(options),queueFeed,resolveConflict,
  handleOnline:()=>syncNow({reason:'reconnect'}),handleOffline:()=>{persistLocal();emit(STATUS.OFFLINE);},
  conflictDetail:()=>conflict?{reason:'pending',cloudKnown:true,localFish:conflict.localState.fish,cloudFish:conflict.cloudState.fish,localDecor:conflict.localState.decor,cloudDecor:conflict.cloudState.decor}:null,
  get snapshot(){return snapshot();},get generation(){return generation;},get isCloud(){return active;},get isDirty(){return queue.length>0;},get pendingFeeds(){return bitesOf(feeds);},get canEdit(){return canEdit();},get role(){return role;}};
}
