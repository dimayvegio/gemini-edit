'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createMiniGuard}=require('../extensions/chrome/mini-guard');
function setup(){
  const calls=[],tab={id:8,windowId:9,url:'https://gemini.google.com/u/1/app/abc',autoDiscardable:true};
  const win={type:'popup',state:'minimized',focused:false};
  const config={mode:'mini',account:'/u/1'};
  const browser={
    windows:{get:async()=>win,update:async(id,opts)=>{calls.push([id,opts]);Object.assign(win,opts);}},
    tabs:{update:async(id,opts)=>{calls.push([id,opts]);Object.assign(tab,opts);},reload:async id=>calls.push(['reload',id])}
  };
  const guard=createMiniGuard({browser,storage:{get:async()=>({managedGeminiTabId:8})},
    getTab:async id=>id===8?tab:null,chatRoute:()=>({fresh:'https://gemini.google.com/u/1/app'}),
    now:()=>1000,sleep:async()=>{tab.frozen=false;},guard:async()=>{}});
  return {calls,tab,win,config,check:async busy=>{guard.changed(8);await guard.check(config,busy);}};
}
test('Mini prevents auto discard without showing a healthy popup',async()=>{
  const s=setup();await s.check(false);await s.check(true);
  assert.deepEqual(s.calls,[[8,{autoDiscardable:false}]]);
});
test('Mini thaws a frozen popup without focus and minimizes again with a cooldown',async()=>{
  const s=setup();s.tab.frozen=true;await s.check(true);
  s.tab.frozen=true;await s.check(true);
  assert.deepEqual(s.calls,[[8,{autoDiscardable:false}],[9,{state:'normal',focused:false}],[9,{state:'minimized'}]]);
});
test('Only reload discarded Mini when idle, never replay an active request',async()=>{
  const s=setup();s.tab.discarded=true;await s.check(true);assert.equal(s.calls.length,1);
  await s.check(false);await s.check(false);
  assert.deepEqual(s.calls.slice(1),[['reload',8]]);
});
test('Mini ignores personal windows, other accounts, and other modes',async()=>{
  for(const change of [s=>s.win.type='normal',s=>s.config.account='/u/2',s=>s.config.mode='tab']){
    const s=setup();s.tab.frozen=true;change(s);await s.check(false);assert.deepEqual(s.calls,[]);
  }
});
