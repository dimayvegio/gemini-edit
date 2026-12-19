'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createChatPanel,html}=require('../extensions/vscode/src/chat-panel');
function setup(editor){
  let receive,latest; const errors=[],actions=[],copied=[],opened=[];
  const bridge={jobs:new Map(),lastSeen:Date.now(),add(job){this.jobs.set(job.id,job);}};
  const webview={postMessage(state){if(state.type==='actionResult')actions.push(state);else latest=state;},onDidReceiveMessage(fn){receive=message=>fn({activeChat:latest?.activeChat,...message});}};
  const panel={webview,onDidDispose(){},onDidChangeViewState(){},reveal(){}};
  const vscode={ViewColumn:{Beside:2},window:{createWebviewPanel:()=>panel},Uri:{parse:u=>u},env:{clipboard:{writeText:async t=>copied.push(t)},openExternal:async u=>{opened.push(u);return true;}}};
  if(editor){
    Object.assign(vscode.window,{activeTextEditor:editor,visibleTextEditors:[editor]});
    vscode.workspace={asRelativePath:()=> 'test.sva',openTextDocument:async()=>editor.document};
    vscode.languages={getDiagnostics:()=>editor.issues};
    vscode.DiagnosticSeverity={Warning:1};
  }
  const chat=createChatPanel({vscode,security:{assertFile:()=>'/repo/a.js'},requireBridge:()=>bridge,
    captureTarget:doc=>({...doc,uri:doc.uri.toString(),filename:doc.uri.toString().split('/').pop(),language:'javascript',fullText:doc.text,start:7,end:10,selectedText:doc.text.slice(7,10)}),
    documentSnapshot:doc=>({...doc,uri:doc.uri.toString()}),preview:()=>{},report:e=>errors.push(e.message)});
  chat.open();receive({type:'ready'});
  const call=async message=>{receive(message);for(let i=0;i<100;i++){await new Promise(r=>setImmediate(r));if(latest&&!latest.busy)return;}throw Error('Chat did not become idle');};
  return {bridge,call,receive,state:()=>latest,errors,actions,copied,opened,chat,vscode,panel};
}
test('completion notification is private, opens the original chat and never repeats',async()=>{
  const s=setup(),notifications=[];
  s.vscode.workspace={getConfiguration:()=>({get:()=>true})};
  s.vscode.window.showInformationMessage=async text=>{notifications.push(text);return 'Open chat';};
  const sessionId=s.state().activeChat;
  await s.call({type:'newChat'});
  const job={id:'job',kind:'agent',sessionId,status:'completed',reply:'sensitive answer',instruction:'private instruction',childIds:['a','b']};
  s.bridge.add(job);
  await s.chat.notify(job);
  await s.chat.notify(job);
  assert.equal(notifications.length,1);
  assert.match(notifications[0],/2 file/);
  assert.doesNotMatch(notifications[0],/sensitive|private/);
  assert.equal(s.state().activeChat,sessionId);
  s.panel.active=true;
  await s.chat.notify({...job,id:'visible'});
  s.panel.active=false;
  s.vscode.workspace.getConfiguration=()=>({get:()=>false});
  await s.chat.notify({...job,id:'muted'});
  assert.equal(notifications.length,1);
});
test('direct Send queues an approved question without opening a preview; second request is blocked',async()=>{
 const s=setup();await s.call({type:'sendDirect',kind:'chat',instruction:'Hello Gemini'});assert.equal(s.bridge.jobs.size,1);const job=[...s.bridge.jobs.values()][0];assert.equal(job.instruction,'Hello Gemini');assert.equal(job.status,'pending');assert.equal(s.state().draft,null);assert.equal(s.state().lastQueuedId,job.id);await s.call({type:'sendDirect',kind:'chat',instruction:'Duplicate'});assert.equal(s.bridge.jobs.size,1);assert.match(s.errors[0],/Finish or cancel/);
});
test('direct Send runs secret checks and optional preview never queues until explicit send',async()=>{
 const s=setup();await s.call({type:'sendDirect',kind:'chat',instruction:'Use AIza'+'A'.repeat(35)});assert.equal(s.bridge.jobs.size,0);assert.match(s.errors[0],/Potential secret/);await s.call({type:'prepare',kind:'chat',instruction:'Explain a FIFO'});assert.equal(s.bridge.jobs.size,0);assert.ok(s.state().draft);await s.call({type:'send',id:s.state().draft.id});assert.equal(s.bridge.jobs.size,1);assert.equal(s.state().draft,null);
});
test('direct Send and optional Preview are both available, with Ctrl+Enter shortcut',()=>{const p=html('nonce');assert.match(p,/id="sendDirect">Send/);assert.match(p,/id="prepare" class="secondary">Preview prompt/);assert.match(p,/event\.key==='Enter'/);});

