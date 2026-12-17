'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {openStorage,restore,snapshot}=require('../extensions/vscode/src/storage');
const {createSessions}=require('../extensions/vscode/src/sessions');
const {Bridge}=require('../extensions/vscode/src/bridge');
const {requestAuthorization,freshToken}=require('../extensions/vscode/src/auth');
const {makeConversation,prepareResult}=require('../extensions/vscode/src/conversation');
const {replacementDocument}=require('../extensions/vscode/src/model');

function memory(){
  const secrets=new Map(),state=new Map();
  return {storageUri:'workspace-A',secrets:{get:k=>secrets.get(k),store:(k,v)=>secrets.set(k,v),delete:k=>secrets.delete(k)},
    workspaceState:{get:k=>state.get(k),update:(k,v)=>state.set(k,v)},state};
}
const fail=error=>{throw error;};
test('encrypted workspace restart restores routes, active chat and answers without replaying deliveries or proposals',async()=>{
  const context=memory(),store=await openStorage(context,fail),sessions=createSessions();
  const first=sessions.active;
  sessions.rename(first,'Private chat');
  const completed=makeConversation({kind:'chat',instruction:'Explain this',sessionId:first});
  Object.assign(completed,{contextLabels:['test.sva · L6–9'],status:'completed',reply:'private answer',conversationUrl:'https://gemini.google.com/u/2/app/abc',childIds:['draft']});
  const second=sessions.create();
  const pending=makeConversation({kind:'chat',instruction:'Please wait',sessionId:second.id});
  Object.assign(pending,{status:'delivered',delivery:{tabId:42},send:{state:'sent'},prompt:'HIDDEN PROMPT',targets:[{fullText:'PRIVATE FILE'}]});
  const jobs=new Map([[completed.id,completed],[pending.id,pending]]);
  sessions.sync(jobs);
  store.save(sessions,jobs);
  await store.flush();
  assert.doesNotMatch([...context.state.values()].join(),/Private chat|private answer/);
  const saved=(await openStorage(context,fail)).data;
  assert.doesNotMatch(JSON.stringify(saved),/PRIVATE FILE|HIDDEN PROMPT|tabId|childIds/);
  const bridge=new Bridge({}),loaded=createSessions();
  restore(saved,loaded,bridge);
  assert.equal(loaded.active,second.id);
  assert.equal(loaded.get().uncertain,true);
  assert.equal(loaded.get(first).title,'Private chat');
  assert.equal(bridge.sessionRoutes.get(first),completed.conversationUrl);
  assert.equal(bridge.jobs.get(completed.id).reply,'private answer');
  assert.deepEqual(bridge.jobs.get(completed.id).contextLabels,['test.sva · L6–9']);
  assert.equal(bridge.jobs.get(pending.id).status,'cancelled');
  assert.equal(bridge.jobs.get(pending.id).delivery,null);
  assert.ok([...bridge.jobs.values()].every(job=>!job.sendRequested&&!job.prompt&&!job.proposal));
  bridge.jobs.clear();loaded.remove(first);store.save(loaded,bridge.jobs);await store.flush();
  assert.deepEqual((await openStorage(context,fail)).data,snapshot(loaded,bridge.jobs));
});
test('unreadable history stays untouched and cannot bind a different workspace',async()=>{
  const context=memory(),store=await openStorage(context,fail);
  store.save(createSessions(),new Map());await store.flush();
  const before=[...context.state.values()][0],errors=[];
  const other=await openStorage({...context,storageUri:'workspace-B'},e=>errors.push(e));
  assert.equal(other.data,null);assert.equal(errors.length,1);
  other.save(createSessions(),new Map());await other.flush();
  assert.equal([...context.state.values()][0],before);
});
test('a restarted bridge accepts fresh signed background polls, rejects old requests and forgets revoked pairing',async t=>{
  const context=memory(),store=await openStorage(context,fail),token=freshToken();
  const first=await new Bridge({token}).start(0);
  await store.remember(token,first.port,17373);
  const path='/v1/state?client=background',url='http://127.0.0.1:'+first.port+path;
  const old=requestAuthorization(token,'GET',path);
  await first.close();
  await new Promise(r=>setTimeout(r,5));
  const saved=await openStorage(context,fail);
  const bridge=new Bridge({token:saved.pair.token});
  bridge.auth.notBefore=Date.now();
  bridge.on('revoked',()=>{bridge.revocation=saved.forget();});
  await bridge.start(saved.pair.port);t.after(()=>bridge.close());
  assert.equal((await fetch(url,{headers:{Authorization:old}})).status,401);
  const poll=()=>fetch(url,{headers:{Authorization:requestAuthorization(token,'GET',path)}});
  assert.equal((await poll()).status,200);
  assert.ok(bridge.lastBackgroundSeen);
  const body='{}';
  const res=await fetch(new URL('/v1/disconnect',url),{method:'POST',body,headers:{Authorization:requestAuthorization(token,'POST','/v1/disconnect',body)}});
  assert.equal(res.status,200);
  assert.equal((await poll()).status,401);
  assert.equal((await openStorage(context,fail)).pair,null);
});
test('selection-only chat and agent omit surrounding lines and diff only the original selection',async()=>{
  const fullText='private prefix\nold\nprivate suffix';
  const target={uri:'file:///example.js',filename:'example.js',version:1,language:'js',selectionOnly:true,lines:'2–2',
    fullText,start:15,end:18,selectedText:'old',eol:'\n'};
  for(const kind of ['chat','agent']){
    const job=makeConversation({kind,instruction:'Explain',targets:[target]});
    assert.match(job.prompt,/"content":"old"/);assert.doesNotMatch(job.prompt,/private prefix|private suffix/);
  }
  const job=makeConversation({kind:'agent',instruction:'Change',targets:[target]});
  const body={format:'json',text:JSON.stringify({summary:'Change',edits:[{id:'F1',content:'new'}]})};
  const current={uri:target.uri,version:1,text:fullText};
  const {children:[child]}=await prepareResult(job,body,async()=>current);
  assert.equal(replacementDocument(child,child.proposal.text),fullText.replace('old','new'));
  await assert.rejects(prepareResult(job,body,async()=>({...current,version:2})),/changed/);
  assert.throws(()=>makeConversation({kind:'chat',instruction:'Explain',targets:[{...target,end:17}]}),/selection/);
});

