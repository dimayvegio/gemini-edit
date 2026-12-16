'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {parseOperation,prepareOperation,applyOperation}=require('../extensions/vscode/src/file-operations');
const {makeConversation}=require('../extensions/vscode/src/conversation');
test('local Agent operations require confirmation, preserve the source on cancellation and reject stale operations',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ge-op-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'rtl'));
  const file=name=>path.join(root,name);
  fs.writeFileSync(file('test.sva'),'original');
  let accept=false,deleted=false;
  const uri=fsPath=>({fsPath,scheme:'file'});
  const vscode={Uri:{file:uri},window:{showWarningMessage:async(_,opts,label)=>{assert.ok(opts.modal);return accept?label:undefined;}},
    workspace:{isTrusted:true,workspaceFolders:[{uri:uri(root)}],textDocuments:[],fs:{
      rename:async(a,b,opts)=>{assert.equal(opts.overwrite,false);fs.renameSync(a.fsPath,b.fsPath);},
      delete:async(a,opts)=>{assert.deepEqual(opts,{recursive:false,useTrash:true});deleted=true;}}}};
  const plan=instruction=>prepareOperation(vscode,{kind:'agent',type:'sendDirect',instruction},{id:'abc'});
  const run=item=>applyOperation(vscode,item,()=>true);
  const remove=plan('Xóa test.sva đi');
  assert.equal(await run(remove),false);assert.ok(!deleted);
  accept=true;
  fs.appendFileSync(file('test.sva'),'changed');
  await assert.rejects(run(remove),/thay đổi/);
  assert.throws(()=>plan('Xóa ../test.sva'));
  assert.throws(()=>plan('Xóa rtl'));
  assert.throws(()=>plan('Xóa .env'));
  assert.equal(parseOperation('Giải thích cách xóa test.sva'),null);
  vscode.workspace.textDocuments=[{uri:uri(file('test.sva')),isDirty:true}];
  assert.throws(()=>plan('Xóa test.sva'));
  vscode.workspace.textDocuments=[];
  await run(plan('Đổi tên test.sva thành axi.sva'));
  fs.writeFileSync(file('test.sva'),'new');
  assert.throws(()=>plan('Rename axi.sva to test.sva'));
  await run(plan('Di chuyển axi.sva sang rtl/'));
  assert.equal(fs.readFileSync(file('rtl/axi.sva'),'utf8'),'originalchanged');
  await run(plan('Xóa @rtl/axi.sva đi'));assert.ok(deleted);
});
test('128 KiB UTF-8 context fits with prompt overhead and combined overflow fails',()=>{
  function target(name,text){return {uri:name,filename:name,language:'text',fullText:text,selectedText:text,start:0,end:text.length};}
  const full=target('a','đ'.repeat(65536));
  const ask=targets=>makeConversation({kind:'agent',instruction:'Explain',targets});
  assert.ok(Buffer.byteLength(ask([full]).prompt)>131072);
  assert.throws(()=>ask([full,target('b','x')]),/128 KiB/);
});
