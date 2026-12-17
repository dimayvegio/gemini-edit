'use strict';
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');const {pathToFileURL,fileURLToPath}=require('node:url');
const {test}=require('node:test');const assert=require('node:assert/strict');
const {createSessions,route}=require('../extensions/vscode/src/sessions');
const {makeConversation}=require('../extensions/vscode/src/conversation');
const {publicJob}=require('../extensions/vscode/src/model');
const {createChatPanel,html}=require('../extensions/vscode/src/chat-panel');
test('chat sessions retain only their own verified URL, rename and remove independently',()=>{const s=createSessions(),a=s.active,b=s.create().id;const j=makeConversation({kind:'chat',instruction:'APB',sessionId:a});j.status='completed';j.conversationUrl='https://gemini.google.com/app/abc';s.sync(new Map([[j.id,j]]));assert.equal(s.get(a).url,j.conversationUrl);assert.equal(s.get(b).url,null);s.rename(a,'APB DV');s.select(a);assert.equal(s.get().title,'APB DV');s.remove(a);assert.equal(s.active,b);});
test('strict route validation prevents arbitrary routes and session IDs',()=>{assert.equal(route('https://gemini.google.com/app/a?x=1'),'https://gemini.google.com/app/a');for(const u of ['https://gemini.google.com/app','https://gemini.google.com.evil/app/a','https://gemini.google.com:8443/app/a','https://gemini.google.com/settings','https://x@gemini.google.com/app/a'])assert.equal(route(u),null);assert.throws(()=>makeConversation({kind:'chat',instruction:'test',sessionId:'bad'}),/Invalid/);const s=createSessions();assert.throws(()=>makeConversation({kind:'chat',instruction:'test',sessionId:s.active,sessionUrl:'https://evil/app/a'}),/Invalid/);});
test('uncertain first delivery blocks reuse of its local session',()=>{const s=createSessions(),j=makeConversation({kind:'chat',instruction:'test',sessionId:s.active});j.status='cancelled';j.delivery={id:'delivery'};j.send={state:'uncertain'};s.sync(new Map([[j.id,j]]));assert.equal(s.get().uncertain,true);});
test('public request exposes only its own session route',()=>{const s=createSessions(),j=makeConversation({kind:'chat',instruction:'test',sessionId:s.active,sessionUrl:'https://gemini.google.com/app/abc'});assert.equal(publicJob(j).sessionUrl,j.sessionUrl);assert.equal(publicJob(j).sessionId,s.active);});
function panelSetup(confirmChoice, extraVscode={}, extraSecurity={}, extraOptions={}){let receive,latest;const errors=[],posted=[];const bridge={persistDeletion:async()=>true,jobs:new Map(),sessionRoutes:new Map(),remoteDeletions:[],lastSeen:Date.now(),add(j){this.jobs.set(j.id,j);return j;},changed(){},queueRemoteDelete(url){this.remoteDeletions.push(url);return true;}};const webview={postMessage(v){posted.push(v);if(v?.type==='state')latest=v;},onDidReceiveMessage(fn){receive=message=>fn({activeChat:latest?.activeChat,...message});}};const panel={webview,reveal(){},onDidDispose(){},onDidChangeViewState(){}};const vscode={ViewColumn:{Beside:2},...extraVscode,window:{createWebviewPanel:()=>panel,showInputBox:async()=> 'Renamed',showWarningMessage:async(_,__,...buttons)=>confirmChoice||buttons[0],...(extraVscode.window||{})}};const chat=createChatPanel({vscode,security:{forgetJobs(){},...extraSecurity},requireBridge:()=>bridge,captureTarget:()=>{},documentSnapshot:()=>{},preview:()=>{},report:e=>errors.push(e.message),...extraOptions});chat.open();receive({type:'ready'});const call=async message=>{receive(message);for(let i=0;i<500;i++){await new Promise(r=>setTimeout(r,5));if(latest&&!latest.busy)return;}throw Error('Chat did not become idle');};return{call,receive:m=>receive(m),posted,state:()=>latest,bridge,errors,chat};}
test('new chat has independent turns; switch restores previous history, rename and delete are scoped',async()=>{const s=panelSetup();await s.call({type:'ready'});const a=s.state().activeChat;await s.call({type:'sendDirect',kind:'chat',instruction:'Explain APB'});const j=[...s.bridge.jobs.values()][0];j.status='completed';j.conversationUrl='https://gemini.google.com/app/apb';s.chat.render();await s.call({type:'newChat'});const b=s.state().activeChat;assert.notEqual(a,b);assert.equal(s.state().jobs.length,0);await s.call({type:'sendDirect',kind:'chat',instruction:'Explain AXI'});const x=[...s.bridge.jobs.values()][1];assert.equal(x.sessionUrl,null);await s.call({type:'switchChat',id:a});assert.equal(s.state().jobs[0].id,j.id);await s.call({type:'renameChat',id:a});assert.equal(s.state().chatTitle,'Renamed');await s.call({type:'deleteChat',id:b});assert.equal(s.bridge.jobs.has(x.id),false);assert.equal(s.bridge.jobs.has(j.id),true);await s.call({type:'sendDirect',kind:'chat',instruction:'What about wait states?'});assert.equal([...s.bridge.jobs.values()].at(-1).sessionUrl,'https://gemini.google.com/app/apb');assert.equal(s.errors.length,0);});
test('switching with an open prompt preview preserves it and does not mix another chat draft',async()=>{const s=panelSetup();await s.call({type:'ready'});const a=s.state().activeChat;await s.call({type:'prepare',kind:'chat',instruction:'Explain APB'});const draftA=s.state().draft;assert.ok(draftA);await s.call({type:'newChat'});const b=s.state().activeChat;assert.notEqual(a,b);assert.equal(s.state().draft,null);await s.call({type:'prepare',kind:'chat',instruction:'Explain AXI'});const draftB=s.state().draft;assert.notEqual(draftB.id,draftA.id);await s.call({type:'switchChat',id:a});assert.equal(s.state().draft.id,draftA.id);await s.call({type:'send',id:draftA.id});assert.equal(s.bridge.jobs.size,1);assert.equal([...s.bridge.jobs.values()][0].sessionId,a);await s.call({type:'switchChat',id:b});assert.equal(s.state().draft.id,draftB.id);assert.equal(s.errors.length,0);});

