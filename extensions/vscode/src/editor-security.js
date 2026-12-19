'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { MAX_CONTEXT, MAX_TEXT, boundedText, assertFresh, replacementDocument } = require('./model');
const { assertWorkspacePath, assertSafeText, assertDistinctJobs } = require('./security');

function createEditorSecurity({vscode, attachments, promptViews, snapshots, changes, requireBridge, updateStatus, report, log, documentSnapshot, preview}) {
  const checkpoints=require('./checkpoints').createCheckpoints(vscode,assertFile,requireBridge,log);
  let draft = null;
  let batch = null;
  let reviewSequence = 0;
  function assertFile(uri, create = false, nested = false) {
    if (!vscode.workspace.isTrusted || uri.scheme !== 'file') throw new Error('Use a trusted, local workspace and a saved file. Remote and unsaved files are not supported.');
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (!folder || folder.uri.scheme !== 'file') throw new Error('Select a file inside the current workspace.');
    return assertWorkspacePath(folder.uri.fsPath, uri.fsPath, {create,nested});
  }
  function isAllowed(uri) { try { assertFile(uri); return true; } catch { return false; } }
  function validateRelativePath(root, filename, errText) {
    const folders = vscode.workspace.workspaceFolders;
    if (!root || folders?.length !== 1 || folders[0].uri.toString() !== root ||
        typeof filename !== 'string' || filename.length > 240 ||
        filename.split('/').some(part => !part || /[<>:"\\|?*\x00-\x1f\u202a-\u202e\u2066-\u2069]|[. ]$|^ |^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part))) {
      throw Error(errText);
    }
    const uri = vscode.Uri.joinPath(folders[0].uri, ...filename.split('/'));
    const canonicalPath = assertFile(uri, true, true);
    return { uri, canonicalPath };
  }
  function newTarget(root, filename) {
    const { uri, canonicalPath } = validateRelativePath(root, filename, 'Invalid new file path or workspace changed.');
    if (fs.lstatSync(canonicalPath,{throwIfNoEntry:false}) ||
        vscode.workspace.textDocuments?.some(doc=>doc.uri.toString()===uri.toString())) {
      throw Error('New file already exists or is open: '+filename);
    }
    return {createRoot:root, newFile:true, uri:uri.toString(), canonicalPath, filename,
      language:'text', fullText:'', selectedText:'', start:0, end:0, version:0, eol:'\n'};
  }
  function resolveAgentPath(root, filename) {
    const { uri, canonicalPath } = validateRelativePath(root, filename, 'Invalid workspace file path or workspace changed.');
    const stat = fs.lstatSync(canonicalPath, { throwIfNoEntry: false });
    if (stat) {
      if (!stat.isFile()) throw Error('Target path is not a regular file: ' + filename);
      if (stat.size > MAX_TEXT) throw Error('Target file exceeds 256 KiB: ' + filename);
      return { exists: true, uri, canonicalPath, filename, createRoot: root };
    }
    return { exists: false, target: newTarget(root, filename) };
  }
  function checkNew(job) {
    const target = newTarget(job.createRoot,job.filename);
    if (target.uri!==job.uri || target.canonicalPath!==job.canonicalPath) throw Error('New file path changed.');
    return target.canonicalPath;
  }
  function addCreation(edit,job) {
    checkNew(job);
    edit.createFile(vscode.Uri.parse(job.uri), {overwrite:false,ignoreIfExists:false,contents:Buffer.from(job.proposal.text)});
  }
  function assertNoDraft() { if (draft) throw new Error('Send or discard the existing prompt preview before capturing another request.'); }
  function attach(document, selection) {
    const canonicalPath=assertFile(document.uri);
    const text = boundedText(selection ? document.getText(selection) : document.getText(), 'Context attachment', MAX_CONTEXT);
    assertSafeText(text);
    const uri = document.uri.toString();
    if (!attachments.has(uri) && attachments.size >= 5) throw new Error('Attach at most five files. Clear context to start again.');
    attachments.set(uri, {uri, canonicalPath, filename:vscode.workspace.asRelativePath(document.uri), language:document.languageId, text});
    updateStatus();
    void vscode.window.showInformationMessage(`Gemini Edit: Attached ${vscode.workspace.asRelativePath(document.uri)} (${attachments.size}/5). Nothing has been sent.`);
  }
  async function pickContext() {
    assertNoDraft();
    const candidates = await vscode.workspace.findFiles('**/*','**/{.git,.ssh,.aws,.gnupg,.kube,.vscode,node_modules,dist,build,.venv}/**',500);
    const allowed = candidates.filter(uri => isAllowed(uri));
    const selected = await vscode.window.showQuickPick(allowed.map(uri=>({label:vscode.workspace.asRelativePath(uri),description:'@file',uri})), {canPickMany:true, title:'Gemini Edit: Attach workspace files (max 5)', placeHolder:'Select read-only context; filter by filename'});
    if (!selected?.length) return;
    if (new Set([...attachments.keys(), ...selected.map(x=>x.uri.toString())]).size>5) throw new Error('At most five attachments are supported.');
    const docs=[];
    for(const item of selected) {
      assertFile(item.uri);
      // Size check before opening large local files. Unsaved editor text is checked again.
      if(fs.statSync(assertFile(item.uri)).size>MAX_CONTEXT) throw new Error('Context attachment exceeds 128 KiB: '+item.label);
      const doc=await vscode.workspace.openTextDocument(item.uri);
      assertSafeText(boundedText(doc.getText(),'Context attachment',MAX_CONTEXT));
      docs.push(doc);
    }
    for(const doc of docs) attach(doc,null);
  }
  function validateDraft(job) {
    const targetPath=assertFile(vscode.Uri.parse(job.uri));
    if(job.canonicalPath && targetPath!==job.canonicalPath)throw new Error('Target path changed. Capture the request again.');
    for(const item of job.attachments || []) {
      if (!item.uri) throw new Error('Attachment has no workspace identity. Reattach it.');
      const attachmentPath=assertFile(vscode.Uri.parse(item.uri));
      if(item.canonicalPath && attachmentPath!==item.canonicalPath)throw new Error('Attachment path changed. Reattach it.');
    }
    assertSafeText(job.prompt);
  }
  function clearDraft(item) {
    if (draft !== item) return;
    draft = null;
    promptViews.delete(item.uri.toString());
    changes.fire(item.uri);
  }
  async function stageDraft(job) {
    assertNoDraft();
    validateDraft(job);
    const target = vscode.Uri.parse(job.uri);
    const uri = vscode.Uri.from({scheme:'gemini-edit',path:`/prompt/${path.basename(target.fsPath)}.md`,query:`id=${job.id}`});
    const item = {job,uri}; draft=item;
    promptViews.set(uri.toString(),job.prompt);
    try {
      const doc = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(doc,{preview:false});
    } catch(error) { clearDraft(item); throw error; }
    void vscode.window.showInformationMessage('Gemini Edit: Review this exact prompt. Send only if its contents may leave your computer.', 'Send reviewed prompt','Discard').then(choice=>{
      if(choice==='Send reviewed prompt') return sendDraft(item);
      if(choice==='Discard') clearDraft(item);
    }).catch(report);
    return job.id;
  }
  function activeDraft() {
    if(!draft) throw new Error('No pending prompt preview.');
    const uri=vscode.window.activeTextEditor?.document.uri;
    if(!uri || uri.toString()!==draft.uri.toString()) throw new Error('Focus the prompt preview before sending.');
    return draft;
  }
  async function sendDraft(item) {
    if(draft!==item) throw new Error('This prompt was already sent or discarded.');
    if(item.sending) throw new Error('This prompt is already being processed.');
    item.sending=true;
    try {
      validateDraft(item.job);
      const doc=await vscode.workspace.openTextDocument(vscode.Uri.parse(item.job.uri));
      if(draft!==item) throw new Error('This prompt was discarded.');
      assertFresh(item.job,documentSnapshot(doc));
      validateDraft(item.job);
      const bridge=requireBridge();
      bridge.add(item.job);
      clearDraft(item);
      if(vscode.workspace.getConfiguration('geminiEdit').get('clearContextAfterSend',true)) {
        // Do not drop a new attachment added while the preview was open.
        for (const sent of item.job.attachments || []) {
          const current=attachments.get(sent.uri);
          if(current && current.text===sent.text && current.canonicalPath===sent.canonicalPath) attachments.delete(sent.uri);
        }
      }
      updateStatus();
      await vscode.window.showTextDocument(doc,{preview:false});
      void vscode.window.showInformationMessage('Gemini Edit: Reviewed prompt queued. Chrome can send in the background after pairing.');
    } finally {item.sending=false;}
  }
  function sendActiveDraft() {return sendDraft(activeDraft());}
  function discardActiveDraft() {if(!draft) throw new Error('No pending prompt preview.'); clearDraft(draft);}
  async function reviewPendingPrompt() {
    if(!draft) throw new Error('No pending prompt preview.');
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(draft.uri),{preview:false});
  }
  function checkBatch(bridge,jobs) {
    assertDistinctJobs(jobs);
    if(jobs.some(job=>job.inlineReview))throw Error('Finish or close inline review before applying a batch.');
    if(requireBridge()!==bridge || jobs.some(job=>bridge.jobs.get(job.id)!==job))throw new Error('A proposal is no longer available.');
  }
  async function reviewBatch(preselected = null) {
    const sequence=++reviewSequence;
    batch=null;
    const bridge=requireBridge();
    const pending=[...bridge.jobs.values()].filter(job=>job.status==='review');
    if(!pending.length) throw new Error('No pending proposals to review.');
    let jobs=preselected;
    if(!jobs){
      const choices=await vscode.window.showQuickPick(pending.map(job=>({label:job.filename,description:job.instruction,job})),{canPickMany:true,title:'Gemini Edit: Review multiple files',placeHolder:'Select at most one proposal for each file'});
      if(!choices?.length) return;
      jobs=choices.map(choice=>choice.job);
    }
    function checkCurrent() {
      if(sequence!==reviewSequence) throw new Error('A newer batch review has started.');
      checkBatch(bridge,jobs);
    }
    // Opening a diff can yield to another review, rejection or history clear.
    checkCurrent();
    for(const job of jobs) { await preview(job,false); checkCurrent(); }
    batch={jobs,bridge};
    void vscode.window.showInformationMessage('Gemini Edit: Inspect every diff, then run Apply Reviewed Batch. No file has changed.');
  }
  async function applyBatch(expectedParentId = null) {
    if(!batch) throw new Error('Use Review Multiple Pending Files first.');
    const captured=batch;
    const {jobs,bridge}=captured;
    if(expectedParentId && jobs.some(job=>job.agentParentId!==expectedParentId))throw new Error('Review this agent group before applying it.');
    checkBatch(bridge,jobs);
    const confirm=await vscode.window.showWarningMessage(`Apply ${jobs.length} reviewed file edit(s)?`,{modal:true,detail:jobs.map(j=>(j.newFile?'Create on disk: ':'Edit: ')+j.filename).join('\n')},'Apply reviewed files');
    if(confirm!=='Apply reviewed files') return;
    if(batch!==captured) throw new Error('Batch selection changed. Review again.');
    checkBatch(bridge,jobs);
    const records=[];const paths=new Set();
    for(const job of jobs) {
      const uri=vscode.Uri.parse(job.uri);
      const canonical=job.newFile?checkNew(job):assertFile(uri); const key=process.platform==='win32'?canonical.toLowerCase():canonical;
      if(job.canonicalPath && job.canonicalPath!==canonical)throw new Error('An agent file path changed. Review again.');
      if(paths.has(key)) throw new Error('Two proposals resolve to the same file.'); paths.add(key);
      const document=job.newFile?null:await vscode.workspace.openTextDocument(uri);
      records.push({job,document,canonical});
    }
    // No awaits between final freshness checks and dispatch.
    checkBatch(bridge,jobs);
    const edit=new vscode.WorkspaceEdit();
    for(const record of records) {
      const {job,document,canonical}=record;
      if(job.newFile){addCreation(edit,job);continue;}
      if(document.isClosed || assertFile(document.uri)!==canonical) throw new Error('A target path changed. Review again.');
      assertFresh(job,documentSnapshot(document));
      record.replacement=replacementDocument(job,job.proposal.text);
      const text=record.replacement.slice(job.start,record.replacement.length-(job.fullText.length-job.end));
      edit.replace(document.uri,new vscode.Range(document.positionAt(job.start),document.positionAt(job.end)),text);
    }
    if(batch!==captured) throw new Error('Batch selection changed. Review again.');
    batch=null;
    for(const {job} of records) {job.status='applying';bridge.changed(job);}
    try {
      if(!await vscode.workspace.applyEdit(edit,{isRefactoring:true})) throw new Error('VS Code rejected the batch edit.');
      checkpoints.record(records);
      for(const {job,document,replacement} of records) {
        job.continuation=document && document.getText()===replacement?{uri:job.uri,fullText:replacement,version:document.version,start:job.start,end:job.start+replacement.length-(job.fullText.length-(job.end-job.start))}:null;
        job.status='applied';bridge.changed(job);
      }
      void vscode.window.showInformationMessage(`Gemini Edit: Applied ${records.length} reviewed edits. Review before saving or running code.`);
    } catch(error) {
      for(const {job} of records) if(job.status==='applying'){job.status='stale';job.error=error.message;bridge.changed(job);}
      throw error;
    }
  }
  function forgetJobs(ids) {
    const removed=checkpoints.snapshotIds();
    checkpoints.forget(ids);
    for(const id of checkpoints.snapshotIds())removed.delete(id);
    if(batch?.jobs.some(job=>ids.has(job.id)))batch=null;
    for(const key of snapshots.keys()) {
      const uri=vscode.Uri.parse(key);
      const id=new URLSearchParams(uri.query).get('id');
      if(ids.has(id)||removed.has(id)) {snapshots.delete(key);changes.fire(uri);}
    }
  }
  async function createFile() {
    if(!vscode.workspace.isTrusted) throw new Error('Open a trusted local workspace first.');
    const folder=vscode.workspace.workspaceFolders?.find(item=>item.uri.scheme==='file');
    if(!folder) throw new Error('Open a local workspace first.');
    const uri=await vscode.window.showSaveDialog({defaultUri:vscode.Uri.joinPath(folder.uri,'new-file.txt'),saveLabel:'Create empty file'});
    if(!uri) return;
    const canonical=assertFile(uri,true);
    const approved=await vscode.window.showWarningMessage('Create this empty workspace file?',{modal:true,detail:vscode.workspace.asRelativePath(uri)},'Create file');
    if(approved!=='Create file') return;
    if(assertFile(uri,true)!==canonical) throw new Error('Target path changed. Try again.');
    // Exclusive create: never overwrite an existing file or link.
    await fs.promises.writeFile(canonical,'',{flag:'wx'});
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
  }
  return {checkpoints,assertFile,newTarget,resolveAgentPath,checkNew,addCreation,isAllowed,assertNoDraft,attach,pickContext,stageDraft,sendActiveDraft,discardActiveDraft,reviewPendingPrompt,reviewBatch,applyBatch,forgetJobs,createFile};
}
module.exports={createEditorSecurity};
