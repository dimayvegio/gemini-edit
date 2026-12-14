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
 const calls=[],tabs=[{id:7,url:'https://gemini.google.com/app/test',status:'complete',active:true}];let clock=1000;const flags={modelReady:true,posted:false,uncertain:false,wrongMarker:false,blocks:[],busy:false};
 const browser={storage:{local:{get:async()=>({...stored}),set:async v=>Object.assign(stored,v)}},tabs:{query:async()=>tabs.slice(),create:async opt=>{calls.push(['create',opt]);const tab={id:8,url:opt.url,status:'loading',active:opt.active};tabs.push(tab);return tab;},update:async(id,opt)=>{calls.push(['navigate',id,opt]);const tab=tabs.find(t=>t.id===id);Object.assign(tab,opt,opt.url?{status:'loading'}:{});return tab;},reload:async id=>{calls.push(['reload',id]);const tab=tabs.find(t=>t.id===id);tab.discarded=false;tab.status='loading';}}};
 const pages={getTab:async id=>{const tab=tabs.find(t=>t.id===id);if(!tab)throw Error('No tab');return tab;},invalidate:()=>{},request:async(id,type,data)=>{
  calls.push([type,id,data]);if(type==='ping')return {url:tabs.find(t=>t.id===id).url,composerFound:true,busy:flags.busy,hasDraft:!!flags.hasDraft,hasConversation:!!flags.hasConversation,posted:!!flags.posted,draftMatches:!!flags.draftMatches};if(type==='ensureModel'){if(!flags.modelReady||(flags.requiresActive&&!tabs.find(t=>t.id===id).active))throw Object.assign(Error('High not available'),{code:'MODEL_NOT_READY'});const [model,thinking]=({'neon-high':['Neon','High'],'neon-medium':['Neon','Medium'],'neon-low':['Neon','Low'],auto:['Auto',null],hydrogen:['Hydrogen',null]})[data?.preference||'neon-high'];return {verified:true,model,thinking:flags.wrongLevel?'High':thinking};}
  if(type==='prepare'){flags.posted=false;if(flags.prepareError)throw Error('Interrupted before filling');flags.draftMatches=true;flags.hasDraft=true;return {ok:true};}if(type==='submit'){if(flags.sendError)throw Object.assign(Error('Send button not ready'),{code:flags.sendError===true?'SEND_NOT_READY':flags.sendError});flags.posted=true;flags.draftMatches=false;flags.hasDraft=false;if(data?.freshChat){const tab=tabs.find(t=>t.id===id);tab.url=data.expectedUrl+'/'+data.requestId.slice(0,8);}if(flags.uncertain)throw Object.assign(Error('message port lost'),{code:'PAGE_TIMEOUT'});return {ok:true};}
  if(type==='exactReply')return flags.posted?{found:true,exact:true,busy:false,anchorId:flags.wrongMarker?'wrong':data.requestId,responseKey:'turn:1',text:flags.text??'Hello from Gemini',completion:flags.completion??'finished',blocks:flags.blocks,url:tabs.find(t=>t.id===id).url}:{found:false,busy:false,message:'Waiting for original request'};
  throw Error('Unexpected '+type);
 }};
 const make=()=>createBackgroundBridge(browser,{auth,protocol,pages,now:()=>clock});let worker=make();
 return {bridge,stored,tabs,calls,flags,step:async()=>{clock+=1800;return worker.tick();},restart:()=>{worker=make();},execute:(...a)=>worker.execute(...a),settingsChanged:()=>worker.settingsChanged()};
}
const chat=()=>makeConversation({kind:'chat',instruction:'Explain a FIFO'});
test('background sends and completes a chat without a side panel, with exact marker and stable answer',async t=>{const s=await setup(t),job=s.bridge.add(chat());await s.step();assert.equal(job.status,'delivered');assert.equal(job.send.state,'sent');assert.deepEqual(s.calls.map(c=>c[0]),['ping','ensureModel','prepare','submit']);await s.step();assert.equal(job.status,'delivered');await s.step();assert.equal(job.status,'completed');assert.equal(job.reply,'Hello from Gemini');});
test('restart after uncertain send collects response without clicking twice',async t=>{const s=await setup(t),job=s.bridge.add(chat());s.flags.uncertain=true;await s.step();assert.equal(job.send.state,'uncertain');s.restart();await s.step();await s.step();assert.equal(job.status,'completed');assert.equal(s.calls.filter(c=>c[0]==='submit').length,1);});
test('wrong marker never completes a request; original tab is retained',async t=>{const s=await setup(t),job=s.bridge.add(chat());await s.step();s.flags.wrongMarker=true;s.stored.geminiTabId=8;s.tabs.push({id:8,url:'https://gemini.google.com/app/another',status:'complete'});await s.step();await s.step();assert.equal(job.status,'delivered');assert.ok(s.calls.filter(c=>c[0]==='exactReply').every(c=>c[1]===7));});
test('missing High blocks before delivery or send, explicit opt-out allows retry',async t=>{const s=await setup(t),job=s.bridge.add(chat());s.flags.modelReady=false;await s.step();assert.equal(job.status,'pending');assert.equal(job.progress.phase,'blocked');await s.step();assert.equal(s.calls.filter(c=>c[0]==='ensureModel').length,1);s.stored.modelPreference='current';s.settingsChanged();await s.step();assert.equal(job.send.state,'sent');});
test('background opens and activates at most one Gemini tab when none exists',async t=>{const s=await setup(t),job=s.bridge.add(chat());s.tabs.length=0;s.stored.geminiTabId=null;await s.step();await s.step();assert.equal(s.stored.geminiTabId,8);assert.equal(job.status,'pending');assert.equal(s.calls.filter(c=>c[0]==='create').length,1);assert.equal(s.calls.find(c=>c[0]==='create')[1].active,true);});
test('ordinary single-block edit stages a review only, not file application',async t=>{const s=await setup(t),job=s.bridge.add(makeJob({uri:'file:///rtl/top.sv',filename:'top.sv',language:'systemverilog',version:1,fullText:'old',selectedText:'old',start:0,end:3,instruction:'Improve',eol:'\n',sendRequested:true}));s.flags.blocks=[{text:'new',oversized:false}];await s.step();await s.step();await s.step();assert.equal(job.status,'review');assert.equal(job.proposal.text,'new');assert.equal(job.fullText,'old');});
test('manual Send and automatic poll are serialized and share a server claim',async t=>{const s=await setup(t),job=s.bridge.add(chat());const results=await Promise.allSettled([s.step(),s.execute('send',job.id)]);assert.equal(results[0].status,'fulfilled');assert.equal(s.calls.filter(c=>c[0]==='submit').length,1);assert.equal(job.send.state,'sent');});
test('cancelled delivery cannot be completed and deleted jobs are not resent',async t=>{const s=await setup(t),job=s.bridge.add(chat());await s.step();await s.step();job.status='cancelled';s.bridge.changed(job);await s.step();assert.equal(job.status,'cancelled');assert.equal(s.calls.filter(c=>c[0]==='submit').length,1);});