test('clear messages resets the remote conversation binding and removes old turns without affecting another chat',async()=>{const s=panelSetup();await s.call({type:'ready'});const a=s.state().activeChat;await s.call({type:'sendDirect',kind:'chat',instruction:'Old deleted content'});const j=[...s.bridge.jobs.values()][0];j.status='completed';j.conversationUrl='https://gemini.google.com/app/old';s.chat.render();await s.call({type:'newChat'});const b=s.state().activeChat;await s.call({type:'sendDirect',kind:'chat',instruction:'Keep this separate chat'});const kept=[...s.bridge.jobs.values()].at(-1);await s.call({type:'switchChat',id:a});await s.call({type:'clearHistory'});assert.notEqual(s.state().activeChat,a);assert.equal(s.state().jobs.length,0);assert.ok(!s.state().chats.some(chat=>chat.id===a));assert.equal(s.bridge.jobs.has(j.id),false);assert.equal(s.bridge.jobs.has(kept.id),true);await s.call({type:'sendDirect',kind:'chat',instruction:'New question'});const fresh=[...s.bridge.jobs.values()].at(-1);assert.equal(fresh.sessionUrl,null);assert.doesNotMatch(fresh.prompt,/Old deleted content/);assert.equal(s.errors.length,0);});

test('late actions from a previous chat cannot send, cancel, clear or review in the wrong chat',async()=>{
  const s=panelSetup();
  await s.call({type:'sendDirect',kind:'chat',instruction:'A'});
  const a=s.state().activeChat;
  const first=[...s.bridge.jobs.values()][0];
  await s.call({type:'newChat'});
  const b=s.state().activeChat;
  await s.call({type:'sendDirect',kind:'chat',instruction:'late A',activeChat:a});
  await s.call({type:'clearHistory',activeChat:a});
  await s.call({type:'cancel',id:first.id});
  s.bridge.jobs.set('group',{kind:'agent',status:'completed',sessionId:a,id:'group'});
  await s.call({type:'applyBatch',id:'group'});
  assert.equal(s.state().activeChat,b);
  assert.equal(s.state().jobs.length,0);
  assert.equal(first.status,'pending');
  assert.deepEqual(s.errors.slice(0,2),Array(2).fill('Chat changed. Check the active conversation and try again.'));
  assert.match(s.errors[2],/no longer waiting/);
  assert.match(s.errors[3],/not ready/);
});

test('deleteChat with Delete in VS Code & Gemini queues remote deletion on the bridge',async()=>{
  const s=panelSetup('Delete in VS Code & Gemini');
  await s.call({type:'ready'});
  const a=s.state().activeChat;
  await s.call({type:'sendDirect',kind:'chat',instruction:'Remote delete test'});
  const j=[...s.bridge.jobs.values()][0];
  j.status='completed';
  j.conversationUrl='https://gemini.google.com/app/remote1';
  s.bridge.sessionRoutes.set(a,j.conversationUrl);
  s.chat.render();
  await s.call({type:'deleteChat',id:a});
  assert.deepEqual(s.bridge.remoteDeletions,['https://gemini.google.com/app/remote1']);
  assert.match(s.state().notice,/queued for deletion in Gemini Web/);
});

test('retryFailed resends a failed agent request with a JSON formatting reminder',async()=>{
  const s=panelSetup(null,{workspace:{isTrusted:true,workspaceFolders:[{uri:{scheme:'file',toString:()=>'file:///workspace'}}]}});
  await s.call({type:'ready'});
  await s.call({type:'sendDirect',kind:'agent',instruction:'Create helper'});
  const first=[...s.bridge.jobs.values()][0];
  first.status='failed';
  first.error='Agent response is not valid JSON. Ask Gemini again for one complete JSON block.';
  s.chat.render();
  await s.call({type:'retryFailed',id:first.id});
  const jobs=[...s.bridge.jobs.values()];
  assert.equal(jobs.length,2);
  assert.equal(jobs[1].sessionId,first.sessionId);
  assert.match(jobs[1].instruction,/Create helper/);
  assert.match(jobs[1].instruction,/valid fenced JSON/);
  assert.equal(s.errors.length,0);
});

test('mentionFiles filters allowed workspace files and attachMention attaches selected file',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gemini-mention-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'bridge.js'),secret=path.join(dir,'.env');
  fs.writeFileSync(file,'module.exports = {};\n');
  fs.writeFileSync(secret,'SECRET=1\n');
  const makeUri=p=>({fsPath:p,scheme:'file',toString:()=>pathToFileURL(p).href});
  const s=panelSetup(null,{
    Uri:{parse:str=>makeUri(fileURLToPath(str))},
    workspace:{
      findFiles:async()=>[makeUri(file),makeUri(secret)],
      asRelativePath:u=>path.relative(dir,u.fsPath)
    }
  },{
    isAllowed:u=>path.basename(u.fsPath)!=='.env',
    assertFile:u=>u.fsPath
  });
  await s.call({type:'ready'});
  s.receive({type:'mentionFiles',query:'bri',requestId:1});
  await new Promise(r=>setTimeout(r,20));
  const res=s.posted.find(m=>m.type==='mentionResults'&&m.requestId===1);
  assert.ok(res);
  assert.equal(res.items.length,1);
  assert.equal(res.items[0].label,'bridge.js');
  await s.call({type:'attachMention',uri:res.items[0].uri});
  assert.deepEqual(s.state().files,['bridge.js']);
  assert.equal(s.errors.length,0);
});

