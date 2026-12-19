'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {randomUUID}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {openShadow}=require('../extensions/vscode/src/shadow-git');
function fixture(t){
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'ge-shadow-'));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const project=path.join(base,'project'),storage=path.join(base,'data'),keys=new Map();
  fs.mkdirSync(project);
  const context={storageUri:{scheme:'file',fsPath:storage},secrets:{get:k=>keys.get(k),store:(k,v)=>keys.set(k,v)}};
  const workspace={isTrusted:true,workspaceFolders:[{uri:{scheme:'file',fsPath:project}}]};
  return {project,storage,context,workspace,keys,open:()=>openShadow(context,workspace)};
}
test('shadow Git ignores project env, preserves staging, branch, HEAD and files',async t=>{
  const {project,storage,open,keys}=fixture(t);
  const git=(...args)=>execFileSync('git',args,{cwd:project,encoding:'utf8'}).trim();
  git('init','-q');
  const file=path.join(project,'abc.js');
  fs.writeFileSync(file,'base');git('add','abc.js');
  git('-c','user.name=test','-c','user.email=a@example.test','commit','-qm','base');
  fs.writeFileSync(file,'staged');git('add','abc.js');fs.writeFileSync(file,'manual');
  const state=()=>[git('rev-parse','HEAD'),git('branch','--show-current'),git('write-tree'),git('status','--porcelain'),fs.readFileSync(file,'utf8')];
  const before=state(),old=process.env.GIT_DIR;
  process.env.GIT_DIR=path.join(project,'.git');
  try{
    const db=await open();
    const group={group:randomUUID(),entries:[{before:'sensitive source',applied:'new'}]};
    await db.save(group);
    const reopened=await open();
    assert.deepEqual(await reopened.load(),[group]);
    const dir=path.join(storage,'gemini-shadow-v1.git');
    const blob=execFileSync('git',['--git-dir='+dir,'cat-file','blob','refs/checkpoints/'+group.group]);
    assert.ok(!blob.includes('sensitive source'));
    await assert.rejects(db.save({...group,group:'../bad'}));
    await reopened.save({...group,entries:[]});
    assert.deepEqual(await (await open()).load(),[]);
    assert.ok(keys.size);
  }finally{if(old===undefined)delete process.env.GIT_DIR;else process.env.GIT_DIR=old;}
  assert.deepEqual(state(),before);
});
test('untrusted and overlapping workspace storage are refused',async t=>{
  const f=fixture(t);
  f.workspace.isTrusted=false;
  assert.equal(await f.open(),undefined);
  f.workspace.isTrusted=true;
  f.context.storageUri.fsPath=f.project;
  await assert.rejects(f.open(),/overlaps/);
});

const {createCheckpoints}=require('../extensions/vscode/src/checkpoints');
const {pathToFileURL,fileURLToPath}=require('node:url');
function editor(t){
  const f=fixture(t),sessionId=randomUUID(),jobs=new Map(),bridge={jobs,changed(){}};
  let allow=true;
  const vscode={workspace:f.workspace,window:{showWarningMessage:async()=>allow?'Restore checkpoint':undefined,showInformationMessage(){}},
    Uri:{parse:value=>({fsPath:fileURLToPath(value),toString:()=>value})},
    Range:class {},WorkspaceEdit:class {
      operations=[];
      replace(uri,_,text){this.operations.push(()=>fs.writeFileSync(uri.fsPath,text));}
      deleteFile(uri){this.operations.push(()=>fs.unlinkSync(uri.fsPath));}
    }};
  Object.assign(f.workspace,{textDocuments:[],openTextDocument:async uri=>({uri,getText:()=>fs.readFileSync(uri.fsPath,'utf8'),positionAt:i=>i}),
    applyEdit:async edit=>{for(const op of edit.operations)op();return true;}});
  const manager=async()=>{
    const cp=createCheckpoints(vscode,uri=>{
      if(!f.workspace.isTrusted||path.dirname(uri.fsPath)!==f.project)throw Error('outside workspace');
      return uri.fsPath;
    },()=>bridge);
    await cp.connect(f.context,bridge);
    return cp;
  };
  const turn=()=>{const id=randomUUID();jobs.set(id,{kind:'agent',sessionId,id,childIds:[],archived:true});return id;};
  const change=(agentParentId,filename,text)=>{
    const file=path.join(f.project,filename),newFile=!fs.existsSync(file);
    const job={id:randomUUID(),sessionId,agentParentId,filename,canonicalPath:file,uri:pathToFileURL(file).href,
      newFile,fullText:newFile?'':fs.readFileSync(file,'utf8'),proposal:{text}};
    fs.writeFileSync(file,text);
    return {job,replacement:text};
  };
  return {...f,manager,turn,change,sessionId,allow:value=>{allow=value;}};
}
test('no project Git required: restart, inspect frozen snapshots, undo file, then undo remaining turn',async t=>{
  const f=editor(t),a=path.join(f.project,'a.js'),b=path.join(f.project,'b.js');
  fs.writeFileSync(a,'original\r\n');
  const first=await f.manager(),group=f.turn();
  const edit=f.change(group,'a.js','applied\r\n'),created=f.change(group,'b.js','created');
  first.record([edit]);first.record([created]);await first.flush();
  const cp=await f.manager();
  assert.equal(cp.files(group,f.sessionId).length,2);
  assert.equal(cp.file(edit.job.id,'other'),undefined);
  fs.writeFileSync(a,'manual edit');
  assert.equal(cp.file(edit.job.id,f.sessionId).appliedText,'applied\r\n');
  await assert.rejects(cp.restoreGroup(group),/changed since/);
  assert.ok(fs.existsSync(b));
  fs.writeFileSync(a,'applied\r\n');
  f.allow(false);assert.equal(await cp.restoreGroup(group),false);f.allow(true);
  await cp.restoreEntry(edit.job.id);await cp.flush();
  assert.equal(fs.readFileSync(a,'utf8'),'original\r\n');
  const next=await f.manager();
  assert.equal(next.hasEntry(edit.job.id),false);
  assert.equal(next.hasGroup(group),true);
  await next.restoreGroup(group);await next.flush();
  assert.ok(!fs.existsSync(b));
  const again=await f.manager();
  assert.equal(again.hasGroup(group),false);
  assert.equal(again.file(created.job.id,f.sessionId).restored,true);
  again.forget(new Set([group]));await again.flush();
  assert.deepEqual(await (await f.open()).load(),[]);
  assert.ok(!fs.existsSync(path.join(f.project,'.git')));
});

