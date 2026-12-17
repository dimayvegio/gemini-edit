'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {EventEmitter}=require('node:events');
const {pathToFileURL}=require('node:url');
const {workspaceGit}=require('../extensions/vscode/src/workspace-git');
const {createProjectZip}=require('../extensions/vscode/src/project-zip');
const {makeConversation,prepareResult}=require('../extensions/vscode/src/conversation');
const {createIndex}=require('../extensions/vscode/src/project-index');
const {nextRead,configure}=require('../extensions/vscode/src/agent-steps');
const {runTool}=require('../extensions/vscode/src/agent-command');

function temp(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'gemini-regression-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:4}));
  const git=(...args)=>execFileSync('git',args,{cwd:root,windowsHide:true,encoding:'utf8',stdio:'pipe'});
  const write=(name,text)=>{
    const file=path.join(root,name);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,text);
    return {scheme:'file',fsPath:file,toString:()=>pathToFileURL(file).href};
  };
  return {root,git,write};
}

test('workspace Git limits staged, unstaged, untracked and renamed files to permitted paths',async t=>{
  const {git,write,root}=temp(t);
  git('init','-q');
  for(const name of ['outside.txt','sub/omitted.js','sub/.env','sub/a.js','sub/was.js'])write(name,'before\n');
  git('add','-f','--','.');
  git('-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgsign=false','-c','core.hooksPath='+path.join(root,'no-hooks'),'commit','-qm','seed');
  for(const name of ['outside.txt','sub/omitted.js','sub/.env','sub/a.js'])write(name,'edit-'+name+'\n');
  git('add','--','sub/.env','sub/omitted.js','outside.txt','sub/a.js');
  write('sub/a.js','second-edit\nDEMO_TOKEN=example12345\n');
  write('sub/new.txt','untracked');
  git('mv','sub/was.js','sub/now.js');
  const cwd=path.join(root,'sub'),ignored=new Set(['omitted.js']);
  for(const action of ['diff','review','status']){
    const out=await workspaceGit(cwd,action,'',ignored);
    assert.doesNotMatch(out,/outside|omitted|\.env|example12345/);
    assert.match(out,/a\.js/);
    assert.match(out,/was\.js/);
    assert.match(out,/now\.js/);
    if(action!=='review')assert.match(out,/new\.txt/);
    if(action!=='status'){assert.match(out,/edit-sub\/a\.js/);assert.match(out,/second-edit/);}
  }
  assert.equal(await workspaceGit(cwd,'diff',':(top)*',ignored),'');
  assert.equal(await workspaceGit(cwd,'diff','omitted.js',ignored),'');
  assert.match(await workspaceGit(cwd,'log','a.js',ignored),/seed/);
});

test('ZIP honors per-root and nested Git ignores including bracket patterns and unsaved content',async t=>{
  const roots=[temp(t),temp(t)],found=[],folders=[];
  for(const [i,{write,git,root}] of roots.entries()){
    git('init','-q');
    const name='repo'+i;
    folders.push({name,uri:{fsPath:root,scheme:'file'}});
    write('.gitignore','/doc[0-9].txt\n/'+name+'.txt\n');
    write('src/.gitignore','scratch.txt\n');
    for(const rel of ['doc1.txt','src/scratch.txt',name+'.txt','ok.js'])found.push(write(rel,'example'));
  }
  const getWorkspaceFolder=u=>folders.find(f=>u.fsPath.startsWith(f.uri.fsPath+path.sep));
  const ws={workspaceFolders:folders,isTrusted:true,findFiles:async()=>found,getWorkspaceFolder,textDocuments:[],
    asRelativePath:u=>{const f=getWorkspaceFolder(u);return f.name+'/'+path.relative(f.uri.fsPath,u.fsPath);}};
  ws.textDocuments.push({uri:found.at(-1),isDirty:true,getText:()=>'unsaved edit'});
  const security={assertFile:u=>u.fsPath};
  const result=await createProjectZip(ws,security);
  assert.deepEqual(result.files.map(f=>f.path).sort(),['repo0/ok.js','repo1/ok.js']);
  assert.equal(result.files[0].state,'zip (unsaved)');
  const raw=Buffer.from(result.base64,'base64');
  assert.ok(!raw.includes('scratch.txt') && !raw.includes('doc1.txt'));
  ws.textDocuments.push({uri:{fsPath:path.join(roots[0].root,'.gitignore')},isDirty:true});
  await assert.rejects(createProjectZip(ws,security),/Save .gitignore/);
});

