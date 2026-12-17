'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createIndex,describe}=require('../extensions/vscode/src/project-index');
const {projectContext}=require('../extensions/vscode/src/project-context');
const {configure,nextRead}=require('../extensions/vscode/src/agent-steps');
const {captureTerminal,trackTerminal,projectMemory}=require('../extensions/vscode/src/agent-workspace');

function fixture(){
  const files={'src/defs.svh':'class apb_driver; endclass','src/top.sv':'\x60include "defs.svh"\nmodule ahb_top; endmodule',
    'one/other.sv':'module Other; endmodule','two/other.sv':'module Outside; endmodule','secrets.sv':'module hidden; endmodule',
    'bad.py':'password = "a-test-secret"','test.sva':'property p_req_stable; a |=> b; endproperty'};
  const settings={};
  const textDocuments=Object.keys(files).map(name=>({uri:{toString:()=>name},getText:()=>files[name]}));
  const ws={isTrusted:true,workspaceFolders:[{uri:{scheme:'file',toString:()=>'file:///repo'}}],textDocuments,
    asRelativePath:uri=>uri.toString(),findFiles:async()=>textDocuments.map(doc=>doc.uri),
    getConfiguration:()=>({get:(key,def)=>settings[key]??def})};
  const security={assertFile:uri=>uri.toString()};
  return {files,ws,settings,security,index:createIndex(ws,security)};
}
test('project index ranks symbols, follows include paths and honors folder restrictions and exclusions',async()=>{
  const {files,ws,index,security}=fixture();
  assert.deepEqual(describe('function automatic void hello();\npackage env_pkg;').symbols,['hello','env_pkg']);
  const browse=await projectContext(ws,security,'ahb_top',null,index,true,{browse:true});
  assert.deepEqual(browse.slice(0,2).map(r=>r.path),['src/top.sv','src/defs.svh']);
  assert.equal(browse.length,5);
  assert.ok(browse.find(r=>r.symbols.includes('p_req_stable')));
  files['src/top.sv']='module updated; endmodule';
  const refreshed=await projectContext(ws,security,'updated',null,index,true,{browse:true});
  assert.deepEqual(refreshed[0].symbols,['updated']);
  const related=await projectContext(ws,security,'apb_driver',null,index,true,{related:true});
  assert.deepEqual(JSON.parse(related.content).files.map(f=>f.path),['src/defs.svh']);
  const scope=await projectContext(ws,security,'Other',{label:'one',prefix:'one/'},index);
  assert.deepEqual(scope.catalog.map(f=>f.path),['one/other.sv']);
  const ignored=await projectContext(ws,security,'',null,index,true,{ignored:new Set(['test.sva'])});
  assert.doesNotMatch(ignored.content,/test.sva|a-test-secret|hidden/);
  assert.equal(ignored.catalog.some(r=>r.path==='test.sva'),false);
});
test('read requests require a known path, trusted scope, fresh safe text, bounded steps and no mixed edits',async()=>{
  const {files,ws,index,settings,security}=fixture();
  settings.maxAgentSteps=3; // explicit 3-step cap test (default raised to 5)
  const catalog=await projectContext(ws,security,'',null,index,true,{browse:true});
  const job={kind:'agent',instruction:'review',prompt:'review',targets:[]};
  const data=[{catalog,coverage:catalog.map(r=>({path:r.path,state:'indexed',bytes:0})),discovered:catalog.length}];
  configure(job,ws,data,true);
  const read=(paths,extra={})=>nextRead(job,{format:'json',text:JSON.stringify({readFiles:paths,...extra})},ws,index);
  for(const p of [['../a'],['.env'],['test.sva','test.sva'],[]])await assert.rejects(read(p),/Blocked/);
  await assert.rejects(read(['test.sva'],{edits:[]}),/Blocked/);
  settings.autoReadFiles=false;
  await assert.rejects(read(['test.sva']),/disabled/);
  settings.autoReadFiles=true;
  ws.isTrusted=false;
  await assert.rejects(read(['test.sva']),/disabled/);
  ws.isTrusted=true;
  files['src/top.sv']='password = "test-example-key"';
  await assert.rejects(read(['src/top.sv']),/excluded/);
  Object.assign(job,await read(['test.sva']));
  await assert.rejects(read(['test.sva']),/Blocked/);
  Object.assign(job,await read(['one/other.sv']));
  assert.match(job.prompt,/Final step/);
  await assert.rejects(read(['two/other.sv']),/limit/);
  settings.multiStepAgent=false;
  const single={kind:'agent',targets:[],prompt:'test'};
  configure(single,ws,data,true);
  assert.equal(single.agentPlan,undefined);
});
test('workspace notes require user approval, reject secrets and can be disabled or erased',async()=>{
  const {ws,settings}=fixture();
  const map=new Map(),memory=projectMemory(ws,{get:k=>map.get(k),update:(k,v)=>map.set(k,v)});
  await memory.edit({showInputBox:async()=>undefined},'agent answer');
  assert.equal(memory.read(),'');
  await memory.edit({showInputBox:async()=> 'Use APB4'});
  assert.equal(memory.read(),'Use APB4');
  await assert.rejects(memory.edit({showInputBox:async()=> 'password="a-test-password"'}),/secret/);
  settings.projectMemory=false;
  assert.equal(memory.read(),'');
  settings.projectMemory=true;
  await memory.edit({showInputBox:async()=>''});
  assert.equal(memory.read(),'');
});
test('terminal output requires a tracked terminal, completed shell command and secret screening',async()=>{
  let start,end;
  const {ws}=fixture();
  const capture=captureTerminal({workspace:ws,window:{onDidStartTerminalShellExecution:fn=>{start=fn;},onDidEndTerminalShellExecution:fn=>{end=fn;}}});
  const terminal={};
  const execution={async *read(){yield '\x1b[31mcompile error\x1b[0m';}};
  start({terminal,execution});
  await assert.rejects(capture.attachment(),/shell integration/);
  trackTerminal(terminal);start({terminal,execution});
  await assert.rejects(capture.attachment(),/Wait/);
  end({execution,exitCode:1});
  const data=await capture.attachment();
  assert.equal(data.content,'compile error');
  assert.match(data.label,/exit 1/);
  const sensitive={async *read(){yield 'password="a-secret-value"';}};
  start({terminal,execution:sensitive});end({execution:sensitive,exitCode:0});
  await assert.rejects(capture.attachment(),/secret/);
  capture.dispose();
});
test('terminal context pauses direct send for a preview and workspace notes stay Agent-only',async()=>{
  const {ws,security}=fixture();
  let start,end,receive,state;
  const notes=new Map(),errors=[];
  const workspaceState={get:k=>notes.get(k),update:(k,v)=>notes.set(k,v)};
  const bridge={jobs:new Map(),lastSeen:Date.now(),add(job){this.jobs.set(job.id,job);}};
  const webview={onDidReceiveMessage(fn){receive=fn;},postMessage(msg){if(msg.type==='state')state=msg;}};
  const panel={webview,onDidDispose(){},onDidChangeViewState(){},reveal(){}};
  const vscode={workspace:ws,ViewColumn:{Beside:2},Uri:{parse:u=>u},window:{createWebviewPanel:()=>panel,
    onDidStartTerminalShellExecution:fn=>{start=fn;},onDidEndTerminalShellExecution:fn=>{end=fn;},
    showInputBox:async()=> 'Prefer APB4'}};
  const chat=require('../extensions/vscode/src/chat-panel').createChatPanel({vscode,security,workspaceState,requireBridge:()=>bridge,report:e=>errors.push(e.message)});
  chat.open();receive({type:'ready'});
  async function call(message){
    receive({...message,activeChat:state.activeChat});
    for(let i=0;i<100&&state.busy;i++)await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(errors,[]);
  }
  await call({type:'projectMemory'});
  await call({type:'prepare',kind:'chat',instruction:'Explain this'});
  assert.doesNotMatch(state.draft.prompt,/Prefer APB4/);
  await call({type:'discard',id:state.draft.id});
  const terminal=trackTerminal({});
  const execution={async *read(){yield 'lint: missing signal';}};
  start({terminal,execution});end({terminal,execution,exitCode:1});
  await call({type:'attachVirtual',virtualId:'terminal'});
  await call({type:'sendDirect',kind:'agent',instruction:'Explain the error'});
  assert.equal(bridge.jobs.size,0);
  assert.match(state.draft.prompt,/Prefer APB4/);
  assert.match(state.draft.prompt,/missing signal/);
  await call({type:'send',id:state.draft.id});
  assert.equal(bridge.jobs.size,1);
});