test('browser worker reconnects from local pairing with empty session storage after VS Code downtime',async t=>{
  const {createBackgroundBridge}=require('../extensions/chrome/background-bridge');
  const auth=require('../extensions/chrome/auth');
  const token=freshToken(),first=await new Bridge({token}).start(0);
  t.after(()=>{if(first.server.listening)return first.close();});const connection={port:first.port,token,protocol:2};
  const startBrowser=()=>createBackgroundBridge({
    storage:{local:{get:async()=>({connection})},session:{get:async()=>({}),set:async()=>{},remove:async()=>{}}}
  },{auth,protocol:{},pages:{}});
  const worker=startBrowser();
  assert.equal((await worker.tick()).connected,true,worker.lastError);
  await first.close();
  assert.equal((await worker.tick()).connected,false);
  const next=await new Bridge({token}).start(connection.port);t.after(()=>next.close());
  assert.equal((await worker.tick()).connected,true,worker.lastError);
  assert.deepEqual(await startBrowser().tick(),{paired:true,connected:true,active:false});
});
test('old chat turns survive snapshot eviction without keeping their context files',()=>{
  const bridge=new Bridge({retainHistory:true}),sessions=createSessions();
  for(let i=0;i<25;i++){
    const job=makeConversation({kind:'chat',instruction:'Message '+i,sessionId:sessions.active});
    Object.assign(job,{status:'completed',reply:'Answer '+i,targets:[{fullText:'not retained'}]});
    bridge.add(job);
  }
  const oldest=[...bridge.jobs.values()][0];
  assert.equal(oldest.reply,'Answer 0');assert.equal(oldest.archived,true);
  assert.deepEqual(oldest.targets,[]);
  assert.equal(bridge.jobs.size,25);
});

