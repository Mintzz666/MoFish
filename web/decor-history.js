import { cloneState, validate } from './model.js';

function same(a,b) {
  if (!a || !b) return a === b;
  return Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => a[k] === b[k]);
}

// One inverse per completed gesture. Never restore a previous room snapshot.
export function createDecorHistory({getScope, limit=20}) {
  let scope;
  const entries=[];
  function checkScope() {
    const current=getScope();
    if (current!==scope) { scope=current; entries.length=0; }
  }
  return {
    get length(){checkScope();return entries.length;},
    clear(){scope=getScope();entries.length=0;},
    discardObject(id){
      checkScope();
      for(let i=entries.length-1;i>=0;i--) if(entries[i].id===id) entries.splice(i,1);
    },
    record(before, after, id){
      checkScope();
      const index=before.decor.findIndex(item=>item.id===id);
      const prior=before.decor[index]??null;
      const expected=after.decor.find(item=>item.id===id)??null;
      if (same(prior,expected)) return;
      entries.push(cloneState({id,index,prior,expected}));
      if(entries.length>limit)entries.shift();
    },
    restore(state, now=Date.now()){
      checkScope();
      const entry=entries.pop();
      if(!entry)return null;
      const {id,index,prior,expected}=entry;
      const decor=state.decor.slice();
      const pos=decor.findIndex(item=>item.id===id);
      if(!same(decor[pos]??null,expected)) throw Error('这件造景已有新变化，已保留最新布置。');
      if(!prior)decor.splice(pos,1);
      else if(pos<0)decor.splice(index,0,prior);
      else decor[pos]=prior;
      const restored=validate({...state,decor,savedAt:now},now);
      if(restored.decor.length!==decor.length)throw Error('已没有足够的造景位置。');
      return restored;
    }
  };
}