test('selection-only replies require IDs and only replace the captured range',async()=>{
  const t={uri:'file:///test',filename:'test',canonicalPath:'test',version:1,fullText:'AAA BBB CCC',start:4,end:7,selectedText:'BBB',selectionOnly:true};
  const job=makeConversation({kind:'agent',instruction:'update selection',targets:[t],createRoot:'file:///'});
  let resolved=false;
  const run=edit=>prepareResult(job,{format:'json',text:JSON.stringify({summary:'ok',edits:[edit]})},
    ()=>({...t,text:t.fullText}),()=>{resolved=true;},()=>{resolved=true;});
  for(const edit of [{path:'test',content:'NEW'},{create:'other',content:'NEW'},{path:'test',patches:[{search:'AAA',replace:'X'}]}]){
    await assert.rejects(run(edit),/unknown or duplicate/);
  }
  assert.equal(resolved,false);
  const {children:[child]}=await run({id:'F1',content:'NEW'});
  assert.equal(require('../extensions/vscode/src/model').replacementDocument(child,child.proposal.text),'AAA NEW CCC');
});

test('a partial read and a local patch work beyond 128 KiB without sending the entire file',async t=>{
  const {root,write}=temp(t);
  const fullText='first\n'+'x'.repeat(135000)+'\nlast';
  const uri=write('large.js',fullText);
  const ws={isTrusted:true,workspaceFolders:[{uri:{scheme:'file',fsPath:root,toString:()=>root}}]};
  const index=createIndex(ws,{assertFile:u=>u.fsPath});
  const job=makeConversation({kind:'agent',instruction:'update',createRoot:root});
  configure(job,ws,[],false,[{path:'large.js',uri}]);
  const step=await nextRead(job,{format:'json',text:JSON.stringify({readLines:[{path:'large.js',startLine:3,endLine:3}]})},ws,index);
  assert.match(step.prompt,/L3: last/);
  assert.ok(step.prompt.length<2048);
  assert.equal(await index.read({uri,path:'large.js'}),undefined);
  const {children}=await prepareResult(job,{format:'json',text:JSON.stringify({summary:'ok',edits:[{path:'large.js',patches:[{search:'last',replace:'done'}]}]})},
    ()=>{},null,()=>({uri:uri.toString(),canonicalPath:uri.fsPath,fullText,selectedText:fullText,start:0,end:fullText.length}));
  assert.equal(children[0].proposal.text,fullText.replace('last','done'));
});

test('terminal exit, signals, timeout and close settle once and release both emitters',async()=>{
  for(const mode of ['normal','signal','timeout','cancel']){
    const child=new EventEmitter();
    let disposed=0,stopped=0,pty;
    const exits=[];
    const vscode={EventEmitter:class{fire(code){exits.push(code);}dispose(){disposed++;}},
      window:{createTerminal:options=>{pty=options.pty;return {show(){}};}}};
    const result=runTool(vscode,'test','.',30,()=>child,()=>{stopped++;});
    if(mode==='normal'){child.emit('close',2);assert.equal((await result).exitCode,2);}
    else{
      if(mode==='signal')child.emit('close',null,'SIGTERM');
      if(mode==='cancel')pty.close();
      await assert.rejects(result,/interrupted|timed out|cancelled/);
    }
    child.emit('close',0);
    assert.equal(disposed,2);
    assert.equal(stopped,['timeout','cancel'].includes(mode)?1:0);
    assert.deepEqual(exits,[mode==='normal'?2:1]);
  }
});

test('real Accept All aborts before dispatch when an earlier file changes or automatic approval is revoked',async()=>{
  const {acceptGroup}=require('../extensions/vscode/src/agent-batch');
  for(const mode of ['changed','rejected','closed','auto-off','auto-on','ok']){
    const parent={id:'parent',autoAccept:mode!=='auto-on'};
    const items=['a','b'].map(id=>({id,uri:id,status:'review',canonicalPath:id,filename:id,fullText:'old',start:0,end:3,version:1,proposal:{text:'new'}}));
    const docs=items.map(c=>({uri:c.uri,version:1,text:c.fullText,getText(){return this.text;},positionAt:n=>n}));
    const bridge={jobs:new Map([parent,...items].map(j=>[j.id,j])),changed(){}};
    let writes=0,enabled=true;
    const vscode={Uri:{parse:u=>u},Range:class{},WorkspaceEdit:class{replace(){}},workspace:{
      openTextDocument:async uri=>{
        if(uri==='b'){
          if(mode==='changed'){docs[0].text='new user edit';docs[0].version++;}
          if(mode==='rejected')items[0].status='rejected';
          if(mode==='closed')docs[0].isClosed=true;
          if(mode==='auto-off')enabled=false;
        }
        return docs.find(d=>d.uri===uri);
      },
      applyEdit:async()=>{writes++;return true;},getConfiguration:()=>({get:()=>false})
    }};
    const deps={vscode,bridge,security:{assertFile:x=>x,checkpoints:{record(){}}},inline:{expectedText:()=>null},
      chat:{isAutoAccept:()=>enabled},assertReviewable:j=>{if(j.status!=='review')throw Error('unavailable');},
      documentSnapshot:d=>d,snapshotDiagnostics:()=>new Map(),schedulePostEditCheck(){}};
    const result=acceptGroup(parent,items,mode.startsWith('auto-'),deps);
    if(mode.startsWith('auto-'))assert.equal(await result,0);
    else if(mode==='ok')assert.equal(await result,2);
    else await assert.rejects(result,/changed|unavailable/);
    assert.equal(writes,mode==='ok'?1:0);
  }
});

