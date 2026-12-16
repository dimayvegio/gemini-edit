'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {pathToFileURL,fileURLToPath}=require('node:url');
const {makeJob}=require('../extensions/vscode/src/model');
const {createEditorSecurity}=require('../extensions/vscode/src/editor-security');
function uri(value){
  const u=new URL(value);
  return {scheme:u.protocol.slice(0,-1),fsPath:u.protocol==='file:'?fileURLToPath(u):u.pathname,query:u.search.slice(1),toString:()=>u.href};
}
function fileUri(value){return uri(pathToFileURL(value).href);}
function setup(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'gemini-editor-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const folder={uri:fileUri(root)},docs=new Map(),attachments=new Map(),promptViews=new Map(),snapshots=new Map(),events=[],previews=[];
  const settings={selection:[],confirm:null,save:null,applyCalls:0};
  function document(target,text){
    const d={uri:target,version:1,languageId:'systemverilog',text,getText(range){return range?this.text.slice(range.start,range.end):this.text;},positionAt:offset=>offset};docs.set(target.toString(),d);return d;
  }
  function create(name,text){const full=path.join(root,name);fs.writeFileSync(full,text);return document(fileUri(full),text);}
  const bridge={jobs:new Map(),add(job){this.jobs.set(job.id,job);return job;},changed(job){events.push(job.status);}};
  const vscode={
    Uri:{parse:uri,from:({scheme,path:p,query})=>uri(`${scheme}:${p}?${query}`),joinPath:(u,...parts)=>fileUri(path.join(u.fsPath,...parts))},
    Range:class{constructor(start,end){this.start=start;this.end=end;}},
    WorkspaceEdit:class{constructor(){this.edits=[];}replace(uri,range,text){this.edits.push({uri,range,text});}},
    workspace:{isTrusted:true,workspaceFolders:[folder],getWorkspaceFolder(target){if(target.scheme!=='file')return undefined;const rel=path.relative(root,target.fsPath);return rel&&!rel.startsWith('..')&&!path.isAbsolute(rel)?folder:undefined;},asRelativePath:target=>path.relative(root,target.fsPath),
      async openTextDocument(target){if(docs.has(target.toString()))return docs.get(target.toString());if(target.scheme==='gemini-edit')return {uri:target,getText:()=>promptViews.get(target.toString())||''};return document(target,fs.readFileSync(target.fsPath,'utf8'));},
      getConfiguration:()=>({get:(_key,fallback)=>fallback}),findFiles:async()=>[...docs.values()].map(d=>d.uri),
      async applyEdit(edit){settings.applyCalls++;for(const {uri,range,text} of edit.edits){const d=docs.get(uri.toString());d.text=d.text.slice(0,range.start)+text+d.text.slice(range.end);d.version++;}return true;}},
    window:{activeTextEditor:null,async showTextDocument(doc){this.activeTextEditor={document:doc};return this.activeTextEditor;},showInformationMessage:async()=>undefined,
      showQuickPick:async(items)=>items.filter(x=>settings.selection.includes(x.job?.id||x.uri?.toString())),showWarningMessage:async()=>settings.confirm,showSaveDialog:async()=>settings.save}
  };
  const snapshot=d=>({uri:d.uri.toString(),version:d.version,text:d.text});
  function capture(d,overrides={}){return makeJob({uri:d.uri.toString(),filename:vscode.workspace.asRelativePath(d.uri),language:d.languageId,version:d.version,fullText:d.text,selectedText:d.text,start:0,end:d.text.length,instruction:'Improve RTL',eol:'\n',attachments:[...attachments.values()],sendRequested:true,...overrides});}
  const security=createEditorSecurity({vscode,attachments,promptViews,snapshots,changes:{fire:u=>events.push(u.toString())},requireBridge:()=>bridge,updateStatus:()=>{},report:error=>{throw error;},documentSnapshot:snapshot,preview:async(job)=>{previews.push(job.id);}});
  return {root,docs,attachments,promptViews,bridge,vscode,security,settings,create,capture,previews};
}
test('reviewed prompt is not exposed to bridge until approval, and attachments clear on send',async t=>{
  const s=setup(t),d=s.create('top.sv','module top; endmodule'),ctx=s.create('defs.sv','typedef logic bit_t;');
  s.security.attach(ctx,null);const job=s.capture(d);await s.security.stageDraft(job);
  assert.equal(s.bridge.jobs.size,0);assert.equal(s.promptViews.size,1);assert.match(s.vscode.window.activeTextEditor.document.getText(),/READ-ONLY attachment: defs.sv/);
  await s.security.sendActiveDraft();assert.equal(s.bridge.jobs.get(job.id),job);assert.equal(s.attachments.size,0);assert.equal(s.promptViews.size,0);assert.equal(s.vscode.window.activeTextEditor.document,d);
});
test('secret-containing prompt and sensitive or outside workspace files fail before staging',async t=>{
  const s=setup(t),d=s.create('top.sv','module top; endmodule'),secret=s.create('.env','example');
  assert.throws(()=>s.security.attach(secret,null),/sensitive/);
  await assert.rejects(s.security.stageDraft(s.capture(d,{instruction:'Use AIza'+'A'.repeat(35)})),/GOOGLE_API_KEY/);
  assert.equal(s.bridge.jobs.size,0);assert.equal(s.promptViews.size,0);
  assert.throws(()=>s.security.assertFile(fileUri(path.join(s.root,'..','outside.sv'))),/workspace/);
});
test('stale target cannot be sent, and prompt may be reopened or discarded',async t=>{
  const s=setup(t),d=s.create('top.sv','old');await s.security.stageDraft(s.capture(d));
  await s.vscode.window.showTextDocument(d);assert.throws(()=>s.security.sendActiveDraft(),/Focus/);
  await s.security.reviewPendingPrompt();d.version++;d.text='newer';
  await assert.rejects(s.security.sendActiveDraft(),/changed/);assert.equal(s.bridge.jobs.size,0);
  s.security.discardActiveDraft();assert.equal(s.promptViews.size,0);s.security.assertNoDraft();
});
test('batch review is separate from apply; two fresh distinct files are edited together',async t=>{
  const s=setup(t),a=s.create('a.sv','old A'),b=s.create('b.sv','old B');
  const x=s.capture(a),y=s.capture(b);for(const [job,text] of [[x,'new A'],[y,'new B']]){job.status='review';job.proposal={text};s.bridge.add(job);}
  s.settings.selection=[x.id,y.id];await s.security.reviewBatch();
  assert.deepEqual(s.previews,[x.id,y.id]);assert.equal(a.text,'old A');assert.equal(b.text,'old B');assert.equal(s.settings.applyCalls,0);
  s.settings.confirm='Apply reviewed files';await s.security.applyBatch();assert.equal(s.settings.applyCalls,1);assert.equal(a.text,'new A');assert.equal(b.text,'new B');assert.equal(x.status,'applied');assert.equal(y.status,'applied');
});
test('batch with a stale target changes neither file',async t=>{
  const s=setup(t),a=s.create('a.sv','old A'),b=s.create('b.sv','old B');
  const x=s.capture(a),y=s.capture(b);for(const job of [x,y]){job.status='review';job.proposal={text:'new'};s.bridge.add(job);}
  s.settings.selection=[x.id,y.id];await s.security.reviewBatch();b.version++;b.text='newer';s.settings.confirm='Apply reviewed files';
  await assert.rejects(s.security.applyBatch(),/changed/);assert.equal(s.settings.applyCalls,0);assert.equal(a.text,'old A');assert.equal(b.text,'newer');
});
test('create workspace file requires confirmation and never overwrites',async t=>{
  const s=setup(t),newPath=path.join(s.root,'generated.sv');s.settings.save=fileUri(newPath);
  await s.security.createFile();assert.equal(fs.existsSync(newPath),false);
  s.settings.confirm='Create file';await s.security.createFile();assert.equal(fs.readFileSync(newPath,'utf8'),'');fs.writeFileSync(newPath,'preserve');
  await assert.rejects(s.security.createFile(),/EEXIST/);assert.equal(fs.readFileSync(newPath,'utf8'),'preserve');
});

