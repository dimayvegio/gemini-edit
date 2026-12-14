'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Bridge}=require('../extensions/vscode/src/bridge');
const {makeJob}=require('../extensions/vscode/src/model');
const {freshToken,requestAuthorization,freshNonce}=require('../extensions/vscode/src/auth');
const client=require('../extensions/chrome/auth');
async function setup(t,options={}){
  const token=freshToken(), bridge=await new Bridge({token,...options}).start(0);
  t.after(()=>bridge.close());
  const url=`http://127.0.0.1:${bridge.port}`;
  async function request(route,body,secret=token){
    const method=body===undefined?'GET':'POST', raw=body===undefined?'':JSON.stringify(body);
    const signed=await client.authorize(secret,method,route,raw);
    const response=await fetch(url+route,{method,headers:{Authorization:signed.header,...(method==='POST'?{'Content-Type':'application/json'}:{})},...(method==='POST'?{body:raw}:{})});
    const result=await client.readSignedResponse(response,secret,signed.nonce);
    return {status:response.status,result};
  }
  return {token,bridge,url,request};
}
function job(){return makeJob({uri:'file:///project/top.sv',filename:'top.sv',language:'systemverilog',version:1,fullText:'old',selectedText:'old',start:0,end:3,instruction:'Improve',eol:'\n'});}
test('real HTTP bridge verifies WebCrypto signatures, returns signed state, rejects replay and wrong origin',async t=>{
  const {token,bridge,url,request}=await setup(t);bridge.add(job());
  const result=await request('/v1/state');assert.equal(result.result.protocol,2);assert.equal(result.result.jobs.length,1);
  const header=requestAuthorization(token,'GET','/v1/state','',freshNonce());
  assert.equal((await fetch(url+'/v1/state',{headers:{Authorization:header}})).status,200);
  assert.equal((await fetch(url+'/v1/state',{headers:{Authorization:header}})).status,401);
  assert.equal((await fetch(url+'/v1/state',{headers:{Authorization:`Bearer ${token}`}})).status,401);
  assert.equal((await fetch(url+'/v1/state',{headers:{Authorization:requestAuthorization(token,'GET','/v1/state'),Origin:'https://untrusted.invalid'}})).status,403);
});
test('disconnect revokes old pairing and cancels queued edits before new pairing',async t=>{
  const {token,bridge,url,request}=await setup(t);const item=bridge.add(job());
  assert.deepEqual((await request('/v1/disconnect',{})).result,{revoked:true});
  assert.equal(item.status,'cancelled');
  assert.equal((await fetch(url+'/v1/state',{headers:{Authorization:requestAuthorization(token,'GET','/v1/state')}})).status,401);
  const newPair=JSON.parse(Buffer.from(bridge.pairingCode().slice('gemini-edit:'.length),'base64url'));
  assert.equal(newPair.protocol,2);assert.notEqual(newPair.token,token);
  const state=await request('/v1/state',undefined,newPair.token);assert.equal(state.result.jobs[0].prompt,'');
});
test('signed delivery, claim and response only stage a proposal, never modify the file',async t=>{
  let staged=0;const {bridge,request}=await setup(t,{onResponse:async()=>{staged++;}});const item=bridge.add(job());
  const chatUrl='https://gemini.google.com/app/test';
  const delivery=(await request(`/v1/jobs/${item.id}/delivery`,{tabId:7,url:chatUrl})).result.delivery;
  const claimPayload={deliveryId:delivery.id,tabId:7,action:'claim'};
  const both=await Promise.all([request(`/v1/jobs/${item.id}/send`,claimPayload),request(`/v1/jobs/${item.id}/send`,claimPayload)]);
  assert.deepEqual(both.map(x=>x.status).sort(),[200,409]);
  const claimId=both.find(x=>x.status===200).result.claimId;
  assert.equal((await request(`/v1/jobs/${item.id}/send`,{...claimPayload,action:'confirmed',claimId})).status,200);
  assert.equal((await request(`/v1/jobs/${item.id}/response`,{deliveryId:delivery.id,tabId:8,url:chatUrl,text:'new'})).status,409);
  assert.equal((await request(`/v1/jobs/${item.id}/response`,{deliveryId:delivery.id,tabId:7,url:chatUrl,text:'new'})).status,200);
  assert.equal(item.status,'review');assert.equal(item.fullText,'old');assert.equal(staged,1);
  assert.equal((await request(`/v1/jobs/${item.id}/apply`,{})).status,404);
});
test('real bridge rejects changed request body and authenticates JSON error response',async t=>{
  const {token,url,request}=await setup(t);
  const route='/v1/import',header=requestAuthorization(token,'POST',route,'{}');
  assert.equal((await fetch(url+route,{method:'POST',headers:{Authorization:header},body:'{"a":1}'})).status,401);
  const signed=await client.authorize(token,'POST',route,'{');
  const response=await fetch(url+route,{method:'POST',headers:{Authorization:signed.header},body:'{'});
  assert.equal(response.status,400);
  assert.equal((await client.readSignedResponse(response,token,signed.nonce)).error,'Invalid JSON.');
  assert.equal((await request('/not-a-route')).status,404);
});
test('revocation during async target selection stops the old import',async t=>{
  let started,release;const waiting=new Promise(r=>{started=r;});const unblock=new Promise(r=>{release=r;});
  const {bridge,request}=await setup(t,{onImport:async()=>{started();await unblock;return job();}});
  const pending=request('/v1/import',{tabId:7,url:'https://gemini.google.com/app/test',text:'new',responseKey:'turn:0'});
  await waiting;await request('/v1/disconnect',{});release();
  assert.equal((await pending).status,409);assert.equal(bridge.jobs.size,0);
});