test('function calling supports searchCode auto-read expansion, confirmed runCommand, and resumeAgentStep',async t=>{
  const {nextRead,buildToolContinuation}=require('../extensions/vscode/src/agent-steps');
  const {Bridge}=require('../extensions/vscode/src/bridge');
  const {freshToken}=require('../extensions/vscode/src/auth');
  const {randomUUID}=require('node:crypto');
  const {files,ws,index,settings,security}=fixture();
  settings.maxAgentSteps=3; // explicit 3-step cap test (default raised to 5)
  const catalog=await projectContext(ws,security,'',null,index,true,{browse:true});
  const narrowCatalog=catalog.slice(0,2);
  const job={id:randomUUID(),kind:'agent',instruction:'find and test',prompt:'find and test',targets:[],sessionId:'11111111-1111-4111-a111-111111111111'};
  const data=[{catalog:narrowCatalog,coverage:narrowCatalog.map(r=>({path:r.path,state:'indexed',bytes:0})),discovered:narrowCatalog.length}];
  configure(job,ws,data,false);

  // 1. searchCode runs read-only search and adds discovered paths into allowed catalog
  const searchStep=await nextRead(job,{format:'json',text:JSON.stringify({searchCode:{query:'p_req_stable',maxResults:5}})},ws,index,new Set(),{
    vscode:{workspace:ws},
    security,
    searchFn:async()=>[{label:'test.sva',uri:{toString:()=>'test.sva'},detail:'L1  property p_req_stable'}]
  });
  assert.ok(searchStep.prompt.includes('p_req_stable'));
  assert.ok(searchStep.agentPlan.allowed.has('test.sva'));
  Object.assign(job,searchStep);
  await assert.rejects(nextRead(job,{format:'json',text:JSON.stringify({searchCode:{query:'p_req_stable'}})},ws,index,new Set(),{vscode:{workspace:ws},security,searchFn:async()=>[]}),/repeated/);

  // 2. runCommand returns pendingTool without executing
  const cmdStep=await nextRead(job,{format:'json',text:JSON.stringify({runCommand:{command:'npm test',reason:'verify tests'}})},ws,index);
  assert.ok(cmdStep.pendingTool);
  assert.equal(cmdStep.pendingTool.command,'npm test');
  assert.equal(cmdStep.pendingTool.plan.step,3);

  // 3. buildToolContinuation redacts secrets safely and builds approved/denied continuations
  const redacted=buildToolContinuation(job,cmdStep.pendingTool,{approved:true,exitCode:0,output:'before\npassword="a-secret-value"\nafter'},ws);
  assert.doesNotMatch(redacted.prompt,/a-secret-value/);
  assert.match(redacted.prompt,/\[redacted: possible secret\]/);
  assert.match(redacted.prompt,/before/);
  assert.match(redacted.prompt,/after/);
  const denied=buildToolContinuation(job,cmdStep.pendingTool,{approved:false,deniedReason:'Declined by user'},ws);
  assert.match(denied.prompt,/Declined by user/);
  assert.match(denied.prompt,/Final step/);

  // 4. Bridge transitions delivered -> tool-confirm -> pending via resumeAgentStep
  const bridge=await new Bridge({
    token:freshToken(),
    onConversation:async()=>cmdStep
  }).start(0);
  t.after(()=>bridge.close());
  bridge.add(job);
  const delivery={id:'22222222-2222-4222-a222-222222222222',tabId:7,url:'https://gemini.google.com/app/conv1'};
  job.status='delivered';
  job.delivery=delivery;
  const completeBody=JSON.stringify({requestId:job.id,deliveryId:delivery.id,tabId:7,url:'https://gemini.google.com/app/conv1',responseKey:'turn:1',format:'json',text:JSON.stringify({runCommand:{command:'npm test'}})});
  const res=await fetch(`http://127.0.0.1:${bridge.port}/v1/jobs/${job.id}/complete`,{
    method:'POST',
    headers:{
      Authorization:require('../extensions/vscode/src/auth').requestAuthorization(bridge.auth.token,'POST',`/v1/jobs/${job.id}/complete`,completeBody),
      Origin:'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      'Content-Type':'application/json'
    },
    body:completeBody
  });
  assert.equal(res.status,200);
  assert.equal(job.status,'tool-confirm');
  const resumed=bridge.resumeAgentStep(job.id,denied);
  assert.equal(resumed.status,'pending');
  assert.equal(resumed.conversationUrl,'https://gemini.google.com/app/conv1');
  assert.equal(bridge.jobs.has(job.id),false);
  assert.equal(bridge.jobs.get(resumed.id),resumed);
});

