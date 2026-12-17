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