test('model options captured on direct Send and preview, not a later arbitrary selection',async()=>{const s=setup();await s.call({type:'prepare',kind:'chat',instruction:'Explain FIFO',requestedModel:'neon-medium'});assert.equal(s.state().draft.requestedModel,'neon-medium');await s.call({type:'send',id:s.state().draft.id,requestedModel:'auto'});assert.equal([...s.bridge.jobs.values()][0].requestedModel,'neon-medium');const other=setup();await other.call({type:'sendDirect',kind:'chat',instruction:'Explain AXI',requestedModel:'auto'});assert.equal([...other.bridge.jobs.values()][0].requestedModel,'auto');const helium=setup();await helium.call({type:'sendDirect',kind:'chat',instruction:'Explain APB',requestedModel:'helium-high'});assert.equal([...helium.bridge.jobs.values()][0].requestedModel,'helium-high');const heliumMed=setup();await heliumMed.call({type:'prepare',kind:'chat',instruction:'Explain AHB',requestedModel:'helium-medium'});assert.equal(heliumMed.state().draft.requestedModel,'helium-medium');});
test('invalid model does not queue a prompt',async()=>{const s=setup();await s.call({type:'sendDirect',kind:'chat',instruction:'Hello',requestedModel:'unavailable'});assert.equal(s.bridge.jobs.size,0);assert.match(s.errors[0],/Invalid Gemini model/);const h=setup();await h.call({type:'sendDirect',kind:'chat',instruction:'Hello',requestedModel:'hydrogen'});assert.equal(h.bridge.jobs.size,0);assert.match(h.errors[0],/Invalid Gemini model/);});

test('clipboard and explicit HTTP link actions work while chat is busy; other schemes are rejected',async()=>{
 const s=setup();s.receive({type:'sendDirect',kind:'chat',instruction:'Hello'});assert.equal(s.state().busy,true);s.receive({type:'copyText',text:'https://example.com/a'});await new Promise(r=>setImmediate(r));assert.deepEqual(s.copied,['https://example.com/a']);assert.equal(s.actions.at(-1).message,'Copied to clipboard');await s.call({type:'openLink',url:'https://example.com/a'});assert.deepEqual(s.opened,['https://example.com/a']);await s.call({type:'openLink',url:'command:evil'});assert.equal(s.opened.length,1);assert.match(s.actions.at(-1).message,/HTTP/);
});