test('plain Agent request without attachments receives workspaceCatalog tools and can readFiles directly',async()=>{
  const {ws,index,files}=fixture();
  files['axi.sva']='property p_axi; awvalid |-> !aresetn || awready; endproperty';
  ws.textDocuments.push({uri:{toString:()=>'axi.sva'},getText:()=>files['axi.sva']});
  const job={kind:'agent',instruction:'Chỉnh sửa axi cho nó tốt hơn ?',prompt:'Chỉnh sửa axi cho nó tốt hơn ?',targets:[]};
  configure(job,ws,[],false,[{path:'axi.sva',uri:{toString:()=>'axi.sva'},symbols:[]}]);
  assert.ok(job.agentPlan?.allowed.has('axi.sva'));
  assert.match(job.prompt,/readFiles/);
  assert.match(job.prompt,/searchCode/);
  assert.match(job.prompt,/runCommand/);
  const read=await nextRead(job,{format:'json',text:JSON.stringify({readFiles:['axi.sva']})},ws,index);
  assert.ok(read.prompt.includes('p_axi'));
  assert.deepEqual(read.contextReport.rows,[{path:'axi.sva',bytes:Buffer.byteLength(files['axi.sva']),state:'read'}]);
});

test('readLines reads 1-based line ranges and buildPatchRecovery recovers from PATCH_MISMATCH',async()=>{
  const {nextRead,buildPatchRecovery}=require('../extensions/vscode/src/agent-steps');
  const {ws,index,files}=fixture();
  files['large.sv']=Array.from({length:400},(_,i)=>'line_'+(i+1)).join('\n');
  ws.textDocuments.push({uri:{toString:()=>'large.sv'},getText:()=>files['large.sv']});
  const job={kind:'agent',instruction:'Edit large.sv',prompt:'Edit large.sv',targets:[]};
  configure(job,ws,[],false,[{path:'large.sv',uri:{toString:()=>'large.sv'},symbols:[]}]);
  assert.match(job.prompt,/readLines/);
  await assert.rejects(nextRead(job,{format:'json',text:JSON.stringify({readLines:[{path:'large.sv',startLine:1,endLine:301}]})},ws,index),/range/);
  await assert.rejects(nextRead(job,{format:'json',text:JSON.stringify({readLines:[{path:'../secret.sv',startLine:1,endLine:10}]})},ws,index),/range/);
  const r1=await nextRead(job,{format:'json',text:JSON.stringify({readLines:[{path:'large.sv',startLine:10,endLine:12}]})},ws,index);
  assert.ok(r1.prompt.includes('L10: line_10'));
  assert.ok(r1.prompt.includes('L12: line_12'));
  assert.ok(r1.agentPlan.allowed.has('large.sv'));
  Object.assign(job,r1);
  const r2=await nextRead(job,{format:'json',text:JSON.stringify({readLines:[{path:'large.sv',startLine:350,endLine:352}]})},ws,index);
  assert.ok(r2.prompt.includes('L350: line_350'));
  const recovery=buildPatchRecovery(job,Object.assign(new Error('Patch search text not found'),{code:'PATCH_MISMATCH'}),ws);
  assert.ok(recovery);
  assert.match(recovery.prompt,/patchError/);
  assert.match(recovery.steps.at(-1),/Retry mismatched patch/);
});