test('no remote deletion on applying edits, changed URL, pending work or uncertain chat',async()=>{
  const {deleteConversation}=require('../extensions/vscode/src/history');
  const sessions=createSessions(),id=sessions.active,url='https://gemini.google.com/u/1/app/abc';
  const b=new Bridge({sessions});sessions.get().url=url;b.sessionRoutes.set(id,url);
  const j=makeConversation({kind:'chat',sessionId:id,instruction:'test'});
  b.jobs.set(j.id,j);
  b.persistDeletion=async()=>true;
  const del=()=>deleteConversation(b,sessions,id,url,true);
  await assert.rejects(del,/active request/);
  j.status='completed';
  const edit={id:'child',agentParentId:j.id,status:'applying'};
  b.jobs.set(edit.id,edit);
  await assert.rejects(del,/file edit/);
  b.jobs.delete(edit.id);
  sessions.get().uncertain=true;
  await assert.rejects(del,/verify/);
  sessions.get().uncertain=false;
  await assert.rejects(()=>deleteConversation(b,sessions,id,url+'x',true),/changed/);
  assert.equal(b.remoteDeletions.length,0);
  await del();
  assert.equal(b.remoteDeletions[0].sessionId,id);
  assert.throws(()=>sessions.get(id));
});

test('restart retains only exact observed first turns in the original account and keeps Tasks',()=>{
  const sessions=createSessions(),id=sessions.active;
  sessions.get().tasks=true;
  const job=makeConversation({kind:'chat',sessionId:id,instruction:'first'});
  const url='https://gemini.google.com/u/2/app/abc';
  Object.assign(job,{status:'delivered',send:{state:'sent'},delivery:{url:'https://gemini.google.com/u/2/app',observedUrl:url}});
  const jobs=new Map([[job.id,job]]);
  const copy=createSessions(),b=new Bridge({});
  restore(snapshot(sessions,jobs),copy,b);
  assert.equal(copy.get().anchor,job.id);
  assert.equal(copy.get().tasks,true);
  assert.equal(copy.get().url,url);
  assert.equal(b.jobs.get(job.id).status,'cancelled');
  job.delivery.observedUrl=url.replace('/2/','/1/');
  assert.equal(snapshot(sessions,jobs).chats.items[0].uncertain,true);
});

test('legacy encrypted histories retain an exact previous request marker per chat',()=>{
  const sessions=createSessions(),id=sessions.active,url='https://gemini.google.com/u/0/app/abc';
  sessions.get().url=url;
  const previous=makeConversation({kind:'chat',sessionId:id,instruction:'old'});
  previous.status='completed';
  const data=snapshot(sessions,new Map([[previous.id,previous]]));
  const fresh=createSessions(),b=new Bridge({sessions:fresh});
  restore(data,fresh,b);
  const next=makeConversation({kind:'chat',sessionId:id,sessionUrl:url,instruction:'new'});
  b.add(next);
  assert.equal(require('../extensions/vscode/src/model').publicJob(next).previousAnchor,previous.id);
});

test('encrypted pending deletions resume once and claimed or expired deletions never replay',async()=>{
  const context=memory(),store=await openStorage(context,fail),sessions=createSessions();
  const b=new Bridge({sessions}),url='https://gemini.google.com/u/1/app/abc';
  await store.remember(freshToken(),17373,17373);
  b.queueRemoteDelete(url,require('node:crypto').randomUUID());
  store.save(sessions,b.jobs,b.revision,b.remoteDeletions);
  assert.equal(await store.flush(),true);
  assert.doesNotMatch([...context.state.values()].join(),/gemini.google/);
  const data=(await openStorage(context,fail)).data;
  const restored=new Bridge({});
  restore(data,createSessions(),restored);
  assert.deepEqual(restored.remoteDeletions,b.remoteDeletions);
  for(const changes of [{claimed:true},{createdAt:1}]){
    const next=new Bridge({});
    const interrupted=restore({...data,deletions:[{...data.deletions[0],...changes}]},createSessions(),next);
    assert.equal(next.remoteDeletions.length,0);
    assert.deepEqual(interrupted,[url]);
  }
});