test('the selected tool is bound to its preview, original account and queued job',async()=>{
  const s=setup();
  await s.call({type:'prepare',kind:'chat',requestedTool:'deep-research',requestedModel:'neon-high',instruction:'Compare interfaces'});
  const draft=s.state().draft;
  assert.equal(draft.requestedTool,'deep-research');
  assert.equal(draft.requestedModel,'current');
  assert.match(draft.prompt,/Deep Research plan/);
  assert.doesNotMatch(draft.prompt,/GEMINI_EDIT_MD|raw Markdown/);
  await s.call({type:'send',id:draft.id,requestedTool:'image'});
  const job=s.bridge.jobs.get(draft.id);
  assert.equal(job.requestedTool,'deep-research');
  assert.equal(s.state().jobs[0].requestedTool,'deep-research');
  assert.equal(s.state().jobs[0].geminiUrl,null);
  job.delivery={observedUrl:'https://gemini.google.com/u/2/app/r1'};
  await s.call({type:'ready'});
  assert.equal(s.state().jobs[0].geminiUrl,job.delivery.observedUrl);
  job.delivery={observedUrl:'https://example.com/u/2/app/r1'};
  await s.call({type:'ready'});
  assert.equal(s.state().jobs[0].geminiUrl,null);
  job.conversationUrl='https://gemini.google.com/u/2/app/r1';
  await s.call({type:'ready'});
  assert.equal(s.state().jobs[0].geminiUrl,job.conversationUrl);
});
test('prompt search keeps Markdown and user model; images request native output instead',async()=>{
  const request=async requestedTool=>{
    const s=setup();
    await s.call({type:'sendDirect',kind:'chat',requestedTool,requestedModel:'neon-medium',instruction:'A tree'});
    return [...s.bridge.jobs.values()][0];
  };
  const search=await request('deep-search'),image=await request('image');
  assert.equal(search.requestedModel,'neon-medium');
  assert.match(search.prompt,/Search the web in depth if available/);
  assert.match(search.prompt,/GEMINI_EDIT_MD_END/);
  assert.equal(image.requestedModel,'current');
  assert.match(image.prompt,/Create the requested image/);
  assert.doesNotMatch(image.prompt,/GEMINI_EDIT_MD|raw Markdown/);
});
test('unsupported or combined tools cannot queue a request',async()=>{
  for(const [kind,requestedTool] of [['agent','image'],['agent','deep-search'],['chat','unknown'],['chat','__proto__'],['chat',null]]){
    const s=setup();
    await s.call({type:'sendDirect',kind,requestedTool,instruction:'Hello'});
    assert.equal(s.bridge.jobs.size,0);
    assert.match(s.errors[0],/Gemini tool/);
  }
});

test('direct and reviewed queue notices expire on progress, delivery and terminal outcomes',async()=>{
  for(const outcome of ['progress','delivered','completed','failed','cancelled','deleted']){
    const s=setup();
    const request={kind:'chat',instruction:'Explain FIFO'};
    if(outcome==='completed'){
      await s.call({type:'prepare',...request});
      await s.call({type:'send',id:s.state().draft.id});
      assert.match(s.state().notice,/Reviewed prompt queued/);
    }else await s.call({type:'sendDirect',...request});
    const job=s.bridge.jobs.get(s.state().lastQueuedId);
    assert.match(s.state().notice,/queued/);
    if(outcome==='progress')job.progress={phase:'blocked',text:'Choose account'};
    else if(outcome==='deleted')s.bridge.jobs.delete(job.id);
    else job.status=outcome;
    await s.call({type:'ready'});
    assert.equal(s.state().notice,'',outcome);
    assert.equal(s.state().lastQueuedId,job.id);
  }
});
test('an older job completing does not clear a newer error or preview notice',async()=>{
  const s=setup();
  await s.call({type:'sendDirect',kind:'chat',instruction:'Question'});
  const job=s.bridge.jobs.get(s.state().lastQueuedId);
  await s.call({type:'sendDirect',kind:'chat',instruction:'Too early'});
  job.status='completed';
  await s.call({type:'ready'});
  assert.match(s.state().notice,/Finish or cancel/);
  await s.call({type:'prepare',kind:'chat',instruction:'Another question'});
  await s.call({type:'ready'});
  assert.match(s.state().notice,/Review the exact prompt/);
});
test('Open original uses the latest verified account-bound route and rejects stale clicks',async()=>{
  const s=setup();
  const activeChat=s.state().activeChat;
  await s.call({type:'sendDirect',kind:'chat',instruction:'A'});
  const job=s.bridge.jobs.get(s.state().lastQueuedId);
  assert.equal(s.state().sourceUrl,null);
  const url='https://gemini.google.com/u/4/app/apb';
  for(const invalid of ['https://gemini.google.com.evil/app/b','https://gemini.google.com/app',url+'?authuser=2']){
    job.delivery={observedUrl:invalid};
    await s.call({type:'ready'});
    assert.equal(s.state().sourceUrl,null);
  }
  job.delivery={observedUrl:url};
  await s.call({type:'ready'});
  assert.equal(s.state().sourceUrl,url);
  await s.call({type:'openOriginal',url});
  job.status='completed';job.conversationUrl=url;job.delivery=null;
  await s.call({type:'ready'});
  assert.equal(s.state().sourceUrl,url);
  await s.call({type:'openOriginal',url:url.replace('/u/4','/u/1')});
  await s.call({type:'newChat'});
  assert.equal(s.state().sourceUrl,null);
  await s.call({type:'openOriginal',activeChat,url});
  assert.deepEqual(s.opened,[url]);
  assert.match(s.errors.at(-1),/chat changed/);
});