test('LSP tools getSymbols, findReferences, read-only gitInfo, and per-file checkpoint undo work safely',async t=>{
  const {nextRead}=require('../extensions/vscode/src/agent-steps');
  const {createCheckpoints}=require('../extensions/vscode/src/checkpoints');
  const {ws,index,settings}=fixture();
  settings.maxAgentSteps=5;
  const job={kind:'agent',instruction:'Inspect and trace',prompt:'Inspect and trace',targets:[]};
  configure(job,ws,[],false,[{path:'src/top.sv',uri:{toString:()=>'src/top.sv'},symbols:[]}]);

  const fakeVscode={
    workspace:ws,
    commands:{
      executeCommand:async(cmd)=>{
        if(cmd==='vscode.executeDocumentSymbolProvider')return [{name:'ahb_top',range:{start:{line:1},end:{line:1}}}];
        if(cmd==='vscode.executeReferenceProvider')return [{uri:{scheme:'file',toString:()=>'one/other.sv'},range:{start:{line:0}}}];
      }
    }
  };
  const symStep=await nextRead(job,{format:'json',text:JSON.stringify({getSymbols:{path:'src/top.sv'}})},ws,index,new Set(),{vscode:fakeVscode});
  assert.ok(symStep.prompt.includes('ahb_top'));
  Object.assign(job,symStep);

  const refStep=await nextRead(job,{format:'json',text:JSON.stringify({findReferences:{path:'src/top.sv',symbol:'ahb_top'}})},ws,index,new Set(),{vscode:fakeVscode});
  assert.ok(refStep.prompt.includes('one/other.sv'));
  assert.ok(refStep.agentPlan.allowed.has('one/other.sv'));
  Object.assign(job,refStep);

  await assert.rejects(nextRead(job,{format:'json',text:JSON.stringify({gitInfo:{action:'push'}})},ws,index),/read-only/);
  const gitStep=await nextRead(job,{format:'json',text:JSON.stringify({gitInfo:{action:'status'}})},ws,index,new Set(),{
    gitFn:async(_cwd,action)=>{assert.equal(action,'status');return '## main\n M src/top.sv';}
  });
  assert.ok(gitStep.prompt.includes('M src/top.sv'));

  // Per-file checkpoint undo (restoreEntry) restores only the chosen file while retaining the sibling entry
  const docs={a:'afterA',b:'afterB'};
  const changedJobs=[];
  const jA={id:'a1',agentParentId:'p1',uri:'file:///a',canonicalPath:'/a',filename:'a.sv',fullText:'beforeA',start:0,end:7,proposal:{text:'afterA'}};
  const jB={id:'b1',agentParentId:'p1',uri:'file:///b',canonicalPath:'/b',filename:'b.sv',fullText:'beforeB',start:0,end:7,proposal:{text:'afterB'}};
  const parentJob={id:'p1',postEditErrors:[{uri:'file:///a',filename:'a.sv',line:1,message:'errA'},{uri:'file:///b',filename:'b.sv',line:1,message:'errB'}]};
  const bridge={jobs:new Map([[parentJob.id,parentJob],[jA.id,jA],[jB.id,jB]]),changed:j=>changedJobs.push(j.id)};
  const cpVscode={
    Uri:{parse:u=>({toString:()=>u,fsPath:u.replace('file://','')})},
    Range:class{constructor(a,b){this.a=a;this.b=b;}},
    WorkspaceEdit:class{constructor(){this.ops=[];}replace(uri,_r,text){this.ops.push([uri.toString(),text]);}},
    window:{
      showWarningMessage:async(_msg,opts,btn)=>opts.modal?btn:undefined,
      showInformationMessage:async()=>{}
    },
    workspace:{
      textDocuments:[],
      openTextDocument:async uri=>{
        const key=uri.toString()==='file:///a'?'a':'b';
        return {isClosed:false,uri,getText:()=>docs[key],positionAt:n=>n};
      },
      applyEdit:async edit=>{for(const [u,txt] of edit.ops){docs[u==='file:///a'?'a':'b']=txt;}return true;}
    }
  };
  const cp=createCheckpoints(cpVscode,u=>u.fsPath,()=>bridge);
  cp.record([{job:jA,replacement:'afterA'},{job:jB,replacement:'afterB'}]);
  assert.equal(cp.hasEntry('a1'),true);
  assert.equal(cp.hasEntry('b1'),true);
  assert.equal(await cp.restoreEntry('a1'),true);
  assert.equal(docs.a,'beforeA');
  assert.equal(docs.b,'afterB');
  assert.equal(cp.hasEntry('a1'),false);
  assert.equal(cp.hasEntry('b1'),true);
  assert.equal(cp.hasGroup('p1'),true);
  assert.deepEqual(parentJob.postEditErrors,[{uri:'file:///b',filename:'b.sv',line:1,message:'errB'}]);
  assert.deepEqual(changedJobs,['a1','p1']);
});