test('setAutoAccept toggles autoAccept state and tags queued agent jobs',async()=>{
  const s=panelSetup(null,{workspace:{isTrusted:true,workspaceFolders:[{uri:{scheme:'file',toString:()=>'file:///workspace'}}]}});
  await s.call({type:'ready'});
  assert.equal(s.state().autoAccept,false);
  await s.call({type:'setAutoAccept',enabled:true});
  assert.equal(s.state().autoAccept,true);
  assert.equal(s.chat.isAutoAccept(),true);
  await s.call({type:'sendDirect',kind:'agent',instruction:'Create auto.js'});
  const job=[...s.bridge.jobs.values()][0];
  assert.equal(job.autoAccept,true);
  assert.equal(s.errors.length,0);
});

test('Agent mode auto-includes open workspace file when enabled and omits it when toggled off',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gemini-active-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'test.sva');
  fs.writeFileSync(file,'module test; endmodule');
  const uri={fsPath:file,scheme:'file',toString:()=>pathToFileURL(file).href};
  const doc={uri,version:1,getText:()=>'module test; endmodule'};
  const editor={document:doc,selection:{isEmpty:true},selections:[{}]};
  const s=panelSetup(null,{
    Uri:{parse:str=>({fsPath:fileURLToPath(str),scheme:'file',toString:()=>str})},
    window:{activeTextEditor:editor,visibleTextEditors:[editor]},
    workspace:{
      isTrusted:true,
      workspaceFolders:[{uri:{scheme:'file',toString:()=>pathToFileURL(dir).href}}],
      asRelativePath:u=>path.relative(dir,u.fsPath),
      openTextDocument:async()=>doc
    }
  },{
    isAllowed:()=>true,
    assertFile:u=>u.fsPath
  },{
    captureTarget:d=>({uri:d.uri.toString(),version:d.version,filename:'test.sva',language:'systemverilog',fullText:d.getText(),start:0,end:d.getText().length,selectedText:d.getText()}),
    documentSnapshot:d=>({uri:d.uri.toString(),version:d.version,text:d.getText()})
  });
  await s.call({type:'ready'});
  assert.equal(s.state().activeFile,'test.sva');
  assert.equal(s.state().includeActiveFile,true);
  await s.call({type:'sendDirect',kind:'agent',instruction:'Update module'});
  assert.deepEqual(s.errors,[]);
  const first=[...s.bridge.jobs.values()][0];
  assert.deepEqual(first.contextLabels,['test.sva']);
  assert.equal(first.targets.length,1);
  first.status='completed';
  await s.call({type:'setIncludeActiveFile',enabled:false});
  assert.equal(s.state().includeActiveFile,false);
  await s.call({type:'sendDirect',kind:'agent',instruction:'Create new.sva'});
  const second=[...s.bridge.jobs.values()][1];
  assert.deepEqual(second.contextLabels,[]);
  assert.equal(second.targets.length,0);
  assert.equal(s.errors.length,0);
});

test('folder mentions use a scoped snapshot beyond five files and preserve 70 KB files',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gemini-folder-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const sub=path.join(dir,'rtl');
  fs.mkdirSync(sub);
  const files=['a.sv','b.sv','c.sv','d.sv','e.sv','f.sv'].map(name=>path.join(sub,name));
  for(const f of files)fs.writeFileSync(f,'// ok');
  const big=path.join(sub,'big.sv');
  fs.writeFileSync(big,'x'.repeat(70000));
  const rootFile=path.join(dir,'top.sv');
  fs.writeFileSync(rootFile,'// top');
  const makeUri=p=>({fsPath:p,scheme:'file',toString:()=>pathToFileURL(p).href});
  const docFor=u=>({uri:u,version:1,getText:()=>fs.readFileSync(u.fsPath,'utf8')});
  const s=panelSetup(null,{
    Uri:{parse:str=>makeUri(fileURLToPath(str))},
    workspace:{
      isTrusted:true,
      workspaceFolders:[{uri:{scheme:'file',toString:()=>pathToFileURL(dir).href}}],
      textDocuments:[...files,big,rootFile].map(makeUri).map(docFor),
      findFiles:async()=>[...files,big,rootFile].map(makeUri),
      asRelativePath:u=>path.relative(dir,u.fsPath),
      openTextDocument:async u=>docFor(u)
    }
  },{
    isAllowed:()=>true,
    assertFile:u=>u.fsPath
  },{
    captureTarget:d=>({uri:d.uri.toString(),version:d.version,filename:path.basename(d.uri.fsPath),language:'systemverilog',fullText:d.getText(),start:0,end:d.getText().length,selectedText:d.getText()}),
    documentSnapshot:d=>({uri:d.uri.toString(),version:d.version,text:d.getText()})
  });
  await s.call({type:'ready'});
  s.receive({type:'mentionFiles',query:'rtl',requestId:7});
  await new Promise(r=>setTimeout(r,20));
  const res=s.posted.find(m=>m.type==='mentionResults'&&m.requestId===7);
  assert.ok(res);
  const folderItem=res.items.find(item=>item.kind==='folder'&&item.folder==='rtl');
  assert.ok(folderItem);
  assert.equal(folderItem.label,'rtl/');
  assert.equal(folderItem.count,7);
  await s.call({type:'attachMentionFolder',folder:folderItem.folder});
  assert.equal(s.state().files.length,0);
  assert.equal(s.state().virtualFiles[0].label,'@rtl/');
  await s.call({type:'prepare',kind:'agent',instruction:'Inspect @rtl/'});
  assert.deepEqual(s.errors,[]);
  const snapshot=s.state().draft.prompt;
  assert.match(snapshot,/7 files/);assert.ok(snapshot.includes('x'.repeat(70000)));
  for(const file of files)assert.ok(snapshot.includes('rtl/'+path.basename(file)));
  assert.ok(!snapshot.includes('top.sv'));
  await s.call({type:'discard',id:s.state().draft.id});
  assert.equal(s.errors.length,0);
  await s.call({type:'clear'});
  await s.call({type:'prepare',kind:'agent',instruction:'Inspect rtl'});
  const workspaceFilesMatch=s.state().draft.prompt.match(/\[([^[\]]+)\]/);
  assert.ok(workspaceFilesMatch);
  assert.doesNotMatch(workspaceFilesMatch[0],/"rtl\/"/);
});

