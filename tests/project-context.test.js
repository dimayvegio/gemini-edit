'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {wantsProject,projectContext}=require('../extensions/vscode/src/project-context');
const {makeConversation}=require('../extensions/vscode/src/conversation');
const workspace={isTrusted:true,workspaceFolders:[{uri:{scheme:'file'}}],
  getConfiguration:()=>({get:(_,fallback)=>fallback})};
const message={kind:'agent',instruction:'Đọc code dự án này rồi phân tích'};
test('Agent requires a project request and respects scope and settings',()=>{
  for(const instruction of [message.instruction,'Phân tích dự án','doc toan bo code','Explain this repository','review the codebase'])
    assert.ok(wantsProject({...message,instruction},0,workspace),instruction);
  for(const instruction of ['Đánh giá mấy điểm?', 'Giải thích L12-15','Không cần đọc dự án','Đọc dự án @rtl/'])
    assert.ok(!wantsProject({...message,instruction},0,workspace),instruction);
  for(const fields of [{type:'previewEditor'},{kind:'chat'},{quickItems:[{}]},{autoGitDiff:true}])
    assert.ok(!wantsProject({...message,...fields},0,workspace));
  assert.ok(!wantsProject(message,1,workspace));
  for(const fields of [{isTrusted:false},{workspaceFolders:[]},{getConfiguration:()=>({get:()=>false})}])
    assert.ok(!wantsProject(message,0,{...workspace,...fields}));
});
test('project excerpts are bounded, filtered and sent in the existing conversation',async()=>{
  const docs={'README.md':'test docs','top.sv':'module top; endmodule','bad.js':'const password = "fake-value-123";',
    '.env':'blocked','keys.js':'blocked','binary.py':'binary\0','src/main.js':'đ'.repeat(30000)};
  for(let i=0;i<100;i++)docs['src/file'+i+'.sv']='module sample; endmodule';
  const ws={...workspace,asRelativePath:x=>x,findFiles:async()=>Object.keys(docs),
    textDocuments:Object.entries(docs).map(([uri,text])=>({uri,getText:()=>text}))};
  const ctx=await projectContext(ws,{assertFile(uri){if(uri==='keys.js')throw Error();return uri;}},message.instruction);
  const data=JSON.parse(ctx.content);
  assert.ok(Buffer.byteLength(ctx.content)<=1024*1024 && data.files.length<=16);
  assert.ok(data.files.some(f=>f.path==='src/main.js' && !f.partial));
  assert.ok(data.files.some(f=>f.path==='top.sv' && f.code.includes('module top')));
  assert.doesNotMatch(ctx.content,/blocked|fake-value|binary|\.env/);
  const sessionUrl='https://gemini.google.com/u/1/app/abc',sessionId=randomUUID();
  const job=makeConversation({...message,project:true,virtualContext:[ctx],sessionId,sessionUrl});
  assert.equal(job.sessionUrl,sessionUrl);
  assert.equal(job.sessionId,sessionId);
  assert.equal(job.createRoot,null);
  assert.equal(job.targets.length,0);
  assert.match(job.prompt,/partial excerpts/);
});
test('read-all follow-ups and property counts recognize project scope',()=>{
  const previous={reply:'Đã đọc apb.sva, còn thiếu ahb.sva và test.sva.'};
  for(const instruction of ['Đọc nội duy tất cả đi','Đọc nội dung tất cả đi','Đọc tất cả các file','Đếm property cả 3 file','Tổng hợp dự án','Tất cả đi']){
    assert.ok(wantsProject({...message,instruction},0,workspace,previous),instruction);
    assert.ok(!wantsProject({...message,instruction},1,workspace,previous));
  }
  for(const instruction of ['Đánh giá mấy điểm?', 'Giải thích tất cả tín hiệu trong đoạn này','Đọc hết đoạn L12-15','Đọc file này']){
    assert.ok(!wantsProject({...message,instruction},0,workspace,previous),instruction);
  }
  assert.ok(!wantsProject({...message,instruction:'Tất cả đi'},0,workspace));
});
test('small SVA workspace includes full files even with uneven sizes',async()=>{
  const docs={'ahb.sva':'a'.repeat(19000),'apb.sva':'b'.repeat(7000),'test.sva':'c'.repeat(5000)};
  const ws={...workspace,asRelativePath:x=>x,findFiles:async()=>Object.keys(docs),
    textDocuments:Object.entries(docs).map(([uri,text])=>({uri,getText:()=>text}))};
  const ctx=await projectContext(ws,{assertFile:uri=>uri},'Đọc nội duy tất cả đi');
  const {files}=JSON.parse(ctx.content);
  assert.equal(files.length,3);
  for(const f of files){assert.equal(f.partial,false);assert.equal(f.code,docs[f.path]);}
});