test('sending an older preview does not clear a new or replaced attachment',async t=>{
  const s=setup(t), d=s.create('top.sv','A'), x=s.create('x.sv','B'), y=s.create('y.sv','C');
  s.security.attach(x,null);
  const job=s.capture(d);
  await s.security.stageDraft(job);
  x.text='updated';
  s.security.attach(x,null);
  s.security.attach(y,null);
  await s.security.sendActiveDraft();
  assert.equal(s.bridge.jobs.get(job.id).attachments[0].text,'B');
  assert.deepEqual([...s.attachments.values()].map(a=>a.text),['updated','C']);
});
test('batch apply rechecks live proposal ownership after confirmation',async t=>{
  const s=setup(t), d=s.create('a.sv','old'), job=s.capture(d);
  job.status='review'; job.proposal={text:'new'}; s.bridge.add(job);
  await s.security.reviewBatch([job]);
  s.vscode.window.showWarningMessage=async()=>{s.bridge.jobs.delete(job.id);return 'Apply reviewed files';};
  await assert.rejects(s.security.applyBatch(),/no longer available/);
  assert.equal(s.settings.applyCalls,0);
  assert.equal(d.text,'old');
});
test('closing an earlier file while a batch loads other files blocks the entire edit',async t=>{
  const s=setup(t), a=s.create('a.sv','A'), b=s.create('b.sv','B');
  const jobs=[s.capture(a),s.capture(b)];
  for(const job of jobs){job.status='review';job.proposal={text:'new'};s.bridge.add(job);}
  await s.security.reviewBatch(jobs);
  const open=s.vscode.workspace.openTextDocument;
  s.vscode.workspace.openTextDocument=async uri=>{if(uri.toString()===b.uri.toString())a.isClosed=true;return open(uri);};
  s.settings.confirm='Apply reviewed files';
  await assert.rejects(s.security.applyBatch(),/changed/);
  assert.equal(s.settings.applyCalls,0);
});

