'use strict';
const {diffHunks,combine}=require('./hunks');
const {assertFresh,replacementDocument}=require('./model');

function installInline({vscode,context,register,pickJob,assertReviewable,documentSnapshot,accept,reject,getBridge}) {
  const reviews=new Map();
  const refresh=new vscode.EventEmitter();
  const removal=vscode.window.createTextEditorDecorationType({
    backgroundColor:new vscode.ThemeColor('diffEditor.removedTextBackground')
  });
  const addition=vscode.window.createTextEditorDecorationType({
    after:{backgroundColor:new vscode.ThemeColor('diffEditor.insertedTextBackground'),margin:'0 0 0 2em'}
  });
  const range=(doc,job,h)=>new vscode.Range(doc.positionAt(job.start+h.start),doc.positionAt(job.start+h.end));
  function paint(){
    for(const editor of vscode.window.visibleTextEditors){
      const doc=editor.document,review=reviews.get(doc.uri.toString());
      const red=[],green=[];
      if(review && review.job.version===doc.version){
        const {job,hunks,kept}=review;
        for(const [index,h] of hunks.entries()){
          if(!kept.has(index))continue;
          const span=range(doc,job,h);
          const hover=new vscode.MarkdownString();
          if(h.removed)hover.appendText('Remove\n').appendCodeblock(h.removed,doc.languageId);
          if(h.added)hover.appendText('Insert\n').appendCodeblock(h.added,doc.languageId);
          if(h.removed)red.push({range:span,hoverMessage:hover});
          const text=h.added.replace(/\r?\n/g,' ↵ ').replace(/\t/g,'    ');
          const summary=text?'＋ '+text.slice(0,140)+(text.length>140?'…':''):'− Delete';
          green.push({range:new vscode.Range(span.start,span.start),hoverMessage:hover,
            renderOptions:{after:{contentText:summary}}});
        }
      }
      editor.setDecorations(removal,red);
      editor.setDecorations(addition,green);
    }
    refresh.fire();
  }
  function clear(review){
    delete review.job.inlineReview;
    delete review.job.partialReview;
    reviews.delete(review.job.uri);
  }
  function prune(){
    let changed=false;
    for(const review of reviews.values()){
      const job=review.job;
      if(job.status!=='review'||getBridge()?.jobs.get(job.id)!==job){clear(review);changed=true;}
    }
    if(changed)paint();
  }
  const provider=vscode.languages.registerCodeLensProvider({scheme:'file'},{
    onDidChangeCodeLenses:refresh.event,
    provideCodeLenses(doc){
      const review=reviews.get(doc.uri.toString());
      if(!review || review.job.version!==doc.version)return [];
      const {job,hunks,kept}=review;
      const lenses=[];
      for(const [index,h] of hunks.entries()){
        const pos=range(doc,job,h).start;
        const lens=(title,command)=>lenses.push(new vscode.CodeLens(new vscode.Range(pos,pos),
          {title,command:'geminiEdit.'+command,arguments:[job.id,index]}));
        if(hunks.length>1)lens((kept.has(index)?'Skip ':'Include ')+(index+1)+'/'+hunks.length,'toggleChange');
        if(kept.size)lens(hunks.length===1?'$(check) Accept':'$(check) Apply '+kept.size+' selected','applySelected');
        lens(hunks.length===1?'$(close) Reject':'$(close) Reject all','rejectInline');
        lens('Hide','closeInline');
      }
      return lenses;
    }
  });
  context.subscriptions.push(provider,refresh,removal,addition,vscode.window.onDidChangeVisibleTextEditors(paint));
  async function start(job,automatic=false){
    if(!job)return;
    const visible=()=>vscode.window.visibleTextEditors.find(e=>e.document.uri.toString()===job.uri);
    if(automatic && (!visible() || reviews.has(job.uri)))return;
    assertReviewable(job);
    if(job.newFile)throw Error('Review a new file as a whole in the diff editor.');
    const doc=await vscode.workspace.openTextDocument(vscode.Uri.parse(job.uri));
    assertReviewable(job);
    assertFresh(job,documentSnapshot(doc));
    let review=reviews.get(job.uri);
    if(review && review.job!==job)throw Error('Finish the existing inline review for this file first.');
    if(!review){
      const full=replacementDocument(job,job.proposal.text);
      const before=job.fullText.slice(job.start,job.end);
      const after=full.slice(job.start,full.length-(job.fullText.length-job.end));
      const hunks=diffHunks(before,after);
      if(!hunks.length)return vscode.window.showInformationMessage('Gemini Edit: No changes in this proposal.');
      review={job,before,hunks,kept:new Set(hunks.keys())};
      reviews.set(job.uri,review);
      job.inlineReview=true;
    }
    try {
      const editor=automatic?visible():await vscode.window.showTextDocument(doc,{
        preview:false,viewColumn:visible()?.viewColumn||vscode.ViewColumn.One
      });
      if(!editor){clear(review);return;}
      assertReviewable(job);
      assertFresh(job,documentSnapshot(doc));
      paint();
      if(!automatic)editor.revealRange(range(doc,job,review.hunks[0]),vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    }catch(e){if(reviews.get(job.uri)===review)clear(review);paint();throw e;}
  }
  register('inlineReview',async uri=>start(await pickJob(uri)));
  function current(id){
    const review=reviews.get(vscode.window.activeTextEditor?.document.uri.toString());
    if(!review || (id && typeof id==='string' && review.job.id!==id))throw Error('Focus the source file with the current inline review.');
    assertReviewable(review.job);
    return review;
  }
  register('toggleChange',(id,index)=>{
    const {kept,hunks,job}=current(id);
    if(!Number.isInteger(index)||!hunks[index])return;
    if(kept.has(index))kept.delete(index);else kept.add(index);
    job.partialReview=kept.size!==hunks.length;
    getBridge().changed(job);
    paint();
  });
  register('closeInline',id=>{const review=current(id);clear(review);paint();getBridge().changed(review.job);});
  register('chooseChanges',async id=>{
    const review=current(id);
    const doc=vscode.window.activeTextEditor.document;
    const {job,hunks,kept}=review;
    const choices=hunks.map((h,index)=>({
      label:'Line '+(doc.positionAt(job.start+h.start).line+1)+' · '+(h.removed?h.added?'Replace':'Delete':'Insert'),
      description:h.removed.slice(0,140).replace(/\s+/g,' '),
      detail:h.added.slice(0,180).replace(/\s+/g,' '),
      index,picked:kept.has(index)
    }));
    const picked=await vscode.window.showQuickPick(choices,{canPickMany:true,title:'Select changes to keep, then use Apply Selected Changes'});
    if(!picked || current(job.id)!==review)return;
    review.kept=new Set(picked.map(item=>item.index));
    job.partialReview=review.kept.size!==hunks.length;
    getBridge().changed(job);
    paint();
  });
  register('rejectInline',id=>reject(current(id).job));
  async function apply(job){
    const review=reviews.get(job.uri);
    if(review?.job!==job)return accept(job);
    const {before,hunks,kept}=review;
    if(!kept.size)return reject(job);
    const value=combine(before,hunks,kept);
    await accept(job,value,()=>reviews.get(job.uri)===review && combine(before,hunks,review.kept)===value);
  }
  register('applySelected',id=>apply(current(id).job));
  return {prune,start,apply};
}
module.exports={installInline};
