'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {makeConversation,parseAgentReply,prepareResult}=require('../extensions/vscode/src/conversation');
const {Bridge}=require('../extensions/vscode/src/bridge');
const {freshToken,requestAuthorization}=require('../extensions/vscode/src/auth');
const {html}=require('../extensions/vscode/src/chat-panel');
const vm=require('node:vm');
function target(name,text='old'){return {uri:'file:///repo/'+name,filename:name,language:'systemverilog',version:1,fullText:text,selectedText:text,start:0,end:text.length,eol:'\n'};}
const result=(edits,summary='Plan')=>JSON.stringify({summary,edits});
const fresh=async t=>({uri:t.uri,version:t.version,text:t.fullText});
function agent(){return makeConversation({kind:'agent',instruction:'Coordinate the RTL and testbench',targets:[target('rtl.sv'),target('tb.sv')]});}
test('chat can omit context; agent needs distinct bounded full-file snapshots',()=>{
  const chat=makeConversation({kind:'chat',instruction:'Explain SVA'});assert.match(chat.prompt,/Explain SVA/);assert.equal(chat.targets.length,0);
  assert.throws(()=>makeConversation({kind:'agent',instruction:'Edit'}),/one to five/);
  assert.throws(()=>makeConversation({kind:'agent',instruction:'Edit',targets:[target('a'),target('a')]}),/distinct/);
  assert.throws(()=>makeConversation({kind:'chat',instruction:'Edit',targets:[target('a','x'.repeat(65537))]}),/64 KiB/);
  assert.throws(()=>makeConversation({kind:'chat',instruction:'Edit',targets:[target('a','password = "example-secret"')]}),/CREDENTIAL_LITERAL/);
  assert.throws(()=>makeConversation({kind:'chat',instruction:'password = "example-secret"'}),/CREDENTIAL_LITERAL/);
  const job=agent();assert.deepEqual(job.targets.map(t=>t.fileId),['F1','F2']);assert.match(job.prompt,/complete replacement/);assert.ok(!job.prompt.includes('file:///repo/'));
});
test('strict agent JSON refuses unknown IDs, duplicate IDs, arbitrary paths and incomplete data',()=>{
  const {targets}=agent();
  for(const text of ['not json','{}',result([{id:'../secret',content:'bad'}]),result([{id:'F1',content:'a'},{id:'F1',content:'b'}]),result([{id:'F1',path:'/tmp/x',content:'bad'}]),result([{id:'F1'}]),result([{id:'F1',content:'x'.repeat(65537)}])])assert.throws(()=>parseAgentReply(text,targets));
  assert.equal(parseAgentReply(result([]),targets).edits.length,0);
  assert.equal(parseAgentReply(result([{id:'F1',content:'old'}]),targets).edits.length,0);
});
test('all snapshots are revalidated; valid proposals are review-only',async()=>{
  const job=agent(),body={format:'json',text:result([{id:'F1',content:'new RTL'},{id:'F2',content:'new TB'}])};
  const parsed=await prepareResult(job,body,fresh);assert.equal(parsed.children.length,2);assert.equal(parsed.reply,'Plan');
  assert.deepEqual(parsed.children.map(c=>[c.filename,c.status,c.fullText,c.proposal.text,c.agentParentId]),[['rtl.sv','review','old','new RTL',job.id],['tb.sv','review','old','new TB',job.id]]);
  await assert.rejects(prepareResult(job,{format:'json',text:result([{id:'F1',content:'new'}])},async t=>({...await fresh(t),version:t.fileId==='F2'?2:t.version})),/changed/);
});
test('webview script compiles; CSP forbids arbitrary network and rendered text is not inserted as HTML',()=>{
  const page=html('testnonce');assert.match(page,/default-src 'none'/);assert.doesNotMatch(page,/\.innerHTML\s*=/);new vm.Script(page.match(/<script nonce="testnonce">([\s\S]*?)<\/script>/)[1]);
});
async function setup(t,onConversation=(job,body)=>prepareResult(job,body,fresh)){
  const token=freshToken();const bridge=await new Bridge({token,onConversation}).start(0);t.after(()=>bridge.close());
  async function request(route,body){const method=body===undefined?'GET':'POST',raw=body===undefined?'':JSON.stringify(body);const r=await fetch(`http://127.0.0.1:${bridge.port}${route}`,{method,headers:{Authorization:requestAuthorization(token,method,route,raw),'Content-Type':'application/json'},...(body===undefined?{}:{body:raw})});return {status:r.status,data:await r.json()};}
  async function deliver(job){bridge.add(job);const response=await request(`/v1/jobs/${job.id}/delivery`,{tabId:7,url:'https://gemini.google.com/app/chat'});assert.equal(response.status,200);return {deliveryId:response.data.delivery.id,tabId:7,requestId:job.id,url:'https://gemini.google.com/app/chat',responseKey:'turn:123'};}
  return {bridge,request,deliver};
}
test('real HTTP chat returns text without a file proposal and rejects stale delivery',async t=>{
  const {bridge,request,deliver}=await setup(t);const chat=makeConversation({kind:'chat',instruction:'Explain'});const body={...await deliver(chat),format:'text',text:'Answer, <script>literal</script>'};const route=`/v1/jobs/${chat.id}/complete`;
  assert.equal((await request(route,{...body,requestId:'wrong'})).status,409);assert.equal((await request(route,{...body,tabId:8})).status,409);
  assert.equal((await request(route,body)).data.status,'completed');assert.equal(chat.reply,body.text);assert.equal(bridge.jobs.size,1);assert.equal(chat.prompt,'');assert.equal((await request(route,body)).data.status,'completed');
});
test('real HTTP multi-file completion creates both children exactly once',async t=>{
  const {bridge,request,deliver}=await setup(t);const job=agent();const body={...await deliver(job),format:'json',text:result([{id:'F1',content:'rtl'},{id:'F2',content:'tb'}])};const route=`/v1/jobs/${job.id}/complete`;
  assert.equal((await request(`/v1/jobs/${job.id}/response`,{...body,text:'wrong'})).status,409);
  assert.equal((await request(route,body)).data.status,'completed');assert.equal(bridge.jobs.size,3);assert.equal(job.childIds.length,2);assert.deepEqual(job.childIds.map(id=>bridge.jobs.get(id).status),['review','review']);
  assert.equal((await request(route,body)).data.status,'completed');assert.equal(bridge.jobs.size,3);
});
test('invalid multi-file output fails the whole result; no partial proposals',async t=>{
  const {bridge,request,deliver}=await setup(t);const job=agent();const body={...await deliver(job),format:'json',text:result([{id:'F1',content:'rtl'},{id:'outside',content:'bad'}])};
  assert.equal((await request(`/v1/jobs/${job.id}/complete`,body)).data.status,'failed');assert.equal(bridge.jobs.size,1);assert.match(job.error,/unknown/);
});
test('cancellation during async completion prevents child insertion',async t=>{
  let release,started;const wait=new Promise(r=>{started=r}),hold=new Promise(r=>{release=r});
  const {bridge,request,deliver}=await setup(t,async(job,body)=>{started();await hold;return prepareResult(job,body,fresh);});const job=agent();const body={...await deliver(job),format:'json',text:result([{id:'F1',content:'new'}])};const pending=request(`/v1/jobs/${job.id}/complete`,body);
  await wait;job.status='cancelled';bridge.changed(job);release();assert.equal((await pending).status,409);assert.equal(bridge.jobs.size,1);
});
test('queue capacity rejects an oversized group without inserting partial children',async t=>{
  const {bridge,request,deliver}=await setup(t);const job=agent();const body={...await deliver(job),format:'json',text:result([{id:'F1',content:'rtl'},{id:'F2',content:'tb'}])};
  for(let i=0;i<9;i++)bridge.add(makeConversation({kind:'chat',instruction:'queued '+i}));
  assert.equal((await request(`/v1/jobs/${job.id}/complete`,body)).data.status,'failed');assert.equal(bridge.jobs.size,10);assert.match(job.error,/Too many/);
});