test('Open in Gemini keeps the bound chat route after terminal turn eviction',async()=>{
  const s=setup();
  await s.call({type:'sendDirect',kind:'chat',instruction:'Explain a FIFO'});
  const job=s.bridge.jobs.get(s.state().lastQueuedId);
  const url='https://gemini.google.com/u/2/app/canonical';
  job.status='completed';job.conversationUrl=url;
  await s.call({type:'ready'});
  s.bridge.jobs.delete(job.id);
  await s.call({type:'ready'});
  assert.equal(s.state().jobs.length,0);
  assert.equal(s.state().sourceUrl,url);
  await s.call({type:'openOriginal',url});
  assert.equal(s.opened.at(-1),url);
  await s.call({type:'newChat'});
  assert.equal(s.state().sourceUrl,null);
});

test('editor preview scopes issues to the selected code and checks freshness before sending',async()=>{
 const editor={document:{uri:{scheme:'file',toString:()=>'file:///repo/a.js'},version:1,text:'hidden abc outside'},
   selection:{isEmpty:false,start:{line:0},end:{line:0,character:10},contains:r=>r.start.line===0},selections:[{}],
   issues:[{range:{start:{line:0}},severity:0,message:'unknown identifier'},{range:{start:{line:3}},severity:1,message:'excluded warning'}]};
 const s=setup(editor);
 await s.call({type:'previewEditor',kind:'chat',instruction:''});
 assert.deepEqual(s.errors,[]);
 const draft=s.state().draft;
 assert.equal(draft.kind,'agent');
 assert.match(draft.prompt,/unknown identifier/);
 assert.match(draft.prompt,/"content":"abc"/);
 assert.doesNotMatch(draft.prompt,/hidden|outside|excluded warning/);
 assert.equal(s.bridge.jobs.size,0);
 editor.document.version++;
 await s.call({type:'send',id:draft.id});
 assert.equal(s.bridge.jobs.size,0);
 assert.match(s.errors[0],/changed/);
});

