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
