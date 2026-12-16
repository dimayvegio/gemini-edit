'use strict';
const {assertFresh,replacementDocument}=require('./model');

async function acceptGroup(parentJob,childJobs,automatic,services){
  const {vscode,bridge,security,inline,chat,assertReviewable,documentSnapshot,snapshotDiagnostics,schedulePostEditCheck}=services;
  if(automatic && (!parentJob.autoAccept || !chat.isAutoAccept()))return 0;
  const pending = (childJobs || []).filter(c => c && c.status === 'review');
  if (!pending.length) return 0;
  const preErrors = snapshotDiagnostics(pending.map(c => c.uri));
  const records = [];
  const seenPaths = new Set();
  for (const child of pending) {
    try {
      assertReviewable(child);
      const uri = vscode.Uri.parse(child.uri);
      const canonical = child.newFile ? security.checkNew(child) : security.assertFile(uri);
      const key = process.platform === 'win32' ? canonical.toLowerCase() : canonical;
      if (seenPaths.has(key)) throw new Error('Two proposals target the same file.');
      seenPaths.add(key);
      if (child.newFile) {
        records.push({ job: child, document: null });
        continue;
      }
      const document = await vscode.workspace.openTextDocument(uri);
      assertReviewable(child);
      assertFresh(child, documentSnapshot(document));
      const reviewText = inline.expectedText(child.id);
      records.push({ job: child, document, replacement: reviewText ?? replacementDocument(child, child.proposal.text), reviewText });
    } catch (error) {
      if (child.status === 'review') { child.status = 'stale'; child.error = error.message; bridge.changed(child); }
      throw new Error(`Cannot apply batch: ${child.filename} changed (${error.message}). No files were modified.`);
    }
  }
  // Opening a later file can invalidate an earlier snapshot. Recheck everything
  // synchronously before dispatch, including decisions made while we waited.
  if (automatic && (!parentJob.autoAccept || !chat.isAutoAccept())) return 0;
  if (bridge.jobs.get(parentJob.id) !== parentJob) throw Error('Agent turn changed.');
  const edit = new vscode.WorkspaceEdit();
  for (const {job: child, document, replacement, reviewText} of records) {
    assertReviewable(child);
    if (!child.newFile) {
      if (document.isClosed || inline.expectedText(child.id) !== reviewText) throw Error('Review changed. Check the proposals again.');
      assertFresh(child, documentSnapshot(document));
    }
    if (child.newFile) security.addCreation(edit, child);
    else edit.replace(document.uri, new vscode.Range(document.positionAt(child.start), document.positionAt(child.end)), replacement.slice(child.start, replacement.length - (child.fullText.length - child.end)));
  }
  for (const { job: child } of records) { child.status = 'applying'; bridge.changed(child); }
  try {
    if (!await vscode.workspace.applyEdit(edit, { isRefactoring: true })) {
      throw new Error('VS Code could not apply the batch edit.');
    }
    security.checkpoints.record(records);
    const autoSave = vscode.workspace.getConfiguration('geminiEdit').get('autoSaveAppliedEdits', false);
    for (const { job: child, document, replacement } of records) {
      if (!child.newFile && document) {
        const insertedLength = replacement.length - (child.fullText.length - (child.end - child.start));
        child.continuation = document.getText() === replacement ? {
          uri: child.uri, fullText: replacement, version: document.version,
          start: child.start, end: child.start + insertedLength
        } : null;
        if (autoSave && child.continuation && document.isDirty) await document.save?.();
      }
      child.status = 'applied';
      bridge.changed(child);
    }
    if (parentJob) schedulePostEditCheck(parentJob, records.map(r => r.job), preErrors);
    return records.length;
  } catch (error) {
    for (const { job: child } of records) {
      if (child.status === 'applying') { child.status = 'stale'; child.error = error.message; bridge.changed(child); }
    }
    throw error;
  }
}
module.exports={acceptGroup};
