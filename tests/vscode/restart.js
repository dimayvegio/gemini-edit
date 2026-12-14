'use strict';
// Copied only into the isolated test extension by scripts/test-restart.js.
const vscode=require('vscode'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const ext=require('./src/extension');
const {openStorage}=require('./src/storage');
const {createSessions}=require('./src/sessions');
const {makeConversation}=require('./src/conversation');
const {requestAuthorization}=require('./src/auth');
exports.deactivate=ext.deactivate;
exports.activate=async context=>{
  const dir=path.dirname(context.extensionPath);
  if(!path.basename(dir).startsWith('gemini-edit-restart-')||vscode.workspace.workspaceFolders[0].uri.fsPath!==path.join(dir,'workspace'))throw Error('Expected isolated workspace.');
  const seed=path.join(dir,'seed.json'),restart=fs.existsSync(seed);
  const report=restart?path.join(dir,'restore.json'):seed;
  try{
    const store=await openStorage(context,e=>{throw e;});
    if(!restart){
      const sessions=createSessions();
      const job=makeConversation({sessionId:sessions.active,kind:'chat',instruction:'Restart fixture'});
      Object.assign(job,{status:'completed',reply:'Saved answer'});
      store.save(sessions,new Map([[job.id,job]]));await store.flush();
    }
    const api=await ext.activate(context);
    const port=api.getStatus().port;
    assert.ok(port);
    if(!restart){
      const previous=await vscode.env.clipboard.readText();
      try{await vscode.commands.executeCommand('geminiEdit.pair');}
      finally{await vscode.env.clipboard.writeText(previous);}
    }
    const {pair,data}=await openStorage(context,e=>{throw e;});
    const fingerprint=crypto.createHash('sha256').update(pair.token).digest('hex');
    assert.equal(pair.port,port);
    if(restart)assert.equal(JSON.parse(fs.readFileSync(seed)).fingerprint,fingerprint);
    assert.equal(data.turns[0].reply,'Saved answer');
    assert.equal(api.getStatus().jobs[0].instruction,'Restart fixture');
    const route='/v1/state?client=background';
    const response=await fetch('http://127.0.0.1:'+port+route,{headers:{Authorization:requestAuthorization(pair.token,'GET',route)}});
    assert.equal(response.status,200);
    assert.equal((await response.json()).jobs.length,0);
    fs.writeFileSync(report,JSON.stringify({ok:true,fingerprint}));
  }catch(error){fs.writeFileSync(report,JSON.stringify({ok:false,error:error.stack}));}
  setTimeout(()=>vscode.commands.executeCommand('workbench.action.closeWindow'),500);
};