test('review fixes: findReferences scoping and word match, gitInfo resilience, stepLimit 5, and diagnostics-diff',async()=>{
  const {nextRead}=require('../extensions/vscode/src/agent-steps');
  const {errorCounts,diffErrors}=require('../extensions/vscode/src/diagnostics-diff');
  const {ws,index,files,security}=fixture();
  files['src/bus.sv']='// awaddr note\nassign awaddr = 0;\nlogic addr;\nassign y = addr;';
  ws.textDocuments.push({uri:{toString:()=>'src/bus.sv'},getText:()=>files['src/bus.sv']});
  ws.getWorkspaceFolder=uri=>uri.toString().startsWith('C:/')||uri.toString().includes('outside')?undefined:ws.workspaceFolders[0];
  const job={kind:'agent',instruction:'Inspect and trace',prompt:'Inspect and trace',targets:[]};
  configure(job,ws,[],false,[{path:'src/bus.sv',uri:{toString:()=>'src/bus.sv'},symbols:[]}]);
  assert.equal(job.agentPlan.limit,5);

  let recordedPos=null;
  const refVscode={
    workspace:ws,
    commands:{
      executeCommand:async(cmd,_uri,pos)=>{
        if(cmd==='vscode.executeDocumentSymbolProvider')return [{name:'addr',range:{start:{line:2},end:{line:2}}}];
        if(cmd==='vscode.executeReferenceProvider'){
          recordedPos=pos;
          return [
            {uri:{scheme:'file',toString:()=>'C:/libs/x.sv'},range:{start:{line:0}}},
            {uri:{scheme:'file',toString:()=>'node_modules/pkg/a.js'},range:{start:{line:0}}},
            {uri:{scheme:'file',toString:()=>'one/other.sv'},range:{start:{line:3}}}
          ];
        }
      }
    }
  };
  const refStep=await nextRead(job,{format:'json',text:JSON.stringify({findReferences:{path:'src/bus.sv',symbol:'addr'}})},ws,index,new Set(),{vscode:refVscode,security});
  assert.deepEqual(recordedPos,{line:2,character:6});
  assert.ok(refStep.prompt.includes('one/other.sv'));
  assert.doesNotMatch(refStep.prompt,/C:\/libs\/x\.sv|node_modules/);
  assert.equal(refStep.agentPlan.allowed.has('C:/libs/x.sv'),false);
  assert.equal(refStep.agentPlan.allowed.has('one/other.sv'),true);
  Object.assign(job,refStep);

  const symStep=await nextRead(job,{format:'json',text:JSON.stringify({getSymbols:{path:'src/bus.sv'}})},ws,index,new Set(),{vscode:refVscode});
  Object.assign(job,symStep);
  await assert.rejects(nextRead(job,{format:'json',text:JSON.stringify({getSymbols:{path:'src/bus.sv'}})},ws,index,new Set(),{vscode:refVscode}),/repeated/);

  const diffCalls=[];
  const diffStep=await nextRead(job,{format:'json',text:JSON.stringify({gitInfo:{action:'diff'}})},ws,index,new Set(),{
    gitFn:async(_cwd,action)=>{
      diffCalls.push(action);
      return '=== Unstaged ===\n=== Staged ===\npassword = "a-test-secret"\n+const ok = 1;\n=== Untracked ===';
    }
  });
  assert.deepEqual(diffCalls,['diff']);
  assert.match(diffStep.prompt,/=== Unstaged ===/);
  assert.match(diffStep.prompt,/=== Staged ===/);
  assert.match(diffStep.prompt,/=== Untracked ===/);
  assert.match(diffStep.prompt,/\[redacted: possible secret\]/);
  assert.doesNotMatch(diffStep.prompt,/a-test-secret/);
  Object.assign(job,diffStep);

  const errStep=await nextRead(job,{format:'json',text:JSON.stringify({gitInfo:{action:'log'}})},ws,index,new Set(),{
    gitFn:async()=>{throw Object.assign(new Error('not a git repo'),{stderr:'fatal: not a git repository'});}
  });
  assert.match(errStep.prompt,/Git error: fatal: not a git repository/);

  const pre=errorCounts([
    {severity:0,range:{start:{line:2}},message:'undeclared x'},
    {severity:1,range:{start:{line:3}},message:'unused warning'}
  ]);
  assert.deepEqual(diffErrors(pre,[
    {severity:0,range:{start:{line:8}},message:'undeclared x'},
    {severity:1,range:{start:{line:9}},message:'new warning'}
  ]),[]);
  assert.deepEqual(diffErrors(pre,[
    {severity:0,range:{start:{line:8}},message:'undeclared x'},
    {severity:0,range:{start:{line:10}},message:'undeclared x'},
    {severity:1,range:{start:{line:1}},message:'ignored warning'}
  ]),[{line:11,message:'undeclared x'}]);
});

test('Agent follows local dependencies only inside its checked catalog',async()=>{
  const {ws,index,security}=fixture();
  const catalog=await projectContext(ws,security,'',null,index,true,{browse:true});
  const job={kind:'agent',instruction:'review',prompt:'review',targets:[]};
  configure(job,ws,[{catalog,coverage:[]}],false);
  const call=(source,ignored)=>nextRead(job,{format:'json',text:JSON.stringify({readDependencies:source})},ws,index,ignored);
  await assert.rejects(call('../top.sv'),/Blocked/);
  assert.match((await call('src/top.sv')).prompt,/class apb_driver/);
  assert.doesNotMatch((await call('src/top.sv',new Set(['src/defs.svh']))).prompt,/class apb_driver/);
  const read=await nextRead(job,{format:'json',text:JSON.stringify({readFiles:['src/top.sv']})},ws,index);
  Object.assign(job,read);
  assert.match((await call('src/top.sv')).prompt,/class apb_driver/);
});