test('Agent mode attaches diagnostics, runs fixActiveErrors, reads .gemini-edit-rules.md, and runs commands after confirmation',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gemini-agent-extra-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'bug.sv');
  fs.writeFileSync(file,'module bug; assign a = b; endmodule');
  fs.writeFileSync(path.join(dir,'.gemini-edit-rules.md'),'Use synchronous reset.');
  const makeUri=p=>({fsPath:p,scheme:'file',toString:()=>pathToFileURL(p).href});
  const uri=makeUri(file);
  const doc={uri,version:1,getText:()=>fs.readFileSync(file,'utf8')};
  const editor={document:doc,selection:{isEmpty:true},selections:[{}]};
  const sentCommands=[];
  const terminal={name:'Gemini Edit',show(){},sendText(cmd,addNewLine){sentCommands.push({cmd,addNewLine});}};
  const s=panelSetup('Run in terminal',{
    Uri:{
      parse:str=>makeUri(fileURLToPath(str)),
      joinPath:(base,...seg)=>makeUri(path.join(base.fsPath,...seg))
    },
    DiagnosticSeverity:{Warning:1},
    languages:{
      getDiagnostics:u=>u.fsPath===file?[{range:{start:{line:0}},severity:0,message:'undeclared signal b'}]:[]
    },
    window:{
      activeTextEditor:editor,
      visibleTextEditors:[editor],
      terminals:[terminal],createTerminal:()=>terminal
    },
    workspace:{
      isTrusted:true,
      workspaceFolders:[{uri:makeUri(dir)}],
      asRelativePath:u=>path.relative(dir,u.fsPath),
      openTextDocument:async()=>doc
    }
  },{
    isAllowed:()=>true,
    assertFile:u=>u.fsPath
  },{
    captureTarget:d=>({uri:d.uri.toString(),version:d.version,filename:'bug.sv',language:'systemverilog',fullText:d.getText(),start:0,end:d.getText().length,selectedText:d.getText()}),
    documentSnapshot:d=>({uri:d.uri.toString(),version:d.version,text:d.getText()})
  });
  await s.call({type:'ready'});
  assert.equal(s.state().activeDiagnosticsCount,1);
  assert.equal(s.state().hasProjectRules,true);
  await s.call({type:'fixActiveErrors',requestedModel:'neon-high'});
  assert.deepEqual(s.errors,[]);
  const job=[...s.bridge.jobs.values()][0];
  assert.equal(job.kind,'agent');
  assert.match(job.prompt,/undeclared signal b/);
  assert.match(job.prompt,/Use synchronous reset\./);
  job.status='completed';
  job.commands=[{command:'iverilog bug.sv',reason:'Compile check'}];
  await s.call({type:'runAgentCommand',id:job.id,index:0});
  assert.deepEqual(sentCommands,[{cmd:'iverilog bug.sv',addNewLine:true}]);
  await s.call({type:'runAgentCommand',id:job.id,index:3});
  assert.match(s.errors[0],/Invalid command selection/);
});

