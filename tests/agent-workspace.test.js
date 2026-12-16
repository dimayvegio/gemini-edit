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