test('ZIP without Git accepts plain folders but blocks repository and nested ignore rules',async t=>{
  const {root,write}=temp(t);
  const uri=write('sub/lib/index.js','example');
  const cwd=path.join(root,'sub');
  const ws={workspaceFolders:[{uri:{fsPath:cwd,scheme:'file'}}],isTrusted:true,
    findFiles:async()=>[uri],asRelativePath:()=> 'lib/index.js'};
  const build=()=>createProjectZip(ws,{assertFile:u=>u.fsPath});
  const old={...process.env};
  for(const key of ['PATH','HOME','GIT_CONFIG_GLOBAL','XDG_CONFIG_HOME'])process.env[key]=key==='GIT_CONFIG_GLOBAL'?path.join(root,'absent'):root;
  try{
    assert.equal((await build()).fileCount,1);
    for(const name of ['sub/lib/.gitignore','sub/.gitignore','.git','git/ignore','.gitconfig']){
      const rule=write(name,name==='.gitconfig'?'[core]\n excludesFile = ignored':'*.js');
      await assert.rejects(build(),/Install Git/);
      fs.unlinkSync(rule.fsPath);
    }
  }finally{
    for(const key of ['PATH','HOME','GIT_CONFIG_GLOBAL','XDG_CONFIG_HOME']){
      const orig=Object.keys(old).find(k=>k.toLowerCase()===key.toLowerCase());
      if(orig)process.env[key]=old[orig];else delete process.env[key];
    }
  }
});

test('scoped log finds deleted paths and skips excluded history even past the first page',async t=>{
  const {root,write,git}=temp(t);
  git('init','-q');
  const commit=msg=>{
    git('add','-f','--','.');
    git('-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgsign=false','-c','core.hooksPath='+path.join(root,'no-hooks'),'commit','-qm',msg);
  };
  const file=write('sub/removed.js','abc');
  commit('created');
  fs.unlinkSync(file.fsPath);commit('deleted only');
  write('outside.js','outside');commit('outside root');
  write('sub/.env','example');commit('hidden');
  for(let i=0;i<10;i++){write('sub/private.js',String(i));commit('excluded '+i);}
  const cwd=path.join(root,'sub');
  for(const target of ['','removed.js']){
    const output=await workspaceGit(cwd,'log',target,new Set(['private.js']));
    assert.match(output,/deleted only[\s\S]*created/);
    assert.doesNotMatch(output,/outside root|excluded|hidden/);
  }
  assert.equal(await workspaceGit(cwd,'log','../outside.js'),'');
});

test('multiple non-overlapping selections in the same file work in chat/agent and merge edits cleanly',async()=>{
  const fullText='line1 AAA\r\nkeep1\r\nline3 BBB\r\nkeep2';
  const s1={uri:'file:///a.js',filename:'a.js',canonicalPath:'/a.js',version:1,fullText,eol:'\r\n',start:6,end:9,selectedText:'AAA',selectionOnly:true,lines:'1–1'};
  const s2={uri:'file:///a.js',filename:'a.js',canonicalPath:'/a.js',version:1,fullText,eol:'\r\n',start:24,end:27,selectedText:'BBB',selectionOnly:true,lines:'3–3'};
  const chatJob=makeConversation({kind:'chat',instruction:'explain both',targets:[s1,s2]});
  assert.deepEqual(chatJob.contextLabels,['a.js · L1–1','a.js · L3–3']);
  const agentJob=makeConversation({kind:'agent',instruction:'update both',targets:[s1,s2],createRoot:'file:///'});
  const {children:[child]}=await prepareResult(agentJob,{format:'json',text:JSON.stringify({summary:'ok',edits:[{id:'F2',content:'B2\nB3'},{id:'F1',content:'A2'}]})},
    ()=>({...s1,text:fullText}),()=>{},()=>{});
  assert.equal(child.proposal.text,'line1 A2\r\nkeep1\r\nline3 B2\r\nB3\r\nkeep2');
  assert.throws(()=>makeConversation({kind:'chat',instruction:'overlap',targets:[s1,{...s1,start:7,end:9,selectedText:'AA'}]}),/overlap/);
  assert.throws(()=>makeConversation({kind:'chat',instruction:'mix',targets:[s1,{...s1,start:0,end:fullText.length,selectedText:fullText,selectionOnly:false}]}),/same file/);
});