test('chat Send revalidates all context files after the last asynchronous open',async t=>{
  const {createChatPanel}=require('../extensions/vscode/src/chat-panel');
  const s=setup(t), a=s.create('a.sv','A'), b=s.create('b.sv','B');
  const errors=[];let receive,current;
  s.settings.selection=[a.uri.toString(),b.uri.toString()];
  s.vscode.ViewColumn={Beside:2};
  s.vscode.window.createWebviewPanel=()=>({
    webview:{postMessage:state=>{current=state;},onDidReceiveMessage:fn=>{receive=fn;}},
    onDidDispose(){},onDidChangeViewState(){}
  });
  const chat=createChatPanel({
    vscode:s.vscode,security:s.security,requireBridge:()=>s.bridge,captureTarget:d=>s.capture(d),
    documentSnapshot:d=>({uri:d.uri.toString(),version:d.version,text:d.text}),
    report:e=>errors.push(e.message)
  });
  async function call(message) {
    receive({activeChat:current?.activeChat,...message});
    for(let i=0;i<100;i++){
      await new Promise(resolve=>setImmediate(resolve));
      if(!current.busy)return;
    }
    throw Error('Panel busy');
  }
  chat.open();
  await call({type:'ready'});await call({type:'files'});
  await call({type:'prepare',kind:'agent',instruction:'Coordinate changes'});
  assert.ok(current.draft);
  const open=s.vscode.workspace.openTextDocument;
  s.vscode.workspace.openTextDocument=async uri=>{
    if(uri.toString()===b.uri.toString()){
      await new Promise(resolve=>setImmediate(resolve));
      a.text='newer A';a.version++;
    }
    return open(uri);
  };
  await call({type:'send',id:current.draft.id});
  assert.equal(s.bridge.jobs.size,0);
  assert.match(errors.at(-1),/document changed/);
  assert.ok(current.draft);
});

