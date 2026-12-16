'use strict';
const {diffHunks,combine}=require('./hunks');
const {assertFresh,replacementDocument}=require('./model');

// Preview against the captured source. Only accept() ever writes to the document.
function installInline({vscode,context,register,pickJob,assertReviewable,documentSnapshot,accept,reject,getBridge}) {
  const reviews=new Map();
  const refresh=new vscode.EventEmitter();
  const decoration=kind=>vscode.window.createTextEditorDecorationType({
    isWholeLine:true,backgroundColor:new vscode.ThemeColor('diffEditor.'+kind+'LineBackground'),
    borderWidth:'0 0 0 3px',borderStyle:'solid',
    borderColor:new vscode.ThemeColor('editorGutter.'+(kind==='inserted'?'added':'deleted')+'Background'),
    after:{color:new vscode.ThemeColor('editorCodeLens.foreground'),margin:'0 0 0 1.5em'}
  });
  const addedLine=decoration('inserted'),removedLine=decoration('removed');
  const byId=id=>[...reviews.values()].find(r=>r.job.id===id);
  const expectedText=id=>byId(id)?.expected??null;
  function recompute(r){
    const {job,hunks,states}=r;
    const included=new Set();
    r.pending=[];
    r.kept=[];
    for(const [index,h] of hunks.entries()){
      if(states[index]!=='reverted')included.add(index);
      const view={...h,index,start:job.start+h.start,end:job.start+h.end};
      if(states[index]==='pending')r.pending.push(view);
      if(states[index]==='kept')r.kept.push({...view,kept:true});
    }
    r.slice=combine(job.fullText.slice(job.start,job.end),hunks,included);
    r.expected=job.fullText.slice(0,job.start)+r.slice+job.fullText.slice(job.end);
    job.partialReview=states.includes('reverted');
  }
  function active(doc){
    const r=reviews.get(doc.uri.toString());
    return r && !r.busy && doc.version===r.job.version && doc.getText()===r.job.fullText?r:null;
  }
  function paint(){
    for(const editor of vscode.window.visibleTextEditors){
      const doc=editor.document,added=[],removed=[];
      const review=active(doc);
      for(const h of review?[...review.pending,...review.kept]:[]){
        const hover=new vscode.MarkdownString();
        hover.appendText('Preview only. Editing the source invalidates this proposal.\n');
        if(h.removed)hover.appendText('Original\n').appendCodeblock(h.removed,doc.languageId);
        if(h.added)hover.appendText('Proposed\n').appendCodeblock(h.added,doc.languageId);
        const last=Math.max(h.start,h.end-(h.removed.endsWith('\n')?1:0));
        const label=h.added?'→ '+h.added.trim().replace(/\s+/g,' ').slice(0,110):'− Delete';
        (h.added?added:removed).push({
          range:new vscode.Range(doc.positionAt(h.start),doc.positionAt(last)),hoverMessage:hover,
          renderOptions:{after:{contentText:(h.kept?'Kept · pending apply · ':'')+label+' (hover for diff)'}}
        });
      }
      editor.setDecorations(addedLine,added);
      editor.setDecorations(removedLine,removed);
    }
    refresh.fire();
  }
  function syncContext(){
    void vscode.commands.executeCommand('setContext','geminiEdit.inlineReviewActive',reviews.size>0);
    paint();
  }
  function clear(r){
    delete r.job.inlineReview;
    delete r.job.partialReview;
    reviews.delete(r.job.uri);
  }
  function prune(){
    const count=reviews.size;
    for(const r of reviews.values()){
      if(r.job.status!=='review'||getBridge()?.jobs.get(r.job.id)!==r.job)clear(r);
    }
    if(count!==reviews.size)syncContext();
  }
  const provider=vscode.languages.registerCodeLensProvider({scheme:'file'},{
    onDidChangeCodeLenses:refresh.event,
    provideCodeLenses(doc){
      const r=active(doc);
      if(!r)return [];
      const lenses=[];
      const progress=(r.hunks.length-r.pending.length)+'/'+r.hunks.length+' reviewed';
      for(const h of r.kept){
        const p=doc.positionAt(h.start);
        lenses.push(new vscode.CodeLens(new vscode.Range(p,p),{
          title:'$(check) Kept · pending apply · '+progress,
          tooltip:'Click to review this block again. The source is unchanged.',
          command:'geminiEdit.reopenHunk',arguments:[r.job.id,h.index]
        }));
      }
      for(const h of r.pending){
        const p=doc.positionAt(h.start),span=new vscode.Range(p,p);
        const lens=(title,command)=>lenses.push(new vscode.CodeLens(span,{
          title,command:'geminiEdit.'+command,arguments:[r.job.id,h.index]
        }));
        lens('$(check) Keep'+(r.pending.length===1?' & apply':'')+' · '+progress,'keepHunk');
        lens('$(discard) Undo'+(r.pending.length===1 && r.kept.length?' & apply kept':''),'undoHunk');
        if(r.pending.length>1){
          lens('$(arrow-up) Prev','prevHunk');
          lens('$(arrow-down) Next','nextHunk');
          lens('$(check-all) Keep all','applySelected');
          lens('$(close-all) Undo all','rejectInline');
        }
      }
      return lenses;
    }
  });
  context.subscriptions.push(provider,refresh,addedLine,removedLine,vscode.window.onDidChangeVisibleTextEditors(paint));
  const visible=job=>vscode.window.visibleTextEditors.find(e=>e.document.uri.toString()===job.uri);
  async function start(job,automatic=false){
    if(!job || (automatic && (!visible(job)||reviews.has(job.uri))))return;
    assertReviewable(job);
    if(job.newFile)throw Error('Review a new file in the diff editor.');
    const doc=await vscode.workspace.openTextDocument(vscode.Uri.parse(job.uri));
    const editor=automatic?visible(job):await vscode.window.showTextDocument(doc,{preview:false,viewColumn:visible(job)?.viewColumn||vscode.ViewColumn.One});
    if(!editor)return;
    assertReviewable(job);
    assertFresh(job,documentSnapshot(doc));
    let r=reviews.get(job.uri);
    if(r && r.job!==job)throw Error('Finish the existing inline review for this file first.');
    if(!r){
      const full=replacementDocument(job,job.proposal.text);
      const after=full.slice(job.start,full.length-(job.fullText.length-job.end));
      const hunks=diffHunks(job.fullText.slice(job.start,job.end),after);
      if(!hunks.length)return vscode.window.showInformationMessage('Gemini Edit: No changes in this proposal.');
      r={job,hunks,states:hunks.map(()=>'pending'),busy:false};
      recompute(r);
      reviews.set(job.uri,r);
      job.inlineReview=true;
      getBridge().changed(job);
    }
    syncContext();
    if(!automatic && r.pending[0]){
      const p=doc.positionAt(r.pending[0].start);
      editor.revealRange(new vscode.Range(p,p),vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    }
  }
  function current(id){
    const r=id?byId(id):reviews.get(vscode.window.activeTextEditor?.document.uri.toString());
    if(!r||r.busy)throw Error('Focus the file with the active inline review.');
    assertReviewable(r.job);
    return r;
  }
  function nearest(r,index){
    if(Number.isInteger(index))return r.pending.find(h=>h.index===index);
    const editor=visible(r.job);
    if(!editor)return r.pending[0];
    const cursor=editor.document.offsetAt(editor.selection.active);
    const dist=h=>Math.max(0,h.start-cursor,cursor-h.end);
    return r.pending.reduce((best,h)=>!best||dist(h)<dist(best)?h:best,null);
  }
  function revert(job,markRejected=true){
    const r=byId(job.id);
    if(r){clear(r);syncContext();}
    if(markRejected)return reject(job);
    getBridge().changed(job);
  }
  async function apply(job){
    const r=byId(job.id);
    if(!r)return accept(job);
    if(r.busy)return;
    if(r.states.every(s=>s==='reverted'))return revert(job);
    r.busy=true;
    try{await accept(job,r.slice,()=>byId(job.id)===r);}
    finally{r.busy=false;prune();paint();}
  }
  function update(r){
    recompute(r);
    if(!r.pending.length)return apply(r.job);
    getBridge().changed(r.job);
    paint();
  }
  function decide(id,index,state){
    const r=current(id),h=nearest(r,index);
    if(!h)return;
    r.states[h.index]=state;
    return update(r);
  }
  function step(id,index,delta){
    const r=current(id),editor=visible(r.job),h=nearest(r,index);
    if(!editor||!h)return;
    const next=r.pending[(r.pending.indexOf(h)+delta+r.pending.length)%r.pending.length];
    const p=editor.document.positionAt(next.start);
    editor.selection=new vscode.Selection(p,p);
    editor.revealRange(new vscode.Range(p,p),vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }
  register('inlineReview',async uri=>start(await pickJob(uri)));
  register('reopenHunk',(id,index)=>{
    const r=current(id);
    if(r.states[index]!=='kept')return;
    r.states[index]='pending';
    return update(r);
  });
  register('keepHunk',(id,index)=>decide(id,index,'kept'));
  register('undoHunk',(id,index)=>decide(id,index,'reverted'));
  register('nextHunk',(id,index)=>step(id,index,1));
  register('prevHunk',(id,index)=>step(id,index,-1));
  register('closeInline',id=>revert(current(id).job,false));
  register('rejectInline',id=>revert(current(id).job));
  register('applySelected',id=>apply(current(id).job));
  register('chooseChanges',async id=>{
    const r=current(id),doc=visible(r.job)?.document,pending=r.pending;
    if(!doc)return;
    const choices=pending.map(h=>({
      label:'Line '+(doc.positionAt(h.start).line+1)+' · '+(h.removed?h.added?'Replace':'Delete':'Insert'),
      description:h.removed.slice(0,140).replace(/\s+/g,' '),
      detail:h.added.slice(0,180).replace(/\s+/g,' '),index:h.index,picked:true
    }));
    const picked=await vscode.window.showQuickPick(choices,{canPickMany:true,title:'Select changes to keep'});
    if(!picked || byId(r.job.id)!==r || pending!==r.pending || r.busy)return;
    const keep=new Set(picked.map(c=>c.index));
    for(const h of pending)r.states[h.index]=keep.has(h.index)?'kept':'reverted';
    return update(r);
  });
  return {prune,start,apply,revert,has:id=>Boolean(byId(id)),expectedText};
}
module.exports={installInline};