test('Ctrl+K captures a range, direct send retains the original label without the source text in UI metadata',async()=>{
  const editor={document:{uri:{scheme:'file',toString:()=>'file:///repo/test.sva'},version:1,text:'hidden abc outside'},
    selection:{isEmpty:false,start:{line:5},end:{line:9,character:0}},selections:[{}]};
  const s=setup(editor);
  s.chat.attach(editor.document.uri,editor,true);
  assert.ok(s.state().focusRequest);
  assert.deepEqual(s.state().files,['test.sva · L6–9']);
  await s.call({type:'sendDirect',kind:'agent',instruction:'Update'});
  assert.deepEqual(s.errors,[]);
  assert.equal(s.state().draft,null);
  const job=[...s.bridge.jobs.values()][0];
  job.targets=[];job.status='completed';job.reply='Done';
  s.chat.render();
  assert.deepEqual(s.state().jobs[0].contextLabels,['test.sva · L6–9']);
  assert.doesNotMatch(JSON.stringify(s.state().jobs),/hidden abc/);
  assert.equal(s.state().files.length,0);
});
test('Agent follow-ups keep the last selection after the cursor collapses',async()=>{
  const editor={document:{uri:{scheme:'file',toString:()=>'file:///repo/test.sva'},version:1,text:'hidden abc outside'},
    selection:{isEmpty:false,start:{line:11},end:{line:14,character:3}},selections:[{}]};
  const s=setup(editor);
  s.chat.attach(editor.document.uri,editor,true);
  for(const instruction of ['Giải thích','Đánh giá mấy điểm?','Vì sao?']){
    await s.call({type:'sendDirect',kind:'agent',instruction});
    assert.deepEqual(s.errors,[]);
    const job=s.bridge.jobs.get(s.state().lastQueuedId);
    assert.deepEqual(job.contextLabels,['test.sva · L12–15']);
    assert.match(job.prompt,/"content":"abc"/);
    assert.doesNotMatch(job.prompt,/hidden|outside/);
    job.targets=[];job.status='completed';job.conversationUrl='https://gemini.google.com/app/abc';
    editor.selection={isEmpty:true};
  }
  editor.document.version++;
  await s.call({type:'sendDirect',kind:'agent',instruction:'Review'});
  assert.match(s.errors.at(-1),/changed/);
  assert.equal(s.bridge.jobs.size,3);
  await s.call({type:'newChat'});
  assert.equal(s.state().activeFile,'test.sva');
});
test('A new editor selection overrides the earlier range in the same chat',async()=>{
  const editor={document:{uri:{scheme:'file',toString:()=>'file:///repo/test.sva'},version:1,text:'hidden abc outside'},
    selection:{isEmpty:false,start:{line:11},end:{line:14,character:3}},selections:[{}]};
  const s=setup(editor);
  s.chat.attach(editor.document.uri,editor,true);
  await s.call({type:'sendDirect',kind:'chat',instruction:'Explain'});
  const first=s.bridge.jobs.get(s.state().lastQueuedId);
  first.status='completed';first.conversationUrl='https://gemini.google.com/app/abc';
  editor.selection={isEmpty:false,start:{line:17},end:{line:21,character:0}};
  await s.call({type:'sendDirect',kind:'agent',instruction:'Review'});
  assert.deepEqual(s.errors,[]);
  assert.deepEqual(s.bridge.jobs.get(s.state().lastQueuedId).contextLabels,['test.sva · L18–21']);
});
test('muting completion notifications still reports a failed request once',async()=>{
  const s=setup(),messages=[];
  s.vscode.workspace={getConfiguration:()=>({get:(_name,fallback)=>fallback})};
  s.vscode.window.showInformationMessage=async()=>messages.push('info');
  s.vscode.window.showErrorMessage=async()=>messages.push('error');
  const job={kind:'chat',sessionId:s.state().activeChat,status:'completed'};
  await s.chat.notify(job);
  await s.chat.notify({...job,kind:'agent'});
  const failed={...job,status:'failed'};
  await s.chat.notify(failed);
  await s.chat.notify(failed);
  assert.deepEqual(messages,['error']);
});