test('chat Markdown export saves only visible turns in a new local workspace file',async t=>{
  const {createChatPanel}=require('../extensions/vscode/src/chat-panel');
  const s=setup(t),errors=[];
  let receive,current,disposed;
  s.vscode.ViewColumn={Beside:2};
  s.vscode.window.createWebviewPanel=()=>({
    webview:{postMessage:state=>{if(state.type==='state')current=state;},onDidReceiveMessage:fn=>{receive=fn;}},
    onDidDispose(fn){disposed=fn;},onDidChangeViewState(){}
  });
  const panel=createChatPanel({
    vscode:s.vscode,security:s.security,requireBridge:()=>s.bridge,report:e=>errors.push(e.message)
  });
  panel.open();
  receive({type:'ready'});
  const chat=current.activeChat;
  const run=async (extra={})=>{
    receive({type:'exportMarkdown',activeChat:chat,...extra});
    for(let i=0;i<100;i++){
      await new Promise(resolve=>setTimeout(resolve,1));
      if(!current.busy||extra.close)return;
    }
    throw Error('Export timed out');
  };
  const first={id:'one',sessionId:chat,kind:'chat',status:'completed',instruction:'Xin chào',reply:'**Hello**',prompt:'Hidden prompt',targets:[{fullText:'Hidden source'}]};
  s.bridge.add(first);
  s.bridge.add({...first,id:'other',sessionId:'other',instruction:'Other chat'});
  s.bridge.add({...first,id:'edit',kind:'edit',instruction:'Hidden proposal'});
  s.bridge.add({...first,id:'two',kind:'agent',instruction:'Explain FIFO',reply:'```sv\nlogic full;\n```'});
  const file=path.join(s.root,'chat.md');
  s.settings.save=null;
  await run();
  assert.equal(fs.existsSync(file),false);
  s.settings.save=fileUri(file);
  await run({activeChat:'other'});
  assert.equal(fs.existsSync(file),false);
  await run({text:'Forged export'});
  const text=fs.readFileSync(file,'utf8');
  assert.equal(text,'## You\n\nXin chào\n\n## Gemini\n\n**Hello**\n\n---\n\n## You\n\nExplain FIFO\n\n## Gemini\n\n```sv\nlogic full;\n```\n');
  first.reply='Do not overwrite';
  await run();
  assert.match(errors.at(-1),/already exists/);
  assert.equal(fs.readFileSync(file,'utf8'),text);
  for(const name of ['other.js','.env.md']){
    const pathName=path.join(s.root,name);
    s.settings.save=fileUri(pathName);
    await run();
    assert.equal(fs.existsSync(pathName),false);
  }
  const late=path.join(s.root,'closed.md');
  s.vscode.window.showSaveDialog=async()=>{disposed();return fileUri(late);};
  await run({close:true});
  assert.equal(fs.existsSync(late),false);
});

test('cancelling a new review invalidates the previous batch',async t=>{
  const s=setup(t),job=s.capture(s.create('a.sv','old'));
  job.status='review';job.proposal={text:'new'};s.bridge.add(job);
  await s.security.reviewBatch([job]);
  await s.security.reviewBatch();
  s.settings.confirm='Apply reviewed files';
  await assert.rejects(s.security.applyBatch(),/Review Multiple/);
  assert.equal(s.settings.applyCalls,0);
});

test('agent new files stay virtual until approved and cannot overwrite a late file',async t=>{
  const {makeConversation,prepareResult}=require('../extensions/vscode/src/conversation');
  const s=setup(t),root=fileUri(s.root).toString();
  const resolve=name=>s.security.newTarget(root,name);
  const job=makeConversation({kind:'agent',instruction:'Create new.js',createRoot:root});
  const make=names=>prepareResult(job,{format:'json',text:JSON.stringify({summary:'create',edits:names.map(create=>({create,content:'hello'}))})},()=>{},resolve);
  for(const name of ['../other.js','/absolute','CON.txt','file:ads','.env','.git/config','a/../b'])assert.throws(()=>resolve(name));
  assert.ok(resolve('missing/path/file.js').newFile);
  assert.equal(fs.existsSync(path.join(s.root,'missing')),false);
  await assert.rejects(make(['lib','lib/index.js']),/directory/);
  await assert.rejects(make(['new.js','NEW.js']),/Duplicate/);
  const {children:[child]}=await make(['new.js']);
  assert.equal(child.fullText,'');
  assert.equal(child.proposal.text,'hello');
  assert.equal(fs.existsSync(child.canonicalPath),false);
  s.bridge.add(child);
  await s.security.reviewBatch([child]);
  fs.writeFileSync(child.canonicalPath,'mine');
  s.settings.confirm='Apply reviewed files';
  await assert.rejects(s.security.applyBatch(),/already exists/);
  assert.equal(s.settings.applyCalls,0);
  assert.equal(fs.readFileSync(child.canonicalPath,'utf8'),'mine');
});