test('acceptAllProposals, rejectAllProposals, and restoreTurnCheckpoint manage agent turn batches',async()=>{
  const {createCheckpoints}=require('../extensions/vscode/src/checkpoints');
  const accepted=[],rejected=[];
  let bridgeRef;
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gemini-batch-'));
  const f1=path.join(dir,'one.js'),f2=path.join(dir,'two.js');
  fs.writeFileSync(f1,'old1');fs.writeFileSync(f2,'old2');
  const docs=new Map([
    [pathToFileURL(f1).href,{uri:{fsPath:f1,toString:()=>pathToFileURL(f1).href},isClosed:false,getText:()=>fs.readFileSync(f1,'utf8'),positionAt:i=>i}],
    [pathToFileURL(f2).href,{uri:{fsPath:f2,toString:()=>pathToFileURL(f2).href},isClosed:false,getText:()=>fs.readFileSync(f2,'utf8'),positionAt:i=>i}]
  ]);
  const checkpoints=createCheckpoints({
    Uri:{parse:str=>({fsPath:fileURLToPath(str),toString:()=>str})},
    Range:class{constructor(a,b){this.a=a;this.b=b;}},
    WorkspaceEdit:class{
      constructor(){this.ops=[];}
      replace(uri,_range,val){this.ops.push({uri,val});}
    },
    window:{showWarningMessage:async()=> 'Restore checkpoint',showInformationMessage:async()=>{}},
    workspace:{
      textDocuments:[],
      openTextDocument:async u=>docs.get(u.toString()),
      applyEdit:async edit=>{for(const op of edit.ops)fs.writeFileSync(op.uri.fsPath,op.val);return true;}
    }
  },u=>u.fsPath,()=>bridgeRef);
  const s=panelSetup(null,{},{checkpoints},{
    acceptProposal:async child=>{
      accepted.push(child.id);
      fs.writeFileSync(child.canonicalPath,child.proposal.text);
      checkpoints.record([{job:child,replacement:child.proposal.text}]);
      child.status='applied';
    },
    rejectProposal:child=>{rejected.push(child.id);child.status='rejected';}
  });
  bridgeRef=s.bridge;
  await s.call({type:'ready'});
  const sid=s.state().activeChat;
  const p={id:'parent-1',kind:'agent',sessionId:sid,status:'completed',instruction:'Batch edit',childIds:['c1','c2'],commands:[]};
  const c1={id:'c1',agentParentId:'parent-1',sessionId:sid,status:'review',filename:'one.js',uri:pathToFileURL(f1).href,canonicalPath:f1,fullText:'old1',start:0,end:4,selectedText:'old1',proposal:{text:'new1'}};
  const c2={id:'c2',agentParentId:'parent-1',sessionId:sid,status:'review',filename:'two.js',uri:pathToFileURL(f2).href,canonicalPath:f2,fullText:'old2',start:0,end:4,selectedText:'old2',proposal:{text:'new2'}};
  s.bridge.jobs.set('parent-1',p);s.bridge.jobs.set('c1',c1);s.bridge.jobs.set('c2',c2);
  await s.call({type:'acceptAllProposals',id:'parent-1'});
  assert.deepEqual(accepted,['c1','c2']);
  assert.equal(s.state().jobs[0].canUndo,true);
  await s.call({type:'restoreTurnCheckpoint',id:'parent-1'});
  assert.equal(fs.readFileSync(f1,'utf8'),'old1');
  assert.equal(fs.readFileSync(f2,'utf8'),'old2');
  assert.equal(s.state().jobs[0].canUndo,false);
  const p2={id:'parent-2',kind:'agent',sessionId:sid,status:'completed',instruction:'Reject batch',childIds:['c3'],commands:[]};
  const c3={id:'c3',agentParentId:'parent-2',sessionId:sid,status:'review',filename:'one.js',uri:pathToFileURL(f1).href,canonicalPath:f1,fullText:'old1',start:0,end:4,selectedText:'old1',proposal:{text:'new1'}};
  s.bridge.jobs.set('parent-2',p2);s.bridge.jobs.set('c3',c3);
  await s.call({type:'rejectAllProposals',id:'parent-2'});
  assert.deepEqual(rejected,['c3']);
  assert.equal(c3.status,'rejected');
  assert.equal(s.errors.length,0);
  fs.rmSync(dir,{recursive:true,force:true});
});

test('virtual @problems, openProposalFile, runQuickAction, and registerCodeActions work end to end',async t=>{
  const {registerCodeActions}=require('../extensions/vscode/src/code-actions');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gemini-virt-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'app.js');
  fs.writeFileSync(file,'const x = y;\n');
  const makeUri=p=>({fsPath:p,scheme:'file',toString:()=>pathToFileURL(p).href});
  const uri=makeUri(file);
  const doc={uri,version:1,getText:()=>'const x = y;\n'};
  const editor={document:doc,selection:{isEmpty:false,start:{line:0,character:0},end:{line:0,character:12}},selections:[{}]};
  const shownDocs=[];
  const s=panelSetup(null,{
    Uri:{parse:str=>makeUri(fileURLToPath(str))},
    DiagnosticSeverity:{Warning:1},
    languages:{
      getDiagnostics:target=>target?[{range:{start:{line:0}},severity:0,message:'y is undefined'}]:[[uri,[{range:{start:{line:0}},severity:0,message:'y is undefined'}]]]
    },
    window:{
      activeTextEditor:editor,
      visibleTextEditors:[editor],
      showTextDocument:async d=>{shownDocs.push(d.uri.fsPath);}
    },
    workspace:{
      isTrusted:true,
      findFiles:async()=>[uri],
      asRelativePath:u=>path.relative(dir,u.fsPath),
      openTextDocument:async()=>doc
    }
  },{
    isAllowed:()=>true,
    assertFile:u=>u.fsPath
  },{
    captureTarget:(d,sel)=>({
      uri:d.uri.toString(),version:d.version,filename:'app.js',language:'javascript',
      fullText:d.getText(),start:0,end:sel?12:d.getText().length,selectedText:sel?d.getText().slice(0,12):d.getText()
    }),
    documentSnapshot:d=>({uri:d.uri.toString(),version:d.version,text:d.getText()})
  });
  await s.call({type:'ready'});
  s.receive({type:'mentionFiles',query:'prob',requestId:9});
  await new Promise(r=>setTimeout(r,20));
  const mres=s.posted.find(m=>m.type==='mentionResults'&&m.requestId===9);
  assert.ok(mres.items.some(item=>item.kind==='virtual'&&item.virtualId==='problems'));
  await s.call({type:'attachVirtual',virtualId:'problems'});
  assert.deepEqual(s.state().virtualFiles,[{id:'problems',label:'@problems (1)'}]);
  await s.call({type:'sendDirect',kind:'chat',instruction:'Check workspace errors'});
  const qJob=[...s.bridge.jobs.values()][0];
  assert.match(qJob.prompt,/app\.js:1 \[error\] y is undefined/);
  assert.equal(s.state().virtualFiles.length,0);
  await s.call({type:'attachVirtual',virtualId:'problems'});
  await s.call({type:'removeVirtual',id:'problems'});
  assert.equal(s.state().virtualFiles.length,0);
  qJob.status='completed';
  const sid=s.state().activeChat;
  s.bridge.jobs.set('prop-open',{id:'prop-open',agentParentId:qJob.id,sessionId:sid,status:'applied',uri:uri.toString(),filename:'app.js'});
  await s.call({type:'openProposalFile',id:'prop-open'});
  assert.deepEqual(shownDocs,[file]);
  await s.chat.runQuickAction({action:'explain'});
  const quickJob=[...s.bridge.jobs.values()].at(-1);
  assert.equal(quickJob.kind,'chat');
  assert.match(quickJob.instruction,/Explain this code clearly/);
  assert.equal(s.errors.length,0);

  let registeredProvider=null;
  const subs=[];
  class MockAction{constructor(title,kind){this.title=title;this.kind=kind;}}
  registerCodeActions({
    CodeAction:MockAction,
    CodeActionKind:{QuickFix:'quickfix',Refactor:'refactor'},
    languages:{registerCodeActionsProvider:(_sel,provider)=>{registeredProvider=provider;return {dispose(){}};}}
  },{subscriptions:subs});
  assert.ok(registeredProvider);
  assert.equal(subs.length,1);
  const actions=registeredProvider.provideCodeActions(doc,{isEmpty:false},{diagnostics:[{message:'err'}]});
  assert.deepEqual(actions.map(a=>a.command.command),['geminiEdit.fixSelection','geminiEdit.explainSelection','geminiEdit.refactorSelection']);
});