test('project analysis sends a single read-only Agent turn to the existing Gemini chat',async()=>{
  const s=setup();
  const sessionId=s.state().activeChat,conversationUrl='https://gemini.google.com/u/1/app/project123';
  s.bridge.add({id:'previous',kind:'chat',sessionId,status:'completed',conversationUrl,instruction:'hello',reply:'hi'});
  const uri={scheme:'file',toString:()=>'file:///repo/main.js'};
  s.vscode.workspace={isTrusted:true,workspaceFolders:[{uri:{scheme:'file',fsPath:'/repo'}}],
    getConfiguration:()=>({get:(_,fallback)=>fallback}),asRelativePath:()=> 'main.js',
    findFiles:async()=>[uri],textDocuments:[{uri,getText:()=> 'export function runProject() {}'}]};
  await s.call({type:'sendDirect',kind:'agent',instruction:'Đọc code dự án này rồi phân tích'});
  assert.deepEqual(s.errors,[]);
  assert.equal(s.bridge.jobs.size,2);
  const job=[...s.bridge.jobs.values()].at(-1);
  assert.equal(job.sessionId,sessionId);
  assert.equal(job.sessionUrl,conversationUrl);
  assert.match(job.prompt,/runProject/);
  assert.equal(job.createRoot,null);
  assert.equal(job.targets.length,0);
});
test('folder search beyond 500 files keeps same-name subtrees isolated and supports workspace root',async()=>{
  const s=setup();
  const paths=[...Array.from({length:520},(_,i)=>'other/file'+i+'.js'),'one/rtl/a.sva','one/rtl/sub/b.sva','two/rtl/a.sva'];
  const docs=paths.map(name=>({uri:{scheme:'file',toString:()=>name},getText:()=>name}));
  const root={scheme:'file',toString:()=> 'file:///repo'};
  s.vscode.workspace={isTrusted:true,workspaceFolders:[{name:'SVA',uri:root}],textDocuments:docs,
    asRelativePath:(uri,include)=> (include?'SVA/':'')+uri.toString(),
    findFiles:async(pattern,exclude,max)=>docs.slice(0,max).map(d=>d.uri)};
  const posted=[];
  const post=s.panel.webview.postMessage;
  s.panel.webview.postMessage=m=>{posted.push(m);if(m.type==="state")post(m);};
  for(const query of ['rtl','SVA']){
    await s.call({type:'mentionFiles',query,requestId:1});
    const items=posted.find(m=>m.query===query).items;
    if(query==='rtl')assert.deepEqual(items.filter(i=>i.kind==='folder').map(i=>i.label),['one/rtl/','two/rtl/','one/rtl/sub/']);
    else assert.ok(items.some(i=>i.label==='SVA/' && i.folder==='.'));
  }
  await s.call({type:'attachMentionFolder',folder:'one/rtl'});
  await s.call({type:'sendDirect',kind:'agent',instruction:'Review @one/rtl/'});
  assert.deepEqual(s.errors,[]);
  const job=[...s.bridge.jobs.values()][0];
  assert.match(job.prompt,/one\/rtl\/sub\/b.sva/);
  assert.doesNotMatch(job.prompt,/two\/rtl|other\/file/);
});
test('local delete is never sent to Gemini, even with Auto-accept enabled',async t=>{
  const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ge-local-turn-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.writeFileSync(path.join(root,'test.sva'),'temporary');
  const s=setup();
  let prompts=0;
  s.vscode.Uri.file=fsPath=>({fsPath,scheme:'file'});
  s.vscode.workspace={isTrusted:true,workspaceFolders:[{uri:s.vscode.Uri.file(root)}],textDocuments:[]};
  s.vscode.window.showWarningMessage=async()=>{prompts++;return undefined;};
  await s.call({type:'setAutoAccept',enabled:true});
  await s.call({type:'sendDirect',kind:'agent',instruction:'Xóa test.sva đi'});
  assert.deepEqual(s.errors,[]);
  assert.equal(prompts,1);
  const job=[...s.bridge.jobs.values()][0];
  assert.equal(job.status,'completed');
  assert.equal(job.prompt,'');
  assert.equal(job.local,true);
  assert.ok(fs.existsSync(path.join(root,'test.sva')));
});