test('attach keeps non-overlapping selections in the same file, supports multi-cursor, and prepares all ranges',async()=>{
  const {createChatPanel}=require('../extensions/vscode/src/chat-panel');
  const fullText='first\nmiddle\nlast\nend';
  const uriA={scheme:'file',fsPath:'/repo/a.js',toString:()=>'file:///repo/a.js'};
  const uriB={scheme:'file',fsPath:'/repo/b.js',toString:()=>'file:///repo/b.js'};
  const docA={uri:uriA,version:1,languageId:'javascript',getText:r=>r?fullText.slice(r.startOffset,r.endOffset):fullText,
    offsetAt:p=>p.offset};
  const docB={uri:uriB,version:1,languageId:'javascript',getText:()=> 'const b = 1;'};
  let latest,receive;
  const webview={postMessage(m){if(m?.type==='state')latest=m;},onDidReceiveMessage(fn){receive=fn;}};
  const panel={webview,reveal(){},onDidDispose(){},onDidChangeViewState(){}};
  const vscode={ViewColumn:{Beside:2},Uri:{parse:u=>u===uriA.toString()?uriA:uriB},
    workspace:{asRelativePath:u=>u===uriA?'a.js':'b.js',openTextDocument:async u=>u===uriA?docA:docB},
    window:{createWebviewPanel:()=>panel}};
  const capture=(doc,sel)=>doc===docA
    ?{uri:uriA.toString(),filename:'a.js',language:'javascript',version:1,fullText,start:sel.start.offset,end:sel.end.offset,selectedText:fullText.slice(sel.start.offset,sel.end.offset),eol:'\n'}
    :{uri:uriB.toString(),filename:'b.js',language:'javascript',version:1,fullText:'const b = 1;',start:0,end:12,selectedText:'const b = 1;',eol:'\n'};
  const chat=createChatPanel({vscode,security:{assertFile:u=>u.fsPath,isAllowed:()=>true},requireBridge:()=>({jobs:new Map(),lastSeen:Date.now()}),
    captureTarget:capture,documentSnapshot:d=>({uri:d.uri.toString(),version:1,text:d===docA?fullText:'const b = 1;'}),preview(){},report:e=>{throw e;}});
  chat.open();
  const sel=(sl,so,el,eo)=>({isEmpty:false,start:{line:sl,character:so,offset:so},end:{line:el,character:eo,offset:eo}});
  // 1) Attach selection 1 (lines 1-1: "first") then selection 2 (lines 3-3: "last") in same file a.js
  chat.attach(uriA,{document:docA,selection:sel(0,0,0,5),selections:[sel(0,0,0,5)]});
  chat.attach(uriA,{document:docA,selection:sel(2,13,2,17),selections:[sel(2,13,2,17)]});
  assert.deepEqual(latest.files,['a.js · L1–1','a.js · L3–3']);
  // 2) Overlapping selection on line 1 replaces only the overlapping chip, preserving L3-3
  chat.attach(uriA,{document:docA,selection:sel(0,1,0,4),selections:[sel(0,1,0,4)]});
  assert.deepEqual(latest.files,['a.js · L3–3','a.js · L1–1']);
  // 3) Multi-cursor in a.js (passed out of order) sorts into document order + attach b.js
  const mc=[sel(2,13,2,17),sel(0,0,0,5)];
  chat.attach(uriA,{document:docA,selection:mc[0],selections:mc});
  chat.attach(uriB,{document:docB,selection:sel(0,0,0,12),selections:[sel(0,0,0,12)]});
  assert.deepEqual(latest.files,['a.js · L1–1','a.js · L3–3','b.js · L1–1']);
  await new Promise((resolve,reject)=>{
    const orig=webview.postMessage;
    webview.postMessage=m=>{orig(m);if(m?.type==='state'&&m.draft)resolve();};
    Promise.resolve(receive({type:'prepare',kind:'chat',instruction:'review all',activeChat:latest.activeChat})).catch(reject);
  });
  assert.equal(latest.draft.contextReport.rows.length,3);
  assert.match(latest.draft.prompt,/"id":"F1"[\s\S]*"id":"F2"[\s\S]*"id":"F3"/);
  assert.match(latest.draft.prompt,/"content":"first"[\s\S]*"content":"last"[\s\S]*"content":"const b = 1;"/);
});