test('chat requests require self-contained supported Markdown, including widget data',()=>{
  const chat=makeConversation({kind:'chat',instruction:'Show an interactive weather forecast widget'});
  assert.match(chat.prompt,/^\[Gemini Edit request: [0-9a-f-]{36}\]/);
  for(const rule of [/REQUIRED OUTPUT FORMAT/,/standard Markdown pipe tables/,/--- separator row/,/one line per data row/,/fenced code blocks with a language identifier/,/interactive weather, finance, maps, charts/,/even if Gemini automatically displays a widget/,/Never invent missing values/])assert.match(chat.prompt,rule);
  assert.match(chat.prompt,/User request:\nShow an interactive weather forecast widget/);
  assert.match(chat.prompt,/do not depend on the widget\.$/);
});
test('every follow-up receives the same formatting contract, after context as well',()=>{
  const sessionId='11111111-1111-4111-a111-111111111111';
  const chat=makeConversation({kind:'chat',instruction:'And tomorrow?',sessionId,sessionUrl:'https://gemini.google.com/app/example',targets:[target('rtl.sv','module m; endmodule')]});
  assert.match(chat.prompt,/REQUIRED OUTPUT FORMAT/);
  assert.ok(chat.prompt.indexOf('Final response:')>chat.prompt.indexOf('Selected file snapshots (JSON):'));
  assert.equal(chat.instruction,'And tomorrow?');
  assert.equal(chat.sessionId,sessionId);
});
test('strict multi-file agent JSON contract is not replaced by chat formatting rules',()=>{
  const job=agent();assert.match(job.prompt,/Return exactly one fenced JSON block/);
  assert.doesNotMatch(job.prompt,/REQUIRED OUTPUT FORMAT|Final response: use the supported Markdown/);
});
