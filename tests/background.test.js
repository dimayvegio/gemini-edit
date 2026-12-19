'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Bridge}=require('../extensions/vscode/src/bridge');
const {makeConversation,prepareResult}=require('../extensions/vscode/src/conversation');
const {makeJob}=require('../extensions/vscode/src/model');
const {freshToken}=require('../extensions/vscode/src/auth');
const auth=require('../extensions/chrome/auth');
const {createBackgroundBridge}=require('../extensions/chrome/background-bridge');
const protocol={isGeminiUrl:value=>typeof value==='string'&&/^https:\/\/gemini\.google\.com\//.test(value)};
async function setup(t){
 const token=freshToken(), bridge=await new Bridge({token,onConversation:(job,body)=>prepareResult(job,body,()=>{throw Error('unexpected context');})}).start(0);t.after(()=>bridge.close());
 const stored={connection:{protocol:2,port:bridge.port,token},geminiTabId:7,modelPreference:'neon-high'};
 const calls=[],tabs=[{id:7,url:'https://gemini.google.com/app/test',status:'complete',active:true}];let clock=1000,nextTabId=8;const flags={modelReady:true,posted:false,uncertain:false,wrongMarker:false,blocks:[],busy:false};
 const browser={storage:{local:{get:async()=>({...stored}),set:async v=>Object.assign(stored,v)}},tabs:{query:async()=>tabs.slice(),create:async opt=>{calls.push(['create',opt]);const tab={id:nextTabId++,url:opt.url,status:'loading',active:opt.active};tabs.push(tab);return tab;},update:async(id,opt)=>{calls.push(['navigate',id,opt]);const tab=tabs.find(t=>t.id===id);Object.assign(tab,opt,opt.url?{status:'loading'}:{});return tab;},reload:async id=>{calls.push(['reload',id]);const tab=tabs.find(t=>t.id===id);tab.discarded=false;tab.status='loading';}}};
 const pages={getTab:async id=>{const tab=tabs.find(t=>t.id===id);if(!tab)throw Error('No tab');return tab;},invalidate:()=>{},request:async(id,type,data)=>{
  calls.push([type,id,data]);if(type==='selectTasks')return {selected:true};if(type==='ping')return {url:tabs.find(t=>t.id===id).url,composerFound:true,accountEmail:flags.accountEmail,busy:flags.busy,hasDraft:!!flags.hasDraft,hasConversation:flags.hasConversation??/\/app\/\w/.test(tabs.find(t=>t.id===id).url),posted:!!flags.posted,draftMatches:!!flags.draftMatches};if(type==='ensureModel'){if(!flags.modelReady||(flags.requiresActive&&!tabs.find(t=>t.id===id).active))throw Object.assign(Error('High not available'),{code:'MODEL_NOT_READY'});const spec=data?.modelSpec;const [model,thinking]=spec?[spec.model,spec.thinking||null]:({neon:['Neon',null],'neon-high':['Neon','High'],'neon-medium':['Neon','Medium'],'neon-low':['Neon','Low'],helium:['Helium',null],'helium-high':['Helium','High'],'helium-medium':['Helium','Medium'],'helium-low':['Helium','Low'],auto:['Auto',null]})[data?.preference||'neon-high'];return {verified:true,model,thinking:flags.wrongLevel?'High':thinking};}
  if(type==='ensureTool'){
    if(flags.switchDuringTool)flags.accountEmail='other@example.test';
    if(flags.toolRedirect)tabs.find(t=>t.id===id).url=flags.toolRedirect;
    return {verified:!flags.toolError,tool:flags.wrongTool||data.preference};
  }
  if(type==='waitForSend'){
    await flags.beforeReady?.(data);
    return {ok:true,ready:true};
  }
  if(type==='prepare'){flags.posted=false;if(flags.prepareError)throw Error('Interrupted before filling');flags.draftMatches=true;flags.hasDraft=true;return {ok:true};}if(type==='submit'){await flags.beforeClick?.(data);if(flags.sendError)throw Object.assign(Error('Send button not ready'),{code:flags.sendError===true?'SEND_NOT_READY':flags.sendError});flags.posted=true;flags.draftMatches=false;flags.hasDraft=false;if(data?.freshChat){const tab=tabs.find(t=>t.id===id);tab.url=data.expectedUrl+'/'+data.requestId.slice(0,8);}if(flags.uncertain)throw Object.assign(Error('message port lost'),{code:'PAGE_TIMEOUT'});return {ok:true,submitted:true};}
  if(type==='exactReply' && flags.waitingMarker)return {found:false,busy:true,exact:true,anchorId:data.requestId,url:tabs.find(t=>t.id===id).url};
  if(type==='exactReply' && flags.completion==='streaming' && flags.partialText)return {found:true,exact:true,busy:true,completion:'streaming',partialText:flags.partialText,anchorId:data.requestId,url:tabs.find(t=>t.id===id).url,blocks:[]};
  if(type==='exactReply')return flags.posted?{found:true,exact:true,busy:false,anchorId:flags.wrongMarker?'wrong':data.requestId,responseKey:'turn:1',text:flags.text??'Hello from Gemini',imageReady:flags.imageReady,researchReady:flags.researchReady,researchState:flags.researchState,markdownState:flags.markdownState,hasWidget:flags.hasWidget,completion:flags.completion??'finished',blocks:flags.blocks,url:tabs.find(t=>t.id===id).url}:{found:false,busy:false,message:'Waiting for original request'};
  if(type==='renameChat'){if(flags.renameError)throw Error('Could not open the conversation menu in Gemini.');return {ok:true,renamed:true,title:data.prefixExisting?'[Gemini-Edit] : Gemini APB':data.title};}
  if(type==='uploadFile'){
    await flags.onUpload?.();
    if(flags.uploadError)throw Object.assign(Error('Upload failed'),{code:'UPLOAD_FAILED'});
    flags.upload={name:data.name,id:data.requestId};
    return {uploaded:true,name:data.name};
  }
  if(type==='verifyUpload')return {verified:flags.upload?.id===data.requestId && flags.upload?.name===data.attachmentName};
  if(type==='deleteChat')return {ok:true,deleted:!flags.deleteError,id:'deleted'};
  throw Error('Unexpected '+type);
 }};
 const make=()=>createBackgroundBridge(browser,{auth,protocol,pages,now:()=>clock});let worker=make();
 return {browser,bridge,stored,tabs,calls,flags,step:async()=>{clock+=1800;return worker.tick();},restart:()=>{worker=make();},execute:(...a)=>worker.execute(...a),settingsChanged:()=>worker.settingsChanged()};
}
const chat=()=>makeConversation({kind:'chat',instruction:'Explain a FIFO'});
test('background sends and completes a chat without a side panel, with exact marker and stable answer',async t=>{const s=await setup(t),job=s.bridge.add(chat());await s.step();assert.equal(job.status,'delivered');assert.equal(job.send.state,'sent');assert.deepEqual(s.calls.map(c=>c[0]),['ping','ensureModel','prepare','waitForSend','submit']);await s.step();assert.equal(job.status,'delivered');await s.step();assert.equal(job.status,'completed');assert.equal(job.reply,'Hello from Gemini');});
test('restart after uncertain send collects response without clicking twice',async t=>{const s=await setup(t),job=s.bridge.add(chat());s.flags.uncertain=true;await s.step();assert.equal(job.send.state,'uncertain');s.restart();await s.step();await s.step();assert.equal(job.status,'completed');assert.equal(s.calls.filter(c=>c[0]==='submit').length,1);});
test('wrong marker never completes a request; original tab is retained',async t=>{const s=await setup(t),job=s.bridge.add(chat());await s.step();s.flags.wrongMarker=true;s.stored.geminiTabId=8;s.tabs.push({id:8,url:'https://gemini.google.com/app/another',status:'complete'});await s.step();await s.step();assert.equal(job.status,'delivered');assert.ok(s.calls.filter(c=>c[0]==='exactReply').every(c=>c[1]===7));});
test('missing High blocks before delivery or send, explicit opt-out allows retry',async t=>{const s=await setup(t),job=s.bridge.add(chat());s.flags.modelReady=false;await s.step();assert.equal(job.status,'pending');assert.equal(job.progress.phase,'blocked');await s.step();assert.equal(s.calls.filter(c=>c[0]==='ensureModel').length,1);s.stored.modelPreference='current';s.settingsChanged();await s.step();assert.equal(job.send.state,'sent');});
test('background opens at most one inactive Gemini tab when none exists',async t=>{const s=await setup(t),job=s.bridge.add(chat());s.tabs.length=0;s.stored.geminiTabId=null;await s.step();await s.step();assert.equal(s.stored.geminiTabId,8);assert.equal(job.status,'pending');assert.equal(s.calls.filter(c=>c[0]==='create').length,1);assert.equal(s.calls.find(c=>c[0]==='create')[1].active,false);});
test('legacy edit with no open Gemini tab opens the saved default Google account',async t=>{const s=await setup(t);s.tabs.length=0;s.stored.geminiTabId=null;s.stored.geminiAccountRoute='/u/1';s.bridge.add(chat());await s.step();assert.deepEqual(s.calls.find(c=>c[0]==='create'),['create',{url:'https://gemini.google.com/u/1/app',active:false}]);});
test('ordinary single-block edit stages a review only, not file application',async t=>{const s=await setup(t),job=s.bridge.add(makeJob({uri:'file:///rtl/top.sv',filename:'top.sv',language:'systemverilog',version:1,fullText:'old',selectedText:'old',start:0,end:3,instruction:'Improve',eol:'\n',sendRequested:true}));s.flags.blocks=[{text:'new',oversized:false}];await s.step();await s.step();await s.step();assert.equal(job.status,'review');assert.equal(job.proposal.text,'new');assert.equal(job.fullText,'old');});
test('manual Send and automatic poll are serialized and share a server claim',async t=>{const s=await setup(t),job=s.bridge.add(chat());const results=await Promise.allSettled([s.step(),s.execute('send',job.id)]);assert.equal(results[0].status,'fulfilled');assert.equal(s.calls.filter(c=>c[0]==='submit').length,1);assert.equal(job.send.state,'sent');});
test('cancelled delivery cannot be completed and deleted jobs are not resent',async t=>{const s=await setup(t),job=s.bridge.add(chat());await s.step();await s.step();job.status='cancelled';s.bridge.changed(job);await s.step();assert.equal(job.status,'cancelled');assert.equal(s.calls.filter(c=>c[0]==='submit').length,1);});

test('multiple sessions reuse one owned tab and restore exact conversation route',async t=>{
 const s=await setup(t);const a='11111111-1111-4111-a111-111111111111',b='22222222-2222-4222-a222-222222222222';
 const first=s.bridge.add(makeConversation({kind:'chat',instruction:'APB',sessionId:a}));await s.step();assert.equal(s.stored.managedGeminiTabId,8);assert.equal(s.tabs[1].active,false);assert.equal(s.tabs[0].url,'https://gemini.google.com/app/test');s.tabs[1].status='complete';await s.step();await s.step();await s.step();assert.equal(first.status,'completed');assert.ok(first.conversationUrl);
 const second=s.bridge.add(makeConversation({kind:'chat',instruction:'AXI',sessionId:b}));await s.step();assert.equal(s.tabs[1].url,'https://gemini.google.com/app');s.tabs[1].status='complete';await s.step();await s.step();await s.step();assert.equal(second.status,'completed');assert.notEqual(second.conversationUrl,first.conversationUrl);
 const follow=s.bridge.add(makeConversation({kind:'chat',instruction:'APB followup',sessionId:a,sessionUrl:first.conversationUrl}));s.restart();await s.step();assert.equal(s.tabs[1].url,first.conversationUrl);s.tabs[1].status='complete';await s.step();await s.step();await s.step();assert.equal(follow.status,'completed');assert.equal(follow.conversationUrl,first.conversationUrl);assert.equal(s.calls.filter(c=>c[0]==='renameChat').length,2);assert.equal(s.calls.filter(c=>c[0]==='create').length,1);assert.equal(s.calls.filter(c=>c[0]==='submit').length,3);
});
test('managed navigation never clears an unrelated draft or mixes existing turns into a new session',async t=>{const s=await setup(t);s.stored.managedGeminiTabId=7;s.flags.hasDraft=true;const job=s.bridge.add(makeConversation({kind:'chat',instruction:'New',sessionId:'11111111-1111-4111-a111-111111111111'}));await s.step();assert.equal(job.status,'pending');assert.equal(job.progress.phase,'blocked');assert.equal(s.calls.filter(c=>c[0]==='navigate'||c[0]==='submit').length,0);});
const sessionA='11111111-1111-4111-a111-111111111111',sessionB='22222222-2222-4222-a222-222222222222';
const managed=(id=sessionA,url=null)=>makeConversation({kind:'chat',instruction:'Explain APB',sessionId:id,sessionUrl:url});
test('fresh and restored chats preserve account-prefixed Gemini routes',async t=>{
 const s=await setup(t);s.stored.managedGeminiTabId=7;s.tabs[0].url='https://gemini.google.com/u/1/app';const a=s.bridge.add(managed());await s.step();assert.equal(a.send.state,'sent');assert.equal(s.calls.find(c=>c[0]==='submit')[2].expectedUrl,'https://gemini.google.com/u/1/app');await s.step();await s.step();assert.match(a.conversationUrl,/\/u\/1\/app\//);
 const b=s.bridge.add(managed(sessionB));await s.step();assert.equal(s.tabs[0].url,'https://gemini.google.com/u/1/app');s.tabs[0].status='complete';await s.step();await s.step();await s.step();assert.equal(b.status,'completed');assert.notEqual(a.conversationUrl,b.conversationUrl);
 const back=s.bridge.add(managed(sessionA,a.conversationUrl));await s.step();assert.equal(s.tabs[0].url,a.conversationUrl);s.tabs[0].status='complete';await s.step();await s.step();await s.step();assert.equal(back.status,'completed');assert.equal(back.conversationUrl,a.conversationUrl);assert.equal(s.calls.filter(c=>c[0]==='create').length,0);
});
test('managed tab sign-in redirect does not spawn endless tabs',async t=>{const s=await setup(t);s.stored.managedGeminiTabId=7;s.tabs[0].url='https://accounts.google.com/signin';const job=s.bridge.add(managed());await s.step();await s.step();await s.step();assert.equal(job.status,'pending');assert.match(job.progress.text,/sign-in/);assert.equal(s.calls.filter(c=>c[0]==='create').length,0);});
test('discarded managed tab is restored in place before send',async t=>{const s=await setup(t);s.stored.managedGeminiTabId=7;s.tabs[0].url='https://gemini.google.com/app';s.tabs[0].discarded=true;const job=s.bridge.add(managed());await s.step();assert.equal(job.status,'pending');assert.deepEqual(s.calls[0],['reload',7]);s.tabs[0].status='complete';await s.step();await s.step();await s.step();assert.equal(job.status,'completed');assert.equal(s.calls.filter(c=>c[0]==='create').length,0);});
test('discarded original tab after Send is reloaded and collected, never resent',async t=>{const s=await setup(t);s.stored.managedGeminiTabId=7;s.tabs[0].url='https://gemini.google.com/app';const job=s.bridge.add(managed());await s.step();s.tabs[0].discarded=true;s.restart();await s.step();assert.deepEqual(s.calls.find(c=>c[0]==='reload'),['reload',7]);s.tabs[0].status='complete';await s.step();await s.step();assert.equal(job.status,'completed');assert.equal(s.calls.filter(c=>c[0]==='submit').length,1);});
test('interruption after reservation is actionable and explicit retry recovers an unsent request',async t=>{const s=await setup(t);const job=s.bridge.add(chat());s.flags.prepareError=true;await s.step();assert.equal(job.status,'delivered');assert.equal(job.send,undefined);s.restart();await s.step();assert.equal(job.progress.phase,'blocked');assert.equal(s.calls.filter(c=>c[0]==='submit').length,0);s.flags.prepareError=false;job.retryRequested=true;job.progress=null;s.bridge.changed(job);await s.step();assert.equal(job.send.state,'sent');await s.step();await s.step();assert.equal(job.status,'completed');assert.equal(s.calls.filter(c=>c[0]==='submit').length,1);});
test('known not-sent response waits for explicit retry, then submits the exact draft',async t=>{const s=await setup(t);const job=s.bridge.add(chat());s.flags.sendError='DRAFT_CHANGED';await s.step();assert.equal(job.send.state,'not-sent');await s.step();assert.equal(job.progress.phase,'blocked');const before=s.calls.filter(c=>c[0]==='submit').length;await s.step();assert.equal(s.calls.filter(c=>c[0]==='submit').length,before);s.flags.sendError=false;job.retryRequested=true;job.progress=null;s.bridge.changed(job);await s.step();await s.step();await s.step();assert.equal(job.status,'completed');assert.equal(s.calls.filter(c=>c[0]==='submit').length,before+1);});
test('worker polling updates a separate authenticated heartbeat',async t=>{const s=await setup(t);assert.equal(s.bridge.lastBackgroundSeen,0);await s.step();assert.ok(s.bridge.lastBackgroundSeen>0);s.bridge.rotatePairing();assert.equal(s.bridge.lastBackgroundSeen,0);});
test('session URL binding survives terminal job eviction and refuses cross-session reuse',async t=>{const s=await setup(t);s.stored.managedGeminiTabId=7;s.tabs[0].url='https://gemini.google.com/app';const a=s.bridge.add(managed());await s.step();await s.step();await s.step();assert.equal(a.status,'completed');s.bridge.jobs.delete(a.id);assert.throws(()=>s.bridge.add(managed(sessionB,a.conversationUrl)),/another chat/);assert.throws(()=>s.bridge.add(managed(sessionA)),/context changed/);});

test('auto retry recovers a transient Send control failure without any panel click',async t=>{
 const s=await setup(t),job=s.bridge.add(chat());s.flags.sendError=true;await s.step();assert.equal(job.send.state,'not-sent');assert.equal(job.send.attempts,1);assert.equal(job.send.reason,'SEND_NOT_READY');
 s.flags.sendError=false;s.restart();await s.step();assert.equal(job.send.state,'sent');assert.equal(job.send.attempts,2);await s.step();await s.step();assert.equal(job.status,'completed');assert.equal(s.calls.filter(c=>c[0]==='submit').length,2);
});
test('automatic Send retry is bounded across worker restarts; no automatic fourth claim',async t=>{
 const s=await setup(t),job=s.bridge.add(chat());s.flags.sendError=true;for(let i=0;i<6;i++){s.restart();await s.step();}
 assert.equal(job.send.attempts,3);assert.equal(job.send.state,'not-sent');assert.equal(job.progress.phase,'blocked');assert.equal(s.calls.filter(c=>c[0]==='submit').length,3);
});
test('automatic retry never sends a modified draft or ambiguous control',async t=>{
 const s=await setup(t),job=s.bridge.add(chat());s.flags.sendError=true;await s.step();s.flags.draftMatches=false;s.flags.sendError=false;await s.step();assert.equal(job.progress.phase,'blocked');assert.equal(s.calls.filter(c=>c[0]==='submit').length,1);
 const other=await setup(t),j=other.bridge.add(chat());other.flags.sendError='SEND_AMBIGUOUS';await other.step();await other.step();assert.equal(j.progress.phase,'blocked');assert.equal(other.calls.filter(c=>c[0]==='submit').length,1);
});

test('partial reply without completion controls is not committed before the trailing text appears',async t=>{
 const s=await setup(t),job=s.bridge.add(chat());s.flags.completion='unknown';s.flags.text='First paragraph';await s.step();await s.step();await s.step();await s.step();assert.equal(job.status,'delivered');
 s.flags.text='First paragraph\n\nFinal paragraph';s.flags.completion='finished';await s.step();assert.equal(job.status,'delivered');await s.step();assert.equal(job.status,'completed');assert.equal(job.reply,s.flags.text);
});
test('streaming marker prevents completion even when global generating flag is false',async t=>{
 const s=await setup(t),job=s.bridge.add(chat());s.flags.completion='streaming';await s.step();for(let i=0;i<8;i++)await s.step();assert.equal(job.status,'delivered');s.flags.completion='finished';await s.step();await s.step();assert.equal(job.status,'completed');
});
test('unknown completion requires at least ten seconds of unchanged content',async t=>{
 const s=await setup(t),job=s.bridge.add(chat());s.flags.completion='unknown';await s.step();await s.step();for(let i=0;i<5;i++){await s.step();assert.equal(job.status,'delivered');}await s.step();assert.equal(job.status,'completed');
});

test('a widget or incomplete Markdown cannot end the request before the trailing source',async t=>{
  const s=await setup(t),job=s.bridge.add(chat());
  await s.step();
  s.flags.markdownState='widget-only';s.flags.completion='unknown';s.flags.text='Forecast card';
  for(let i=0;i<10;i++)await s.step();
  assert.equal(job.status,'delivered');
  s.flags.completion='finished';
  for(let i=0;i<5;i++)await s.step();
  assert.equal(job.status,'delivered');
  s.flags.markdownState='plain';s.flags.hasWidget=true;s.flags.text='Forecast card with short intro';
  for(let i=0;i<5;i++)await s.step();
  assert.equal(job.status,'delivered');
  s.flags.markdownState='partial';s.flags.text='<!-- GEMINI_EDIT_MD_BEGIN -->\nFirst line';
  for(let i=0;i<10;i++)await s.step();
  assert.equal(job.status,'delivered');assert.match(job.progress.text,/Markdown/);
  s.flags.markdownState='complete';s.flags.text='```markdown\n<!-- GEMINI_EDIT_MD_BEGIN -->\nFirst line\nLast line\n<!-- GEMINI_EDIT_MD_END -->\n```';
  await s.step();assert.equal(job.status,'delivered');
  await s.step();assert.equal(job.status,'completed');
  assert.equal(job.reply,'First line\nLast line');assert.equal(submits(s).length,1);
});
test('genuinely standalone widget needs the full quiet period after a response-level footer',async t=>{
  const s=await setup(t),job=s.bridge.add(chat());
  s.flags.markdownState='widget-only';
  s.flags.text='<!-- GEMINI_EDIT_EXTRA_BEGIN -->\nForecast card\n<!-- GEMINI_EDIT_EXTRA_END -->';
  await s.step();
  for(let i=0;i<6;i++){await s.step();assert.equal(job.status,'delivered');}
  await s.step();assert.equal(job.status,'completed');assert.match(job.reply,/Forecast card/);
});
test('plan and failed or blocked research states veto stale ready flags and never resubmit',async t=>{
  const s=await setup(t);
  const job=await startManaged(s,makeConversation({kind:'chat',instruction:'Compare methods',sessionId:sessionA,requestedTool:'deep-research'}));
  s.flags.researchReady=true;s.flags.text='Research plan';
  for(const state of ['planning','running','blocked','failed']){
    s.flags.researchState=state;
    await s.step();await s.step();
    assert.equal(job.status,'delivered');
    if(['failed','blocked'].includes(state)){
      assert.equal(job.progress.phase,'blocked');assert.match(job.progress.text,new RegExp(state));
    }else assert.equal(job.progress.phase,'waiting');
  }
  s.flags.researchState='completed';s.flags.text='Final report';
  await s.step();await s.step();
  assert.equal(job.status,'completed');assert.equal(job.reply,'Final report');assert.equal(submits(s).length,1);
});

test('quiet mode never activates an inactive tab or sends with an unverified model',async t=>{
 const s=await setup(t),job=s.bridge.add(chat());s.tabs[0].active=false;s.flags.requiresActive=true;
 await s.step();await s.step();
 assert.equal(job.progress.phase,'blocked');
 assert.equal(s.calls.some(c=>c[0]==='navigate'||c[0]==='submit'),false);
});
test('inactive Gemini model selection failure activates only the original tab then sends once',async t=>{
 const s=await setup(t),job=s.bridge.add(chat());s.stored.quietMode=false;s.tabs[0].active=false;s.flags.requiresActive=true;
 await s.step();assert.equal(job.send.state,'sent');assert.equal(s.calls.filter(c=>c[0]==='ensureModel').length,2);
 assert.deepEqual(s.calls.filter(c=>c[0]==='navigate'),[['navigate',7,{active:true}]]);assert.equal(s.calls.filter(c=>c[0]==='submit').length,1);
});
test('successful background model selection does not switch tabs',async t=>{
 const s=await setup(t),job=s.bridge.add(chat());s.tabs[0].active=false;
 await s.step();assert.equal(job.send.state,'sent');assert.equal(s.calls.filter(c=>c[0]==='navigate').length,0);
});
test('unavailable model remains blocked after one activation, never downgrades or sends',async t=>{
 const s=await setup(t),job=s.bridge.add(chat());s.stored.quietMode=false;s.tabs[0].active=false;s.flags.modelReady=false;
 await s.step();await s.step();assert.equal(job.status,'pending');assert.equal(job.progress.phase,'blocked');assert.equal(s.calls.filter(c=>c[0]==='ensureModel').length,2);assert.equal(s.calls.filter(c=>c[0]==='navigate').length,1);assert.equal(s.calls.filter(c=>c[0]==='submit').length,0);
});

test('per-request model preference overrides Chrome default and remains attached to the job',async t=>{
 const s=await setup(t);s.stored.modelPreference='current';const job=s.bridge.add(makeConversation({kind:'chat',instruction:'Explain APB',requestedModel:'neon-medium'}));await s.step();assert.equal(job.send.state,'sent');assert.equal(s.calls.find(c=>c[0]==='ensureModel')[2].preference,'neon-medium');
 await s.step();await s.step();const next=s.bridge.add(makeConversation({kind:'chat',instruction:'Explain AXI',requestedModel:'auto'}));await s.step();assert.equal(next.send.state,'sent');assert.equal(s.calls.filter(c=>c[0]==='ensureModel').at(-1)[2].preference,'auto');
 await s.step();await s.step();const hChat=s.bridge.add(makeConversation({kind:'chat',instruction:'Explain AHB',requestedModel:'helium-high'}));await s.step();assert.equal(hChat.send.state,'sent');assert.equal(s.calls.filter(c=>c[0]==='ensureModel').at(-1)[2].preference,'helium-high');
 await s.step();await s.step();const hTask=s.bridge.add(makeConversation({kind:'chat',instruction:'Explain Wishbone',requestedModel:'helium'}));await s.step();assert.equal(hTask.send.state,'sent');assert.equal(s.calls.filter(c=>c[0]==='ensureModel').at(-1)[2].preference,'helium');
});
test('per-request current mode does not touch model picker',async t=>{const s=await setup(t),job=s.bridge.add(makeConversation({kind:'chat',instruction:'Hello',requestedModel:'current'}));s.flags.modelReady=false;await s.step();assert.equal(job.send.state,'sent');assert.equal(s.calls.filter(c=>c[0]==='ensureModel').length,0);});
test('wrong thinking level is blocked before delivery',async t=>{const s=await setup(t),job=s.bridge.add(makeConversation({kind:'chat',instruction:'Hello',requestedModel:'neon-low'}));s.flags.wrongLevel=true;await s.step();assert.equal(job.status,'pending');assert.equal(job.progress.phase,'blocked');assert.equal(s.calls.filter(c=>c[0]==='submit').length,0);const h=await setup(t),hJob=h.bridge.add(makeConversation({kind:'chat',instruction:'Hello',requestedModel:'helium-low'}));h.flags.wrongLevel=true;await h.step();assert.equal(hJob.status,'pending');assert.equal(hJob.progress.phase,'blocked');assert.equal(h.calls.filter(c=>c[0]==='submit').length,0);});
test('dynamic requestedModelSpec forwards to ensureModel and blocks invalid specs or wrong level',async t=>{
 const { buildModelCatalog } = require('../extensions/vscode/src/model-registry');
 const catalog=buildModelCatalog([{id:'argon',label:'Argon',aliases:['Argon','Ar'],descriptions:['Fast reasoning'],thinking:true,tasks:true}]);
 const s=await setup(t);
 const job=s.bridge.add(makeConversation({kind:'chat',instruction:'Hello Argon',requestedModel:'argon-high',modelCatalog:catalog}));
 await s.step();
 assert.equal(job.send.state,'sent');
 const ensureCall=s.calls.find(c=>c[0]==='ensureModel');
 assert.equal(ensureCall[2].preference,'argon-high');
 assert.deepEqual(ensureCall[2].modelSpec,{model:'Argon',aliases:['Argon','Ar'],descriptions:['Fast reasoning'],thinking:'High',otherAliases:[]});

 const bad=await setup(t);
 const badJob=bad.bridge.add(makeConversation({kind:'chat',instruction:'Bad Spec',requestedModel:'argon-high',modelCatalog:catalog}));
 badJob.requestedModelSpec={model:'',aliases:[]};
 await bad.step();
 assert.equal(badJob.status,'pending');
 assert.equal(badJob.progress.phase,'blocked');
 assert.equal(bad.calls.filter(c=>c[0]==='submit').length,0);

 const wrong=await setup(t);
 wrong.flags.wrongLevel=true;
 const wrongJob=wrong.bridge.add(makeConversation({kind:'chat',instruction:'Wrong Level',requestedModel:'argon-low',modelCatalog:catalog}));
 await wrong.step();
 assert.equal(wrongJob.status,'pending');
 assert.equal(wrongJob.progress.phase,'blocked');
 assert.equal(wrong.calls.filter(c=>c[0]==='submit').length,0);
});

const submits = s => s.calls.filter(([type])=>type==='submit');
const creates = s => s.calls.filter(([type])=>type==='create');
const accountOne = 'https://gemini.google.com/u/1/app';
const loaded = s => { s.tabs.at(-1).status='complete'; };
const startManaged = async (s,job=managed(),url=accountOne) => {
  s.stored.managedGeminiTabId=7;
  s.tabs[0].url=url;
  s.bridge.add(job);
  await s.step();
  return job;
};

test('Use current pins the first slot and verified label before waiting for a busy chat or navigating',async t=>{
  for(const busy of [true,false]) {
    const s=await setup(t);s.flags.accountEmail='alice@example.test';s.flags.busy=busy;
    const job=await startManaged(s,managed(),accountOne+'/previous');
    assert.equal(job.progress.phase,'waiting');assert.equal(submits(s).length,0);
    s.restart();s.flags.busy=false;s.flags.accountEmail='bob@example.test';
    if(busy)s.tabs[0].url='https://gemini.google.com/u/2/app';
    loaded(s);await s.step();await s.step();
    assert.equal(job.progress.phase,'blocked');assert.equal(submits(s).length,0);
    assert.equal(s.calls.some(([name])=>name==='prepare'),false);
    assert.doesNotMatch(JSON.stringify(s.stored.accountBindings),/@/);
  }
});

test('a legacy automatic edit cannot follow a different conversation or tab on a model retry',async t=>{
  for(const changeTab of [false,true]) {
    const s=await setup(t);s.tabs[0].url=accountOne+'/private';s.flags.accountEmail='alice@example.test';
    const job=s.bridge.add({...editRequest(),sendRequested:true});
    s.flags.modelReady=false;await s.step();assert.equal(job.progress.phase,'blocked');
    if(changeTab){s.tabs.push({...s.tabs[0],id:9});s.stored.geminiTabId=9;}
    else s.tabs[0].url=accountOne+'/elsewhere';
    s.stored.modelPreference='current';s.settingsChanged();await s.step();
    assert.equal(job.progress.phase,'blocked');assert.equal(submits(s).length,0);
    assert.equal(s.calls.some(([name])=>name==='prepare'),false);
    assert.doesNotMatch(JSON.stringify(s.stored.accountBindings),/private|@/);
  }
});

test('two queued chats may reuse the newly opened managed tab after verifying the original selected source',async t=>{
  const s=await setup(t);s.tabs[0].url=accountOne+'/source';s.flags.accountEmail='alice@example.test';
  const first=s.bridge.add(managed()),second=s.bridge.add(managed(sessionB));
  for(let i=0;i<8;i++){await s.step();loaded(s);}
  assert.equal(first.status,'completed');assert.equal(second.status,'completed');
  assert.equal(creates(s).length,1);
  assert.deepEqual(submits(s).map(([,tab,data])=>[tab,data.expectedAccountEmail]),[[8,'alice@example.test'],[8,'alice@example.test']]);
  assert.equal(s.tabs[0].url,accountOne+'/source');
});

test('a chat queued behind an edit captures the selected tab and account before the edit finishes',async t=>{
  const s=await setup(t);s.tabs[0].url=accountOne+'/old';s.flags.accountEmail='alice@example.test';
  s.flags.blocks=[{text:'valid',oversized:false}];
  const old=s.bridge.add({...editRequest(),sendRequested:true});await s.step();
  const job=s.bridge.add(managed());await s.step();
  s.tabs.push({id:9,url:'https://gemini.google.com/u/2/app/second',status:'complete'});
  s.stored.geminiTabId=9;s.flags.accountEmail='bob@example.test';s.settingsChanged();
  await s.step();await s.step();loaded(s);await s.step();
  assert.equal(old.status,'review');assert.equal(job.progress.phase,'blocked');
  assert.equal(creates(s).length,0);assert.equal(submits(s).length,1);
});

test('account change before first poll requires explicit confirmation; changing the model is not consent',async t=>{
  const s=await setup(t);s.stored.managedGeminiTabId=7;s.tabs[0].url=accountOne;
  s.stored.geminiAccountRoute='/u/1';s.flags.accountEmail=s.stored.geminiAccountEmail='alice@example.test';
  await s.step();
  const job=s.bridge.add(managed());
  s.stored.geminiAccountRoute='/u/2';s.flags.accountEmail=s.stored.geminiAccountEmail='bob@example.test';
  s.settingsChanged();await s.step();
  s.stored.modelPreference='current';s.settingsChanged();await s.step();
  assert.equal(job.progress.phase,'blocked');assert.equal(submits(s).length,0);
  assert.equal(s.tabs[0].url,accountOne);
  job.retryRequested=true;job.progress=null;s.bridge.changed(job);await s.step();loaded(s);await s.step();
  assert.equal(submits(s).length,1);assert.equal(submits(s)[0][2].expectedAccountEmail,'bob@example.test');
});

test('missing selected account cannot silently default to /app; selecting a target and retrying works',async t=>{
  const s=await setup(t);s.tabs.length=0;
  const job=s.bridge.add(managed());await s.step();
  assert.equal(job.progress.phase,'blocked');assert.equal(creates(s).length,0);
  s.stored.geminiAccountRoute='/u/1';s.settingsChanged();
  job.retryRequested=true;job.progress=null;s.bridge.changed(job);await s.step();loaded(s);await s.step();
  assert.equal(submits(s).length,1);assert.equal(submits(s)[0][2].expectedUrl,accountOne);
});

test('loss of browser session proofs cannot retarget a waiting request',async t=>{
  const s=await setup(t);s.flags.accountEmail='alice@example.test';s.flags.busy=true;
  const job=await startManaged(s);assert.equal(job.progress.phase,'waiting');
  for(const key of ['managedGeminiTabId','accountBindings','accountBindingKey'])delete s.stored[key];
  s.flags.busy=false;s.flags.accountEmail='bob@example.test';s.restart();
  await s.step();loaded(s);await s.step();
  assert.equal(job.progress.phase,'blocked');assert.equal(submits(s).length,0);
  job.retryRequested=true;job.progress=null;s.bridge.changed(job);await s.step();
  assert.equal(job.progress.phase,'blocked');assert.equal(submits(s).length,0);
});

test('rotating the bridge token keeps browser-session proofs valid, without weakening account checks',async t=>{
  const s=await setup(t);s.flags.accountEmail='alice@example.test';
  const first=await startManaged(s);await s.step();await s.step();
  s.bridge.rotatePairing();s.stored.connection={...s.stored.connection,token:s.bridge.auth.token};s.restart();
  s.flags.accountEmail='bob@example.test';
  const follow=s.bridge.add(managed(sessionA,first.conversationUrl));await s.step();
  assert.equal(follow.progress.phase,'blocked');assert.equal(submits(s).length,1);
  s.flags.accountEmail='alice@example.test';follow.retryRequested=true;follow.progress=null;s.bridge.changed(follow);
  await s.step();assert.equal(submits(s).length,2);assert.equal(submits(s)[1][2].expectedAccountEmail,'alice@example.test');
});

test('switching account cannot retarget a blocked first turn, even after restart and explicit retry',async t=>{
  const s=await setup(t);
  s.stored.geminiAccountRoute='/u/1';
  s.stored.geminiAccountEmail=s.flags.accountEmail='alice@example.test';
  s.flags.modelReady=false;
  const job=await startManaged(s);
  assert.equal(job.progress.phase,'blocked');
  s.stored.geminiAccountRoute='/u/2';s.stored.geminiAccountEmail=s.flags.accountEmail='bob@example.test';
  s.flags.modelReady=true;s.settingsChanged();
  await s.step();s.restart();await s.step();
  assert.equal(submits(s).length,0);
  job.retryRequested=true;job.progress=null;s.bridge.changed(job);
  await s.step();assert.equal(job.progress.phase,'blocked');assert.match(job.progress.text,/account changed/i);
  assert.equal(s.tabs[0].url,accountOne);assert.equal(submits(s).length,0);
  assert.doesNotMatch(JSON.stringify(s.stored.accountBindings),/@/);
});

test('a queued second chat retains the account chosen while the first was running',async t=>{
  const s=await setup(t);s.stored.managedGeminiTabId=7;s.tabs[0].url=accountOne;
  s.stored.geminiAccountRoute='/u/1';
  const first=s.bridge.add(managed()),second=s.bridge.add(managed(sessionB));
  await s.step();
  s.stored.geminiAccountRoute='/u/2';s.settingsChanged();
  await s.step();await s.step();await s.step();
  assert.equal(first.status,'completed');assert.equal(second.progress.phase,'blocked');
  assert.equal(submits(s).length,1);
});

test('a verified chat retains its own Google account across slot changes and worker restarts',async t=>{
  for(const [slot,email] of [['/u/2','third@example.test'],[null,null],['/u/1','bob@example.test']]){
    const s=await setup(t);s.stored.geminiAccountRoute='/u/1';
    s.stored.geminiAccountEmail=s.flags.accountEmail='alice@example.test';
    const first=await startManaged(s);
    await s.step();await s.step();
    assert.equal(first.status,'completed');
    s.stored.geminiAccountRoute=slot;s.stored.geminiAccountEmail=email;
    s.flags.accountEmail='bob@example.test';s.restart();
    const follow=s.bridge.add(managed(sessionA,first.conversationUrl));
    await s.step();assert.equal(follow.progress.phase,'blocked');assert.equal(submits(s).length,1);
    assert.equal(s.calls.filter(([type])=>type==='prepare').length,1);
    s.flags.accountEmail='alice@example.test';
    follow.retryRequested=true;follow.progress=null;s.bridge.changed(follow);
    await s.step();assert.equal(submits(s).length,2);
    assert.equal(submits(s)[1][2].expectedAccountEmail,'alice@example.test');
    assert.doesNotMatch(JSON.stringify(s.stored.accountBindings),/@/);
  }
});

test('current account uses a selected nondefault slot when the managed tab is missing',async t=>{
  const s=await setup(t);s.tabs[0].url=accountOne+'/original';
  s.flags.accountEmail='alice@example.test';
  const job=s.bridge.add(managed());await s.step();
  assert.equal(creates(s)[0][1].url,accountOne);
  assert.equal(s.tabs[0].url,accountOne+'/original');
  loaded(s);s.flags.accountEmail='bob@example.test';await s.step();
  assert.equal(job.progress.phase,'blocked');assert.equal(submits(s).length,0);
});

const editRequest=()=>makeJob({uri:'file:///demo',filename:'demo',language:'text',version:1,fullText:'a',selectedText:'a',start:0,end:1,instruction:'Edit',eol:'\n',sendRequested:false});
const panelIntent=s=>({instanceId:s.bridge.instanceId,tabId:7,url:s.tabs[0].url,account:null,accountEmail:'',email:''});

test('manual edit click is bound to the visible window, tab, route and workspace',async t=>{
  const s=await setup(t),job=s.bridge.add(editRequest()),intent=panelIntent(s);
  s.tabs.push({id:8,url:accountOne+'/second',status:'complete'});s.stored.geminiTabId=8;
  await assert.rejects(s.execute('send',job.id,intent),/another panel/);
  s.stored.geminiTabId=7;
  await assert.rejects(s.execute('send',job.id,{...intent,instanceId:'stale'}),/VS Code window/);
  s.tabs[0].url=accountOne+'/different';
  await assert.rejects(s.execute('insert',job.id,intent),/conversation changed/);
  assert.equal(job.status,'pending');assert.equal(submits(s).length,0);
  assert.equal(s.calls.some(([type])=>type==='prepare'),false);
});

test('an inserted edit cannot be sent after a same-tab route or identity change',async t=>{
  const s=await setup(t),job=s.bridge.add(editRequest()),intent=panelIntent(s);
  s.flags.accountEmail='alice@example.test';
  await s.execute('insert',job.id,intent);s.restart();
  assert.equal(s.calls.find(([name])=>name==='prepare')[2].expectedUrl,intent.url);
  s.tabs[0].url=accountOne+'/different';
  await assert.rejects(s.execute('send',job.id,intent),/tab changed/i);
  s.tabs[0].url=intent.url;s.flags.accountEmail='bob@example.test';
  await assert.rejects(s.execute('send',job.id,intent),/Google account/);
  assert.equal(submits(s).length,0);
});

test('manual actions cannot steal a managed tab while an earlier response is collecting',async t=>{
  const s=await setup(t),url=accountOne+'/first';
  const first=await startManaged(s,managed(sessionA,url),url);
  const second=s.bridge.add(managed(sessionB,accountOne+'/second'));
  for(const op of ['insert','send'])await assert.rejects(s.execute(op,second.id),/active request/);
  assert.equal(s.tabs[0].url,url);assert.equal(second.status,'pending');
  await s.step();await s.step();assert.equal(first.status,'completed');
});

test('manual refresh can recover an exact selected chat after the original tab navigates away',async t=>{
  const s=await setup(t),url=accountOne+'/first';
  const job=await startManaged(s,managed(sessionA,url),url);
  s.tabs[0].url=accountOne+'/different';s.tabs.push({id:8,url,status:'complete'});s.stored.geminiTabId=8;
  await s.execute('refresh',job.id,{...panelIntent(s),tabId:8,url});await s.step();
  assert.equal(job.status,'completed');assert.equal(job.delivery.readTabId,8);assert.equal(submits(s).length,1);
  assert.equal(s.tabs[0].url,accountOne+'/different');
});

test('one stale SPA marker after a route change cannot bind the wrong conversation',async t=>{
  const s=await setup(t),job=await startManaged(s),actual=s.tabs[0].url;
  s.flags.waitingMarker=true;s.tabs[0].url=accountOne+'/transient';
  await s.step();assert.equal(job.delivery.observedUrl,undefined);
  s.flags.waitingMarker=false;s.tabs[0].url=actual;
  await s.step();await s.step();
  assert.equal(job.status,'completed');assert.equal(job.conversationUrl,actual);
});

test('follow-up after closing a completed managed tab waits for the original account and history before filling', async t=>{
  const s=await setup(t), first=await startManaged(s);
  await s.step();await s.step();
  assert.equal(first.status,'completed');
  const url=first.conversationUrl;
  s.tabs.length=0;
  s.stored.geminiAccountRoute='/u/0';
  s.stored.geminiAccountEmail='other@example.test';
  s.restart();
  const next=s.bridge.add(managed(sessionA,url));
  await s.step();
  assert.deepEqual(creates(s),[['create',{active:false,url}]]);
  loaded(s);s.flags.hasConversation=false;
  await s.step();
  assert.equal(next.status,'pending');assert.equal(submits(s).length,1);
  s.flags.hasConversation=true;await s.step();
  assert.equal(submits(s).at(-1)[2].expectedUrl,url);
  assert.equal(submits(s).at(-1)[2].expectedAccountEmail,undefined);
  await s.step();await s.step();assert.equal(next.status,'completed');
});

test('closing a first turn during generation restores its exact marker-confirmed route read-only across worker restarts',async t=>{
  const s=await setup(t),job=await startManaged(s);
  const firstTab=s.tabs[0], id=job.delivery.id;
  s.flags.waitingMarker=true;
  await s.step();
  assert.equal(job.delivery.observedUrl,undefined);
  await s.step();
  assert.equal(job.delivery.observedUrl,firstTab.url);
  s.tabs.length=0;s.restart();await s.step();
  assert.deepEqual(creates(s),[['create',{active:false,url:firstTab.url}]]);
  s.restart();await s.step();loaded(s);
  s.flags.waitingMarker=false;s.flags.wrongMarker=true;
  await s.step();await s.step();assert.equal(job.status,'delivered');
  assert.equal(job.delivery.readTabId,7);
  s.flags.wrongMarker=false;
  await s.step();await s.step();
  assert.equal(job.status,'completed');
  assert.equal(job.delivery.id,id);assert.equal(job.delivery.tabId,7);assert.equal(job.delivery.readTabId,8);
  assert.equal(job.conversationUrl,firstTab.url);
  assert.equal(creates(s).length,1);assert.equal(submits(s).length,1);
  assert.equal(s.calls.filter(([type])=>type==='prepare').length,1);
});

test('uncertain Send on an existing conversation reconnects without repeated popups or resending',async t=>{
  const s=await setup(t), url=accountOne+'/original';
  s.flags.uncertain=true;
  const job=await startManaged(s,managed(sessionA,url),url);
  assert.equal(job.send.state,'uncertain');
  s.tabs.length=0;s.restart();await s.step();loaded(s);
  s.tabs[0].url='https://gemini.google.com/u/0/app/original';
  await s.step();await s.step();assert.equal(job.status,'delivered');
  assert.equal(s.calls.filter(([name])=>name==='exactReply').length,0);
  s.tabs.length=0;
  for(let i=0;i<3;i++){s.restart();await s.step();}
  assert.equal(creates(s).length,1);
  s.tabs.push({id:10,url,status:'complete'});s.stored.geminiTabId=10;
  await s.execute('refresh',job.id);await s.step();assert.equal(job.status,'completed');
  assert.equal(job.send.state,'uncertain');assert.equal(submits(s).length,1);
});

test('before a first Gemini URL is known only an explicitly selected tab with the exact marker can recover',async t=>{
  const s=await setup(t),job=await startManaged(s);
  const url=s.tabs[0].url;
  s.tabs.splice(0,1,{id:11,url,status:'complete'});s.stored.geminiTabId=11;
  await s.step();await s.step();
  assert.equal(job.status,'delivered');assert.equal(creates(s).length,0);
  assert.match(job.progress.text,/select that tab/i);
  s.flags.wrongMarker=true;await s.execute('refresh',job.id);
  assert.equal(job.delivery.observedUrl,undefined);
  s.flags.wrongMarker=false;await s.execute('refresh',job.id);await s.step();
  assert.equal(job.status,'completed');assert.equal(job.conversationUrl,url);
  assert.equal(submits(s).length,1);
});

test('a known unsent draft is never recreated or sent after the original tab closes',async t=>{
  const s=await setup(t);s.flags.sendError='SEND_NOT_READY';
  const job=await startManaged(s);
  s.tabs.length=0;s.restart();await s.step();await s.step();
  assert.equal(job.send.state,'not-sent');assert.equal(creates(s).length,0);assert.equal(submits(s).length,1);
});

test('explicit slot /u/0 is not the default, and an off-account redirect does not loop',async t=>{
  const s=await setup(t);
  s.stored.geminiAccountRoute='/u/0';
  const job=s.bridge.add(managed());
  await s.step();loaded(s);
  assert.equal(s.tabs[1].url,'https://gemini.google.com/u/0/app');
  s.tabs[1].url='https://gemini.google.com/app';
  await s.step();s.restart();await s.step();
  assert.equal(job.progress.phase,'blocked');assert.equal(job.status,'pending');
  assert.equal(creates(s).length,1);assert.equal(submits(s).length,0);
  assert.equal(s.calls.filter(([name])=>name==='navigate').length,0);
});

test('a verified account label is required only in its selected slot, including immediately before Send',async t=>{
  for(const email of [undefined,'another@example.test','USER@EXAMPLE.TEST']){
    const s=await setup(t);
    s.stored.geminiAccountRoute='/u/1';s.stored.geminiAccountEmail='user@example.test';
    s.flags.accountEmail=email;
    const job=await startManaged(s);
    if(email==='another@example.test'){
      assert.equal(job.progress.phase,'blocked');assert.equal(submits(s).length,0);
      assert.equal(s.calls.some(([name])=>name==='prepare'),false);
    }else{
      assert.equal(job.send.state,'sent');
      assert.equal(submits(s)[0][2].expectedAccountEmail,email?'user@example.test':undefined);
    }
  }
  const s=await setup(t);
  s.stored.geminiAccountRoute='/u/1';s.stored.geminiAccountEmail=s.flags.accountEmail='me@example.test';
  s.flags.switchDuringTool=true;
  await startManaged(s);assert.equal(submits(s).length,0);
});

test('a fresh account hint conflict, tool failure or a tool-induced chat switch cannot silently send',async t=>{
  for(const overrides of [{wrongTool:'image'},{toolError:true},{toolRedirect:'https://gemini.google.com/u/0/app'},{toolRedirect:accountOne+'?authuser=2'}]){
    const s=await setup(t);Object.assign(s.flags,overrides);
    const job=await startManaged(s);
    assert.equal(job.progress.phase,'blocked');assert.equal(job.status,'pending');
    assert.equal(submits(s).length,0);
  }
});

test('image and deep research require presented results, not a plan; native tool keeps Gemini current model and is verified before Prepare and Send',async t=>{
  for(const requestedTool of ['image','deep-research']){
    const s=await setup(t);
    const job=await startManaged(s,makeConversation({kind:'chat',instruction:'Please help',sessionId:sessionA,requestedTool}));
    assert.equal(job.send.state,'sent');
    assert.deepEqual(s.calls.map(([type])=>type),['ping','ensureTool','prepare','ensureTool','waitForSend','submit']);
    for(const [name,,data] of s.calls.filter(([name])=>['ensureTool','prepare','waitForSend','submit'].includes(name))){
      assert.equal(name==='ensureTool'?data.preference:data.toolPreference,requestedTool);
      assert.equal(data.expectedUrl,accountOne);
    }
    s.flags.text='Here is the proposed plan';
    for(let i=0;i<8;i++)await s.step();
    assert.equal(job.status,'delivered');assert.equal(submits(s).length,1);
    s.flags.text='';s.flags[requestedTool==='image'?'imageReady':'researchReady']=true;
    if(requestedTool==='deep-research')s.flags.researchState='completed';
    await s.step();await s.step();
    assert.equal(job.status,'completed');assert.ok(job.reply.includes(job.conversationUrl));
  }
});

test('signed bridge rejects old workers for explicit tools, route substitutions and reconnect attempts without the right delivery',async t=>{
  const s=await setup(t),token=s.stored.connection.token;
  const job=s.bridge.add(makeConversation({kind:'chat',instruction:'Please help',sessionId:sessionA,requestedTool:'image'}));
  const post=async (op,body)=>{
    const route='/v1/jobs/'+job.id+'/'+op,raw=JSON.stringify(body);
    const signed=await auth.authorize(token,'POST',route,raw);
    const response=await fetch('http://127.0.0.1:'+s.bridge.port+route,{method:'POST',headers:{Authorization:signed.header,'Content-Type':'application/json'},body:raw});
    await auth.readSignedResponse(response,token,signed.nonce);
    return response.status;
  };
  const base={tabId:7,url:accountOne,requestedModel:'current'};
  assert.equal(await post('delivery',base),409);
  assert.equal(await post('delivery',{...base,requestedTool:'image',url:accountOne+'?authuser=2'}),409);
  assert.equal(await post('delivery',{...base,requestedTool:'image'}),200);
  const deliveryId=job.delivery.id;
  const claim={action:'claim',clickProtocol:1,tabId:7,deliveryId,requestedModel:'current'};
  const reconnect={originalTabId:7,tabId:8,anchorId:job.id,url:accountOne+'/confirmed',deliveryId};
  assert.equal(await post('reconnect',reconnect),409);
  assert.equal(await post('send',claim),409);
  assert.equal(await post('send',{...claim,requestedTool:'image'}),200);
  assert.equal(await post('send',{...claim,action:'authorize',claimId:job.send.claimId}),200);
  for(const invalid of [{originalTabId:6},{deliveryId:'old'},{anchorId:'other'},{url:'https://gemini.google.com/u/0/app/confirmed'},{url:'https://gemini.google.com/app/confirmed'}]){
    assert.equal(await post('reconnect',{...reconnect,...invalid}),409);
  }
  assert.equal(await post('reconnect',reconnect),200);
  assert.equal(await post('reconnect',{...reconnect,url:accountOne+'/different'}),409);
  assert.equal(await post('send',{...claim,requestedTool:'image',tabId:8}),409);
  const complete={requestId:job.id,deliveryId,url:reconnect.url,tabId:8,responseKey:'turn:7',format:'text',text:'Answer'};
  assert.equal(await post('complete',{...complete,tabId:7}),409);
  assert.equal(await post('complete',{...complete,url:accountOne+'/different'}),409);
  assert.equal(await post('complete',complete),200);
  assert.equal(await post('reconnect',reconnect),409);
});

test('VS Code sendDirect to signed bridge reopens the same chat and reads the answer after a second closure', async t=>{
  const s=await setup(t);
  const {createChatPanel}=require('../extensions/vscode/src/chat-panel');
  let receive, state;
  const errors=[];
  const webview={postMessage(message){state=message;},onDidReceiveMessage(listener){receive=listener;}};
  const owner={webview,onDidDispose(){},onDidChangeViewState(){}};
  const vscode={ViewColumn:{Beside:2},window:{createWebviewPanel:()=>owner}};
  const panel=createChatPanel({vscode,security:{},requireBridge:()=>s.bridge,report:error=>errors.push(error.message)});
  s.bridge.onConversation=panel.onConversation;
  s.bridge.on('change',panel.render);
  panel.open();receive({type:'ready'});
  async function send(instruction) {
    receive({type:'sendDirect',activeChat:state.activeChat,kind:'chat',instruction,requestedTool:'chat'});
    for(let i=0;i<100 && state.busy;i++)await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(errors,[]);
    assert.equal(state.jobs.at(-1).status,'pending');
  }
  s.stored.geminiAccountRoute='/u/1';
  await send('Explain APB');
  await s.step();loaded(s);await s.step();await s.step();await s.step();
  assert.equal(state.jobs[0].status,'completed');
  const url=s.tabs.pop().url;
  assert.ok(url.startsWith(accountOne+'/'));
  s.restart();await send('What about wait states?');
  await s.step();assert.equal(s.tabs.at(-1).url,url);
  loaded(s);await s.step();
  s.tabs.pop();s.restart();await s.step();
  assert.equal(s.tabs.at(-1).url,url);
  loaded(s);s.flags.text='Wait states explained';await s.step();await s.step();
  assert.deepEqual(state.jobs.map(job=>job.status),['completed','completed']);
  assert.equal(state.jobs[1].reply,'Wait states explained');
  assert.equal(submits(s).length,2);
});

test('account or tool changed immediately before click leaves only an explicit retry',async t=>{
  for(const reason of ['ACCOUNT_CHANGED','TOOL_NOT_READY']){
    const s=await setup(t);s.flags.sendError=reason;
    const job=await startManaged(s);
    assert.equal(job.send.state,'not-sent');assert.equal(job.send.reason,reason);
    s.flags.sendError=false;s.restart();await s.step();await s.step();
    assert.equal(job.progress.phase,'blocked');assert.equal(submits(s).length,1);
  }
});

test('a managed chat being opened cannot cross accounts or repeatedly reopen when closed',async t=>{
  for(const close of [true,false]){
    const s=await setup(t);
    const job=await startManaged(s,managed(),accountOne+'/old');
    assert.equal(s.tabs[0].url,accountOne);
    if(close)s.tabs.length=0;
    else {s.tabs[0].url='https://gemini.google.com/app';loaded(s);}
    s.restart();await s.step();await s.step();
    assert.equal(job.progress.phase,'blocked');assert.equal(creates(s).length,0);assert.equal(submits(s).length,0);
  }
});

test('VS Code Cancel while waiting for Send revokes the claim, unlike cancellation after final authorization',async t=>{
  for(const late of [false,true]){
    const s=await setup(t);
    const {createChatPanel}=require('../extensions/vscode/src/chat-panel');
    let receive,state;
    const errors=[];
    const webview={postMessage(message){state=message;},onDidReceiveMessage(fn){receive=fn;}};
    const panel=createChatPanel({
      vscode:{ViewColumn:{Beside:2},window:{createWebviewPanel:()=>({webview,onDidDispose(){},onDidChangeViewState(){}})}},
      security:{},requireBridge:()=>s.bridge,report:error=>errors.push(error.message)
    });
    s.bridge.on('change',panel.render);
    panel.open();receive({type:'ready'});
    const activeChat=state.activeChat;
    s.stored.managedGeminiTabId=7;s.tabs[0].url=accountOne;
    receive({type:'sendDirect',kind:'chat',instruction:'Stop me',activeChat});
    for(let i=0;i<100&&state.busy;i++)await new Promise(resolve=>setImmediate(resolve));
    const job=s.bridge.jobs.get(state.lastQueuedId);
    let reached;
    const blocked=new Promise(resolve=>{reached=resolve;});
    let resume;
    const proceed=new Promise(resolve=>{resume=resolve;});
    s.flags[late?'beforeClick':'beforeReady']=async()=>{reached();await proceed;};
    const step=s.step();
    await Promise.race([blocked,step]);
    assert.equal(job.send.state,'attempted');
    assert.equal(Boolean(job.send.clickBy),late);
    receive({type:'cancel',activeChat,id:job.id});
    assert.equal(job.status,'cancelled');
    assert.match(state.notice,late?/already authorized/:/before automatic Send/);
    resume();await step;
    assert.equal(s.flags.posted,late);
    s.restart();await s.step();await s.step();
    assert.equal(submits(s).length,late?1:0);
    assert.equal(job.status,'cancelled');
    assert.equal(s.calls.some(([name])=>['reload','navigate','create'].includes(name)),false);
    assert.deepEqual(errors,[]);
  }
});

test('vanished pre-authorization worker: no automatic replay; explicit retry requires the original draft',async t=>{
  for(const draft of ['matching','missing','changed']){
    const s=await setup(t);
    s.stored.managedGeminiTabId=7;s.tabs[0].url=accountOne;
    const job=s.bridge.add(managed());
    let reached,release;
    const waiting=new Promise(resolve=>{reached=resolve;});
    const blocked=new Promise(resolve=>{release=resolve;});
    s.flags.beforeReady=()=>{reached();return blocked;};
    const old=s.step();
    await Promise.race([old,waiting]);
    assert.equal(job.send.state,'attempted');
    assert.equal(job.send.clickBy,undefined);
    job.send.claimExpires=Date.now()-1;
    s.flags.beforeReady=null;
    s.flags.hasDraft=draft!=='missing';s.flags.draftMatches=draft==='matching';
    s.restart();await s.step();
    assert.equal(job.send.reason,'CLAIM_EXPIRED');
    release();await old;
    for(let i=0;i<4;i++){s.restart();await s.step();}
    assert.equal(job.send.state,'not-sent');
    assert.equal(job.progress.phase,'blocked');
    assert.equal(submits(s).length,0);
    job.retryRequested=true;job.progress=null;s.bridge.changed(job);
    await s.step();s.restart();await s.step();await s.step();
    assert.equal(s.calls.filter(([name])=>name==='prepare').length,1);
    assert.equal(submits(s).length,draft==='matching'?1:0,draft);
    if(draft==='matching')assert.equal(job.status,'completed');
    else assert.match(job.progress.text,/missing or changed/);
  }
});

test('service worker idle restart does not block a new chat created while asleep when account is pinned',async t=>{
  const s=await setup(t);
  s.tabs.length=0;
  s.stored.geminiAccountRoute='/u/1';
  await s.step();
  const job=s.bridge.add(managed());
  await new Promise(resolve=>setTimeout(resolve,15));
  s.restart();
  await s.step();
  assert.deepEqual(creates(s),[['create',{active:false,url:accountOne}]]);
  loaded(s);
  await s.step();
  assert.equal(submits(s).length,1);
  assert.equal(job.status,'delivered');
});

test('pinned /app route opens an inactive Gemini tab in the background and verifies email',async t=>{
  const s=await setup(t);
  s.tabs.length=0;
  s.stored.geminiAccountRoute='/app';
  s.stored.geminiAccountEmail=s.flags.accountEmail='default@example.test';
  const job=s.bridge.add(managed());
  await s.step();
  assert.deepEqual(creates(s),[['create',{active:false,url:'https://gemini.google.com/app'}]]);
  loaded(s);
  await s.step();
  assert.equal(submits(s).length,1);
  assert.equal(submits(s)[0][2].expectedUrl,'https://gemini.google.com/app');
  assert.equal(submits(s)[0][2].expectedAccountEmail,'default@example.test');
  await s.step();await s.step();
  assert.equal(job.status,'completed');
});

test('hidden background tab in an unfocused window is briefly woken to flush reply and previous tab is restored',async t=>{
  const token=freshToken(),bridge=await new Bridge({token,onConversation:(job,body)=>prepareResult(job,body,()=>{throw Error('unexpected');})}).start(0);t.after(()=>bridge.close());
  const url=accountOne+'/conv1';
  const stored={quietMode:true,connection:{protocol:2,port:bridge.port,token},geminiTabId:7,geminiAccountRoute:'/u/1',modelPreference:'current',managedGeminiTabId:8};
  const tabs=[{id:7,windowId:1,url:'https://example.com',status:'complete',active:true},{id:8,windowId:1,url,status:'complete',active:false}];
  const calls=[];let clock=1000,flushed=false;
  const browser={
    storage:{local:{get:async()=>({...stored}),set:async v=>Object.assign(stored,v)}},
    windows:{get:async id=>{calls.push(['windowGet',id]);return {id,focused:false};}},
    tabs:{
      query:async q=>tabs.filter(tab=>(q?.windowId===undefined||tab.windowId===q.windowId)&&(q?.active===undefined||tab.active===q.active)),
      update:async(id,opt)=>{calls.push(['update',id,opt]);if(opt.active)for(const tab of tabs)if(tab.windowId===1)tab.active=tab.id===id;return tabs.find(tab=>tab.id===id);},
      create:async()=>{throw Error('unexpected create');},
      reload:async()=>{}
    }
  };
  const pages={
    getTab:async id=>tabs.find(tab=>tab.id===id),
    invalidate:()=>{},
    request:async(id,type,data)=>{
      calls.push([type,id]);
      const tab=tabs.find(item=>item.id===id);
      if(type==='ping')return {url:tab.url,composerFound:true,busy:false,hasDraft:false,hasConversation:true,posted:false,draftMatches:false};
      if(type==='ensureTool')return {verified:true,tool:data.preference};
      if(type==='prepare')return {ok:true};
      if(type==='waitForSend')return {ok:true,ready:true};
      if(type==='submit')return {ok:true,submitted:true};
      if(type==='exactReply'){
        if(tab.active)flushed=true;
        if(!flushed)return {found:true,busy:true,completion:'streaming',hidden:!tab.active,visibilityState:tab.active?'visible':'hidden',exact:true,anchorId:data.requestId,url:tab.url};
        return {found:true,exact:true,busy:false,hidden:!tab.active,visibilityState:tab.active?'visible':'hidden',anchorId:data.requestId,responseKey:'turn:1',text:'Flushed reply',completion:'finished',markdownState:'complete',blocks:[],url:tab.url};
      }
      if(type==='renameChat')return {ok:true,renamed:true,title:data.prefixExisting?'[Gemini-Edit] : Gemini APB':data.title};
      if(type==='deleteChat')return {ok:true,deleted:true,id:'deleted'};
  throw Error('Unexpected '+type);
    }
  };
  const worker=createBackgroundBridge(browser,{auth,protocol,pages,now:()=>clock,sleep:async()=>{}});
  const step=async(ms=2000)=>{clock+=ms;return worker.tick();};
  const job=bridge.add(managed(sessionA,url));
  await step();
  assert.equal(job.status,'delivered');
  tabs[1].frozen=true;
  await step();
  assert.match(job.progress.text,/suspended/);
  tabs[1].frozen=false;
  for(let i=0;i<5;i++)await step();
  assert.equal(job.status,'delivered');
  assert.equal(calls.some(([name])=>name==='update'),false);
  stored.quietMode=false;
  for(let i=0;i<5;i++)await step();
  assert.equal(job.status,'completed');
  assert.equal(job.reply,'Flushed reply');
  assert.equal(tabs[0].active,true);
  assert.equal(tabs[1].active,false);
  assert.deepEqual(calls.filter(([name])=>name==='update'),[['update',8,{active:true}],['update',7,{active:true}]]);
});

test('hidden background tab in a focused browser window never steals active tab and reports hidden status',async t=>{
  const token=freshToken(),bridge=await new Bridge({token,onConversation:(job,body)=>prepareResult(job,body,()=>{throw Error('unexpected');})}).start(0);t.after(()=>bridge.close());
  const url=accountOne+'/conv2';
  const stored={connection:{protocol:2,port:bridge.port,token},geminiTabId:7,geminiAccountRoute:'/u/1',modelPreference:'current',managedGeminiTabId:8};
  const tabs=[{id:7,windowId:1,url:'https://example.com',status:'complete',active:true},{id:8,windowId:1,url,status:'complete',active:false}];
  const calls=[];let clock=1000;
  const browser={
    storage:{local:{get:async()=>({...stored}),set:async v=>Object.assign(stored,v)}},
    windows:{get:async id=>({id,focused:true})},
    tabs:{
      query:async q=>tabs.filter(tab=>(q?.windowId===undefined||tab.windowId===q.windowId)&&(q?.active===undefined||tab.active===q.active)),
      update:async(id,opt)=>{calls.push(['update',id,opt]);return tabs.find(tab=>tab.id===id);},
      create:async()=>{throw Error('unexpected create');},
      reload:async()=>{}
    }
  };
  const pages={
    getTab:async id=>tabs.find(tab=>tab.id===id),
    invalidate:()=>{},
    request:async(id,type,data)=>{
      const tab=tabs.find(item=>item.id===id);
      if(type==='ping')return {url:tab.url,composerFound:true,busy:false,hasDraft:false,hasConversation:true,posted:false,draftMatches:false};
      if(type==='ensureTool')return {verified:true,tool:data.preference};
      if(type==='prepare')return {ok:true};
      if(type==='waitForSend')return {ok:true,ready:true};
      if(type==='submit')return {ok:true,submitted:true};
      if(type==='exactReply')return {found:true,busy:true,completion:'streaming',hidden:true,visibilityState:'hidden',exact:true,anchorId:data.requestId,url:tab.url};
      if(type==='renameChat')return {ok:true,renamed:true,title:data.prefixExisting?'[Gemini-Edit] : Gemini APB':data.title};
      if(type==='deleteChat')return {ok:true,deleted:true,id:'deleted'};
  throw Error('Unexpected '+type);
    }
  };
  const worker=createBackgroundBridge(browser,{auth,protocol,pages,now:()=>clock,sleep:async()=>{}});
  const step=async(ms=2500)=>{clock+=ms;return worker.tick();};
  const job=bridge.add(managed(sessionA,url));
  for(let i=0;i<5;i++)await step();
  assert.equal(job.status,'delivered');
  assert.equal(tabs[0].active,true);
  assert.equal(tabs[1].active,false);
  assert.equal(calls.filter(([name])=>name==='update').length,0);
  assert.match(job.progress.text,/background tab hidden/i);
});

for(const mode of ['mini','compact','tab','normal'])test('managedTarget opens and reuses a single '+mode+' target without focusing it',async t=>{
  const token=freshToken(),bridge=await new Bridge({token,onConversation:(job,body)=>prepareResult(job,body,()=>{throw Error('unexpected');})}).start(0);t.after(()=>bridge.close());
  const stored={connection:{protocol:2,port:bridge.port,token},geminiTabId:null,geminiAccountRoute:'/u/1',modelPreference:'current'};
  if(mode!=='mini')stored.quietMode=mode==='tab'?'tab':mode==='compact'?'compact':false;
  const tabs=[{id:7,windowId:1,url:'https://example.com',status:'complete',active:true}];
  const winCalls=[],winUpdates=[],wins=new Map([[1,{id:1,type:'normal',focused:true}]]);let clock=1000,nextTabId=8,nextWinId=2;
  const browser={
    storage:{local:{get:async()=>({...stored}),set:async v=>Object.assign(stored,v)}},
    windows:{
      get:async id=>wins.get(id)||null,
      create:async opt=>{winCalls.push(opt);const w={id:nextWinId++,type:opt.type,state:opt.state||'normal',focused:opt.focused,width:opt.width,height:opt.height};wins.set(w.id,w);const tab={id:nextTabId++,windowId:w.id,url:opt.url,status:'complete',active:true};tabs.push(tab);return {...w,tabs:[tab]};},
      update:async(id,opt)=>{winUpdates.push([id,opt]);const w=wins.get(id);if(w)Object.assign(w,opt);return w;}
    },
    tabs:{
      query:async q=>tabs.filter(tab=>(q?.windowId===undefined||tab.windowId===q.windowId)&&(q?.active===undefined||tab.active===q.active)),
      update:async(id,opt)=>{const tab=tabs.find(item=>item.id===id);Object.assign(tab,opt);return tab;},
      create:async opt=>{
        assert.equal(mode,'tab');
        winCalls.push(opt);
        const tab={id:nextTabId++,windowId:1,url:opt.url,status:'complete',active:opt.active};
        tabs.push(tab);return tab;
      },
      reload:async()=>{}
    }
  };
  const pages={
    getTab:async id=>tabs.find(tab=>tab.id===id),
    invalidate:()=>{},
    request:async(id,type,data)=>{
      const tab=tabs.find(item=>item.id===id);
      if(type==='ping')return {url:tab.url,composerFound:true,busy:false,hasDraft:false,hasConversation:/\/app\//.test(tab.url),posted:false,draftMatches:false};
      if(type==='ensureTool')return {verified:true,tool:data.preference};
      if(type==='prepare')return {ok:true};
      if(type==='waitForSend')return {ok:true,ready:true};
      if(type==='submit'){if(data?.freshChat)tab.url=data.expectedUrl+'/'+data.requestId.slice(0,8);return {ok:true,submitted:true};}
      if(type==='exactReply')return {found:true,exact:true,busy:false,hidden:false,visibilityState:'visible',anchorId:data.requestId,responseKey:'turn:1',text:'Reply from dedicated popup',completion:'finished',markdownState:'complete',blocks:[],url:tab.url};
      if(type==='renameChat')return {ok:true,renamed:true,title:data.prefixExisting?'[Gemini-Edit] : Gemini APB':data.title};
      if(type==='deleteChat')return {ok:true,deleted:true,id:'deleted'};
  throw Error('Unexpected '+type);
    }
  };
  const worker=createBackgroundBridge(browser,{auth,protocol,pages,now:()=>clock,sleep:async()=>{}});
  const step=async()=>{clock+=1800;return worker.tick();};
  const first=bridge.add(managed(sessionA));
  await step();await step();await step();await step();
  assert.equal(first.status,'completed');
  assert.equal(winCalls.length,1);
  assert.deepEqual(winCalls[0],mode==='tab'?{url:accountOne,active:false}:
    mode==='mini'?{url:accountOne,type:'popup',state:'minimized'}:
    mode==='compact'?{url:accountOne,type:'popup',focused:false,width:256,height:1}:
    {url:accountOne,type:'popup',focused:false,width:1024,height:520});
  const resize=mode==='mini'?[[2,{state:'maximized',focused:false}],[2,{state:'minimized'}]]:[];
  assert.deepEqual(winUpdates,resize);
  const original=pages.request;
  pages.request=async(id,type,data)=>{
    if(type==='renameChat' && mode==='mini' && wins.get(2).state==='maximized' && data.waitForWindow)
      throw Error('Test rename failure');
    return original(id,type,data);
  };
  const second=bridge.add(managed(sessionB));
  await step();await step();await step();await step();
  assert.equal(second.status,'completed');
  assert.deepEqual(winUpdates,[...resize,...resize]);
  if(mode==='mini')assert.equal(second.renameError,'Test rename failure');
  assert.equal(winCalls.length,1);
  assert.equal(tabs[0].active,true);
});

test('readTarget caches account verification across collect polls and never resizes popup',async t=>{
  const token=freshToken(),bridge=await new Bridge({token,onConversation:(job,body)=>prepareResult(job,body,()=>{throw Error('unexpected');})}).start(0);t.after(()=>bridge.close());
  const url=accountOne+'/conv3';
  const stored={connection:{protocol:2,port:bridge.port,token},geminiTabId:null,geminiAccountRoute:'/u/1',geminiAccountEmail:'alice@example.test',modelPreference:'neon-high',managedGeminiTabId:8};
  const win={id:2,type:'popup',focused:false,width:1024,height:520};
  const tabs=[{id:8,windowId:2,url,status:'complete',active:true}];
  const winUpdates=[];let pings=0,clock=1000;
  const browser={
    storage:{local:{get:async()=>({...stored}),set:async v=>Object.assign(stored,v)}},
    windows:{
      get:async id=>id===2?{...win}:{id,focused:true},
      update:async(id,opt)=>{winUpdates.push([id,opt]);return {...win};}
    },
    tabs:{query:async()=>tabs.slice(),update:async()=>tabs[0],create:async()=>{throw Error('unexpected create');},reload:async()=>{}}
  };
  const pages={
    getTab:async id=>tabs.find(tab=>tab.id===id),
    invalidate:()=>{},
    request:async(id,type,data)=>{
      if(type==='ping'){pings++;return {url,composerFound:true,accountEmail:'alice@example.test',busy:false,hasDraft:false,hasConversation:true,posted:false,draftMatches:false};}
      if(type==='ensureModel')return {verified:true,model:'Neon',thinking:'High'};
      if(type==='ensureTool')return {verified:true,tool:data.preference};
      if(type==='prepare')return {ok:true};
      if(type==='waitForSend')return {ok:true,ready:true};
      if(type==='submit')return {ok:true,submitted:true};
      if(type==='exactReply')return {found:true,exact:true,busy:false,hidden:false,visibilityState:'visible',anchorId:data.requestId,responseKey:'turn:1',text:'Done',completion:'finished',markdownState:'complete',blocks:[],url};
      if(type==='renameChat')return {ok:true,renamed:true,title:data.prefixExisting?'[Gemini-Edit] : Gemini APB':data.title};
      if(type==='deleteChat')return {ok:true,deleted:true,id:'deleted'};
  throw Error('Unexpected '+type);
    }
  };
  const worker=createBackgroundBridge(browser,{auth,protocol,pages,now:()=>clock,sleep:async()=>{}});
  const step=async()=>{clock+=1800;return worker.tick();};
  const job=bridge.add(managed(sessionA,url));
  await step();const pingsAfterSend=pings;
  await step();await step();
  assert.equal(job.status,'completed');
  assert.equal(pings,pingsAfterSend);
  assert.equal(winUpdates.length,0);
});

test('completed managed chats prefix native Gemini titles and ignore rename failures',async t=>{
  const s=await setup(t);
  const a=await startManaged(s,managed(sessionA));
  await s.step();await s.step();
  assert.equal(a.status,'completed');
  const firstRename=s.calls.find(c=>c[0]==='renameChat');
  assert.equal(firstRename[2].prefixExisting,true);
  assert.equal(s.stored.geminiChatNames[a.conversationUrl].title,'[Gemini-Edit] : Gemini APB');
  assert.equal(s.stored.geminiChatNames[a.conversationUrl].renamed,true);

  s.flags.renameError=true;
  const b=s.bridge.add(managed(sessionB));
  await s.step();loaded(s);await s.step();await s.step();await s.step();
  assert.equal(b.status,'completed');
  assert.equal(Object.keys(s.stored.geminiChatNames).length,2);
  assert.equal(s.stored.geminiChatNames[b.conversationUrl].title,undefined);
  assert.equal(s.stored.geminiChatNames[b.conversationUrl].renamed,false);
  assert.equal(b.renameError,'Could not open the conversation menu in Gemini.');
  assert.equal(a.renameError,undefined);
  assert.equal(s.calls.filter(c=>c[0]==='submit').length,2);
  delete s.stored.geminiChatNames[b.conversationUrl];
  s.restart();
  const next=s.bridge.add(managed(sessionB,b.conversationUrl));
  await s.step();loaded(s);await s.step();await s.step();await s.step();
  assert.equal(next.status,'completed');
  assert.equal(s.calls.filter(c=>c[0]==='renameChat').length,2);
});

test('remoteDeletions from VS Code bridge deletes matching Gemini chat and acknowledges route',async t=>{
  const s=await setup(t);
  const url=accountOne+'/convDelete';
  s.tabs[0].url=accountOne+'/other';
  s.stored.geminiChatNames={[url]:{title:'[Gemini-Edit-1]',renamed:true}};
  let outcome;
  s.bridge.once('remoteDeleteResult',result=>{outcome=result;});
  assert.equal(s.bridge.queueRemoteDelete(url),true);
  assert.equal(s.bridge.remoteDeletions.length,1);
  await s.step();
  const del=s.calls.find(c=>c[0]==='deleteChat');
  assert.ok(del);
  assert.equal(del[2].conversationUrl,url);
  assert.deepEqual(outcome,{url,done:true});
  assert.equal(s.bridge.remoteDeletions.length,0);
  assert.equal(s.stored.geminiChatNames[url],undefined);
});

test('mini mode keeps minimized popup on taskbar without resizing during send and readTarget',async t=>{
  const token=freshToken(),bridge=await new Bridge({token,onConversation:(job,body)=>prepareResult(job,body,()=>{throw Error('unexpected');})}).start(0);t.after(()=>bridge.close());
  const stored={connection:{protocol:2,port:bridge.port,token},geminiTabId:null,geminiAccountRoute:'/u/1',geminiAccountEmail:'alice@example.test',modelPreference:'current'};
  const tabs=[{id:7,windowId:1,url:'https://example.com',status:'complete',active:true}];
  const winCalls=[],winUpdates=[];let popup=null,clock=1000,nextTabId=8;
  const browser={
    storage:{local:{get:async()=>({...stored}),set:async v=>Object.assign(stored,v)}},
    windows:{
      get:async id=>id===1?{id:1,type:'normal',focused:true}:popup?{...popup}:null,
      create:async opt=>{winCalls.push(opt);popup={id:2,type:opt.type,state:opt.state,focused:false,width:1024,height:520};const tab={id:nextTabId++,windowId:2,url:opt.url,status:'complete',active:true};tabs.push(tab);return {...popup,tabs:[tab]};},
      update:async(id,opt)=>{winUpdates.push([id,opt]);if(popup&&id===popup.id)Object.assign(popup,opt);return popup;}
    },
    tabs:{
      query:async q=>tabs.filter(tab=>(q?.windowId===undefined||tab.windowId===q.windowId)&&(q?.active===undefined||tab.active===q.active)),
      update:async(id,opt)=>{const tab=tabs.find(item=>item.id===id);Object.assign(tab,opt);return tab;},
      reload:async()=>{}
    }
  };
  const pages={
    getTab:async id=>tabs.find(tab=>tab.id===id),
    invalidate:()=>{},
    request:async(id,type,data)=>{
      const tab=tabs.find(item=>item.id===id);
      if(type==='ping'){
        return {url:tab.url,accountEmail:'alice@example.test',composerFound:true,busy:false,hasDraft:false,hasConversation:/\/app\//.test(tab.url),posted:false,draftMatches:false};
      }
      if(type==='ensureTool')return {verified:true,tool:data.preference};
      if(type==='prepare')return {ok:true};
      if(type==='waitForSend')return {ok:true,ready:true};
      if(type==='submit'){if(data?.freshChat)tab.url=data.expectedUrl+'/'+data.requestId.slice(0,8);return {ok:true,submitted:true};}
      if(type==='exactReply')return {found:true,exact:true,busy:false,hidden:false,visibilityState:'visible',anchorId:data.requestId,responseKey:'turn:1',text:'Reply from minimized popup',completion:'finished',markdownState:'complete',blocks:[],url:tab.url};
      if(type==='renameChat')return {ok:true,renamed:true,title:data.prefixExisting?'[Gemini-Edit] : Gemini APB':data.title};
      throw Error('Unexpected '+type);
    }
  };
  const worker=createBackgroundBridge(browser,{auth,protocol,pages,now:()=>clock,sleep:async()=>{}});
  const step=async()=>{clock+=1800;return worker.tick();};
  const job=bridge.add(managed(sessionA));
  await step();
  assert.deepEqual(winCalls[0],{url:accountOne,type:'popup',state:'minimized'});
  await step();
  assert.equal(job.send.state,'sent');
  assert.equal(winUpdates.length,0);
  await step();
  await step();
  assert.equal(job.status,'completed');
  assert.deepEqual(winUpdates,[[2,{state:'maximized',focused:false}],[2,{state:'minimized'}]]);
});

test('freshly loaded tab without composerFound waits transiently instead of blocking with ACCOUNT_CHANGED',async t=>{
  let composerReady=false;
  const token=freshToken(),bridge=await new Bridge({token,onConversation:(job,body)=>prepareResult(job,body,()=>{throw Error('unexpected');})}).start(0);t.after(()=>bridge.close());
  const stored={connection:{protocol:2,port:bridge.port,token},geminiTabId:null,geminiAccountRoute:'/u/1',geminiAccountEmail:'alice@example.test',modelPreference:'current',managedGeminiTabId:7};
  const tabs=[{id:7,windowId:1,url:accountOne,status:'complete',active:true}];
  let clock=1000;
  const browser={
    storage:{local:{get:async()=>({...stored}),set:async v=>Object.assign(stored,v)}},
    tabs:{query:async()=>tabs.slice(),update:async()=>tabs[0],create:async()=>{throw Error('unexpected create');},reload:async()=>{}}
  };
  const pages={
    getTab:async id=>tabs.find(tab=>tab.id===id),
    invalidate:()=>{},
    request:async(id,type,data)=>{
      const tab=tabs[0];
      if(type==='ping')return {url:tab.url,accountEmail:composerReady?'alice@example.test':null,composerFound:composerReady,busy:false,hasDraft:false,hasConversation:/\/app\//.test(tab.url),posted:false,draftMatches:false};
      if(type==='ensureTool')return {verified:true,tool:data.preference};
      if(type==='prepare')return {ok:true};
      if(type==='waitForSend')return {ok:true,ready:true};
      if(type==='submit'){if(data?.freshChat)tab.url=data.expectedUrl+'/'+data.requestId.slice(0,8);return {ok:true,submitted:true};}
      if(type==='exactReply')return {found:true,exact:true,busy:false,hidden:false,visibilityState:'visible',anchorId:data.requestId,responseKey:'turn:1',text:'Done',completion:'finished',markdownState:'complete',blocks:[],url:tab.url};
      if(type==='renameChat')return {ok:true,renamed:true,title:data.prefixExisting?'[Gemini-Edit] : Gemini APB':data.title};
      throw Error('Unexpected '+type);
    }
  };
  const worker=createBackgroundBridge(browser,{auth,protocol,pages,now:()=>clock,sleep:async()=>{}});
  const step=async()=>{clock+=1800;return worker.tick();};
  const job=bridge.add(managed(sessionA));
  await step();
  assert.equal(job.status,'pending');
  assert.equal(job.progress.phase,'waiting');
  composerReady=true;
  await step();
  assert.equal(job.send.state,'sent');
  await step();await step();
  assert.equal(job.status,'completed');
});

test('dismissSidebar recovers when managed composer is covered by an open sidebar overlay',async t=>{
  let overlayOpen=true,dismissed=0;
  const token=freshToken(),bridge=await new Bridge({token,onConversation:(job,body)=>prepareResult(job,body,()=>{throw Error('unexpected');})}).start(0);t.after(()=>bridge.close());
  const stored={connection:{protocol:2,port:bridge.port,token},geminiTabId:null,geminiAccountRoute:'/u/1',geminiAccountEmail:'alice@example.test',modelPreference:'current',managedGeminiTabId:7};
  const tabs=[{id:7,windowId:1,url:accountOne,status:'complete',active:true}];
  let clock=1000;
  const browser={
    storage:{local:{get:async()=>({...stored}),set:async v=>Object.assign(stored,v)}},
    tabs:{query:async()=>tabs.slice(),update:async()=>tabs[0],create:async()=>{throw Error('unexpected create');},reload:async()=>{}}
  };
  const pages={
    getTab:async id=>tabs.find(tab=>tab.id===id),
    invalidate:()=>{},
    request:async(id,type,data)=>{
      const tab=tabs[0];
      if(type==='ping')return {url:tab.url,accountEmail:'alice@example.test',composerFound:!overlayOpen,composerHiddenByOverlay:overlayOpen,busy:false,hasDraft:false,hasConversation:/\/app\//.test(tab.url),posted:false,draftMatches:false};
      if(type==='dismissSidebar'){dismissed++;overlayOpen=false;return {ok:true,dismissed:true};}
      if(type==='ensureTool')return {verified:true,tool:data.preference};
      if(type==='prepare')return {ok:true};
      if(type==='waitForSend')return {ok:true,ready:true};
      if(type==='submit'){if(data?.freshChat)tab.url=data.expectedUrl+'/'+data.requestId.slice(0,8);return {ok:true,submitted:true};}
      throw Error('Unexpected '+type);
    }
  };
  const worker=createBackgroundBridge(browser,{auth,protocol,pages,now:()=>clock,sleep:async()=>{}});
  const job=bridge.add(managed(sessionA));
  clock+=1800;await worker.tick();
  assert.equal(dismissed,1);
  assert.equal(job.send.state,'sent');
});

test('composerState zero-rect reports viewport dimensions instead of calling dismissSidebar',async t=>{
  let dismissed=0;
  const token=freshToken(),bridge=await new Bridge({token,onConversation:()=>{throw Error('unexpected');}}).start(0);t.after(()=>bridge.close());
  const stored={connection:{protocol:2,port:bridge.port,token},geminiTabId:null,geminiAccountRoute:'/u/1',geminiAccountEmail:'alice@example.test',modelPreference:'current',managedGeminiTabId:7};
  const tabs=[{id:7,windowId:1,url:accountOne,status:'complete',active:true}];
  const browser={
    storage:{local:{get:async()=>({...stored}),set:async v=>Object.assign(stored,v)}},
    tabs:{query:async()=>tabs.slice(),update:async()=>tabs[0],create:async()=>{throw Error('unexpected');},reload:async()=>{}}
  };
  const pages={
    getTab:async id=>tabs.find(tab=>tab.id===id),
    invalidate:()=>{},
    request:async(_id,type)=>{
      if(type==='ping')return {url:tabs[0].url,accountEmail:'alice@example.test',composerFound:false,composerHiddenByOverlay:false,composerState:'zero-rect',viewport:{w:256,h:48},busy:false,hasDraft:false,hasConversation:false,posted:false,draftMatches:false};
      if(type==='dismissSidebar'){dismissed++;return {ok:true};}
      throw Error('Unexpected '+type);
    }
  };
  const worker=createBackgroundBridge(browser,{auth,protocol,pages,now:()=>2000,sleep:async()=>{}});
  const job=bridge.add(managed(sessionA));
  await worker.tick();
  assert.equal(dismissed,0);
  assert.equal(job.status,'pending');
  assert.equal(job.progress.phase,'waiting');
  assert.match(job.progress.text,/256×48/);
});

test('failed remote deletion reports failure and does not repeat destructive requests',async t=>{
  const s=await setup(t),url=accountOne+'/failedDelete';
  s.tabs[0].url=accountOne+'/other';
  s.flags.deleteError=true;
  let outcome;
  s.bridge.once('remoteDeleteResult',value=>{outcome=value;});
  s.bridge.queueRemoteDelete(url);
  await s.step();await s.step();
  assert.deepEqual(outcome,{url,done:false});
  assert.equal(s.calls.filter(c=>c[0]==='deleteChat').length,1);
});
test('verified Gemini title backfills only the matching VS Code conversation without page actions',async t=>{
  const s=await setup(t);
  const sessions=require('../extensions/vscode/src/sessions').createSessions();
  s.bridge.sessions=sessions;
  const id=sessions.active,url='https://gemini.google.com/u/1/app/apb';
  const title='[Gemini-Edit] : Giải thích SystemVerilog Assertion';
  sessions.titleFrom(id,'Giải thích');
  sessions.get(id).url=url;
  s.bridge.sessionRoutes.set(id,url);
  const other=sessions.create();
  other.url=url.replace('/u/1/','/u/2/');
  s.bridge.sessionRoutes.set(other.id,other.url);
  s.stored.geminiChatNames={[url]:{renamed:true,verified:true,title},[other.url]:{renamed:false,title:'Wrong'}};
  await s.step();
  assert.equal(sessions.get(id).title,title);
  assert.equal(sessions.get().title,'New chat');
  assert.equal(sessions.active,other.id);
  sessions.rename(id,'My own title');
  s.restart();await s.step();
  assert.equal(sessions.get(id).title,'My own title');
  assert.equal(s.calls.length,0);
});
test('first completion syncs Gemini title without another rename or message',async t=>{
  const s=await setup(t);
  const sessions=require('../extensions/vscode/src/sessions').createSessions();
  s.bridge.sessions=sessions;
  s.bridge.on('change',()=>sessions.sync(s.bridge.jobs));
  const job=await startManaged(s,managed(sessions.active));
  await s.step();await s.step();await s.step();
  assert.equal(job.status,'completed');
  assert.equal(sessions.get().title,'[Gemini-Edit] : Gemini APB');
  assert.equal(s.calls.filter(c=>c[0]==='submit').length,1);
  assert.equal(s.calls.filter(c=>c[0]==='renameChat').length,1);
});

test('multi-step Agent groups file requests into one VS Code turn on the same Gemini URL',async t=>{
  const s=await setup(t);
  const {createChatPanel}=require('../extensions/vscode/src/chat-panel');
  const docs=Array.from({length:20},(_,i)=>({uri:{scheme:'file',toString:()=>'unit'+i+'.sv'},getText:()=> 'module unit'+i+'; endmodule'}));
  const ws={isTrusted:true,workspaceFolders:[{uri:{scheme:'file',toString:()=>'file:///repo'}}],
    textDocuments:docs,findFiles:async()=>docs.map(d=>d.uri),asRelativePath:u=>u.toString(),
    getConfiguration:()=>({get:(_,fallback)=>fallback})};
  let receive,state;
  const errors=[];
  const webview={onDidReceiveMessage(fn){receive=fn;},postMessage(m){if(m.type==='state')state=m;}};
  const panel={webview,onDidDispose(){},onDidChangeViewState(){},reveal(){}};
  const vscode={workspace:ws,window:{createWebviewPanel:()=>panel},ViewColumn:{Beside:2}};
  const chat=createChatPanel({vscode,security:{assertFile:u=>u.toString()},requireBridge:()=>s.bridge,report:e=>errors.push(e.message)});
  s.bridge.onConversation=chat.onConversation;
  s.bridge.on('change',()=>chat.render());
  chat.open();
  receive({type:'ready'});
  receive({type:'sendDirect',activeChat:state.activeChat,kind:'agent',instruction:'Đọc code dự án này rồi phân tích'});
  for(let i=0;i<100&&state.busy;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(errors,[]);
  const job=[...s.bridge.jobs.values()][0];
  const missing=[...job.agentPlan.allowed.keys()];
  assert.equal(missing.length,4);
  s.flags.blocks=[{text:JSON.stringify({readFiles:missing.slice(0,2)})}];
  await s.step(); loaded(s);
  for(let i=0;i<6 && s.bridge.jobs.has(job.id);i++)await s.step();
  const next=[...s.bridge.jobs.values()][0];
  assert.notEqual(next.id,job.id);
  assert.equal(next.sessionId,job.sessionId);
  assert.equal(next.sessionUrl,s.tabs.at(-1).url);
  assert.equal(next.status,'pending');
  assert.ok(next.prompt.includes('module '+missing[0].split('.')[0]));
  assert.equal(state.jobs.length,1);
  s.flags.blocks=[{text:JSON.stringify({summary:'Done',edits:[]})}];
  for(let i=0;i<8 && next.status!=='completed';i++)await s.step();
  assert.equal(next.status,'completed');
  assert.equal(state.jobs.length,1);
  assert.equal(state.jobs[0].steps.length,2);
  assert.equal(state.jobs[0].reply,'Done');
  assert.equal(s.calls.filter(c=>c[0]==='submit').length,2);
  assert.equal(s.calls.filter(c=>c[0]==='create').length,1);
  assert.equal(s.calls.filter(c=>c[0]==='renameChat').length,1);
});

test('background worker streams partialText chunks before final completion',async t=>{
  const s=await setup(t),job=s.bridge.add(chat()),streamed=[];
  s.bridge.on('stream',e=>streamed.push({id:e.job.id,text:e.text,delta:e.delta}));
  s.flags.completion='streaming';
  s.flags.partialText='Hello';
  await s.step(); // send
  await s.step(); // stream chunk 1
  s.flags.partialText='Hello streaming';
  await s.step(); // stream chunk 2
  assert.deepEqual(streamed.map(x=>x.delta),['Hello',' streaming']);
  assert.equal(job.streamText,'Hello streaming');
  s.flags.completion='finished';
  s.flags.text='Hello streaming world';
  await s.step();
  await s.step();
  assert.equal(job.status,'completed');
  assert.equal(job.reply,'Hello streaming world');
  assert.equal(job.streamText,'');
});

test('background worker fetches and uploads job.fileUpload before submitting',async t=>{
  const s=await setup(t);
  const c=chat();
  c.fileUpload={name:'repo-project.zip',mimeType:'application/zip',base64:Buffer.from('ZIPDATA').toString('base64'),bytes:7,fileCount:3};
  const job=s.bridge.add(c);
  await s.step();
  assert.equal(job.status,'delivered');
  assert.equal(job.send.state,'sent');
  const upload=s.calls.find(x=>x[0]==='uploadFile');
  assert.ok(upload);
  assert.equal(upload[2].name,'repo-project.zip');
  const prepIdx=s.calls.findIndex(x=>x[0]==='prepare');
  const upIdx=s.calls.findIndex(x=>x[0]==='uploadFile');
  const subIdx=s.calls.findIndex(x=>x[0]==='submit');
  assert.ok(prepIdx>=0 && upIdx>prepIdx && subIdx>upIdx);
});

test('failed ZIP stays unsent on polling and worker restart until a verified retry',async t=>{
  const s=await setup(t),job=s.bridge.add({...chat(),fileUpload:{name:'demo.zip',mimeType:'application/zip',base64:'UEs=',bytes:2,fileCount:1}});
  s.flags.uploadError=true;
  await s.step();
  s.restart();
  await s.step();
  await s.step();
  assert.equal(job.progress.phase,'blocked');
  assert.equal(submits(s).length,0);
  s.flags.uploadError=false;
  job.retryRequested=true;job.progress=null;s.bridge.changed(job);
  await s.step();
  assert.equal(submits(s).length,1);
  assert.equal(submits(s)[0][2].attachmentName,'demo.zip');
  assert.ok(s.calls.filter(c=>c[0]==='uploadFile').length>=2);
});

test('ZIP upload pulses only the managed hidden popup without focusing or resending',async t=>{
  const s=await setup(t);
  s.stored.managedGeminiTabId=7;
  s.tabs[0].windowId=99;
  s.browser.windows={get:async()=>({type:'popup',focused:false,state:'minimized'})};
  const pulses=[];
  s.browser.scripting={executeScript:async options=>{pulses.push(options);return [{result:true}];}};
  s.flags.onUpload=()=>new Promise(resolve=>setImmediate(resolve));
  const c=chat();
  c.fileUpload={name:'repo.zip',mimeType:'application/zip',base64:'WklQ',bytes:3,fileCount:1};
  const job=s.bridge.add(c);
  await s.step();
  assert.equal(job.send?.state,'sent');
  assert.equal(pulses.length,1);
  assert.equal(pulses[0].target.tabId,7);
  assert.equal(s.calls.filter(x=>x[0]==='uploadFile').length,1);
  assert.equal(s.calls.filter(x=>x[0]==='submit').length,1);
});
