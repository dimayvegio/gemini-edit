'use strict';
const fs=require('node:fs');
const {createHash}=require('node:crypto');
const digest=text=>createHash('sha256').update(text).digest('hex');

function createCheckpoints(vscode,assertFile,requireBridge){
  const history=[];
  let restoring=false;
  function record(records){
    const first=records[0].job;
    const parent=first.agentParentId;
    const group=parent && records.every(r=>r.job.agentParentId===parent)?parent:first.id;
    const entries=records.map(({job,replacement})=>{
      const {id,uri,canonicalPath,filename,newFile,fullText}=job;
      let identity;
      if(newFile){
        try{identity=fs.lstatSync(canonicalPath,{bigint:true}).ino;}catch{}
      }
      return {id,uri,canonicalPath,filename,newFile,identity,before:fullText,
        after:digest(newFile?job.proposal.text:replacement)};
    });
    const previous=history.findIndex(item=>item.group===group);
    if(previous>=0)entries.unshift(...history.splice(previous,1)[0].entries);
    history.unshift({group,entries,time:new Date().toLocaleTimeString()});
    let bytes=0;
    for(const [index,item] of history.entries()){
      bytes+=item.entries.reduce((total,e)=>total+Buffer.byteLength(e.before),0);
      if(index>=10 || (index>0 && bytes>24*1024*1024)){history.length=index;break;}
    }
  }
  function forget(ids){
    for(let i=history.length-1;i>=0;i--){
      if(ids.has(history[i].group)||history[i].entries.some(e=>ids.has(e.id)))history.splice(i,1);
    }
  }
  async function restoreItem(item,subsetIds=null){
    if(restoring)throw Error('A checkpoint is already being reviewed.');
    const targets=subsetIds?item.entries.filter(e=>subsetIds.has(e.id)):item.entries;
    if(!targets.length)throw Error('No matching checkpoint entry remains.');
    restoring=true;
    try {
      const detail=targets.map(e=>(e.newFile?'Delete created file: ':'Restore editor text: ')+e.filename).join('\n');
      const promptTitle=targets.length===1&&subsetIds?'Restore this file from checkpoint?':'Restore all files in this checkpoint?';
      if(await vscode.window.showWarningMessage(promptTitle,{modal:true,detail},'Restore checkpoint')!=='Restore checkpoint')return false;
      const docs=await Promise.all(targets.map(e=>e.newFile?null:vscode.workspace.openTextDocument(vscode.Uri.parse(e.uri))));
      if(!history.includes(item) || targets.some(e=>!item.entries.includes(e)))throw Error('Checkpoint changed. Choose it again.');
      const edit=new vscode.WorkspaceEdit();
      for(const [i,e] of targets.entries()){
        const uri=vscode.Uri.parse(e.uri);
        const changed=()=>{throw Error('File changed since this checkpoint: '+e.filename+'. No restore was submitted.');};
        if(assertFile(uri)!==e.canonicalPath)changed();
        if(e.newFile){
          const stat=fs.lstatSync(uri.fsPath,{bigint:true});
          if(!stat.isFile() || stat.ino!==e.identity || stat.size>65536n ||
             vscode.workspace.textDocuments.some(d=>d.uri.toString()===e.uri && d.isDirty) ||
             digest(fs.readFileSync(uri.fsPath))!==e.after)changed();
          edit.deleteFile(uri,{recursive:false,ignoreIfNotExists:false});
        }else{
          const doc=docs[i];
          if(doc.isClosed || doc.uri.toString()!==e.uri || digest(doc.getText())!==e.after)changed();
          edit.replace(uri,new vscode.Range(doc.positionAt(0),doc.positionAt(doc.getText().length)),e.before);
        }
      }
      if(!await vscode.workspace.applyEdit(edit))throw Error('VS Code could not restore the checkpoint. Check the affected files.');
      item.entries=item.entries.filter(e=>!targets.includes(e));
      if(!item.entries.length){
        const index=history.indexOf(item);
        if(index>=0)history.splice(index,1);
      }
      const bridge=requireBridge();
      for(const e of targets){
        const job=bridge.jobs.get(e.id);
        if(job){
          job.continuation=null;job.restored=true;bridge.changed(job);
          const parent=job.agentParentId&&bridge.jobs.get(job.agentParentId);
          if(parent?.postEditErrors?.length){
            parent.postEditErrors=parent.postEditErrors.filter(err=>err.uri!==e.uri);
            bridge.changed(parent);
          }
        }
      }
      void vscode.window.showInformationMessage('Checkpoint restored. Review restored text before saving. Empty directories are retained.');
      return true;
    } finally { restoring=false; }
  }
  async function restore(){
    if(restoring)throw Error('A checkpoint is already being reviewed.');
    if(!history.length)throw Error('No checkpoints in this VS Code session.');
    const choice=await vscode.window.showQuickPick(history.map(item=>({
      label:item.entries.map(e=>e.filename).join(', '),description:item.time,item
    })),{title:'Restore a Gemini Edit checkpoint',placeHolder:'Choose an applied turn or batch'});
    if(!choice)return false;
    return restoreItem(choice.item);
  }
  function hasGroup(groupId){
    return Boolean(groupId&&history.some(item=>item.group===groupId));
  }
  function hasEntry(jobId){
    return Boolean(jobId&&history.some(item=>item.entries.some(e=>e.id===jobId)));
  }
  async function restoreGroup(groupId){
    if(restoring)throw Error('A checkpoint is already being reviewed.');
    const item=history.find(h=>h.group===groupId);
    if(!item)throw Error('No undo checkpoint available for this turn.');
    return restoreItem(item);
  }
  async function restoreEntry(jobId){
    if(restoring)throw Error('A checkpoint is already being reviewed.');
    const item=history.find(h=>h.entries.some(e=>e.id===jobId));
    if(!item)throw Error('No undo checkpoint available for this file.');
    return restoreItem(item,new Set([jobId]));
  }
  return {record,restore,restoreGroup,hasGroup,restoreEntry,hasEntry,forget};
}
module.exports={createCheckpoints};
