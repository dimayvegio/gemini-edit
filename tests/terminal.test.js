'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {execFileSync}=require('node:child_process');
const {snapshot,commitReviewed,createTerminalActions}=require('../extensions/vscode/src/terminal');

function repo(t){
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'gemini git '));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true,maxRetries:4}));
  const git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true});
  git('init','-q');
  git('config','user.name','Gemini Test');
  git('config','user.email','test@example.invalid');
  git('config','commit.gpgSign','false');
  git('config','core.hooksPath',path.join(cwd,'disabled-hooks'));
  const write=text=>fs.writeFileSync(path.join(cwd,'sample.js'),text);
  write('first');git('add','--','sample.js');
  return {cwd,git,write};
}

test('commit uses a literal message, excludes unstaged work and supports initial commits',async t=>{
  const {cwd,git,write}=repo(t);
  const review=await snapshot(cwd);
  write('unstaged');
  const message='fix: "test" & echo $HOME > unexpected.txt';
  await commitReviewed(cwd,review,message,undefined,()=>{});
  assert.equal(git('log','-1','--pretty=%s').trim(),message);
  assert.equal(git('show','HEAD:sample.js'),'first');
  assert.equal(fs.existsSync(path.join(cwd,'unexpected.txt')),false);
  assert.match(git('status','--short'),/ M sample.js/);
  await assert.rejects(snapshot(cwd),/No staged/);
});

test('reviewed Git index cannot change before approval',async t=>{
  const {cwd,git,write}=repo(t);
  const review=await snapshot(cwd);
  write('different');git('add','--','sample.js');
  await assert.rejects(commitReviewed(cwd,review,'test',undefined,()=>{}),/Review the staged diff/);
  assert.match(git('status','--porcelain=v2','--branch'),/branch.oid \(initial\)/);
});

test('cancelled confirmation leaves the index and terminal untouched',async t=>{
  const {cwd,git}=repo(t);
  const views=new Map(),folder={name:'temp',uri:{scheme:'file',fsPath:cwd}};
  const vscode={
    workspace:{workspaceFolders:[folder],isTrusted:true,openTextDocument:async()=>({})},
    Uri:{from:()=>({toString:()=>'preview'})},
    window:{showTextDocument:async()=>assert.match(views.get('preview'),/sample.js/),
      showInformationMessage:async()=> 'Enter commit message',showInputBox:async()=> 'cancel',
      showWarningMessage:async()=>undefined,createTerminal:()=>assert.fail('Unexpected command')}
  };
  await createTerminalActions(vscode,{},views,{fire(){}}).commit();
  assert.equal(views.size,0);
  assert.equal(git('diff','--cached','--name-only').trim(),'sample.js');
});