test('multiple sessions reuse one owned tab and restore exact conversation route',async t=>{
 const s=await setup(t);const a='11111111-1111-4111-a111-111111111111',b='22222222-2222-4222-a222-222222222222';
 const first=s.bridge.add(makeConversation({kind:'chat',instruction:'APB',sessionId:a}));await s.step();assert.equal(s.stored.managedGeminiTabId,8);assert.equal(s.tabs[1].active,true);assert.equal(s.tabs[0].url,'https://gemini.google.com/app/test');s.tabs[1].status='complete';await s.step();await s.step();await s.step();assert.equal(first.status,'completed');assert.ok(first.conversationUrl);
 const second=s.bridge.add(makeConversation({kind:'chat',instruction:'AXI',sessionId:b}));await s.step();assert.equal(s.tabs[1].url,'https://gemini.google.com/app');s.tabs[1].status='complete';await s.step();await s.step();await s.step();assert.equal(second.status,'completed');assert.notEqual(second.conversationUrl,first.conversationUrl);
 const follow=s.bridge.add(makeConversation({kind:'chat',instruction:'APB followup',sessionId:a,sessionUrl:first.conversationUrl}));s.restart();await s.step();assert.equal(s.tabs[1].url,first.conversationUrl);s.tabs[1].status='complete';await s.step();await s.step();await s.step();assert.equal(follow.status,'completed');assert.equal(follow.conversationUrl,first.conversationUrl);assert.equal(s.calls.filter(c=>c[0]==='create').length,1);assert.equal(s.calls.filter(c=>c[0]==='submit').length,3);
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

test('inactive Gemini model selection failure activates only the original tab then sends once',async t=>{
 const s=await setup(t),job=s.bridge.add(chat());s.tabs[0].active=false;s.flags.requiresActive=true;
 await s.step();assert.equal(job.send.state,'sent');assert.equal(s.calls.filter(c=>c[0]==='ensureModel').length,2);
 assert.deepEqual(s.calls.filter(c=>c[0]==='navigate'),[['navigate',7,{active:true}]]);assert.equal(s.calls.filter(c=>c[0]==='submit').length,1);
});
test('successful background model selection does not switch tabs',async t=>{
 const s=await setup(t),job=s.bridge.add(chat());s.tabs[0].active=false;
 await s.step();assert.equal(job.send.state,'sent');assert.equal(s.calls.filter(c=>c[0]==='navigate').length,0);
});
test('unavailable model remains blocked after one activation, never downgrades or sends',async t=>{
 const s=await setup(t),job=s.bridge.add(chat());s.tabs[0].active=false;s.flags.modelReady=false;
 await s.step();await s.step();assert.equal(job.status,'pending');assert.equal(job.progress.phase,'blocked');assert.equal(s.calls.filter(c=>c[0]==='ensureModel').length,2);assert.equal(s.calls.filter(c=>c[0]==='navigate').length,1);assert.equal(s.calls.filter(c=>c[0]==='submit').length,0);
});

test('per-request model preference overrides Chrome default and remains attached to the job',async t=>{
 const s=await setup(t);s.stored.modelPreference='current';const job=s.bridge.add(makeConversation({kind:'chat',instruction:'Explain APB',requestedModel:'neon-medium'}));await s.step();assert.equal(job.send.state,'sent');assert.equal(s.calls.find(c=>c[0]==='ensureModel')[2].preference,'neon-medium');
 await s.step();await s.step();const next=s.bridge.add(makeConversation({kind:'chat',instruction:'Explain AXI',requestedModel:'hydrogen'}));await s.step();assert.equal(next.send.state,'sent');assert.equal(s.calls.filter(c=>c[0]==='ensureModel').at(-1)[2].preference,'hydrogen');
});
test('per-request current mode does not touch model picker',async t=>{const s=await setup(t),job=s.bridge.add(makeConversation({kind:'chat',instruction:'Hello',requestedModel:'current'}));s.flags.modelReady=false;await s.step();assert.equal(job.send.state,'sent');assert.equal(s.calls.filter(c=>c[0]==='ensureModel').length,0);});
test('wrong thinking level is blocked before delivery',async t=>{const s=await setup(t),job=s.bridge.add(makeConversation({kind:'chat',instruction:'Hello',requestedModel:'neon-low'}));s.flags.wrongLevel=true;await s.step();assert.equal(job.status,'pending');assert.equal(job.progress.phase,'blocked');assert.equal(s.calls.filter(c=>c[0]==='submit').length,0);});
