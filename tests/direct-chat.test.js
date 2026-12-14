'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createChatPanel,html}=require('../extensions/vscode/src/chat-panel');
function setup(){
  let receive,latest; const errors=[],actions=[],copied=[],opened=[];
  const bridge={jobs:new Map(),lastSeen:Date.now(),add(job){this.jobs.set(job.id,job);}};
  const webview={postMessage(state){if(state.type==='actionResult')actions.push(state);else latest=state;},onDidReceiveMessage(fn){receive=fn;}};
  const panel={webview,onDidDispose(){},onDidChangeViewState(){}};
  const vscode={ViewColumn:{Beside:2},window:{createWebviewPanel:()=>panel},Uri:{parse:u=>u},env:{clipboard:{writeText:async t=>copied.push(t)},openExternal:async u=>{opened.push(u);return true;}}};
  const chat=createChatPanel({vscode,security:{},requireBridge:()=>bridge,captureTarget:()=>{},documentSnapshot:()=>{},preview:()=>{},report:e=>errors.push(e.message)});
  chat.open();
  const call=async message=>{receive(message);for(let i=0;i<100;i++){await new Promise(r=>setImmediate(r));if(latest&&!latest.busy)return;}throw Error('Chat did not become idle');};
  return {bridge,call,receive,state:()=>latest,errors,actions,copied,opened};
}
test('direct Send queues an approved question without opening a preview; second request is blocked',async()=>{
 const s=setup();await s.call({type:'sendDirect',kind:'chat',instruction:'Hello Gemini'});assert.equal(s.bridge.jobs.size,1);const job=[...s.bridge.jobs.values()][0];assert.equal(job.instruction,'Hello Gemini');assert.equal(job.status,'pending');assert.equal(s.state().draft,null);assert.equal(s.state().lastQueuedId,job.id);await s.call({type:'sendDirect',kind:'chat',instruction:'Duplicate'});assert.equal(s.bridge.jobs.size,1);assert.match(s.errors[0],/Finish or cancel/);
});
test('direct Send runs secret checks and optional preview never queues until explicit send',async()=>{
 const s=setup();await s.call({type:'sendDirect',kind:'chat',instruction:'Use AIza'+'A'.repeat(35)});assert.equal(s.bridge.jobs.size,0);assert.match(s.errors[0],/Potential secret/);await s.call({type:'prepare',kind:'chat',instruction:'Explain a FIFO'});assert.equal(s.bridge.jobs.size,0);assert.ok(s.state().draft);await s.call({type:'send',id:s.state().draft.id});assert.equal(s.bridge.jobs.size,1);assert.equal(s.state().draft,null);
});
test('direct Send and optional Preview are both available, with Ctrl+Enter shortcut',()=>{const p=html('nonce');assert.match(p,/id="sendDirect">Send/);assert.match(p,/id="prepare" class="secondary">Preview prompt/);assert.match(p,/event\.key==='Enter'/);});

test('model options captured on direct Send and preview, not a later arbitrary selection',async()=>{const s=setup();await s.call({type:'prepare',kind:'chat',instruction:'Explain FIFO',requestedModel:'neon-medium'});assert.equal(s.state().draft.requestedModel,'neon-medium');await s.call({type:'send',id:s.state().draft.id,requestedModel:'auto'});assert.equal([...s.bridge.jobs.values()][0].requestedModel,'neon-medium');const other=setup();await other.call({type:'sendDirect',kind:'chat',instruction:'Explain AXI',requestedModel:'hydrogen'});assert.equal([...other.bridge.jobs.values()][0].requestedModel,'hydrogen');});
test('invalid model does not queue a prompt',async()=>{const s=setup();await s.call({type:'sendDirect',kind:'chat',instruction:'Hello',requestedModel:'unavailable'});assert.equal(s.bridge.jobs.size,0);assert.match(s.errors[0],/Invalid Gemini model/);});

test('clipboard and explicit HTTP link actions work while chat is busy; other schemes are rejected',async()=>{
 const s=setup();s.receive({type:'sendDirect',kind:'chat',instruction:'Hello'});assert.equal(s.state().busy,true);s.receive({type:'copyText',text:'https://example.com/a'});await new Promise(r=>setImmediate(r));assert.deepEqual(s.copied,['https://example.com/a']);assert.equal(s.actions.at(-1).message,'Copied to clipboard');await s.call({type:'openLink',url:'https://example.com/a'});assert.deepEqual(s.opened,['https://example.com/a']);await s.call({type:'openLink',url:'command:evil'});assert.equal(s.opened.length,1);assert.match(s.actions.at(-1).message,/HTTP/);
});
