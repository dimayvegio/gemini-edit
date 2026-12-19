'use strict';

const vscode = require('vscode');
const { freshToken } = require('./auth');
const { createEditorSecurity } = require('./editor-security');
const { createChatPanel } = require('./chat-panel');
const { Bridge } = require('./bridge');
const { registerCodeActions } = require('./code-actions');
const { makeJob, replacementDocument, assertFresh, boundedText, publicJob, TERMINAL, continuationSnapshot } = require('./model');
const { errorCounts, diffErrors } = require('./diagnostics-diff');

const {openStorage,restore}=require('./storage');
let flush;
async function activate(context) {
  const output = vscode.window.createOutputChannel('Gemini Edit');
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  const snapshots = new Map();
  const attachments = new Map();
  const promptViews = new Map();
  let nextImportTarget = null;
  const changes = new vscode.EventEmitter();
  const provider = vscode.workspace.registerTextDocumentContentProvider('gemini-edit', {
    onDidChange: changes.event,
    provideTextDocumentContent: (uri) => promptViews.get(uri.toString()) ?? snapshots.get(uri.toString()) ?? ''
  });
  context.subscriptions.push(output, status, changes, provider);
  let storage;
  try { storage=await openStorage(context,report); }
  catch { report(Error('Workspace storage unavailable. Pairing and chat history are temporary.')); }
  flush=()=>Promise.all([storage?.flush(),bridge?.revocation,security.checkpoints.flush()]);
  const preferred=vscode.workspace.getConfiguration('geminiEdit').get('port',17373);
  const saved=storage?.pair;
  const token=saved?.token||freshToken();

  let bridge;
  function report(error) {
    output.appendLine(error.stack || error.message || String(error));
    void vscode.window.showErrorMessage(`Gemini Edit: ${error.message || error}`);
  }
  function requireBridge() {
    if (!bridge?.port) throw new Error('The local bridge is unavailable. Check the Gemini Edit output channel and reload this window.');
    return bridge;
  }
  function updateStatus(changedJob) {
    inline.prune();
    if (changedJob?.status === 'review' && changedJob.proposal) {
      const {proposed} = previewUris(changedJob);
      const key = proposed.toString();
      if (snapshots.has(key)) {
        const text = inline.expectedText(changedJob.id) ?? replacementDocument(changedJob, changedJob.proposal.text);
        if (text !== snapshots.get(key)) {
          snapshots.set(key, text);
          changes.fire(proposed);
        }
      }
    }
    const jobs = bridge ? [...bridge.jobs.values()].filter((job) => !TERMINAL.has(job.status)) : [];
    const connected = bridge && Date.now() - bridge.lastSeen < 8000;
    status.text = `$(sparkle) Gemini${jobs.length ? ` · ${jobs.length}` : ''}${connected ? ' $(plug)' : ''}`;
    status.tooltip = bridge?.port ? `Gemini Edit · ${connected ? 'Chrome connected' : 'Pair Chrome once to connect'}\n${attachments.size} context attachment(s) · local port ${bridge.port}` : 'Gemini Edit: bridge unavailable';
    status.command = 'geminiEdit.requests';
    status.show();
    // Eviction can also happen on chat completion or a browser import.
    const retained=snapshots.size?security.checkpoints.snapshotIds():null;
    for (const key of snapshots.keys()) {
      const id = new URLSearchParams(vscode.Uri.parse(key).query).get('id');
      if (!bridge.jobs.has(id) && !retained.has(id)) snapshots.delete(key);
    }
    chat.render();
  }
  let inline = null;
  const security = createEditorSecurity({ vscode, attachments, promptViews, snapshots, changes, requireBridge, updateStatus, report, log: msg => output.appendLine(msg), documentSnapshot, preview });
  const chat = createChatPanel({ storage, workspaceState:context.workspaceState, vscode, security, requireBridge, captureTarget, documentSnapshot, preview,
    reviewInline:job=>inline.start(job),acceptProposal:job=>inline.apply(job),acceptGroup:(parent,children)=>acceptGroup(parent,children),openMultiDiff:children=>openMultiDiff(children),viewAppliedDiff:job=>viewAppliedDiff(job),rejectProposal:reject, report });
  context.subscriptions.push({dispose:chat.dispose});

  function documentSnapshot(document) {
    return { uri: document.uri.toString(), version: document.version, text: document.getText() };
  }
  function previewUris(job) {
    const filename = job.filename.split(/[\\/]/).pop() || 'code.txt';
    return {
      original: vscode.Uri.from({ scheme: 'gemini-edit', path: `/original/${filename}`, query: `id=${job.id}&side=original` }),
      proposed: vscode.Uri.from({ scheme: 'gemini-edit', path: `/proposed/${filename}`, query: `id=${job.id}&side=proposed` })
    };
  }
  function assertEditTarget(job) {
    if (job.newFile) return security.checkNew(job);
    const canonical = security.assertFile(vscode.Uri.parse(job.uri));
    if (job.canonicalPath && job.canonicalPath !== canonical) throw new Error('Target file path changed. Capture the request again.');
  }
  function assertReviewable(job) {
    if (!job || bridge.jobs.get(job.id) !== job || job.status !== 'review' || !job.proposal) throw new Error('This proposal is no longer available. Open Gemini Edit: Show Requests.');
    assertEditTarget(job);
  }
  async function preview(job, notify = true) {
    assertReviewable(job);
    if (!job.newFile) {
      const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(job.uri));
      assertReviewable(job);
      assertFresh(job, documentSnapshot(document));
    }
    const uris = previewUris(job);
    snapshots.set(uris.original.toString(), job.fullText);
    snapshots.set(uris.proposed.toString(), inline.expectedText(job.id) ?? replacementDocument(job, job.proposal.text));
    changes.fire(uris.proposed);
    await vscode.commands.executeCommand('vscode.diff', uris.original, uris.proposed, `Gemini Edit: ${job.newFile?'[New] ':''}${job.filename}${job.selectionOnly?" · L"+job.lines:""}`, { preview: false });
    if (notify && bridge.jobs.get(job.id)===job && job.status==='review') {
      void vscode.window.showInformationMessage('Gemini Edit: Review the diff, then accept or reject the edit.', 'Accept', 'Reject').then((choice) => {
        if (choice === 'Accept') return inline.apply(job);
        if (choice === 'Reject') return reject(job);
      }).catch(report);
    }
  }
  const autoApplied = new WeakSet();
  const diagTimers = new Set();
  context.subscriptions.push({ dispose: () => { for (const d of diagTimers) { clearTimeout(d); d?.dispose?.(); } diagTimers.clear(); } });
  function snapshotDiagnostics(uris) {
    const map = new Map();
    if (!vscode.languages?.getDiagnostics) return map;
    for (const u of uris) {
      if (!u) continue;
      try {
        map.set(u, errorCounts(vscode.languages.getDiagnostics(vscode.Uri.parse(u)) || []));
      } catch {}
    }
    return map;
  }
  function schedulePostEditCheck(parentJob, appliedChildren, preErrors) {
    if (!parentJob || !vscode.languages?.getDiagnostics || !appliedChildren.length) return;
    const watched = new Set(appliedChildren.map(c => c.uri).filter(Boolean));
    let debounceTimer = null, maxTimer = null, sub = null, finished = false;
    const cleanup = () => {
      if (debounceTimer) { clearTimeout(debounceTimer); diagTimers.delete(debounceTimer); debounceTimer = null; }
      if (maxTimer) { clearTimeout(maxTimer); diagTimers.delete(maxTimer); maxTimer = null; }
      if (sub) { try { sub.dispose(); } catch {} diagTimers.delete(sub); sub = null; }
    };
    const evaluate = () => {
      if (finished) return;
      finished = true;
      cleanup();
      if (bridge?.jobs.get(parentJob.id) !== parentJob) return;
      const existing = Array.isArray(parentJob.postEditErrors) ? parentJob.postEditErrors : [];
      const seen = new Set(existing.map(e => `${e.uri}:${e.line}:${e.message}`));
      const combined = [...existing];
      for (const child of appliedChildren) {
        if (combined.length >= 15) break;
        try {
          const uri = vscode.Uri.parse(child.uri);
          const prev = preErrors.get(child.uri) || new Map();
          const nowList = vscode.languages.getDiagnostics(uri) || [];
          for (const err of diffErrors(prev, nowList, 15 - combined.length)) {
            const dedup = `${child.uri}:${err.line}:${err.message}`;
            if (seen.has(dedup)) continue;
            seen.add(dedup);
            combined.push({ uri: child.uri, filename: child.filename, line: err.line, message: err.message });
            if (combined.length >= 15) break;
          }
        } catch {}
      }
      if (combined.length > existing.length) {
        parentJob.postEditErrors = combined;
        bridge.changed(parentJob);
      }
    };
    const arm = (delayMs) => {
      if (finished) return;
      if (debounceTimer) { clearTimeout(debounceTimer); diagTimers.delete(debounceTimer); }
      debounceTimer = setTimeout(evaluate, delayMs);
      debounceTimer.unref?.();
      diagTimers.add(debounceTimer);
    };
    arm(1500);
    maxTimer = setTimeout(evaluate, 6000);
    maxTimer.unref?.();
    diagTimers.add(maxTimer);
    if (typeof vscode.languages.onDidChangeDiagnostics === 'function') {
      sub = vscode.languages.onDidChangeDiagnostics((e) => {
        if (finished) return;
        if (e?.uris?.some(u => watched.has(u?.toString?.()))) arm(800);
      });
      if (sub) diagTimers.add(sub);
    }
  }
  async function accept(job,selected,stillCurrent) {
    assertReviewable(job);
    if (job.newFile) {
      const edit = new vscode.WorkspaceEdit();
      security.addCreation(edit,job);
      job.status='applying';
      bridge.changed(job);
      try {
        if (!await vscode.workspace.applyEdit(edit)) throw Error('VS Code could not create the file.');
        security.checkpoints.record([{job}]);
        job.status='applied';
      } catch(error) {
        job.status='stale';
        job.error=error.message;
        throw error;
      } finally { bridge.changed(job); }
      if(job.agentParentId){
        const parent = bridge.jobs.get(job.agentParentId);
        if (parent && !autoApplied.has(parent)) schedulePostEditCheck(parent, [job], new Map());
        return;
      }
      await vscode.window.showTextDocument(vscode.Uri.parse(job.uri),{preview:false});
      return;
    }
    const preErrors = job.agentParentId ? snapshotDiagnostics([job.uri]) : new Map();
    const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(job.uri));
    assertReviewable(job);
    try { assertFresh(job, documentSnapshot(document)); }
    catch (error) { job.status = 'stale'; job.error = error.message; bridge.changed(job); throw error; }
    if(stillCurrent ? !stillCurrent() : job.inlineReview) throw Error('Use Apply selected in the current inline review, or close it first.');
    const replacement = replacementDocument(job, selected ?? job.proposal.text);
    const edit = new vscode.WorkspaceEdit();
    edit.replace(document.uri, new vscode.Range(document.positionAt(job.start), document.positionAt(job.end)), replacement.slice(job.start, replacement.length - (job.fullText.length - job.end)));
    job.status = 'applying';
    bridge.changed(job);
    try {
      const applied = await vscode.workspace.applyEdit(edit, { isRefactoring: true });
      if (!applied) throw new Error('VS Code could not apply the edit.');
      security.checkpoints.record([{job,replacement}]);
      const insertedLength = replacement.length - (job.fullText.length - (job.end - job.start));
      job.continuation = document.getText() === replacement ? {
        uri: job.uri, fullText: replacement, version: document.version,
        start: job.start, end: job.start + insertedLength
      } : null;
      job.status = 'applied';
      if (job.agentParentId && job.continuation && vscode.workspace.getConfiguration('geminiEdit').get('autoSaveAppliedEdits', false) && document.isDirty) {
        await document.save?.();
      }
      bridge.changed(job);
      if (job.agentParentId) {
        const parent = bridge.jobs.get(job.agentParentId);
        if (parent && !autoApplied.has(parent)) schedulePostEditCheck(parent, [job], preErrors);
        return;
      }
      await vscode.window.showTextDocument(document, { preview: false });
      void vscode.window.showInformationMessage('Gemini Edit: Applied. Use Undo to revert. The file has not been saved automatically.');
    } catch (error) {
      if (job.status === 'applying') { job.status = 'stale'; job.error = error.message; bridge.changed(job); }
      throw error;
    }
  }
  async function viewAppliedDiff(job) {
    if (!job || typeof job.fullText !== 'string' || !job.uri) {
      throw new Error('Original snapshot is no longer available for this file.');
    }
    const uris = previewUris(job);
    snapshots.set(uris.original.toString(), job.fullText);
    changes.fire(uris.original);
    let rightUri = vscode.Uri.parse(job.uri);
    if (job.checkpoint || job.status !== 'applied') {
      const text = job.appliedText ?? (job.proposal ? replacementDocument(job, job.proposal.text) : job.fullText);
      snapshots.set(uris.proposed.toString(), text);
      changes.fire(uris.proposed);
      rightUri = uris.proposed;
    }
    await vscode.commands.executeCommand('vscode.diff', uris.original, rightUri, `Gemini Edit: ${job.filename} (Before ↔ Applied)`, { preview: false });
  }
  async function openMultiDiff(childJobs) {
    const all = (childJobs || []).filter(Boolean);
    const rev = all.filter(c => c.status === 'review');
    const targets = rev.length ? rev : all.filter(c => c.status === 'applied' && typeof c.fullText === 'string' && c.uri);
    if (!targets.length) throw new Error('No proposals available to compare.');
    const resources = [];
    for (const child of targets) {
      const fileUri = vscode.Uri.parse(child.uri);
      const uris = previewUris(child);
      if (child.status === 'review') {
        assertReviewable(child);
        if (!child.newFile) {
          const doc = await vscode.workspace.openTextDocument(fileUri);
          assertReviewable(child);
          assertFresh(child, documentSnapshot(doc));
        }
        snapshots.set(uris.original.toString(), child.fullText);
        const proposed = inline?.has?.(child.id) ? inline.expectedText(child.id) : replacementDocument(child, child.proposal.text);
        snapshots.set(uris.proposed.toString(), proposed);
        changes.fire(uris.original);
        changes.fire(uris.proposed);
        resources.push([fileUri, uris.original, uris.proposed]);
      } else {
        snapshots.set(uris.original.toString(), child.fullText);
        changes.fire(uris.original);
        if(child.checkpoint){
          snapshots.set(uris.proposed.toString(),child.appliedText);
          changes.fire(uris.proposed);
        }
        resources.push([fileUri, uris.original, child.checkpoint?uris.proposed:fileUri]);
      }
    }
    try {
      await vscode.commands.executeCommand('vscode.changes', `Gemini Edit: ${resources.length} changed file(s)`, resources);
    } catch {
      for (const child of targets) {
        if (child.status === 'review') await preview(child, false);
        else await viewAppliedDiff(child);
      }
    }
  }
  function acceptGroup(parentJob, childJobs, automatic = false) {
    return require('./agent-batch').acceptGroup(parentJob, childJobs, automatic, {
      vscode, bridge, security, inline, chat, assertReviewable, documentSnapshot, snapshotDiagnostics, schedulePostEditCheck
    });
  }
  function reject(job) {
    if (!job || job.status !== 'review') throw new Error('This proposal is no longer available.');
    if (inline?.has?.(job.id)) return inline.revert(job, true);
    job.status = 'rejected';
    bridge.changed(job);
  }
  async function pickJob(uri, statuses = ['review']) {
    requireBridge();
    const candidateUri = uri instanceof vscode.Uri ? uri : vscode.window.activeTextEditor?.document.uri;
    if (candidateUri?.scheme === 'gemini-edit') {
      const job = bridge.jobs.get(new URLSearchParams(candidateUri.query).get('id'));
      if (job && statuses.includes(job.status)) return job;
      throw new Error('This diff is no longer an active proposal. Open Gemini Edit: Show Requests.');
    }
    const jobs = [...bridge.jobs.values()].filter((job) => statuses.includes(job.status));
    if (!jobs.length) throw new Error('There are no matching proposals.');
    if (jobs.length === 1) return jobs[0];
    const picked = await vscode.window.showQuickPick(jobs.map((job) => ({ label: job.filename, description: job.instruction, job })), { placeHolder: 'Choose an edit' });
    return picked?.job;
  }
  async function edit(instruction) {
    requireBridge();
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme === 'gemini-edit') throw new Error('Focus a source file first.');
    if (editor.selections.length !== 1) throw new Error('Use one selection at a time.');
    const document = editor.document;
    const canonicalPath = security.assertFile(document.uri);
    security.assertNoDraft();
    const selection = editor.selection;
    const fullText = boundedText(document.getText(), 'Active file', 2 * 1024 * 1024);
    const start = document.offsetAt(selection.start);
    const end = document.offsetAt(selection.end);
    const version = document.version;
    const lines = vscode.workspace.getConfiguration('geminiEdit').get('surroundingLines', 20);
    const range = new vscode.Range(Math.max(0, selection.start.line - lines), 0, Math.min(document.lineCount - 1, selection.end.line + lines), Number.MAX_SAFE_INTEGER);
    const surrounding = document.getText(range);
    const capturedAttachments = [...attachments.values()].map((item) => ({ ...item }));
    if (typeof instruction !== 'string') instruction = await vscode.window.showInputBox({
      title: selection.isEmpty ? 'Gemini Edit · Insert at cursor' : 'Gemini Edit · Edit selection',
      prompt: `${capturedAttachments.length} context attachment(s). Press Enter to review the full prompt locally. Nothing is sent until you approve.`,
      placeHolder: 'What would you like to change?',
      ignoreFocusOut: true,
      validateInput: (value) => value.trim() ? undefined : 'Enter an instruction.'
    });
    if (instruction === undefined) return;
    if (document.version !== version || document.getText() !== fullText) throw new Error('The document changed while you entered the instruction. Try again.');
    const job = makeJob({ uri: document.uri.toString(), canonicalPath, filename: vscode.workspace.asRelativePath(document.uri), language: document.languageId,
      version, fullText, start, end, selectedText: fullText.slice(start, end), instruction,
      surrounding, attachments: capturedAttachments, sendRequested: true, eol: document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n' });
    return security.stageDraft(job);
  }
  async function addContext() {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme === 'gemini-edit') throw new Error('Focus a source file first.');
    security.attach(editor.document, editor.selection.isEmpty ? null : editor.selection);
  }
  function captureTarget(document, selection = null) {
    const canonicalPath = security.assertFile(document.uri);
    const fullText = boundedText(document.getText(), 'Active file', 2 * 1024 * 1024);
    const start = selection ? document.offsetAt(selection.start) : 0;
    const end = selection ? document.offsetAt(selection.end) : fullText.length;
    return {
      uri: document.uri.toString(), canonicalPath, filename: vscode.workspace.asRelativePath(document.uri), language: document.languageId,
      fullText, version: document.version, start, end, selectedText: fullText.slice(start, end),
      eol: document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n'
    };
  }
  async function importTarget({ sourceJob, chatRequestId }) {
    let target;
    if (sourceJob) {
      assertEditTarget(sourceJob);
      const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(sourceJob.uri));
      assertEditTarget(sourceJob);
      target = continuationSnapshot(sourceJob, documentSnapshot(document));
    } else if (nextImportTarget) {
      target = nextImportTarget;
      assertEditTarget(target);
      const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(target.uri));
      if (nextImportTarget !== target) throw new Error('The import target changed. Retry with the new target.');
      assertEditTarget(target);
      assertFresh(target, documentSnapshot(document));
      nextImportTarget = null;
    } else {
      const editor = vscode.window.activeTextEditor;
      const documents = vscode.workspace.textDocuments.filter((document) => !document.isClosed && security.isAllowed(document.uri));
      const choices = [];
      if (editor && documents.includes(editor.document)) {
        const filename = vscode.workspace.asRelativePath(editor.document.uri);
        if (!editor.selection.isEmpty) choices.push({ label: `Replace selection in ${filename}`, snapshot: captureTarget(editor.document, editor.selection) });
        choices.push({ label: `Replace entire file: ${filename}`, snapshot: captureTarget(editor.document) });
        if (editor.selection.isEmpty) choices.push({ label: `Insert at cursor in ${filename}`, snapshot: captureTarget(editor.document, editor.selection) });
      }
      for (const document of documents) {
        if (document === editor?.document) continue;
        choices.push({ label: `Replace entire file: ${vscode.workspace.asRelativePath(document.uri)}`, document });
      }
      if (!choices.length) throw new Error('Open a source file in VS Code, then review the Gemini code again.');
      const selected = await vscode.window.showQuickPick(choices, { title: 'Gemini Edit: Choose an edit target', placeHolder: 'Choose where this Gemini code should go. You will review a diff before applying it.', ignoreFocusOut: true });
      if (!selected) return null;
      target = selected.snapshot || captureTarget(selected.document);
      const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(target.uri));
      assertFresh(target, documentSnapshot(document));
    }
    const job = makeJob({ ...target, instruction: 'Code from Gemini chat', origin: 'gemini', chatRequestId: sourceJob ? target.chatRequestId : chatRequestId });
    // This is a local snapshot for a browser-originated edit, not a new prompt.
    job.prompt = '';
    return job;
  }
  async function requests() {
    requireBridge();
    const items = [
      { label: '$(plug) Copy Chrome Pairing Code', action: 'pair' },
      { label: `$(clear-all) Clear Attached Context (${attachments.size})`, action: 'clearContext' },
      ...[...bridge.jobs.values()].reverse().map((job) => ({ label: job.filename, description: job.status, detail: job.error || job.instruction, job }))
    ];
    const picked = await vscode.window.showQuickPick(items, { placeHolder: 'Gemini Edit · Requests and connection' });
    if (!picked) return;
    if (picked.action) return vscode.commands.executeCommand(`geminiEdit.${picked.action}`);
    const job = picked.job;
    if (job.status === 'review') {
      const action = await vscode.window.showQuickPick(['Preview diff', 'Accept edit', 'Reject edit']);
      if (action === 'Preview diff') return preview(job, false);
      if (action === 'Accept edit') return inline.apply(job);
      if (action === 'Reject edit') return reject(job);
    } else if (['pending', 'delivered'].includes(job.status)) {
      const action = await vscode.window.showQuickPick(['Keep waiting', 'Cancel request']);
      if (action === 'Cancel request') {
        if (bridge.jobs.get(job.id) !== job || !['pending','delivered'].includes(job.status)) throw new Error('This request is no longer waiting.');
        job.status = 'cancelled'; job.prompt = ''; job.targets = []; bridge.changed(job);
      }
    } else {
      void vscode.window.showInformationMessage(`Gemini Edit: ${job.error || `This request was ${job.status}.`}`);
    }
  }

  const register = (name, handler) => context.subscriptions.push(vscode.commands.registerCommand(`geminiEdit.${name}`, async (...args) => {
    try { return await handler(...args); } catch (error) { report(error); }
  }));
  inline=require('./inline-review').installInline({vscode,context,register,pickJob,assertReviewable,documentSnapshot,accept,reject,getBridge:()=>bridge});
  registerCodeActions(vscode, context);
  register('explainSelection', (uri, range) => chat.runQuickAction({ action: 'explain', uri, range }));
  register('fixSelection', (uri, range) => chat.runQuickAction({ action: 'fix', uri, range }));
  register('refactorSelection', (uri, range) => chat.runQuickAction({ action: 'refactor', uri, range }));
  register('generateTests', (uri, range) => chat.runQuickAction({ action: 'tests', uri, range }));
  register('reviewGitDiff', () => chat.runQuickAction({ action: 'reviewDiff' }));
  register('edit', (instruction) => edit(typeof instruction === 'string' ? instruction : undefined));
  register('editInChat',()=>{
    const editor=vscode.window.activeTextEditor;
    if(!editor || editor.selections.length!==1)throw Error('Focus one workspace file or select a single range.');
    return chat.attach(editor.document.uri,editor,true);
  });
  register('attachToChat',()=>{
    const editor=vscode.window.activeTextEditor;
    if(!editor||editor.selection.isEmpty)throw Error('Select a code range in the editor first.');
    return chat.attach(editor.document.uri,editor);
  });
  register('attachFile',uri=>chat.attach(uri?.scheme?uri:vscode.window.activeTextEditor?.document.uri));
  const terminal=require('./terminal').createTerminalActions(vscode,context,promptViews,changes);
  register('openTerminal',terminal.open);
  register('commitStaged',terminal.commit);
  register('configureVisibility',()=>vscode.commands.executeCommand('workbench.action.openSettings','geminiEdit.visibility'));
  register('openChat', () => chat.open());
  register('searchWorkspace',()=>chat.search());
  register('sendPrompt', () => security.sendActiveDraft());
  register('discardPrompt', () => security.discardActiveDraft());
  register('reviewPrompt', () => security.reviewPendingPrompt());
  register('rotatePairing', async () => { requireBridge().rotatePairing(); await bridge.revocation; void vscode.window.showInformationMessage('Gemini Edit: Previous pairing revoked. Copy a new pairing code.'); });
  register('addWorkspaceContext', () => security.pickContext());
  register('restoreCheckpoint',()=>security.checkpoints.restore());
  register('batchReview', () => security.reviewBatch());
  register('batchApply', () => security.applyBatch());
  register('createWorkspaceFile', () => security.createFile());
  register('addContext', addContext);
  register('setTarget', () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !security.isAllowed(editor.document.uri)) throw new Error('Focus a permitted local workspace file first.');
    nextImportTarget = captureTarget(editor.document, editor.selection);
    void vscode.window.showInformationMessage(`Gemini Edit: The current selection / cursor in ${nextImportTarget.filename} is the target for your next Gemini import.`);
  });
  register('clearContext', () => { attachments.clear(); updateStatus(); void vscode.window.showInformationMessage('Gemini Edit: Attached context cleared.'); });
  register('pair', async () => {
    const current=requireBridge();
    await current.revocation;
    await storage?.remember(current.auth.token,current.port,preferred);
    await vscode.env.clipboard.writeText(current.pairingCode());
    void vscode.window.showInformationMessage('Gemini Edit: Pairing code copied. Paste it in the Chrome extension’s side panel. Keep it private.');
  });
  register('requests', requests);
  register('nextDiff', async (uri) => {
    const jobs = [...requireBridge().jobs.values()].filter(job => job.status === 'review');
    const current = uri instanceof vscode.Uri ? uri : vscode.window.activeTextEditor?.document.uri;
    const id = current?.scheme === 'gemini-edit' ? new URLSearchParams(current.query).get('id') : null;
    const index = jobs.findIndex(job => job.id === id);
    if (!jobs.length || (jobs.length === 1 && index === 0)) {
      void vscode.window.showInformationMessage('Gemini Edit: No other pending diffs.');
      return;
    }
    await preview(jobs[(index + 1) % jobs.length], false);
  });
  register('openSource', async (uri) => {
    const job = await pickJob(uri);
    if (!job) return;
    if (job.newFile) return vscode.window.showInformationMessage('This file will be created when you accept the proposal.');
    assertReviewable(job);
    const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(job.uri));
    assertReviewable(job);
    assertFresh(job, documentSnapshot(document));
    const selection = new vscode.Range(document.positionAt(job.start), document.positionAt(job.end));
    await vscode.window.showTextDocument(document, { preview: false, selection });
  });
  register('accept', async (uri) => { const job = await pickJob(uri); if (job) await inline.apply(job); });
  register('reject', async (uri) => { const job = await pickJob(uri); if (job) await reject(job); });
  context.subscriptions.push(vscode.workspace.onDidChangeTextDocument((event) => {
    if (!bridge) return;
    const changedUri = event.document.uri.toString();
    for (const job of bridge.jobs.values()) {
      const target = job.uri === changedUri ? job : job.kind === 'agent' && job.targets?.find(item => item.uri === changedUri);
      if (target && ['pending', 'delivered', 'review'].includes(job.status)) {
        // Saving a dirty editor can fire an empty change event. A real
        // revision, including an undo or EOL change, still invalidates it.
        if (!event.contentChanges?.length && target.version === event.document.version && target.fullText === event.document.getText()) continue;
        job.status = 'stale';
        if (job.kind === 'agent') { job.targets = []; job.prompt = ''; }
        job.error = 'The target document changed. Capture the code again.';
        bridge.changed(job);
      }
    }
  }));
  try {
    bridge = new Bridge({ token, sessions:chat.sessions, retainHistory:!!storage, workspaceName: vscode.workspace.name || 'VS Code', onResponse: (job) => preview(job), onImport: importTarget, onConversation: chat.onConversation });
    if(saved)bridge.auth.notBefore=Date.now();
    const interrupted=restore(storage?.data,chat.sessions,bridge);
    if(storage?.available)await security.checkpoints.connect(context,bridge);
    if(interrupted?.length)void vscode.window.showWarningMessage('Gemini Edit: Deletion expired or may already have been attempted. Verify in Gemini: '+interrupted.join(' '));
    bridge.persistDeletion=async(force=false)=>{
      if(!storage)return false;
      storage.save(chat.sessions,bridge.jobs,bridge.revision,bridge.remoteDeletions,force);
      return await storage.flush()===true;
    };
    bridge.on('revoked',()=>{
      bridge.revocation=storage?.revoke(chat.sessions,bridge.jobs,bridge.revision);
      bridge.revocation?.catch(report);
    });
    bridge.on('remoteDeleteResult', ({url,done,reason}) => {
      if (done) void vscode.window.showInformationMessage('Gemini Edit: Entire conversation deleted in Gemini.');
      else void vscode.window.showWarningMessage('Gemini Edit: Local chat deleted. '+(reason||'Could not verify deletion in Gemini.')+' Check '+url);
    });
    bridge.on('change', updateStatus);
    bridge.on('change', async job => {
      if (job?.kind !== 'agent' || job.status !== 'completed' || !job.childIds?.length) return;
      if (job.autoAccept === true && chat.isAutoAccept()) {
        if (autoApplied.has(job)) return;
        autoApplied.add(job);
        const childJobs = job.childIds.map(id => bridge.jobs.get(id)).filter(Boolean);
        try {
          const applied = await acceptGroup(job, childJobs, true);
          if (applied > 0) {
            updateStatus();
            if (vscode.workspace.getConfiguration('geminiEdit').get('notifyOnCompletion',false))
              void vscode.window.showInformationMessage(`Gemini Edit: Auto-accepted ${applied} file change(s). Use Restore checkpoint or Undo to revert.`);
          }
        } catch (error) { output.appendLine(error.message); report(error); }
        return;
      }
      if (job.sessionId !== chat.sessions.active || job.childIds.length !== 1) return;
      const child = bridge.jobs.get(job.childIds[0]);
      if (child?.status === 'review' && !child.newFile) void inline.start(child, true).catch(error => output.appendLine(error.message));
    });
    bridge.on('change',job=>void chat.notify(job).catch(report));
    bridge.on('stream', payload => chat.onStream?.(payload));
    bridge.on('bridgeError', (error) => output.appendLine(error.message));
    const port=saved?.preferred===preferred?saved.port:preferred;
    await bridge.start(port);
    if(saved&&bridge.port!==saved.port)void vscode.window.showWarningMessage('Gemini Edit: Saved port unavailable or changed. Pair this window again.');
    output.appendLine(`Listening on 127.0.0.1:${bridge.port}. Use Copy Chrome Pairing Code to connect.`);
    context.subscriptions.push({ dispose: () => { void bridge.close(); } });
  } catch (error) { report(error); }
  const timer = setInterval(updateStatus, 4000);
  context.subscriptions.push({ dispose: () => clearInterval(timer) });
  updateStatus();
  return { getStatus: () => ({ port: bridge?.port, jobs: bridge ? [...bridge.jobs.values()].map(publicJob) : [], chatInSidebar:chat.inSidebar(), attachments: attachments.size }) };
}

module.exports = { activate, deactivate() { return flush?.(); } };