test('Agent mode accepts read-only Markdown replies and multi-block SVA reviews without invalid error', async () => {
  const vm = require('node:vm');
  const bridgeSrc = fs.readFileSync(path.join(__dirname, '..', 'extensions', 'chrome', 'background-bridge.js'), 'utf8');
  const ctx = { globalThis: null };
  ctx.globalThis = ctx;
  vm.runInNewContext(bridgeSrc, ctx);
  const { classifyAgentResponse: classifyRaw } = ctx.GeminiEditBackground;
  const classifyAgentResponse = input => ({ ...classifyRaw(input) });

  const svaReview = [
    '## Review 2 assertions',
    '```systemverilog',
    'property p_apb; psel |-> pready; endproperty',
    '```',
    '```systemverilog',
    'property p_ahb; hsel |-> hready; endproperty',
    '```',
  ].join('\n');
  const classifiedText = classifyAgentResponse({
    blocks: [
      { language: 'systemverilog', text: 'property p_apb; psel |-> pready; endproperty', oversized: false },
      { language: 'systemverilog', text: 'property p_ahb; hsel |-> hready; endproperty', oversized: false },
    ],
    text: svaReview,
    textOversized: false,
  });
  assert.deepEqual(classifiedText, { format: 'text', text: svaReview });

  const agentJson = JSON.stringify({ summary: 'Reviewed with edits', edits: [] });
  assert.deepEqual(
    classifyAgentResponse({
      blocks: [
        { language: 'systemverilog', text: 'property p_apb; psel |-> pready; endproperty', oversized: false },
        { language: 'json', text: agentJson, oversized: false },
      ],
      text: svaReview + '\n```json\n' + agentJson + '\n```',
      textOversized: false,
    }),
    { format: 'json', text: agentJson },
  );

  const truncatedJson = '{"summary":"Fix","edits":[{"id":"F1"';
  assert.deepEqual(
    classifyAgentResponse({
      blocks: [{ language: 'json', text: truncatedJson, oversized: false }],
      text: truncatedJson,
      textOversized: false,
    }),
    { format: 'json', text: truncatedJson },
  );

  const dupA = JSON.stringify({ summary: 'A', edits: [] });
  const dupB = JSON.stringify({ summary: 'B', edits: [] });
  assert.deepEqual(
    classifyAgentResponse({
      blocks: [
        { language: 'json', text: dupA, oversized: false },
        { language: 'json', text: dupB, oversized: false },
      ],
      text: dupA + '\n' + dupB,
    }),
    { format: 'invalid', text: '' },
  );

  const target = {
    uri: 'file:///apb.sva',
    filename: 'apb.sva',
    canonicalPath: '/apb.sva',
    version: 1,
    fullText: 'property p_apb;\nendproperty',
    start: 0,
    end: 27,
    selectedText: 'property p_apb;\nendproperty',
    selectionOnly: true,
    lines: '1–2',
  };
  const job = makeConversation({ kind: 'agent', instruction: 'Review 2 cái này', targets: [target], createRoot: 'file:///' });
  let checkCalled = false;
  const res = await prepareResult(
    job,
    { format: 'text', text: svaReview },
    () => { checkCalled = true; return target; },
  );
  assert.equal(checkCalled, false);
  assert.deepEqual(res, { reply: svaReview, children: [], commands: [] });
  await assert.rejects(
    prepareResult(job, { format: 'text', text: '   ' }, () => target),
    /no readable text/i,
  );

  assert.match(job.prompt, /```text code fence \(never ```json/);

  const collapsedTable = [
    'JSON',
    '',
    '| Column 1 | Column 2 |',
    '| --- | --- |',
    '| { | |',
    '| summary : "Fixed assertions" | |',
    '| edits : [ | |',
    '| 0 : { | |',
    '| id : "F1" | |',
    '| patches : [ ... ] 2 mục | |',
  ].join('\n');
  assert.deepEqual(
    classifyAgentResponse({ blocks: [], text: collapsedTable, textOversized: false }),
    { format: 'invalid', text: '' },
  );
  assert.deepEqual(
    classifyAgentResponse({ blocks: [], text: 'fallback prose', textOversized: false, hasCollapsedJsonViewer: true }),
    { format: 'invalid', text: '' },
  );

  await assert.rejects(
    prepareResult(job, { format: 'invalid', text: '' }, () => target),
    /JSON code block/i,
  );
});