test('chat.onConversation unwraps pendingTool for runCommand and Bridge reaches tool-confirm',async t=>{
  const {Bridge}=require('../extensions/vscode/src/bridge');
  const {freshToken,requestAuthorization}=require('../extensions/vscode/src/auth');
  const {configure}=require('../extensions/vscode/src/agent-steps');
  let chatPanelRef=null;
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gemini-runcmd-'));
  const f=path.join(dir,'top.sv');
  fs.writeFileSync(f,'module top; endmodule');
  const ws={isTrusted:true,workspaceFolders:[{uri:{scheme:'file',fsPath:dir,toString:()=>pathToFileURL(dir).href}}],textDocuments:[{uri:{scheme:'file',toString:()=>pathToFileURL(f).href},getText:()=>'module top; endmodule'}],asRelativePath:u=>path.relative(dir,fileURLToPath(u.toString())).replaceAll('\\','/'),findFiles:async()=>[],getConfiguration:()=>({get:(_k,d)=>d})};
  const bridge=await new Bridge({token:freshToken(),onConversation:(job,body)=>chatPanelRef.onConversation(job,body)}).start(0);
  t.after(()=>{bridge.close();fs.rmSync(dir,{recursive:true,force:true});});
  const s=createChatPanel({
    vscode:{ViewColumn:{Beside:2},workspace:ws,window:{createWebviewPanel:()=>({webview:{postMessage(){},onDidReceiveMessage(){}},reveal(){},onDidDispose(){},onDidChangeViewState(){}})}},
    security:{forgetJobs(){},assertFile:u=>fileURLToPath(u.toString()),isAllowed:()=>true},
    requireBridge:()=>bridge,captureTarget:()=>{},documentSnapshot:()=>{},preview:()=>{},report:()=>{}
  });
  chatPanelRef=s;
  const job={id:'11111111-1111-4111-a111-111111111111',kind:'agent',sessionId:s.sessions.active,instruction:'Run tests',prompt:'Run tests',targets:[],status:'pending',createdAt:Date.now()};
  configure(job,ws,[],false,[{path:'top.sv',uri:{scheme:'file',toString:()=>pathToFileURL(f).href},symbols:[]}]);
  bridge.add(job);
  const direct=await chatPanelRef.onConversation(job,{format:'json',text:JSON.stringify({runCommand:{command:'npm test',reason:'verify'}})});
  assert.ok(direct.pendingTool);
  assert.equal(direct.pendingTool.command,'npm test');
  assert.equal(direct.next,undefined);

  const delivery={id:'22222222-2222-4222-a222-222222222222',tabId:9,url:'https://gemini.google.com/app/conv'};
  job.status='delivered';
  job.delivery=delivery;
  const route=`/v1/jobs/${job.id}/complete`;
  const payload=JSON.stringify({deliveryId:delivery.id,tabId:9,url:delivery.url,requestId:job.id,responseKey:'turn:1',format:'json',text:JSON.stringify({runCommand:{command:'npm test',reason:'verify'}})});
  const res=await fetch(`http://127.0.0.1:${bridge.port}${route}`,{
    method:'POST',
    headers:{
      'Content-Type':'application/json',
      Origin:'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      Authorization:requestAuthorization(bridge.auth.token,'POST',route,payload)
    },
    body:payload
  });
  assert.equal(res.status,200);
  assert.equal(job.status,'tool-confirm');
  assert.equal(job.pendingTool.command,'npm test');
});

test('acceptAllProposals delegates to atomic acceptGroup and leaves files untouched on failure',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gemini-atomic-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const f1=path.join(dir,'one.js'),f2=path.join(dir,'two.js');
  fs.writeFileSync(f1,'old1');fs.writeFileSync(f2,'modified-externally');
  const s=panelSetup(null,{},{},{
    acceptGroup:async(_parent,children)=>{
      for(const c of children){
        const cur=fs.readFileSync(c.canonicalPath,'utf8');
        if(cur!==c.fullText){c.status='stale';throw Error(`Cannot apply batch: ${c.filename} changed. No files were modified.`);}
      }
      for(const c of children){fs.writeFileSync(c.canonicalPath,c.proposal.text);c.status='applied';}
      return children.length;
    }
  });
  await s.call({type:'ready'});
  const sid=s.state().activeChat;
  const p={id:'parent-atomic',kind:'agent',sessionId:sid,status:'completed',instruction:'Atomic edit',childIds:['c1','c2'],commands:[]};
  const c1={id:'c1',agentParentId:'parent-atomic',sessionId:sid,status:'review',filename:'one.js',uri:pathToFileURL(f1).href,canonicalPath:f1,fullText:'old1',start:0,end:4,selectedText:'old1',proposal:{text:'new1'}};
  const c2={id:'c2',agentParentId:'parent-atomic',sessionId:sid,status:'review',filename:'two.js',uri:pathToFileURL(f2).href,canonicalPath:f2,fullText:'old2',start:0,end:4,selectedText:'old2',proposal:{text:'new2'}};
  s.bridge.jobs.set(p.id,p);s.bridge.jobs.set(c1.id,c1);s.bridge.jobs.set(c2.id,c2);
  await s.call({type:'acceptAllProposals',id:p.id});
  assert.equal(fs.readFileSync(f1,'utf8'),'old1');
  assert.equal(fs.readFileSync(f2,'utf8'),'modified-externally');
  assert.match(s.errors[0],/two\.js changed/);
});