test('All changes joins applied snapshots per chat and persists partial and whole undo',async t=>{
  const f=editor(t),a=path.join(f.project,'a'),b=path.join(f.project,'b');
  fs.writeFileSync(a,'original');
  const cp=await f.manager(),one=f.turn(),two=f.turn();
  cp.record([f.change(one,'a','middle'),f.change(one,'b','created')]);
  const stale=cp.allChanges(f.sessionId).id;
  cp.record([f.change(two,'a','last')]);await cp.flush();
  const next=await f.manager();
  assert.equal(next.allChanges('other').files.length,0);
  const {files}=next.allChanges(f.sessionId);
  assert.equal(files.length,2);
  assert.equal(files[0].fullText,'original');
  assert.equal(files[0].appliedText,'last');
  await assert.rejects(next.restoreAll(f.sessionId,stale),/No matching/);
  await next.restoreAll(f.sessionId,files[0].id);await next.flush();
  assert.equal(fs.readFileSync(a,'utf8'),'original');
  assert.equal(next.hasGroup(two),false);
  const again=await f.manager(),all=again.allChanges(f.sessionId);
  assert.equal(all.files.length,1);
  await again.restoreAll(f.sessionId,all.id);await again.flush();
  assert.ok(!fs.existsSync(b));
  assert.equal((await f.manager()).allChanges(f.sessionId).files.length,0);
});
test('aggregate refuses to undo across intervening manual edits',async t=>{
  const f=editor(t),cp=await f.manager(),a=path.join(f.project,'a');
  cp.record([f.change(f.turn(),'a','one')]);
  fs.writeFileSync(a,'manual');
  const two=f.turn();
  cp.record([f.change(two,'a','two')]);
  const all=cp.allChanges(f.sessionId);
  assert.ok(all.files[0].unsafe);
  await assert.rejects(cp.restoreAll(f.sessionId,all.id),/Intervening/);
  await cp.restoreGroup(two);await cp.flush();
  assert.equal(fs.readFileSync(a,'utf8'),'manual');
});

test('mixed reviewed batch keeps turn boundaries and forgotten snapshot IDs expire',async t=>{
  const f=editor(t),cp=await f.manager(),one=f.turn(),two=f.turn();
  const a=f.change(one,'a','a'),b=f.change(two,'b','b');
  cp.record([a,b]);await cp.flush();
  const next=await f.manager(),all=next.allChanges(f.sessionId);
  assert.equal(next.files(one,f.sessionId).length,1);
  assert.ok(next.snapshotIds().has(all.files[0].id));
  assert.ok(next.snapshotIds().has(a.job.id));
  next.forget(new Set([one]));await next.flush();
  assert.deepEqual([...next.snapshotIds()],[b.job.id]);
});
test('checkpoint tries later Git paths after ENOENT',async t=>{
  const f=fixture(t);
  f.workspace.getConfiguration=()=>({get:()=>[path.join(f.project,'missing-git'),'git']});
  assert.deepEqual(await (await f.open()).load(),[]);
});