test('new Tasks requests select the web tab and bypass Thinking',async()=>{
  const s=setup();
  s.vscode.workspace={getConfiguration:()=>({get:(key,fallback)=>key==='preferTasks'||fallback})};
  await s.call({type:'sendDirect',kind:'chat',instruction:'Explain FIFO',requestedModel:'neon-high'});
  const job=[...s.bridge.jobs.values()][0];
  assert.equal(job.preferTasks,true);
  assert.equal(job.requestedModel,'neon');
  const h=setup();
  h.vscode.workspace={getConfiguration:()=>({get:(key,fallback)=>key==='preferTasks'||fallback})};
  await h.call({type:'sendDirect',kind:'chat',instruction:'Explain AXI',requestedModel:'helium'});
  assert.equal([...h.bridge.jobs.values()][0].requestedModel,'helium');
  const hh=setup();
  hh.vscode.workspace={getConfiguration:()=>({get:(key,fallback)=>key==='preferTasks'||fallback})};
  await hh.call({type:'sendDirect',kind:'chat',instruction:'Explain APB',requestedModel:'helium-high'});
  assert.equal([...hh.bridge.jobs.values()][0].requestedModel,'helium');
});

test('custom geminiEdit.models setting works in Chat and Tasks and exposes requestedModelSpec',async()=>{
  const { publicJob } = require('../extensions/vscode/src/model');
  const customModels=[{id:'argon',label:'Argon',aliases:['Argon','Ar'],descriptions:['Fast reasoning'],thinking:true,tasks:true}];
  const chatSetup=setup();
  chatSetup.vscode.workspace={getConfiguration:()=>({get:(key,fallback)=>key==='models'?customModels:key==='preferTasks'?false:fallback})};
  await chatSetup.call({type:'sendDirect',kind:'chat',instruction:'Explain APB',requestedModel:'argon-high'});
  const chatJob=[...chatSetup.bridge.jobs.values()][0];
  assert.equal(chatJob.requestedModel,'argon-high');
  assert.deepEqual(publicJob(chatJob).requestedModelSpec,{
    model:'Argon',aliases:['Argon','Ar'],descriptions:['Fast reasoning'],thinking:'High',otherAliases:[]
  });
  assert.deepEqual(chatSetup.state().modelCatalog.taskOptions,[{value:'argon',label:'Argon'}]);

  const taskSetup=setup();
  taskSetup.vscode.workspace={getConfiguration:()=>({get:(key,fallback)=>key==='models'?customModels:key==='preferTasks'?true:fallback})};
  await taskSetup.call({type:'sendDirect',kind:'chat',instruction:'Explain AXI',requestedModel:'argon-medium'});
  const taskJob=[...taskSetup.bridge.jobs.values()][0];
  assert.equal(taskJob.requestedModel,'argon');
  assert.equal(publicJob(taskJob).requestedModelSpec.thinking,null);
});
test('preview keeps its model label and failed retry cannot silently change models',async()=>{
  for(const tasks of [false,true]){
    const s=setup();
    let models=[{id:'custom',label:'Argon',thinking:false}];
    s.vscode.workspace={getConfiguration:()=>({get:(k,d)=>k==='models'?models:k==='preferTasks'?tasks:d})};
    await s.call({type:'prepare',kind:'chat',instruction:'demo',requestedModel:'custom'});
    models=[{id:'custom',label:'Krypton',thinking:false}];
    s.chat.render();
    assert.equal(s.state().draft.modelLabel,'Argon');
    await s.call({type:'send',id:s.state().draft.id});
    const job=[...s.bridge.jobs.values()][0];
    assert.equal(job.requestedModelSpec.model,'Argon');
    job.status='failed';
    for(const config of [models,undefined]){
      models=config;
      await s.call({type:'retryFailed',id:job.id});
      assert.match(s.errors.pop(),/original model/);
      assert.equal(s.bridge.jobs.size,1);
    }
  }
});