test('sessions.list exposes tasks and started flags for sidebar chat badges',()=>{
  const s=createSessions(),a=s.active;
  s.get(a).tasks=true;
  s.get(a).url='https://gemini.google.com/app/task1';
  const b=s.create().id;
  const rows=s.list(new Map());
  assert.equal(rows.find(r=>r.id===a).tasks,true);
  assert.equal(rows.find(r=>r.id===a).started,true);
  assert.equal(rows.find(r=>r.id===b).tasks,false);
  assert.equal(rows.find(r=>r.id===b).started,false);
});


test('workingSet, openMultiDiff, and explicit ZIP preview with removal and retry',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gemini-wszip-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const f=path.join(dir,'rtl.sv');
  fs.writeFileSync(f,'module rtl; endmodule');
  const fUri={scheme:'file',fsPath:f,toString:()=>pathToFileURL(f).href};
  const ws={
    isTrusted:true,
    workspaceFolders:[{name:'proj',uri:{scheme:'file',fsPath:dir,toString:()=>pathToFileURL(dir).href}}],
    textDocuments:[{uri:fUri,getText:()=>'module rtl; endmodule'}],
    asRelativePath:u=>path.relative(dir,u.fsPath||fileURLToPath(u.toString())).replaceAll('\\','/'),
    findFiles:async()=>[fUri],
    getConfiguration:()=>({get:(_k,d)=>d})
  };
  let multiDiffTargets=null,appliedDiffId=null;
  const makeUri=p=>({scheme:'file',fsPath:p,toString:()=>pathToFileURL(p).href});
  const s=panelSetup(null,{
    Uri:{parse:str=>makeUri(fileURLToPath(str)),joinPath:(base,...seg)=>makeUri(path.join(base.fsPath,...seg))},
    workspace:ws
  },{assertFile:u=>u.fsPath||fileURLToPath(u.toString()),isAllowed:()=>true,checkpoints:{hasGroup:id=>id==='p-app',hasEntry:()=>true}},{
    openMultiDiff:async children=>{multiDiffTargets=children.map(c=>c.id);},
    viewAppliedDiff:async job=>{appliedDiffId=job.id;}
  });
  await s.call({type:'ready'});
  const sid=s.state().activeChat;
  await s.call({type:'prepare',kind:'agent',instruction:'Đọc hết files'});
  assert.equal(s.errors.length,0);
  const plainDraftId=s.state().draft.id;
  assert.ok(!s.state().draft.contextReport?.rows?.some(r=>r.state==='zip'));
  await s.call({type:'send',id:plainDraftId});
  assert.equal(s.bridge.jobs.get(plainDraftId).fileUpload,undefined);
  s.bridge.jobs.get(plainDraftId).status='completed';
  await s.call({type:'attachVirtual',virtualId:'project-zip'});
  await s.call({type:'removeVirtual',id:'project-zip'});
  await s.call({type:'sendDirect',kind:'chat',instruction:'Explain @zip please'});
  const noZip=[...s.bridge.jobs.values()].at(-1);
  assert.equal(noZip.instruction,'Explain @zip please');
  assert.equal(noZip.fileUpload,undefined);
  noZip.status='completed';
  await s.call({type:'attachVirtual',virtualId:'project-zip'});
  await s.call({type:'sendDirect',kind:'agent',instruction:'Phân tích @zip'});
  assert.deepEqual(s.errors,[]);
  assert.ok(s.state().draft.contextReport.rows.some(row=>row.state==='zip' && row.path==='rtl.sv'));
  const jobId=s.state().draft.id;
  await s.call({type:'send',id:jobId});
  const queued=s.bridge.jobs.get(jobId);
  assert.ok(queued.fileUpload.name.endsWith('-'+queued.id+'.zip'));
  assert.ok(queued.prompt.includes(queued.fileUpload.name));
  assert.equal(queued.instruction,'Phân tích');
  queued.status='failed';queued.fileUpload=null;
  await s.call({type:'retryFailed',id:queued.id});
  assert.ok(s.state().draft.contextReport.rows.some(row=>row.state==='zip'));
  await s.call({type:'send',id:s.state().draft.id});
  assert.ok([...s.bridge.jobs.values()].at(-1).fileUpload);

  const pRev={id:'p-rev',kind:'agent',sessionId:sid,status:'completed',instruction:'Rev',childIds:['r1','r2'],commands:[]};
  const r1={id:'r1',agentParentId:'p-rev',sessionId:sid,status:'review',filename:'a.sv',uri:fUri.toString(),canonicalPath:f,fullText:'old',start:0,end:3,selectedText:'old',proposal:{text:'new'},plus:3,minus:1};
  const r2={id:'r2',agentParentId:'p-rev',sessionId:sid,status:'review',filename:'b.sv',uri:fUri.toString(),canonicalPath:f,fullText:'old',start:0,end:3,selectedText:'old',proposal:{text:'new'},plus:2,minus:1};
  s.bridge.jobs.set(pRev.id,pRev);s.bridge.jobs.set(r1.id,r1);s.bridge.jobs.set(r2.id,r2);
  s.chat.render();
  assert.equal(s.state().workingSet.parentId,'p-rev');
  assert.equal(s.state().workingSet.mode,'review');
  assert.equal(s.state().workingSet.files.length,2);
  await s.call({type:'openMultiDiff',id:'p-rev'});
  assert.deepEqual(multiDiffTargets,['r1','r2']);
  r1.status='rejected';r2.status='rejected';
  const pApp={id:'p-app',kind:'agent',sessionId:sid,status:'completed',instruction:'Applied',childIds:['a1'],commands:[]};
  const a1={id:'a1',agentParentId:'p-app',sessionId:sid,status:'applied',filename:'a.sv',uri:fUri.toString(),canonicalPath:f,fullText:'old',start:0,end:3,selectedText:'old',proposal:{text:'new'},plus:1,minus:0};
  s.bridge.jobs.set(pApp.id,pApp);s.bridge.jobs.set(a1.id,a1);
  s.chat.render();
  assert.equal(s.state().workingSet.parentId,'p-app');
  assert.equal(s.state().workingSet.mode,'applied');
  await s.call({type:'viewAppliedDiff',id:'a1'});
  assert.equal(appliedDiffId,'a1');
  await s.call({type:'openMultiDiff',id:'p-app'});
  assert.deepEqual(multiDiffTargets,['a1']);
});
test('pending command keeps the same conversation busy and turning auto-accept off revokes queued consent',async()=>{
  const uri={scheme:'file',toString:()=>'file:///root'};
  let saved=0,ran=0;
  const s=panelSetup(null,{workspace:{isTrusted:true,workspaceFolders:[{uri}],textDocuments:[{uri,isDirty:true,save(){saved++;}}]},
    window:{createTerminal:()=>({show(){},sendText(){ran++;}})}});
  await s.call({type:'setAutoAccept',enabled:true});
  await s.call({type:'sendDirect',kind:'agent',instruction:'Check changes'});
  const job=[...s.bridge.jobs.values()][0];
  assert.equal(job.autoAccept,true);
  job.status='tool-confirm';
  await s.call({type:'setAutoAccept',enabled:false});
  await s.call({type:'setAutoAccept',enabled:true});
  assert.equal(job.autoAccept,false);
  assert.ok(s.state().chats[0].active);
  await s.call({type:'sendDirect',kind:'chat',instruction:'Another question'});
  assert.equal(s.bridge.jobs.size,1);
  assert.match(s.errors[0],/Finish or cancel/);
  job.status='completed';job.commands=[{command:'check'}];
  await s.call({type:'runAgentCommand',id:job.id,index:0});
  assert.equal(saved,0);
  assert.equal(ran,1);
});

