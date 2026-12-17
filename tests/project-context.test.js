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

test('createProjectZip builds a filtered ZIP excluding secrets, ignored files, and binary content',async()=>{
  const {createProjectZip}=require('../extensions/vscode/src/project-zip');
  const docs={
    'rtl/axi.sv':'module axi; endmodule',
    '.env':'API_KEY=secret',
    'leak.js':'const token = "ghp_123456789012345678901234567890123456";',
    'ignored.sv':'module skip; endmodule',
    'bin.dat':'abc\0def'
  };
  const ws={
    isTrusted:true,
    workspaceFolders:[{name:'my_rtl',uri:{scheme:'file',fsPath:'C:/repo'}}],
    asRelativePath:x=>x,
    findFiles:async()=>Object.keys(docs),
    textDocuments:Object.entries(docs).map(([uri,text])=>({uri,getText:()=>text}))
  };
  const result=await createProjectZip(ws,{assertFile:uri=>uri},new Set(['ignored.sv']));
  const {chooseZipScope}=require('../extensions/vscode/src/project-zip');
  const scope=await chooseZipScope(ws,{showQuickPick:async items=>items.filter(x=>x.label==='rtl/'||x.label==='bin.dat')});
  assert.deepEqual(scope.files,['bin.dat','rtl/axi.sv']);
  const custom=await createProjectZip(ws,{assertFile:uri=>uri},new Set(),{scope});
  assert.equal(custom.skipped,1);
  assert.equal(custom.fileCount,1);
  await assert.rejects(createProjectZip(ws,{},new Set(),{scope:{...scope,roots:'other'}}),/Re-select/);
  assert.equal(result.name,'my_rtl-project.zip');
  assert.equal(result.mimeType,'application/zip');
  assert.equal(result.fileCount,1);
  assert.equal(result.skipped,4);
  assert.equal(result.report.omissions.find(x=>x.path==='leak.js').reason,'Possible secret');
  assert.equal(result.report.omissions.find(x=>x.path==='bin.dat').reason,'Binary or invalid UTF-8');
  assert.ok(!JSON.stringify(result.report).includes('ghp_'));
  const raw=Buffer.from(result.base64,'base64');
  assert.equal(raw.readUInt32LE(0),0x04034b50);
  assert.ok(raw.includes('rtl/axi.sv'));
  assert.ok(!raw.includes('.env'));
  assert.ok(!raw.includes('leak.js'));
  assert.ok(!raw.includes('ignored.sv'));
});

test('createProjectZip respects .gitignore rules, skips sim artifacts, and prioritizes open files',async t=>{
  const fs=require('node:fs');
  const os=require('node:os');
  const path=require('node:path');
  const {pathToFileURL,fileURLToPath}=require('node:url');
  const {createProjectZip}=require('../extensions/vscode/src/project-zip');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gemini-zip-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const files={
    '.gitignore':'*.tmp\nsim_out/*\n!sim_out/keep.sv',
    'a.sv':'module a; endmodule',
    'b.sv':'module b; endmodule',
    'z_open.sv':'module z; endmodule',
    'scratch.tmp':'temp data',
    'run.log':'sim log output',
    'wave.vcd':'$timescale 1ns',
    'sim_out/drop.sv':'module drop; endmodule',
    'sim_out/keep.sv':'module keep; endmodule'
  };
  for(const [rel,body] of Object.entries(files)){
    const full=path.join(dir,rel);
    fs.mkdirSync(path.dirname(full),{recursive:true});
    fs.writeFileSync(full,body);
  }
  const uris=Object.keys(files).map(rel=>({scheme:'file',fsPath:path.join(dir,rel),toString:()=>pathToFileURL(path.join(dir,rel)).href}));
  const zUri=uris.find(u=>u.fsPath.endsWith('z_open.sv'));
  const ws={
    isTrusted:true,
    workspaceFolders:[{name:'rtl_proj',uri:{scheme:'file',fsPath:dir}}],
    asRelativePath:x=>path.relative(dir,x.fsPath).replaceAll('\\','/'),
    findFiles:async()=>uris,
    textDocuments:[{uri:zUri,isDirty:true,getText:()=>files['z_open.sv']}]
  };
  const resAll=await createProjectZip(ws,{assertFile:u=>u.fsPath||fileURLToPath(u.toString())},new Set(),{maxFiles:10});
  const rawAll=Buffer.from(resAll.base64,'base64');
  assert.ok(rawAll.includes('a.sv'));
  assert.ok(rawAll.includes('b.sv'));
  assert.ok(rawAll.includes('z_open.sv'));
  assert.ok(rawAll.includes('sim_out/keep.sv'));
  assert.ok(!rawAll.includes('scratch.tmp'));
  assert.ok(!rawAll.includes('run.log'));
  assert.ok(!rawAll.includes('wave.vcd'));
  assert.ok(!rawAll.includes('sim_out/drop.sv'));

  const resTop2=await createProjectZip(ws,{assertFile:u=>u.fsPath||fileURLToPath(u.toString())},new Set(),{maxFiles:2});
  const rawTop2=Buffer.from(resTop2.base64,'base64');
  assert.ok(rawTop2.includes('z_open.sv'));
  assert.ok(rawTop2.includes('a.sv'));
  assert.ok(!rawTop2.includes('b.sv'));
});
