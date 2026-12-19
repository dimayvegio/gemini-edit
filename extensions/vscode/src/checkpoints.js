'use strict';
const fs=require('node:fs');
const {createHash}=require('node:crypto');
const digest=text=>createHash('sha256').update(text).digest('hex');

function createCheckpoints(vscode,assertFile,requireBridge,log=null){
  const history=[];
  let restoring=false,shadow,pending=Promise.resolve(),sequence=0,warned=false;
  function unavailable(error){
    if(error&&log)try{log('Checkpoint storage: '+(error.message||String(error)));}catch{}
    if(!warned)void vscode.window.showWarningMessage('Gemini Edit: Git checkpoint storage unavailable. New checkpoints may only last for this session. Check Git and workspace storage (see Output → Gemini Edit).');
    warned=true;
  }
  function persist(item){
    if(!shadow || !item.sessionId || !item.agent)return;
    const data={...item,entries:item.entries.map(e=>({...e}))};
    pending=pending.then(()=>shadow.save(data)).catch(unavailable);
  }
  function discard(item){persist({...item,entries:[]});}
  function trim(){
    let bytes=0;
    for(const [index,item] of history.entries()){
      bytes+=item.entries.reduce((total,e)=>total+Buffer.byteLength(e.before)+Buffer.byteLength(e.applied),0);
      if(index>=100 || (index>0 && bytes>16*1024*1024)){
        history.splice(index).forEach(discard);
        break;
      }
    }
  }
  async function connect(context,bridge){
    try{
      const store=await require('./shadow-git').openShadow(context,vscode.workspace);
      if(!store)return;
      const saved=await store.load();
      shadow=store;
      for(const item of saved){
        const parent=bridge.jobs.get(item.group);
        if(parent?.kind!=='agent'||!item.sessionId||parent.sessionId!==item.sessionId){
          discard(item);
          continue;
        }
        if(item.entries.some(e=>typeof e.before!=='string'||typeof e.applied!=='string'||
          e.after!==digest(e.applied)||!Number.isSafeInteger(e.order)))continue;
        history.push(item);
        for(const e of item.entries)sequence=Math.max(sequence,e.order);
        if(parent.error?.startsWith('Previous diffs expired.'))parent.error='';
      }
      history.sort((a,b)=>b.entries.at(-1).order-a.entries.at(-1).order);
      trim();
    }catch(error){unavailable(error);}
  }
  const views=new WeakMap();
  function asFile(item,e){
    if(!views.has(e))views.set(e,{
      id:e.id,sessionId:item.sessionId,agentParentId:item.group,uri:e.uri,filename:e.filename,
      fullText:e.before,appliedText:e.applied,canonicalPath:e.canonicalPath,newFile:!!e.newFile,
      start:0,end:e.before.length,proposal:{text:e.applied},status:'applied',checkpoint:true,unsafe:!!e.unsafe
    });
    const view=views.get(e);
    view.restored=!!e.restored;
    return view;
  }
  function files(group,session){
    const item=history.find(h=>h.group===group&&h.sessionId===session);
    return item?item.entries.map(e=>asFile(item,e)):[];
  }
  function file(id,session){
    for(const h of history){
      if(h.sessionId!==session)continue;
      const entry=h.entries.find(e=>e.id===id);
      if(entry)return asFile(h,entry);
    }
  }
  let summary;
  function aggregate(session){
    if(summary && summary.sessionId===session)return summary;
    const paths=new Map();
    const edits=history.filter(h=>h.agent&&h.sessionId===session)
      .flatMap(item=>item.entries.filter(e=>!e.restored).map(entry=>({item,entry})))
      .sort((a,b)=>a.entry.order-b.entry.order);
    for(const source of edits){
      const e=source.entry;
      const key=process.platform==='win32'?e.canonicalPath.toLowerCase():e.canonicalPath;
      let net=paths.get(key);
      if(!net){
        net={...e,sources:[],filename:vscode.workspace.asRelativePath?.(vscode.Uri.parse(e.uri),true)||e.filename};
        paths.set(key,net);
      }else{
        if(e.newFile||net.after!==digest(e.before))net.unsafe=true;
        net.applied=e.applied;
        net.after=e.after;
      }
      net.sources.push(source);
    }
    const entries=[...paths.values()];
    for(const e of entries)e.id='file-'+digest(JSON.stringify([session,...e.sources.map(s=>s.entry.id)]));
    summary={sessionId:session,combined:true,entries,group:'all-'+digest(JSON.stringify(entries.map(e=>e.id)))};
    return summary;
  }
  function allChanges(session){
    const item=aggregate(session);
    return {id:item.group,files:item.entries.map(e=>asFile(item,e))};
  }
  async function restoreAll(session,id){
    const item=aggregate(session);
    return restoreItem(item,item.group===id?null:new Set([id]));
  }
  function snapshotIds(){
    const ids=new Set(summary?.entries.map(e=>e.id));
    for(const item of history)for(const e of item.entries)ids.add(e.id);
    return ids;
  }
  function record(records){
    if(new Set(records.map(r=>r.job.agentParentId)).size>1){
      const groups=new Map();
      for(const r of records){
        const id=r.job.agentParentId||r.job.id;
        if(!groups.has(id))groups.set(id,[]);
        groups.get(id).push(r);
      }
      for(const group of groups.values())record(group);
      return;
    }
    summary=null;
    const first=records[0].job;
    const parent=first.agentParentId;
    const group=parent && records.every(r=>r.job.agentParentId===parent)?parent:first.id;
    const entries=records.map(({job,replacement})=>{
      const {id,uri,canonicalPath,filename,newFile,fullText}=job;
      let identity;
      if(newFile){
        try{identity=String(fs.lstatSync(canonicalPath,{bigint:true}).ino);}catch{}
      }
      const applied=newFile?job.proposal.text:replacement;
      return {id,uri,canonicalPath,filename,newFile,identity,before:fullText??'',
        applied,after:digest(applied),order:++sequence};
    });
    const previous=history.findIndex(item=>item.group===group);
    if(previous>=0)entries.unshift(...history.splice(previous,1)[0].entries);
    const item={group,sessionId:first.sessionId,agent:!!parent,entries,time:new Date().toLocaleString()};
    history.unshift(item);
    persist(item);
    trim();
  }
  function forget(ids){
    summary=null;
    for(let i=history.length-1;i>=0;i--){
      if(ids.has(history[i].group)||history[i].entries.some(e=>ids.has(e.id)))history.splice(i,1).forEach(discard);
    }
  }
  async function restoreItem(item,subsetIds=null){
    if(restoring)throw Error('A checkpoint is already being reviewed.');
    const targets=item.entries.filter(e=>!e.restored && (!subsetIds||subsetIds.has(e.id)));
    if(!targets.length)throw Error('No matching checkpoint entry remains.');
    if(targets.some(e=>e.unsafe))throw Error('Intervening edits detected. Undo individual turns instead.');
    restoring=true;
    try {
      const detail=targets.map(e=>(e.newFile?'Delete created file: ':'Restore editor text: ')+e.filename).join('\n');
      const promptTitle=targets.length===1&&subsetIds?'Restore this file from checkpoint?':'Restore all files in this checkpoint?';
      if(await vscode.window.showWarningMessage(promptTitle,{modal:true,detail},'Restore checkpoint')!=='Restore checkpoint')return false;
      for(const e of targets)if(assertFile(vscode.Uri.parse(e.uri))!==e.canonicalPath)throw Error("Checkpoint path changed.");
      const docs=await Promise.all(targets.map(e=>e.newFile?null:vscode.workspace.openTextDocument(vscode.Uri.parse(e.uri))));
      if((item.combined?aggregate(item.sessionId)!==item:!history.includes(item)) || targets.some(e=>!item.entries.includes(e)))throw Error('Checkpoint changed. Choose it again.');
      const edit=new vscode.WorkspaceEdit();
      for(const [i,e] of targets.entries()){
        const uri=vscode.Uri.parse(e.uri);
        const changed=()=>{throw Error('File changed since this checkpoint: '+e.filename+'. No restore was submitted.');};
        if(assertFile(uri)!==e.canonicalPath)changed();
        if(e.newFile){
          const stat=fs.lstatSync(uri.fsPath,{bigint:true});
          if(!stat.isFile() || String(stat.ino)!==e.identity || stat.size>65536n ||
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
      const sources=targets.flatMap(entry=>entry.sources||[{item,entry}]);
      summary=null;
      for(const {entry} of sources)entry.restored=true;
      for(const group of new Set(sources.map(s=>s.item)))persist(group);
      const bridge=requireBridge();
      for(const {entry:e} of sources){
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
      if(sources.some(s=>!bridge.jobs.has(s.entry.id)))bridge.changed?.();
      void vscode.window.showInformationMessage('Checkpoint restored. Review restored text before saving. Empty directories are retained.');
      return true;
    } finally { restoring=false; }
  }
  async function restore(){
    if(restoring)throw Error('A checkpoint is already being reviewed.');
    const active=history.filter(h=>h.entries.some(e=>!e.restored));
    if(!active.length)throw Error('No checkpoints available.');
    const choice=await vscode.window.showQuickPick(active.map(item=>({
      label:item.entries.filter(e=>!e.restored).map(e=>e.filename).join(', '),description:item.time,item
    })),{title:'Restore a Gemini Edit checkpoint',placeHolder:'Choose an applied turn or batch'});
    if(!choice)return false;
    return restoreItem(choice.item);
  }
  function hasGroup(groupId){
    return Boolean(groupId&&history.some(item=>item.group===groupId&&item.entries.some(e=>!e.restored)));
  }
  function hasEntry(jobId){
    return Boolean(jobId&&history.some(item=>item.entries.some(e=>e.id===jobId&&!e.restored)));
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
  return {snapshotIds,allChanges,restoreAll,connect,flush:()=>pending,file,files,record,restore,restoreGroup,hasGroup,restoreEntry,hasEntry,forget};
}
module.exports={createCheckpoints};