test('archived turns expose snapshot diff and both undo actions only in their own chat',async()=>{
  let sid;
  const calls=[];
  const file={id:'arch-file',agentParentId:'arch-turn',filename:'a.sv',fullText:'before',appliedText:'after',proposal:{text:'after'},status:'applied',uri:'file:///a.sv'};
  const checkpoints={
    files:(id,s)=>s===sid&&id==='arch-turn'?[file]:[],
    file:(id,s)=>s===sid&&id===file.id?file:null,hasGroup:()=>true,hasEntry:()=>true,
    restoreEntry:async id=>calls.push(id),restoreGroup:async id=>calls.push(id)
  };
  const s=panelSetup(null,{}, {checkpoints},{viewAppliedDiff:async f=>calls.push(f.appliedText),openMultiDiff:async list=>calls.push(list[0].fullText)});
  await s.call({type:'ready'});file.sessionId=sid=s.state().activeChat;
  s.bridge.jobs.set('arch-turn',{id:'arch-turn',sessionId:sid,kind:'agent',status:'completed',archived:true,childIds:[],instruction:'test'});
  s.chat.render();
  assert.equal(s.state().jobs[0].files[0].canUndo,true);
  assert.equal(s.state().workingSet.files[0].filename,'a.sv');
  for(const [type,id] of [['viewAppliedDiff',file.id],['openMultiDiff','arch-turn'],['restoreFileCheckpoint',file.id],['restoreTurnCheckpoint','arch-turn']])await s.call({type,id});
  assert.deepEqual(calls,['after','before',file.id,'arch-turn']);
  await s.call({type:'newChat'});
  await s.call({type:'restoreFileCheckpoint',id:file.id});
  assert.equal(calls.length,4);
});

test('All changes sends only summary data and resolves snapshots against the active chat',async()=>{
  const calls=[];
  let sid;
  const file={id:'file-1',filename:'a',fullText:'privateBefore',appliedText:'privateAfter',proposal:{text:'privateAfter'},status:'applied'};
  const checkpoints={
    allChanges:session=>({id:'combined',files:sid===session?[file]:[]}),
    restoreAll:async(session,id)=>calls.push([session,id])
  };
  const s=panelSetup(null,{}, {checkpoints},{viewAppliedDiff:async f=>calls.push(f.fullText),openMultiDiff:async list=>calls.push(list.length)});
  await s.call({type:'ready'});sid=s.state().activeChat;s.chat.render();
  assert.equal(s.state().allChanges.totalPlus,1);
  assert.doesNotMatch(JSON.stringify(s.state()),/privateBefore|privateAfter/);
  await s.call({type:'viewAllChanges',id:'file-1'});
  await s.call({type:'viewAllChanges',id:'combined'});
  await s.call({type:'restoreAllChanges',id:'combined'});
  await s.call({type:'newChat'});
  await s.call({type:'viewAllChanges',id:'file-1'});
  assert.deepEqual(calls,['privateBefore',1,[sid,'combined']]);
});
