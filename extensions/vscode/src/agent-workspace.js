'use strict';
const {stripVTControlCharacters}=require('node:util');
const {setting}=require('./project-index');
const {assertSafeText}=require('./security');
const {boundedText}=require('./model');
const terminals=new WeakSet();
function trackTerminal(t){terminals.add(t);return t;}
function captureTerminal(vscode){
  let latest=null;
  const ws=vscode.workspace;
  const start=vscode.window.onDidStartTerminalShellExecution?.(event=>{
    if(!terminals.has(event.terminal) || !ws?.isTrusted || !setting(ws,'terminalCapture'))return;
    const record=latest={execution:event.execution,tail:'',truncated:false,finished:false};
    record.done=(async()=>{
      for await(const chunk of event.execution.read()){
        if(latest!==record || !ws.isTrusted || !setting(ws,'terminalCapture'))return;
        const text=record.tail+chunk;
        if(text.length>12000)record.truncated=true;
        record.tail=text.slice(-12000);
      }
    })().catch(()=>{record.failed=true;});
  });
  const end=vscode.window.onDidEndTerminalShellExecution?.(event=>{
    if(latest?.execution===event.execution){latest.finished=true;latest.exit=event.exitCode;}
  });
  return {
    reset(){latest=null;},
    async attachment(){
      const record=latest;
      if(!ws?.isTrusted || !setting(ws,'terminalCapture'))throw Error('Enable Gemini Edit terminal capture in a trusted workspace.');
      if(!record)throw Error('Run a command in a Gemini Edit terminal with VS Code shell integration enabled first.');
      if(!record.finished)throw Error('Wait until the terminal command finishes.');
      await record.done;
      if(record!==latest || record.failed || !ws.isTrusted || !setting(ws,'terminalCapture'))throw Error('Terminal output changed. Try again.');
      const text=stripVTControlCharacters(record.tail).replace(/[\x00-\x08\x0b-\x1f\x7f]/g,'').trim();
      if(!text)throw Error('No terminal output to attach.');
      assertSafeText(text);
      return {id:'terminal',label:'Terminal · exit '+(record.exit??'?')+(record.truncated?' · tail':''),language:'text',content:text};
    },
    dispose(){latest=null;start?.dispose();end?.dispose();}
  };
}

function projectMemory(ws,state){
  const key='geminiEdit.projectNotes.v1';
  function read(){
    if(!ws?.isTrusted || !ws.workspaceFolders?.length || !setting(ws,'projectMemory'))return '';
    return state?.get(key,'')||'';
  }
  async function edit(window,seed){
    if(!state || !ws?.isTrusted || !ws.workspaceFolders?.length || !setting(ws,'projectMemory'))throw Error('Enable Project Memory in a trusted workspace.');
    const prior=read();
    const value=await window.showInputBox({
      title:'Project memory · shared with Agent in this workspace',
      prompt:'Keep conventions and architecture notes. Clear all text to forget. Never include credentials.',
      value:seed?[prior,seed.replace(/\s+/g,' ').slice(0,1500)].filter(Boolean).join(' | '):prior,
      ignoreFocusOut:true
    });
    if(value===undefined)return;
    const note=boundedText(value.trim(),'Project memory',4096);
    assertSafeText(note);
    await state.update(key,note||undefined);
    return note?'Project memory saved.':'Project memory cleared.';
  }
  return {read,edit};
}
module.exports={trackTerminal,captureTerminal,projectMemory};