test('restored Tasks and Chat override new chat defaults, unknown historical mode stays distinct',()=>{
  for(const tasks of [true,false,undefined]){
    const s=createSessions(),url='https://gemini.google.com/u/0/app/abc';
    Object.assign(s.get(),{tasks,url});
    const fresh=createSessions(),b=new Bridge({sessions:fresh});
    restore(snapshot(s,new Map()),fresh,b);
    const job=makeConversation({kind:'chat',sessionId:s.active,sessionUrl:url,instruction:'continue'});
    job.preferTasks=!tasks;b.add(job);
    if(tasks===undefined)assert.equal(job.legacyMode,true);
    else assert.equal(job.preferTasks,tasks);
  }
});

test('missing or failed encrypted storage leaves the local conversation and jobs intact',async()=>{
  const {deleteConversation}=require('../extensions/vscode/src/history');
  for(const failure of ['missing','disabled','write','rotation']){
    const s=createSessions(),id=s.active,url='https://gemini.google.com/u/0/app/a';
    const b=new Bridge({sessions:s});
    s.get().url=url;b.sessionRoutes.set(id,url);
    const j=makeConversation({kind:'chat',sessionId:id,instruction:'keep me'});
    j.status='completed';b.jobs.set(j.id,j);
    const context=memory();
    if(failure==='disabled')context.state.set('chatHistory.v1','unreadable');
    const store=await openStorage(context,()=>{});
    store.save(s,b.jobs,b.revision);
    await store.flush();
    if(failure==='write')context.workspaceState.update=async()=>{throw Error('disk full')};
    if(failure!=='missing')b.persistDeletion=async force=>{
      store.save(s,b.jobs,b.revision,b.remoteDeletions,force);
      if(failure==='rotation')b.rotatePairing();
      return await store.flush();
    };
    await assert.rejects(async()=>deleteConversation(b,s,id,url,true),/storage|pairing/i);
    assert.equal(s.get(id).url,url);
    assert.equal(b.jobs.get(j.id),j);
    assert.equal(b.remoteDeletions.length,0);
    await deleteConversation(b,s,id,url,false);
    assert.throws(()=>s.get(id));
  }
});

test('revocation flushes an empty queue before forgetting pairing, even without a UI render',async()=>{
  const context=memory(),store=await openStorage(context,fail),s=createSessions();
  await store.remember(freshToken(),17373,17373);
  const b=new Bridge({sessions:s});
  b.queueRemoteDelete('https://gemini.google.com/u/1/app/abc',require('node:crypto').randomUUID());
  store.save(s,b.jobs,b.revision,b.remoteDeletions);
  await store.flush();
  assert.equal((await openStorage(context,fail)).data.deletions.length,1);
  const update=context.workspaceState.update;
  let release;
  context.workspaceState.update=async(k,v)=>{await new Promise(resolve=>{release=resolve});update(k,v)};
  b.on('revoked',()=>{b.revocation=store.revoke(s,b.jobs,b.revision)});
  b.rotatePairing();
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok((await openStorage(context,fail)).pair);
  release();
  await b.revocation;
  const reopened=await openStorage(context,fail);
  assert.equal(reopened.pair,null);
  assert.deepEqual(reopened.data.deletions,[]);
  assert.equal(reopened.data.chats.active,s.active);
});
test('failed revocation write cannot restore the old queue after pairing is forgotten',async()=>{
  const context=memory(),store=await openStorage(context,()=>{}),s=createSessions();
  await store.remember(freshToken(),17373,17373);
  store.save(s,new Map(),1,[{id:require('node:crypto').randomUUID(),sessionId:require('node:crypto').randomUUID(),createdAt:Date.now(),url:'https://gemini.google.com/app/abc'}]);
  await store.flush();
  context.workspaceState.update=async()=>{throw Error('write failed')};
  await store.revoke(s,new Map(),2);
  const reopened=await openStorage(context,fail);
  assert.equal(reopened.pair,null);
  assert.deepEqual(reopened.data.deletions,[]);
  assert.equal(reopened.data.chats.active,s.active);
});