test('workspace search ranks name and text, respects unsaved edits, skips secrets and cancellation',async t=>{
  const {searchWorkspace,pickSearchResults}=require('../extensions/vscode/src/workspace-search');
  const s=setup(t);
  const a=s.create('needle.js','line one\nNeedle()'),b=s.create('tool.js','old text');
  s.create('needle.bin','\0needle');
  s.create('credentials.json','needle');
  s.create('needle-private.js','AIza'+'x'.repeat(35));
  s.create('needle-large.js','x'.repeat(65537));
  s.create('needle-name.txt','name only');
  b.text='unsaved NEEDLE';
  s.vscode.workspace.textDocuments=[b];
  const results=await searchWorkspace(s.vscode,s.security,'needle',{},()=>{});
  assert.deepEqual(results.map(r=>r.label),['needle.js','needle-name.txt','tool.js']);
  assert.match(results[0].detail,/L2/);
  assert.match(results[2].detail,/unsaved/);
  assert.deepEqual(await searchWorkspace(s.vscode,s.security,'needle',{isCancellationRequested:true},()=>{}),[]);
  s.vscode.ProgressLocation={Notification:1};
  s.vscode.window.showInputBox=async()=> 'needle';
  s.vscode.window.withProgress=async(_,fn)=>fn({report(){}},{});
  s.vscode.window.showQuickPick=async choices=>choices.slice(0,1);
  const picked=await pickSearchResults(s.vscode,s.security,[{uri:a.uri}],5);
  assert.equal(picked[0].label,'needle-name.txt');
  assert.equal(picked[0].fromSearch,true);
  assert.equal(s.bridge.jobs.size,0);
});

test('checkpoint groups individual accepts and refuses to overwrite later editor changes',async t=>{
  const s=setup(t),a=s.create('part1.js','a'),b=s.create('part2.js','b');
  const jobs=[a,b].map(doc=>s.capture(doc,{agentParentId:'turn',canonicalPath:doc.uri.fsPath}));
  for(const [i,doc] of [a,b].entries()){
    const job=jobs[i];
    s.bridge.add(job);job.status='applied';doc.text+='!';
    s.security.checkpoints.record([{job,replacement:doc.text}]);
  }
  s.vscode.window.showQuickPick=async choices=>{assert.equal(choices.length,1);return choices[0];};
  s.settings.confirm='Restore checkpoint';
  b.text='manual change';
  await assert.rejects(s.security.checkpoints.restore(),/changed since/);
  assert.equal(a.text,'a!');assert.equal(s.settings.applyCalls,0);
  b.text='b!';
  await s.security.checkpoints.restore();
  assert.equal(a.text,'a');assert.equal(b.text,'b');
  assert.equal(s.settings.applyCalls,1);
  assert.ok(jobs.every(j=>j.restored));
  await assert.rejects(s.security.checkpoints.restore(),/No checkpoints/);
});

test('resolveAgentPath distinguishes existing files from new files and blocks unsafe paths',t=>{
  const s=setup(t),root=fileUri(s.root).toString();
  fs.mkdirSync(path.join(s.root,'src'),{recursive:true});
  s.create('src/existing.js','hello');
  const ex=s.security.resolveAgentPath(root,'src/existing.js');
  assert.equal(ex.exists,true);
  assert.equal(ex.filename,'src/existing.js');
  const nw=s.security.resolveAgentPath(root,'src/fresh.js');
  assert.equal(nw.exists,false);
  assert.equal(nw.target.newFile,true);
  for(const bad of ['../out.js','.env','.git/config','CON.txt'])assert.throws(()=>s.security.resolveAgentPath(root,bad));
});
