'use strict';
const fs = require('node:fs');
const {workspaceGit}=require('./workspace-git');
const {runTool}=require('./agent-command');
const {html} = require('./chat-view');
const {isSensitivePath}=require('./security');
const {createSessions,route}=require('./sessions');
const {boundedText} = require('./model');
const {historyParents, historyEntries, removeHistory} = require('./history');
const { randomBytes } = require('node:crypto');
const { assertFresh } = require('./model');
const { MAX_FILES, MAX_SELECTIONS, MAX_FILE, isConversation, makeConversation, prepareResult } = require('./conversation');
const { readModelCatalog } = require('./model-registry');

function createChatPanel({ workspaceState, vscode, security, requireBridge, captureTarget, documentSnapshot, preview, reviewInline, acceptProposal, acceptGroup, openMultiDiff, viewAppliedDiff, rejectProposal, report, storage }) {
  const sessions=createSessions(), chatContexts=new Map(), retryInputs=new Map();
  const {setting,createIndex}=require('./project-index');
  const {captureTerminal,projectMemory,trackTerminal}=require('./agent-workspace');
  const {configure,nextRead,buildToolContinuation,buildPatchRecovery}=require('./agent-steps');
  const {createProjectZip,chooseZipScope}=require('./project-zip');
  const ignoreKey='geminiEdit.ignoreContext.v1';
  const exclusions=()=>new Set(workspaceState?.get(ignoreKey,[])||[]);
  const memory=projectMemory(vscode.workspace,workspaceState);
  const terminal=captureTerminal(vscode);
  let indexedWorkspace,index;
  function currentIndex(){
    if(!index || indexedWorkspace!==vscode.workspace){
      indexedWorkspace=vscode.workspace;
      index=createIndex(indexedWorkspace,security);
    }
    return index;
  }
  let attachingMention=false;
  let panel = null, selected = [], virtualSelected = [], draft = null, draftItems = null, busy = false, notice = '', lastQueuedId = null;
  let queueNotice = '',focusRequest=null,mentionCache={at:0,items:[]};
  let autoAccept = Boolean(vscode.workspace?.getConfiguration?.('geminiEdit')?.get?.('autoAccept', false));
  function revokeAutoAccept(){
    for(const job of requireBridge().jobs.values())if(job.kind==='agent')job.autoAccept=false;
  }
  let modelCatalog = readModelCatalog(vscode.workspace);
  const configTracker=vscode.workspace?.onDidChangeConfiguration?.(e=>{
    if(e.affectsConfiguration('geminiEdit.models')){
      modelCatalog=readModelCatalog(vscode.workspace);
      render();
    }
    if(!e.affectsConfiguration('geminiEdit.autoAccept'))return;
    autoAccept=Boolean(setting(vscode.workspace,'autoAccept',false));
    if(!autoAccept)revokeAutoAccept();
    render();
  });
  const preferTasks=()=>vscode.workspace?.getConfiguration?.('geminiEdit')?.get?.('preferTasks',true)??false;
  const tasksFor=session=>session.url||session.uncertain ? session.tasks===true : preferTasks();
  let includeActiveFile = true;
  const proposalView=require('./proposal-view').proposalView;
  const notified=new WeakSet();
  async function notify(job){
    if(!job || !isConversation(job) || !job.sessionId || job.archived ||
        !['completed','failed'].includes(job.status) || notified.has(job))return;
    notified.add(job);
    if((panel?.active ?? panel?.visible) && vscode.window.state?.focused!==false && sessions.active===job.sessionId)return;
    const failed=job.status==='failed';
    if(!failed && !vscode.workspace.getConfiguration('geminiEdit').get('notifyOnCompletion',false))return;
    const action=failed
      ? await vscode.window.showErrorMessage('Gemini Edit: Request failed. Check the chat for details.','Open chat')
      : await vscode.window.showInformationMessage(job.kind==='agent'
          ? 'Gemini Edit: '+(job.childIds?.length||0)+' file proposals ready to review.'
          : 'Gemini Edit: Your reply is ready.','Open chat');
    if(action!=='Open chat' || requireBridge().jobs.get(job.id)!==job)return;
    if(busy)throw Error('Finish the current chat action before switching chats.');
    sessions.get(job.sessionId);
    await open();
    if(sessions.active!==job.sessionId)await handle({type:'switchChat',id:job.sessionId,activeChat:sessions.active},panel);
  }
  let lastEditor=vscode.window.activeTextEditor;
  function activeEditorFile() {
    const visible=(vscode.window.visibleTextEditors||[]).filter(e=>e?.document?.uri?.scheme==='file');
    const editor=(vscode.window.activeTextEditor?.document?.uri?.scheme==='file'?vscode.window.activeTextEditor:null)
      ||(visible.includes(lastEditor)?lastEditor:visible.length===1?visible[0]:null);
    if(!editor||(security.isAllowed&&!security.isAllowed(editor.document.uri)))return null;
    const label=(vscode.workspace?.asRelativePath?.(editor.document.uri)||editor.document.uri.fsPath||editor.document.uri.toString()).replace(/\\/g,'/');
    return {uri:editor.document.uri,label};
  }
  function previousSelection(bridge, file) {
    if (!file) return null;
    const last = [...bridge.jobs.values()].findLast(job =>
      isConversation(job) && job.sessionId === sessions.active && job.status === 'completed');
    const items = last && retryInputs.get(last.initialId||last.id)?.items;
    const item = items?.length === 1 ? items[0] : null;
    if (!item?.target?.selectionOnly || item.target.uri !== file.uri.toString()) return null;
    const editor = vscode.window.visibleTextEditors?.find(e => e.document.uri.toString() === item.target.uri);
    if (!editor || editor.selection.isEmpty) return {item,label:item.label};
    const {start,end} = editor.selection;
    const lines = (start.line+1)+'–'+(end.line+(end.character?1:0));
    return {editor,lines,label:file.label+' · L'+lines};
  }
  const editorTracker=vscode.window.onDidChangeActiveTextEditor?.(editor=>{
    if(editor?.document.uri.scheme==='file')lastEditor=editor;
    if(panel)render();
  });
  const selectionTracker=vscode.window.onDidChangeTextEditorSelection?.(event=>{
    if(panel && event.textEditor===lastEditor && !selected.length && includeActiveFile)render();
  });
  const diagnosticsTracker=vscode.languages?.onDidChangeDiagnostics?.(()=>{if(panel)render();});
  function diagnosticsFor(uri,selection=null){
    const raw=vscode.languages?.getDiagnostics?.(uri)||[];
    const limit=vscode.DiagnosticSeverity?.Warning??1;
    return raw
      .filter(d=>d.severity<=limit&&(!selection||selection.isEmpty||selection.contains?.(d.range)))
      .slice(0,20)
      .map(d=>({line:d.range.start.line+1,level:d.severity===0?'error':'warning',message:String(d.message||'').slice(0,500)}));
  }
  function projectRulesUri(){
    const folders=vscode.workspace?.workspaceFolders;
    if(folders?.length!==1||!vscode.workspace?.isTrusted||folders[0].uri.scheme!=='file'||!vscode.Uri?.joinPath)return null;
    return vscode.Uri.joinPath(folders[0].uri,'.gemini-edit-rules.md');
  }
  function loadAgentRules(){
    const configured=String(vscode.workspace?.getConfiguration?.('geminiEdit')?.get?.('agentInstructions','')||'').trim();
    let fileText='';
    const uri=projectRulesUri();
    if(uri&&security.assertFile){
      try{
        const canonical=security.assertFile(uri);
        const stat=fs.lstatSync(canonical,{throwIfNoEntry:false});
        if(stat?.isFile()&&stat.size<=16*1024)fileText=fs.readFileSync(canonical,'utf8').trim();
      }catch{}
    }
    const text=[configured,fileText].filter(Boolean).join('\n\n').slice(0,16*1024);
    return {text,hasFile:Boolean(fileText)};
  }
  // Never infer a Gemini conversation from an answer link or from the Chrome
  // account preference. Only use canonical routes from this chat's jobs.
  function sourceFor(job) {
    return [job.delivery?.observedUrl,job.conversationUrl,job.sessionUrl]
      .find(url=>typeof url==='string' && route(url)===url) || null;
  }
  function latestSource(bridge) {
    const original=sessions.get().url;
    if(original && route(original)===original)return original;
    let latest=null;
    for(const job of bridge.jobs.values()){
      if(isConversation(job)&&job.sessionId===sessions.active)latest=sourceFor(job)||latest;
    }
    return latest;
  }
  function turnFiles(parent,bridge){
    const saved=security.checkpoints?.files?.(parent.id,parent.sessionId)||[];
    const merged=new Map(saved.map(f=>[f.id,f]));
    for(const id of parent.childIds||[]){
      const live=bridge.jobs.get(id);
      if(live && (!merged.has(id)||live.status==='review'))merged.set(id,live);
    }
    return [...merged.values()];
  }
  function appliedFile(id){
    return security.checkpoints?.file?.(id,sessions.active)||requireBridge().jobs.get(id);
  }
  function render() {
    let bridge;
    try { bridge = requireBridge(); } catch { return; }
    sessions.sync(bridge.jobs);
    storage?.save(sessions,bridge.jobs,bridge.revision,bridge.remoteDeletions);
    if (!panel) return;
    // A queue acknowledgement is not a permanent notice. Once Chrome has
    // reported progress, let the turn show its real status (or its answer).
    const queued=bridge.jobs.get(lastQueuedId);
    if(queued?.status!=='pending'||queued.sessionId!==sessions.active||queued.progress)queueNotice='';
    const jobs = [...bridge.jobs.values()].filter(job=>isConversation(job)&&job.sessionId===sessions.active).map(job => ({
      id: job.id, turnId:job.initialId||job.id, steps:job.steps,contextReport:job.contextReport,local:!!job.local, contextLabels:job.contextLabels||[], kind: job.kind, requestedTool: job.requestedTool || 'chat',
      geminiUrl: sourceFor(job)||(job.archived?sessions.get().url:null),
      requestedModel:job.requestedModel||null, status: job.status, instruction: job.instruction, reply: job.reply || '', streamText: job.streamText || '', pendingTool: job.pendingTool ? { type: job.pendingTool.type, command: job.pendingTool.command, reason: job.pendingTool.reason || '' } : null, postEditErrors: Array.isArray(job.postEditErrors) ? job.postEditErrors : [], error: job.error || '', renameError:job.renameError || '', progress:job.progress||null, send: job.send?.state || '',
      commands: Array.isArray(job.commands)?job.commands:[],
      canUndo: Boolean(job.kind==='agent'&&security.checkpoints?.hasGroup?.(job.id)),
      files: turnFiles(job,bridge).map(child => ({
        ...proposalView(child),
        canUndo: Boolean(security.checkpoints?.hasEntry?.(child.id))
      }))
    }));
    const combined=security.checkpoints?.allChanges?.(sessions.active);
    const allChanges=combined?.files.length ? {
      parentId:combined.id,mode:'all',
      files:combined.files.map(f=>({...proposalView(f),canUndo:!f.unsafe}))
    } : null;
    if(allChanges){
      allChanges.totalPlus=allChanges.files.reduce((n,f)=>n+(f.plus||0),0);
      allChanges.totalMinus=allChanges.files.reduce((n,f)=>n+(f.minus||0),0);
    }
    let workingSet = null;
    for (let i = jobs.length - 1; i >= 0; i--) {
      const j = jobs[i];
      if (j.kind !== 'agent' || !j.files?.length) continue;
      const rev = j.files.filter(f => f.status === 'review');
      if (rev.length) {
        workingSet = {
          parentId: j.id,
          mode: 'review',
          totalPlus: rev.reduce((n, f) => n + (f.plus || 0), 0),
          totalMinus: rev.reduce((n, f) => n + (f.minus || 0), 0),
          files: rev
        };
        break;
      }
      if (!workingSet && j.canUndo) {
        const app = j.files.filter(f => f.status === 'applied');
        if (app.length) {
          workingSet = {
            parentId: j.id,
            mode: 'applied',
            totalPlus: app.reduce((n, f) => n + (f.plus || 0), 0),
            totalMinus: app.reduce((n, f) => n + (f.minus || 0), 0),
            files: app
          };
        }
      }
    }
    const openFile = activeEditorFile();
    const activeDiagnosticsCount = openFile ? diagnosticsFor(openFile.uri).length : 0;
    const rulesInfo = loadAgentRules();
    modelCatalog = readModelCatalog(vscode.workspace);
    const publicCatalog = {
      chatOptions: modelCatalog.chatOptions,
      taskOptions: modelCatalog.taskOptions,
      labels: modelCatalog.labels,
      defaultChatModel: modelCatalog.defaultChatModel,
      defaultTaskModel: modelCatalog.defaultTaskModel
    };
    void panel.webview.postMessage({type:'state', modelCatalog: publicCatalog, preferTasks:draft?.preferTasks??tasksFor(sessions.get()), attachingMention, autoAccept, includeActiveFile, activeFile: previousSelection(bridge, openFile)?.label || openFile?.label || null, activeDiagnosticsCount, hasProjectRules: Boolean(rulesInfo.text), focusRequest:focusRequest?.chat===sessions.active?focusRequest.id:null, busy, notice:notice||queueNotice, lastQueuedId, sourceUrl:latestSource(bridge), activeChat:sessions.active, chats:sessions.list(bridge.jobs), chatTitle:sessions.get().title, hasContext:Boolean(sessions.get().url||sessions.get().uncertain), connected:Date.now()-bridge.lastSeen<8000, backgroundAge:bridge.lastBackgroundSeen?Math.max(0,Math.round((Date.now()-bridge.lastBackgroundSeen)/1000)):null, files:selected.map(item=>item.label), virtualFiles:virtualSelected.map(v=>({id:v.id,label:v.label})), historyCount:historyParents(new Map([...bridge.jobs].filter(([,job])=>job.sessionId===sessions.active))).length, draft:draft?{id:draft.id,contextReport:draft.contextReport,prompt:draft.prompt,kind:draft.kind,requestedTool:draft.requestedTool,requestedModel:draft.requestedModel,modelLabel:draft.modelLabel}:null, allChanges, workingSet, jobs});
  }
  async function openTarget(target) {
    const uri = vscode.Uri.parse(target.uri);
    if (security.assertFile(uri) !== target.canonicalPath) throw new Error('A selected file path changed. Capture the request again.');
    return vscode.workspace.openTextDocument(uri);
  }
  function targetSnapshot(target,doc) {
    if (doc.isClosed || security.assertFile(doc.uri) !== target.canonicalPath) throw new Error('A selected file path changed. Capture the request again.');
    return documentSnapshot(doc);
  }
  function attach(uri,editor,quick=false){
    if(busy||draft)throw Error('Finish the current action or discard the preview first.');
    if(!uri)throw Error('Open a workspace file first.');
    const canonicalPath=security.assertFile(uri);
    const label=vscode.workspace.asRelativePath(uri);
    const uriKey=uri.toString();
    const validSelections=editor?(editor.selections||[]).filter(s=>s&&!s.isEmpty&&s.start&&s.end):[];
    const ranges=validSelections.length?validSelections:(editor?.selection&&!editor.selection.isEmpty?[editor.selection]:[]);
    let next;
    if(ranges.length){
      const posCmp=(a,b)=>(a.line-b.line)||(a.character-b.character);
      const sorted=[...ranges].sort((a,b)=>posCmp(a.start,b.start)||posCmp(a.end,b.end));
      const newItems=[];
      for(const sel of sorted){
        const {start,end}=sel;
        const lines=(start.line+1)+'–'+(end.line+(end.character?1:0));
        const target={...captureTarget(editor.document,sel),canonicalPath,selectionOnly:true,lines};
        boundedText(target.selectedText,'Selection',MAX_FILE);
        if(newItems.some(n=>!(n.target.end<=target.start||n.target.start>=target.end)))continue;
        newItems.push({uri,label:label+' · L'+lines,target});
      }
      const kept=selected.filter(entry=>entry.uri.toString()!==uriKey||
        (entry.target?.selectionOnly&&!newItems.some(n=>!(n.target.end<=entry.target.start||n.target.start>=entry.target.end))));
      next=[...kept,...newItems];
    }else{
      if(fs.statSync(canonicalPath).size>MAX_FILE)throw Error('File exceeds 128 KiB. Select a smaller range in the editor.');
      const rest=selected.filter(entry=>entry.uri.toString()!==uriKey);
      next=[...rest,{uri,label}];
    }
    if(new Set(next.map(entry=>entry.uri.toString())).size>MAX_FILES)throw Error('Choose at most five files.');
    if(next.length>MAX_SELECTIONS)throw Error('Attach at most ten selections across up to five files.');
    const opening=open();
    selected=next;
    if(quick)focusRequest={chat:sessions.active,id:randomBytes(8).toString('hex')};
    notice=quick?'':'Attached to this chat. Preview prompt to check what will be sent.';
    render();
    return opening;
  }
  async function pickFiles() {
    if (draft) throw new Error('Discard the prompt preview before changing its context.');
    const found = await vscode.workspace.findFiles('**/*', '**/{.git,.ssh,.aws,.gnupg,.kube,.vscode,node_modules,dist,build,.venv}/**', 500);
    const existing=new Map();
    for(const item of selected){
      const key=item.uri.toString();
      const list=existing.get(key)||[];
      list.push(item);
      existing.set(key,list);
    }
    const candidates=new Map(selected.map(item=>[item.uri.toString(),item.uri]));
    for(const uri of found)candidates.set(uri.toString(),uri);
    const choices = [...candidates.values()].filter(uri => security.isAllowed(uri)).map(uri=>{
      const list=existing.get(uri.toString());
      return {uri,label:list?list.map(entry=>entry.label).join(', '):vscode.workspace.asRelativePath(uri),picked:Boolean(list)};
    });
    const result = await vscode.window.showQuickPick(choices, {canPickMany:true,title:'Gemini Edit: Select up to five context / agent files',placeHolder:'Search by filename; selected files may be sent after review'});
    if (result === undefined) return;
    if (result.length > MAX_FILES) throw new Error('Choose at most five files.');
    const next = result.flatMap(({uri,label})=>existing.get(uri.toString())||[{uri,label}]);
    if (next.length > MAX_SELECTIONS) throw new Error('Attach at most ten selections across up to five files.');
    selected = next;
  }
  async function refreshMentionCache() {
    if (!vscode.workspace?.findFiles) return [];
    const roots = vscode.workspace.workspaceFolders || [];
    const key = roots.map(root=>root.uri.toString()).join('|');
    if (mentionCache.key!==key || Date.now() - mentionCache.at > 10000) {
      const found = await vscode.workspace.findFiles('**/*', '**/{.git,.ssh,.aws,.gnupg,.kube,.vscode,node_modules,dist,build,.venv}/**', 10000);
      mentionCache = {
        key, at: Date.now(),
        items: found.map(uri => ({
          uri: uri.toString(),
          label: vscode.workspace.asRelativePath(uri).replace(/\\/g, '/')
        })).filter(item=>!isSensitivePath(item.label))
      };
    }
    return mentionCache.items;
  }
  async function virtualProvider(id){
    if(id==='git')return captureGitDiff();
    if(id==='problems')return captureWorkspaceProblems();
    if(id==='terminal')return terminal.attachment();
    if(id==='project-zip')return {id,label:'Project ZIP (filtered)',isFileUpload:true};
  }
  async function captureGitDiff() {
    const folders = vscode.workspace?.workspaceFolders?.filter(f => f.uri.scheme === 'file');
    if (!vscode.workspace?.isTrusted || !folders?.length) throw Error('Open a trusted local workspace first.');
    const cwd = folders[0].uri.fsPath;
    const diff = await workspaceGit(cwd,'review','',new Set([...exclusions()].map(name =>
      vscode.workspace.workspaceFolders.length > 1 && name.startsWith(folders[0].name + '/') ? name.slice(folders[0].name.length + 1) : name)));
    let text = String(diff || '').trim();
    if (!text) throw Error('No local Git changes found.');
    if (Buffer.byteLength(text, 'utf8') > 40 * 1024) {
      while (Buffer.byteLength(text, 'utf8') > 39 * 1024) text = text.slice(0, Math.floor(text.length * 0.85));
      text += '\n... (diff truncated)';
    }
    return { id: 'git', label: '@git · diff', language: 'diff', content: text };
  }
  function captureWorkspaceProblems() {
    const rawAll = vscode.languages?.getDiagnostics?.();
    const limit = vscode.DiagnosticSeverity?.Warning ?? 1;
    const lines = [];
    if (Array.isArray(rawAll) && rawAll.every(entry => Array.isArray(entry) && entry.length >= 2)) {
      for (const [uri, list] of rawAll) {
        if (uri?.scheme !== 'file' || (security.isAllowed && !security.isAllowed(uri))) continue;
        const rel = (vscode.workspace?.asRelativePath?.(uri) || uri.fsPath || uri.toString()).replace(/\\/g, '/');
        for (const d of list || []) {
          if (d.severity > limit) continue;
          lines.push(rel + ':' + (d.range.start.line + 1) + ' [' + (d.severity === 0 ? 'error' : 'warning') + '] ' + String(d.message || '').slice(0, 300));
          if (lines.length >= 50) break;
        }
        if (lines.length >= 50) break;
      }
    } else {
      const openFile = activeEditorFile();
      if (openFile) {
        for (const d of diagnosticsFor(openFile.uri)) {
          lines.push(openFile.label + ':' + d.line + ' [' + d.level + '] ' + d.message);
        }
      }
    }
    if (!lines.length) throw Error('No workspace errors or warnings found.');
    return { id: 'problems', label: '@problems (' + lines.length + ')', language: 'text', content: lines.join('\n') };
  }
  async function searchMentionFiles(query, limit = 12, { includeFolders = true, includeVirtual = true } = {}) {
    const cached = await refreshMentionCache();
    const files = includeFolders ? cached : cached.slice(0,500).filter(item=>!security.isAllowed || security.isAllowed(vscode.Uri.parse(item.uri)));
    const entries = files.map(item => ({ kind: 'file', uri: item.uri, label: item.label }));
    if (includeVirtual) {
      entries.push(
        { kind: 'virtual', virtualId: 'terminal', label: 'terminal', description: 'Last Gemini Edit terminal output · review required' },
        { kind: 'virtual', virtualId: 'git', label: 'git', description: 'Current Git diff' },
        { kind: 'virtual', virtualId: 'problems', label: 'problems', description: 'Workspace errors & warnings' },
        { kind: 'virtual', virtualId: 'project-zip', label: 'zip', description: 'Upload filtered project ZIP to Gemini Tasks/VM' }
      );
    }
    if (includeFolders) {
      const folderCounts = new Map();
      const roots=vscode.workspace.workspaceFolders;
      if(roots?.length===1 && roots[0].name && files.length){
        entries.push({kind:'folder',folder:'.',label:roots[0].name+'/',count:files.length});
      }
      for (const item of files) {
        const parts = item.label.split('/');
        for (let i = 1; i < parts.length; i++) {
          const folder = parts.slice(0, i).join('/');
          folderCounts.set(folder, (folderCounts.get(folder) || 0) + 1);
        }
      }
      for (const [folder, count] of folderCounts) {
        entries.push({ kind: 'folder', folder, label: folder + '/', count });
      }
    }
    const q = String(query || '').trim().toLowerCase();
    const score = (entry) => {
      if (!q) return 0;
      if (entry.kind === 'virtual') {
        const lower = entry.label.toLowerCase();
        if (lower === q) return 0;
        if (lower.startsWith(q)) return 1;
        if (lower.includes(q)) return 2;
        return -1;
      }
      if (entry.kind === 'folder') {
        const lower = entry.label.slice(0,-1).toLowerCase();
        const withSlash = lower + '/';
        const base = lower.split('/').pop() || lower;
        if (lower === q || withSlash === q || base === q || base + '/' === q) return 0;
        if (base.startsWith(q) || lower.startsWith(q)) return 1;
        if (base.includes(q)) return 2;
        if (withSlash.includes(q)) return 3;
        return -1;
      }
      const lower = entry.label.toLowerCase();
      const base = lower.split('/').pop() || lower;
      if (base.startsWith(q)) return 1;
      if (base.includes(q)) return 2;
      if (lower.includes(q)) return 3;
      return -1;
    };
    return entries
      .map(item => ({ item, rank: score(item) }))
      .filter(entry => entry.rank >= 0)
      .sort((a, b) => a.rank - b.rank || a.item.label.length - b.item.label.length || a.item.label.localeCompare(b.item.label))
      .slice(0, limit)
      .map(entry => entry.item);
  }
  function checkRetryModel(model, original, actual, spec) {
    if(model!==actual || (original && (original.model!==spec?.model ||
      original.thinking!==spec.thinking || JSON.stringify(original.aliases)!==JSON.stringify(spec.aliases))))
      throw Error('The original model changed or is unavailable. Select a model and send a new request.');
  }
  async function prepare(message,owner,retry) {
    if (draft) throw new Error('Send or discard the current draft first.');
    const bridge = requireBridge();
    sessions.sync(bridge.jobs);
    const session=sessions.get();
    if(session.uncertain)throw Error('This chat has an uncertain first send. Start a New chat to avoid mixing conversations.');
    if ([...bridge.jobs.values()].some(job=>isConversation(job)&&job.sessionId===session.id&&['pending','delivered','tool-confirm'].includes(job.status))) throw new Error('Finish or cancel the current chat/agent request first.');
    const local=require('./file-operations').prepareOperation(vscode,message,session);
    if(local){
      draft=local;
      draftItems=[];
      notice='Thao tác cục bộ. VS Code sẽ yêu cầu xác nhận trước khi thực hiện.';
      return;
    }
    const targets=[], canonicalSeen=new Map();
    const {wantsProject,projectContext}=require('./project-context');
    const ignored=exclusions();
    const previousTurn=[...bridge.jobs.values()].findLast(job =>
      isConversation(job) && job.sessionId===session.id && job.status==='completed');
    const hasFolders=virtualSelected.some(v=>v.folder);
    const rawInstruction = typeof message.instruction === 'string' ? message.instruction : '';
    const inlineZip = virtualSelected.some(v=>v.id==='project-zip') && /(?:^|\s)@zip(?=\s|$|[.,!?])/i.test(rawInstruction);
    if (inlineZip) {
      const cleaned = rawInstruction.replace(/(?:^|\s)@zip(?=\s|$|[.,!?])/gi, ' ').replace(/\s{2,}/g, ' ').trim();
      message = { ...message, instruction: cleaned || 'Inspect and analyze the attached project archive.' };
    }
    const project=wantsProject(message,selected.length || virtualSelected.length || inlineZip,vscode.workspace,previousTurn);
    let items=selected;
    if(message.type==='previewEditor'){
      const visible=vscode.window.visibleTextEditors.filter(e=>e.document.uri.scheme==='file');
      const editor=visible.includes(lastEditor)?lastEditor:visible.length===1?visible[0]:null;
      if(!editor || editor.selections.length!==1)throw Error('Focus a visible workspace file with a single cursor or selection first.');
      const {document,selection}=editor;
      if(selection.isEmpty && selected.some(item=>item.target?.selectionOnly && item.target.uri===document.uri.toString())){
        throw Error('Reselect the code or remove the attached selection before previewing the whole file.');
      }
      const canonicalPath=security.assertFile(document.uri);
      const target={...captureTarget(document,selection.isEmpty?null:selection),canonicalPath};
      if(!selection.isEmpty){
        target.selectionOnly=true;
        target.lines=(selection.start.line+1)+'–'+(selection.end.line+(selection.end.character?1:0));
      }
      target.diagnostics=diagnosticsFor(document.uri,selection);
      if(!message.instruction?.trim()){
        if(!target.diagnostics.length)throw Error('No errors or warnings here. Enter a request to preview with editor context.');
        message={...message,kind:'agent',requestedTool:'chat',instruction:'Fix the reported editor errors and warnings with minimal changes. Preserve unrelated behavior.'};
      }
      items=[...selected.filter(item=>item.uri.toString()!==target.uri),{uri:document.uri,target}];
    }
    if (Array.isArray(message.quickItems) && message.quickItems.length) {
      items = message.quickItems;
    } else if (message.forceOpenFile) {
      const openFile = activeEditorFile();
      if (openFile && !items.some(entry => entry.uri.toString() === openFile.uri.toString()) && items.length < MAX_FILES) {
        items = [...items, openFile];
      }
    } else if (!project && !hasFolders && ((message.kind === 'agent' && includeActiveFile) || message.includeOpenFileIfEmpty) && message.type !== 'previewEditor' && !items.length) {
      const active = activeEditorFile();
      const openFile = active && !ignored.has(active.label) ? active : null;
      const previous = !virtualSelected.length && !message.autoGitDiff && previousSelection(bridge, openFile);
      if (previous) {
        const {editor,lines,label,item} = previous;
        if (editor) {
          if (editor.selections.length !== 1) throw Error('Select a single range first.');
          const target = {...captureTarget(editor.document,editor.selection),selectionOnly:true,lines,
            canonicalPath:security.assertFile(openFile.uri),diagnostics:diagnosticsFor(openFile.uri,editor.selection)};
          items = [{...openFile,label,target}];
        } else {
          // Recheck the saved snapshot below. Never widen a stale selection to the full file.
          items = [{...item,target:{...item.target,diagnostics:[]}}];
        }
      } else if (openFile) {
        try {
          const canonicalPath = security.assertFile(openFile.uri);
          if (fs.statSync(canonicalPath).size <= MAX_FILE) items = [openFile];
        } catch {}
      }
    }
    const ws=vscode.workspace;
    const activeIndex=message.kind==='agent' && setting(ws,'projectIndex') ? currentIndex() : null;
    const smart=setting(ws,'smartContext');
    const related=activeIndex && smart && !project && ws?.isTrusted && ws.findFiles && ws.workspaceFolders?.length===1 &&
      ws.workspaceFolders[0].uri.scheme==='file' && setting(ws,'autoProjectContext') &&
      !selected.length && !virtualSelected.length && !message.quickItems && !message.autoGitDiff &&
      includeActiveFile && !message.forceOpenFile && message.type!=='previewEditor' && !items.some(i=>i.target?.selectionOnly) &&
      (/\b(?:dependencies|dependency|callers?|references?|implementation|imports?|defined|usages?|trace|debug|module|class|interface|component|package|function|[a-z]\w*_\w+)\b|định nghĩa|tham chiếu|phụ thuộc|liên quan|tìm lỗi|truy vết|gọi hàm|nằm ở đâu|sửa lỗi|khai báo|tìm file|kiểm tra lỗi|\w+\.(?:js|py|ts|sv|sva)\b/iu.test(message.instruction) || /\b[a-z]+[A-Z]\w+/.test(message.instruction));
    const hasZip = virtualSelected.some(v => v.id === 'project-zip');
    const textVirtualSelected = virtualSelected.filter(v => v.id !== 'project-zip');
    let requestVirtual = project ? [await projectContext(ws,security,message.instruction,null,activeIndex,smart,{ignored})] : await Promise.all(textVirtualSelected.map(async item=>{
      if(!item.folder)return item;
      const roots=vscode.workspace.workspaceFolders || [];
      if(!vscode.workspace.isTrusted || item.roots!==roots.map(root=>root.uri.toString()).join('|'))throw Error('Workspace changed. Reattach the folder.');
      const root=roots.length===1?roots[0]:roots.find(r=>item.folder.startsWith(r.name+'/') || item.folder===r.name);
      if(!root || root.uri.scheme!=='file')throw Error('Select a local folder.');
      const parts=item.folder==='.'?[]:item.folder.split('/').slice(roots.length===1?0:1);
      const pattern=vscode.RelativePattern ? new vscode.RelativePattern((parts.length?vscode.Uri.joinPath(root.uri,...parts):root.uri),'**/*') : '**/*';
      return projectContext(vscode.workspace,security,message.instruction,{pattern,prefix:item.folder==='.'?'':item.folder+'/',label:item.label},activeIndex,smart,{ignored});
    }));
    if (message.autoGitDiff) {
      if (items.length || virtualSelected.length) throw Error('Clear existing attachments before reviewing a Git diff.');
      requestVirtual = [await captureGitDiff()];
    }
    for (const item of items) {
      const canonicalPath=security.assertFile(item.uri);
      const key=process.platform==='win32'?canonicalPath.toLowerCase():canonicalPath;
      const seenEntry=canonicalSeen.get(key);
      if(!item.target?.selectionOnly){
        if(seenEntry) throw new Error('Two selected paths resolve to the same file.');
        canonicalSeen.set(key,{whole:true,ranges:[]});
      }else{
        if(seenEntry?.whole) throw new Error('Cannot attach both the full file and a selection from the same file.');
        const ranges=seenEntry?seenEntry.ranges:[];
        if(ranges.some(r=>!(item.target.end<=r.start||item.target.start>=r.end))){
          throw new Error('Selected ranges in the same file overlap. Remove or reselect one.');
        }
        ranges.push({start:item.target.start,end:item.target.end});
        if(!seenEntry)canonicalSeen.set(key,{whole:false,ranges});
      }
      if(item.target){
        const doc=await openTarget(item.target);
        assertFresh(item.target,targetSnapshot(item.target,doc));
        if(message.kind==='agent'&&!item.target.selectionOnly&&!item.target.diagnostics){
          const diags=diagnosticsFor(item.uri);
          if(diags.length)item.target.diagnostics=diags;
        }
        targets.push(item.target);
        continue;
      }
      if(fs.statSync(canonicalPath).size>MAX_FILE) throw new Error('Context file exceeds 128 KiB: '+item.label);
      const doc=await vscode.workspace.openTextDocument(item.uri);
      if(security.assertFile(item.uri)!==canonicalPath) throw new Error('A selected file path changed.');
      const captured={...captureTarget(doc),canonicalPath};
      if(message.kind==='agent'){
        const diags=diagnosticsFor(item.uri);
        if(diags.length)captured.diagnostics=diags;
      }
      targets.push(captured);
    }
    if(canonicalSeen.size>MAX_FILES) throw new Error('Choose at most five files.');
    if(targets.length>MAX_SELECTIONS) throw new Error('Attach at most ten selections across up to five files.');
    if(panel!==owner) throw new Error('The chat panel was closed.');
    const folders=vscode.workspace?.workspaceFolders;
    const createRoot=!project && message.kind==='agent' && folders?.length===1 && vscode.workspace.isTrusted && folders[0].uri.scheme==='file' ? folders[0].uri.toString() : null;
    if(related && createRoot){
      const budget=require('./model').MAX_CONTEXT-targets.reduce((n,t)=>n+Buffer.byteLength(t.selectedText),0);
      if(budget>1024){
        const extra=await projectContext(ws,security,message.instruction,null,activeIndex,true,
          {budget,ignored,exclude:new Set(items.map(i=>i.uri.toString())),seeds:targets.map(t=>t.selectedText),related:true});
        if(extra)requestVirtual.push(extra);
      }
    }
    // A failed smart match must still leave Agent a catalog for search and dependency tools.
    const workspaceCatalog = createRoot && !hasFolders && (!related || !requestVirtual.some(c=>c.catalog?.length))
      ? (await searchMentionFiles('', 120, { includeFolders: false, includeVirtual: false }))
          .filter(item => !ignored.has(item.label))
          .map(item => ({ path: item.label, uri: vscode.Uri?.parse ? vscode.Uri.parse(item.uri) : item.uri, symbols: [] }))
      : [];
    const workspaceFiles = workspaceCatalog.map(item => item.path);
    const note=message.kind==='agent'?memory.read():'';
    const agentRules=message.kind==='agent'?[loadAgentRules().text,note && 'User-approved project memory: '+note].filter(Boolean).join('\n\n'):'';
    if(panel!==owner || sessions.active!==session.id)throw Error('Chat changed while preparing context.');
    draftItems = items.map(entry => ({ uri: entry.uri, label: entry.label, ...(entry.target ? { target: entry.target } : {}) }));
    const zipPriority = new Set(items.map(i => i.label).filter(Boolean));
    const activeUri = vscode.window?.activeTextEditor?.document?.uri;
    if (activeUri?.scheme === 'file' && (!security.isAllowed || security.isAllowed(activeUri))) {
      zipPriority.add(vscode.workspace.asRelativePath(activeUri, false).replaceAll('\\', '/'));
    }
    const zipData = hasZip ? await createProjectZip(ws, security, ignored, {
      priorityPaths:zipPriority,scope:virtualSelected.find(x=>x.id==='project-zip')?.scope,
      onEmpty:({omissions})=>vscode.window.showQuickPick?.(omissions.map(x=>({label:x.path,description:x.reason})),
        {title:'No eligible ZIP files · skipped files and reasons'})
    }) : null;
    const cap = message.kind === 'agent' && !project ? (requireBridge().editCapacity?.() ?? 10) : 10;
    if (message.kind === 'agent' && !project && cap < 1) {
      throw new Error('Too many pending edits. Accept or reject existing proposals before sending a new Agent request.');
    }
    modelCatalog = readModelCatalog(vscode.workspace);
    const prepared=makeConversation({project,kind:message.kind,createRoot,workspaceFiles,agentRules,virtualContext:requestVirtual.slice(0,2),instruction:message.instruction,targets,sessionId:session.id,sessionUrl:session.url,requestedTool:message.requestedTool,requestedModel:message.requestedModel??null,modelCatalog,maxEdits:cap});
    if(session.url && session.tasks && message.requestedTool && message.requestedTool!=='chat')
      throw Error('Start a new chat to switch away from Gemini Tasks.');
    prepared.preferTasks=tasksFor(session)&&(!message.requestedTool||message.requestedTool==='chat');
    if(prepared.preferTasks){
      prepared.requestedModel=modelCatalog.taskModelFor(message.requestedModel);
      const spec=modelCatalog.specFor(prepared.requestedModel);
      if(spec)prepared.requestedModelSpec=spec;
      else delete prepared.requestedModelSpec;
    }
    if(retry)checkRetryModel(message.requestedModel,retry.originalSpec,prepared.requestedModel,prepared.requestedModelSpec);
    configure(prepared,ws,requestVirtual,project,workspaceCatalog);
    if(zipData){
      // A request-specific name lets the browser recognize a re-rendered chip.
      zipData.name=zipData.name.slice(0,-4)+'-'+prepared.id+'.zip';
      prepared.contextReport.zip=zipData.report;
      delete zipData.report;
      prepared.fileUpload=zipData;
      prepared.zipRoots=ws.workspaceFolders.map(f=>f.uri.toString()).join('|');
      const kb=Math.max(1,Math.round(zipData.bytes/1024));
      prepared.contextLabels.push(`ZIP · ${zipData.fileCount} files (${kb} KiB)`);
      const noteLine=`\n\nAttached archive: ${zipData.name} (${zipData.fileCount} filtered workspace source files). Extract and inspect files from this archive in your environment.`;
      if(Buffer.byteLength(prepared.prompt)+Buffer.byteLength(noteLine)<=require('./model').MAX_PROMPT){
        prepared.prompt+=noteLine;
      }
      if(prepared.contextReport){
        prepared.contextReport.rows.push(...zipData.files);
        prepared.contextReport.bytes+=zipData.files.reduce((n,f)=>n+f.bytes,0);
        prepared.contextReport.discovered=Math.max(prepared.contextReport.discovered||0,prepared.contextReport.rows.length);
      }
    }
    if(note)prepared.contextLabels.push('Project memory');
    if(requestVirtual.some(c=>c.id==='terminal'))prepared.hasTerminal=true;
    prepared.modelLabel=modelCatalog.labels[prepared.requestedModel];
    draft=prepared;
    notice='Review the exact prompt below. It has not been queued or sent.' +
      (cap < 10 ? ` ${10 - cap} pending item(s): Gemini may return up to ${cap} edits this turn.` : '');
  }
  async function send(id, owner, direct = false) {
    const item=draft;
    if(!item||item.id!==id) throw new Error('This preview is no longer current.');

    // Opening later files can yield to an edit or rename of an earlier one.
    // Take all snapshots together, immediately before queuing the prompt.
    if(item.fileUpload){
      if(direct){notice='Review the ZIP file list in Context before sending. Unsaved editor text may be included.';return;}
      if(!vscode.workspace.isTrusted || item.zipRoots!==vscode.workspace.workspaceFolders?.map(f=>f.uri.toString()).join('|')){
        throw Error('Workspace changed. Discard the ZIP preview.');
      }
    }
    if(item.hasTerminal && (!vscode.workspace.isTrusted || !setting(vscode.workspace,'terminalCapture')))throw Error('Terminal sharing is off. Discard this preview.');
    const docs=await Promise.all(item.targets.map(openTarget));
    item.targets.forEach((target,i)=>assertFresh(target,targetSnapshot(target,docs[i])));
    if(draft!==item||panel!==owner||item.sessionId!==sessions.active) throw new Error('The preview was closed or discarded.');
    if(sessions.get().uncertain||item.sessionUrl!==sessions.get().url)throw Error('Chat context changed after preview. Discard and capture a new prompt.');
    const bridge=requireBridge();
    if([...bridge.jobs.values()].some(job=>isConversation(job)&&job.sessionId===item.sessionId&&['pending','delivered','tool-confirm'].includes(job.status))) throw new Error('Another conversation is still pending.');
    focusRequest=null;
    if(item.localOperation){
      const current=()=>draft===item && panel===owner && sessions.active===item.sessionId;
      const applied=await require('./file-operations').applyOperation(vscode,item,current);
      const {op}=item.localOperation;
      const reply=!applied?'Đã hủy thao tác.':op.dest?'Đã chuyển '+op.from+' → '+op.dest:'Đã chuyển '+op.from+' vào thùng rác.';
      const {localOperation,...turn}=item;
      draft=null; draftItems=null; notice=reply; queueNotice='';
      if(applied){mentionCache={at:0,items:[]};selected=[];virtualSelected=[];}
      bridge.add({...turn,prompt:'',status:'completed',createdAt:Date.now(),reply,local:true});
      sessions.titleFrom(item.sessionId,item.instruction);
      lastQueuedId=item.id;
      return;
    }
    if(item.kind==='agent')item.autoAccept=autoAccept;
    retryInputs.set(item.id,{customZip:virtualSelected.find(v=>v.scope && v.id==='project-zip'),folders:virtualSelected.filter(v=>v.folder),providers:virtualSelected.filter(v=>!v.folder).map(v=>v.id),kind:item.kind,instruction:item.instruction,requestedTool:item.requestedTool||'chat',requestedModel:item.requestedModel??null,modelSpec:item.requestedModelSpec,items:(draftItems||selected).map(entry=>({uri:entry.uri,label:entry.label,...(entry.target?{target:entry.target}:{})}))});
    for(const stale of [...retryInputs.keys()].slice(0,-50))retryInputs.delete(stale);
    if (!item.sessionUrl && sessions.get().title !== 'New chat') item.sessionTitle = sessions.get().title;
    if(!item.sessionUrl)sessions.get(item.sessionId).tasks=!!item.preferTasks;
    bridge.add(item); sessions.titleFrom(item.sessionId,item.instruction); lastQueuedId=item.id; draft=null; draftItems=null; selected=[]; virtualSelected=[];
    notice='';
    queueNotice=(direct?'Prompt queued.':'Reviewed prompt queued.')+' Keep Chrome running.' +
      (item.requestedTool==='deep-research'?' Review the plan and start research in Gemini Web.':
        item.requestedTool==='image'?' View and save the image in Gemini Web.':'');
  }
  async function exportMarkdown(owner) {
    const bridge=requireBridge(),chat=sessions.active;
    const folder=vscode.workspace.workspaceFolders?.find(item=>item.uri.scheme==='file');
    if(!vscode.workspace.isTrusted||!folder)throw Error('Open a trusted local workspace to export a chat.');
    // Snapshot only user-visible text, never the transport prompt, attachments,
    // model/context settings, suggested edits or other conversations.
    const turns=[];
    for(const job of bridge.jobs.values()){
      if(!isConversation(job)||job.sessionId!==chat)continue;
      const parts=['## You',job.instruction];
      if(job.reply)parts.push('## Gemini',job.reply);
      turns.push(parts.join('\n\n'));
    }
    if(!turns.length)throw Error('No local messages to export.');
    const target=await vscode.window.showSaveDialog({
      title:'Export local chat to a new workspace file',saveLabel:'Export Markdown',
      defaultUri:vscode.Uri.joinPath(folder.uri,'gemini-chat.md'),filters:{Markdown:['md']}
    });
    if(!target||panel!==owner||sessions.active!==chat||requireBridge()!==bridge)return;
    const file=security.assertFile(target,true);
    if(!/\.md$/i.test(file))throw Error('Choose a new Markdown (.md) file.');
    try{
      await fs.promises.writeFile(file,turns.join('\n\n---\n\n')+'\n',{flag:'wx',mode:0o600});
    }catch(error){
      if(error.code==='EEXIST')throw Error('That file already exists. Export to a new .md file.');
      throw error;
    }
    if(panel===owner)void owner.webview.postMessage({type:'actionResult',message:'Local chat exported to '+vscode.workspace.asRelativePath(target)});
  }
  async function handle(message, owner) {
    if(panel!==owner||!message||typeof message.type!=='string') return;
    if(message.type==='ready'){render();return;}
    if(message.type==='mentionFiles'){
      try{
        const items=await searchMentionFiles(message.query);
        if(panel===owner)void owner.webview.postMessage({type:'mentionResults',requestId:message.requestId,query:message.query||'',items});
      }catch(error){
        if(panel===owner)void owner.webview.postMessage({type:'mentionResults',requestId:message.requestId,items:[]});
        report(error);
      }
      return;
    }
    // Clipboard and explicit external navigation do not mutate conversation state.
    // Allow them while a prompt preview/send/review is busy, and acknowledge the result.
    if(message.type==='copyText'||message.type==='openLink'||message.type==='openOriginal'){
      let result;
      try{
        if(message.type==='copyText'){
          await vscode.env.clipboard.writeText(boundedText(message.text,'Clipboard text'));
          result='Copied to clipboard';
        }else{
          const raw=boundedText(message.url,'Link',16384);
          if(message.type==='openOriginal'&&(message.activeChat!==sessions.active || raw!==latestSource(requireBridge())))throw Error('Gemini chat changed. Check the active conversation and try again.');
          if(!/^https?:\/\//i.test(raw)||/[\u0000-\u0020\u007f<>\\]/.test(raw))throw Error('Only valid HTTP/HTTPS links can be opened.');
          const url=new URL(raw);
          if(!['http:','https:'].includes(url.protocol)||!url.hostname||url.username||url.password)throw Error('Only valid HTTP/HTTPS links without credentials can be opened.');
          if(!await vscode.env.openExternal(vscode.Uri.parse(url.href)))throw Error('Could not open the link. Use Copy link instead.');
          result='Opened in browser';
        }
      }catch(error){result=error.message;report(error);}
      if(panel===owner)void owner.webview.postMessage({type:'actionResult',message:result});
      return;
    }
    if(busy)return;
    attachingMention=['attachMention','attachMentionFolder','attachVirtual'].includes(message.type);
    busy=true; notice='';queueNotice='';render();
    try {
      // Webview messages are asynchronous. A click/Enter from the previous
      // render must never send a prompt or modify files in the new chat.
      if(message.activeChat!==sessions.active) throw Error('Chat changed. Check the active conversation and try again.');
      switch(message.type){
        case 'closePopups':
          notice='Closing all FlowRead Gemini windows and tabs…';render();
          notice=await requireBridge().closePopups();
          break;
        case 'newChat':
        case 'switchChat': {
          chatContexts.set(sessions.active,{selected,virtualSelected,draft,draftItems,lastQueuedId});
          if(message.type==='newChat')sessions.create();else sessions.select(message.id);
          const saved=chatContexts.get(sessions.active);selected=saved?.selected||[];virtualSelected=saved?.virtualSelected||[];draft=saved?.draft||null;draftItems=saved?.draftItems||null;lastQueuedId=saved?.lastQueuedId||null;break;
        }
        case 'renameChat': {
          const item=sessions.get(message.id);
          const value=await vscode.window.showInputBox({title:'Rename chat',value:item.title,prompt:'Local conversation name'});
          if(value!==undefined&&panel===owner)sessions.rename(item.id,value);
          break;
        }
        case 'deleteChat': {
          const bridge=requireBridge(),item=sessions.get(message.id);
          if(item.id===sessions.active?draft:chatContexts.get(item.id)?.draft)throw Error('Discard that chat’s prompt preview first.');
          const expectedUrl=item.url;
          if ([...bridge.jobs.values()].some(job=>job.sessionId===item.id && job.status==='delivered')) throw Error('Finish or cancel the current request before deleting this chat.');
          const buttons=item.url?['Delete in VS Code only','Delete in VS Code & Gemini']:['Delete in VS Code only'];
          const confirm=await vscode.window.showWarningMessage('Delete entire conversation?',{modal:true,detail:item.title+' — Unapproved proposals will be discarded. Applied changes are kept.'+(item.url?' Deleting in Gemini permanently removes every message in this conversation.':'')},...buttons);
          if(!buttons.includes(confirm)||panel!==owner||requireBridge()!==bridge)break;
          const deleteRemote=confirm==='Delete in VS Code & Gemini';
          const wasActive=sessions.active===item.id;
          const parents=await require('./history').deleteConversation(bridge,sessions,item.id,expectedUrl,deleteRemote,security.forgetJobs,()=>panel===owner && requireBridge()===bridge);
          for(const id of parents)retryInputs.delete(id);
          chatContexts.delete(item.id);
          if(wasActive){const saved=chatContexts.get(sessions.active);selected=saved?.selected||[];virtualSelected=saved?.virtualSelected||[];draft=saved?.draft||null;draftItems=saved?.draftItems||null;lastQueuedId=saved?.lastQueuedId||null;}
          notice=deleteRemote?'Chat deleted locally and queued for deletion in Gemini Web.':'Local chat deleted.';break;
        }
        case 'exportMarkdown': await exportMarkdown(owner);break;
        case 'pair': await vscode.commands.executeCommand('geminiEdit.pair');break;
        case 'removeFile':
          if(!draft&&Number.isInteger(message.index)&&selected[message.index]?.label===message.label)selected.splice(message.index,1);
          break;
        case 'files': await pickFiles();break;
        case 'attachMention': {
          if(draft)throw Error('Discard the prompt preview before changing its context.');
          if(typeof message.uri!=='string'||!message.uri)throw Error('Invalid file reference.');
          const uri=vscode.Uri.parse(message.uri);
          const canonicalPath=security.assertFile(uri);
          if(fs.statSync(canonicalPath).size>MAX_FILE)throw Error('File exceeds 128 KiB. Select a smaller range in the editor.');
          const label=vscode.workspace.asRelativePath(uri);
          if(!selected.some(entry=>entry.uri.toString()===uri.toString())){
            if(selected.length>=MAX_FILES)throw Error('Choose at most five files.');
            selected=[...selected,{uri,label}];
          }
          break;
        }
        case 'attachMentionFolder': {
          if(draft)throw Error('Discard the prompt preview before changing its context.');
          const folder=typeof message.folder==='string'?message.folder.replace(/\\/g,'/').replace(/^\/+|\/+$/g,''):'';
          const roots=vscode.workspace.workspaceFolders || [];
          if(!vscode.workspace.isTrusted || !roots.length)throw Error('Open a trusted workspace first.');
          const root=folder==='.' && roots.length===1 && roots[0].name;
          if(!root && (!folder || folder.split('/').some(p=>!p || p==='.' || p==='..') || isSensitivePath(folder)))throw Error('Invalid folder reference.');
          const cached=await refreshMentionCache();
          if(!root && !cached.some(entry=>entry.label.startsWith(folder+'/')))throw Error('Folder unavailable. Select it again with @.');
          const item={id:'folder:'+folder,folder,label:'@'+(root||folder)+'/',roots:roots.map(r=>r.uri.toString()).join('|')};
          const rest=virtualSelected.filter(v=>v.id!==item.id);
          if(rest.length>=2)throw Error('Attach up to two folders or other context providers per message.');
          virtualSelected=[...rest,item];
          notice=item.label+' · Includes subfolders. Use Preview prompt to check the selected files.';
          break;
        }
        case 'projectMemory': {
          const job=message.id?requireBridge().jobs.get(message.id):null;
          if(message.id && (!job?.reply || job.sessionId!==sessions.active))throw Error('Reply unavailable.');
          notice=await memory.edit(vscode.window,job?.reply)||'';
          break;
        }
        case 'manageContext': {
          if(!workspaceState || !vscode.workspace?.isTrusted || vscode.workspace.workspaceFolders?.length!==1)
            throw Error('Open a trusted local project to manage automatic context.');
          if(draft)throw Error('Discard the preview before changing context.');
          const ignored=exclusions();
          const files=await refreshMentionCache();
          const paths=[...new Set([...ignored,...files.map(f=>f.label)])];
          const picks=await vscode.window.showQuickPick(paths.map(label=>({label,picked:ignored.has(label)})),{
            canPickMany:true,title:'Context Manager · exclude checked files from automatic reads and folder mentions',
            placeHolder:'Select files to exclude. Uncheck all to reset. Explicit attachments still work.'
          });
          if(!picks || panel!==owner || message.activeChat!==sessions.active)break;
          await workspaceState.update(ignoreKey,picks.map(p=>p.label));
          index?.clear();
          notice=picks.length+' files excluded from automatic reads and folders.';
          break;
        }
        case 'browseIndex': {
          if(draft)throw Error('Discard the preview first.');
          const ws=vscode.workspace;
          if(!ws?.isTrusted || ws.workspaceFolders?.length!==1 || ws.workspaceFolders[0].uri.scheme!=='file' || !setting(ws,'projectIndex'))throw Error('Enable Project Index and open a trusted local folder.');
          const rows=await require('./project-context').projectContext(ws,security,'',null,currentIndex(),false,{browse:true,ignored:exclusions()});
          const pick=await vscode.window.showQuickPick(rows.map(r=>({label:r.path,description:r.symbols.join(' · '),detail:r.dependencies.join(', '),uri:r.uri})),
            {title:'Project index · '+rows.length+' files',placeHolder:'Search a symbol, dependency or path to attach a file',matchOnDescription:true,matchOnDetail:true});
          if(!pick || panel!==owner || sessions.active!==message.activeChat)break;
          security.assertFile(pick.uri);
          if(selected.some(i=>i.uri.toString()===pick.uri.toString()))break;
          if(selected.length>=MAX_FILES)throw Error('Choose at most five files.');
          selected.push({label:pick.label,uri:pick.uri,fromSearch:true});
          notice='Index selection attached. Preview required before sending.';
          break;
        }
        case 'attachTerminal': {
          if(draft)throw Error('Discard the preview first.');
          const output=await terminal.attachment();
          const rest=virtualSelected.filter(v=>v.id!=='terminal');
          if(rest.length>=2)throw Error('Remove a context provider first.');
          virtualSelected=[...rest,output];
          notice='Terminal output attached. Review the prompt before sending.';
          break;
        }
        case 'openTerminal':
        case 'commitStaged':
          void vscode.commands.executeCommand('geminiEdit.'+message.type).catch(report);
          break;
        case 'searchWorkspace': {
          if(draft)throw Error('Discard the preview before adding files.');
          const added=await require('./workspace-search').pickSearchResults(vscode,security,selected,MAX_FILES);
          if(added && panel===owner && message.activeChat===sessions.active){
            selected.push(...added);
            notice='Search results attached locally. Your next Send will open a preview.';
          }
          break;
        }
        case 'restoreCheckpoint': await security.checkpoints.restore();break;
        case 'clear': if(draft)throw new Error('Discard the preview first.');selected=[];virtualSelected=[];break;
        case 'chooseZipScope': {
          if(draft)throw Error('Discard the preview before changing ZIP contents.');
          const item=virtualSelected.find(v=>v.id==='project-zip');
          if(!item)throw Error('Attach @zip first.');
          const scope=await chooseZipScope(vscode.workspace,vscode.window,item.scope);
          if(scope){
            item.scope=scope;
            item.label='ZIP · '+scope.labels.length+' selections · '+scope.files.length+' candidates';
          }
          break;
        }
        case 'attachVirtual': {
          if(draft)throw Error('Discard the prompt preview before changing its context.');
          const item=await virtualProvider(message.virtualId);
          if (!item) throw Error('Unknown context provider.');
          const rest=virtualSelected.filter(v=>v.id!==item.id);
          if(rest.length>=2)throw Error('Remove a folder or context provider first.');
          virtualSelected=[...rest,item];
          notice = 'Attached ' + item.label + '.';
          break;
        }
        case 'removeVirtual':
          if (!draft && typeof message.id === 'string') {
            virtualSelected = virtualSelected.filter(v => v.id !== message.id);
          }
          break;
        case 'previewEditor':
        case 'prepare': await prepare(message,owner);break;
        case 'sendDirect': {
          await prepare(message,owner);
          if(selected.some(item=>item.fromSearch) || draft.hasTerminal)break;
          await send(draft.id,owner,true);
          break;
        }
        case 'send': await send(message.id,owner);break;
        case 'discard': if(draft?.id===message.id){draft=null;draftItems=null;}break;
        case 'retry': {
          const bridge=requireBridge(),job=bridge.jobs.get(message.id);
          if(!isConversation(job)||job.sessionId!==sessions.active||!['pending','delivered'].includes(job.status)||job.send&&!['not-sent'].includes(job.send.state))throw Error('Only a known unsent request may be retried.');
          job.retryRequested=true;job.progress=null;bridge.changed(job);notice='Retry requested. The background worker will verify the original draft and chat before sending.';break;
        }
        case 'retryFailed': {
          const bridge=requireBridge(),job=bridge.jobs.get(message.id);
          if(!isConversation(job)||job.sessionId!==sessions.active||job.status!=='failed')throw Error('Only a failed request may be retried.');
          if(draft)throw Error('Discard the current preview first.');
          const saved=retryInputs.get(job.initialId||job.id);
          if(!saved && job.contextLabels?.some(label=>label.startsWith('ZIP · ')))throw Error('Reattach the project ZIP and preview it before sending again.');
          const baseInstruction=saved?.instruction||job.instruction;
          const instruction=job.kind==='agent'&&/JSON|schema|code block/i.test(job.error||'')&&!/valid fenced JSON/i.test(baseInstruction)
            ? baseInstruction+'\n\nReturn ONLY one complete, valid fenced JSON block using a ```text code fence (never ```json) matching the requested schema.'
            : baseInstruction;
          const retryModel=saved?saved.requestedModel:(job.requestedModel??null);
          const catalog=readModelCatalog(vscode.workspace);
          const originalSpec=saved?.modelSpec??job.requestedModelSpec;
          if(retryModel)checkRetryModel(retryModel,originalSpec,
            catalog.validIds.has(retryModel)?retryModel:null,catalog.specFor(retryModel));
          const prevSelected=selected, prevVirtual=virtualSelected;
          if(saved?.providers?.length && virtualSelected.length)throw Error('Remove current attachments before retrying a request with saved context.');
          if(saved?.folders?.length && !virtualSelected.length)virtualSelected=saved.folders;
          if(saved?.items?.length&&!selected.length)selected=saved.items.map(entry=>({...entry}));
          try{
            for(const provider of saved?.providers||[]){
              const item=provider==='project-zip' && saved.customZip ? {...saved.customZip} : await virtualProvider(provider);
              if(!item)throw Error('Reattach the original context before retrying.');
              virtualSelected=[...virtualSelected,item];
            }
            await prepare({type:'prepare',kind:job.kind,instruction,requestedTool:saved?.requestedTool||job.requestedTool||'chat',requestedModel:retryModel},owner,retryModel?{originalSpec}:undefined);
            if(!saved?.providers?.length)await send(draft.id,owner,true);
          }catch(err){selected=prevSelected;virtualSelected=prevVirtual;throw err;}
          break;
        }
        case 'cancel': {
          const bridge=requireBridge(),job=bridge.jobs.get(message.id);
          if(!isConversation(job)||job.sessionId!==sessions.active||!['pending','delivered','tool-confirm'].includes(job.status))throw new Error('Request is no longer waiting.');
          const inFlight=job.send?.state!=='not-sent'&&Boolean(job.send?.clickBy||['sent','uncertain'].includes(job.send?.state));
          if(job.send?.state==='attempted'&&!inFlight)job.send.state='not-sent';
          job.status='cancelled';job.retryRequested=false;job.pendingTool=null;job.fileUpload=null;job.streamText='';job.prompt='';job.targets=[];bridge.changed(job);
          notice=job.pendingTool===null && inFlight?'Stopped waiting locally. Send was already authorized and may have reached Gemini. Check the original chat before resending.':
            'Cancelled before automatic Send. An unsent draft may remain in Gemini.';break;
        }
        case 'deleteHistory':
        case 'clearHistory': {
          const bridge=requireBridge();
          sessions.sync(bridge.jobs);
          const parents=message.type==='clearHistory'?historyParents(new Map([...bridge.jobs].filter(([,job])=>job.sessionId===sessions.active))):[message.id];
          if(message.type==='deleteHistory'&&bridge.jobs.get(message.id)?.sessionId!==sessions.active)throw Error('Select the original chat first.');
          const entries=historyEntries(bridge.jobs,parents).filter(job=>job.sessionId===sessions.active);
          if(entries.some(job=>isConversation(job)&&job.delivery&&!job.conversationUrl&&!sessions.get().url&&job.status==='delivered'&&job.send?.state!=='not-sent'))throw Error('Cancel this uncertain first send before clearing its local history.');
          if(!entries.length&&message.type!=='clearHistory')throw new Error('No conversation history to remove.');
          const active=entries.some(job=>['pending','delivered','tool-confirm','review','applying'].includes(job.status));
          if(active||message.type==='clearHistory') {
            const confirm=await vscode.window.showWarningMessage(message.type==='clearHistory'?'Clear messages and start a fresh Gemini context?':'Delete this local conversation?',{modal:true,detail:message.type==='clearHistory'?'Local messages, drafts and unapproved proposals will be discarded. This chat will use a new Gemini conversation. Applied changes and Gemini Web history are not deleted.':'This removes the selected local message only. Gemini Web context and applied changes are not affected.'},'Delete history');
            if(confirm!=='Delete history'||panel!==owner||requireBridge()!==bridge)break;
          }
          const removed=removeHistory(bridge,parents,security.forgetJobs);
          for(const id of parents)retryInputs.delete(id);
          if(message.type==='clearHistory'){const old=sessions.active; sessions.reset(old);chatContexts.delete(old);selected=[];virtualSelected=[];draft=null;draftItems=null;lastQueuedId=null;notice='Local messages cleared. This chat now starts with a fresh Gemini context.';}else notice=removed?'Local message removed. Gemini Web still retains its context. Clear messages to start fresh.':'No conversation history remains.';
          break;
        }
        case 'acceptProposal':
        case 'rejectProposal':
        case 'reviewInline':
        case 'review': {
          const job=requireBridge().jobs.get(message.id);
          if(!job?.agentParentId||job.sessionId!==sessions.active||job.status!=='review')throw new Error('Proposal is no longer available.');
          if(message.type==='acceptProposal'){
            if(job.partialReview)throw Error('Apply the selected changes from the editor.');
            await acceptProposal(job);
          }
          else if(message.type==='rejectProposal')await rejectProposal(job);
          else if(message.type==='reviewInline')await reviewInline(job);
          else await preview(job,false);
          break;
        }
        case 'restoreAllChanges':
          await security.checkpoints.restoreAll(sessions.active,message.id);
          break;
        case 'viewAllChanges': {
          const combined=security.checkpoints.allChanges(sessions.active);
          const file=combined.files.find(f=>f.id===message.id);
          if(file)await viewAppliedDiff(file);
          else if(combined.id===message.id&&combined.files.length)await openMultiDiff(combined.files);
          else throw Error('Changes are no longer available in this chat.');
          break;
        }
        case 'viewAppliedDiff': {
          const job = appliedFile(message.id);
          if (!job?.agentParentId || job.sessionId !== sessions.active || !['applied', 'restored'].includes(job.status)) {
            throw new Error('Proposal is no longer available.');
          }
          if (viewAppliedDiff) await viewAppliedDiff(job);
          else await preview(job, false);
          break;
        }
        case 'openMultiDiff': {
          const bridge = requireBridge();
          let all = [];
          if (message.id) {
            const parent = bridge.jobs.get(message.id);
            if (parent?.kind !== 'agent' || parent.sessionId !== sessions.active) throw new Error('Agent group is not in the active chat.');
            all = turnFiles(parent,bridge);
          } else {
            all = [...bridge.jobs.values()].filter(c => c.sessionId === sessions.active);
          }
          const rev = all.filter(c => c?.status === 'review');
          const children = rev.length ? rev : all.filter(c => c?.status === 'applied');
          if (!children.length) throw new Error('No proposals available to compare.');
          if (openMultiDiff) await openMultiDiff(children);
          else for (const c of children) {
            if (c.status === 'applied' && viewAppliedDiff) await viewAppliedDiff(c);
            else await preview(c, false);
          }
          break;
        }
        case 'reviewGroup': {
          const bridge=requireBridge(), parent=bridge.jobs.get(message.id);
          if(parent?.kind!=='agent'||parent.sessionId!==sessions.active||parent.status!=='completed')throw new Error('Agent group is not ready.');
          const jobs=(parent.childIds||[]).map(id=>bridge.jobs.get(id)).filter(job=>job?.status==='review');
          if(!jobs.length)throw new Error('No remaining pending proposals.');
          await security.reviewBatch(jobs);break;
        }
        case 'applyBatch': {
          const parent=requireBridge().jobs.get(message.id);
          if(parent?.kind!=='agent'||parent.sessionId!==sessions.active||parent.status!=='completed')throw new Error('Agent group is not ready.');
          await security.applyBatch(parent.id);break;
        }
        case 'setStartMode': {
          if(typeof message.tasks!=='boolean'||sessions.get().url||sessions.get().uncertain)break;
          const config=vscode.workspace.getConfiguration('geminiEdit');
          const global=config.inspect('preferTasks')?.workspaceValue===undefined;
          await config.update('preferTasks',message.tasks,global);
          break;
        }
        case 'setAutoAccept': {
          autoAccept = Boolean(message.enabled);
          if(!autoAccept)revokeAutoAccept();
          try { await vscode.workspace?.getConfiguration?.('geminiEdit')?.update?.('autoAccept', autoAccept, true); } catch {}
          notice = autoAccept
            ? 'Auto-accept ON: agent edits and new files will be applied automatically (checkpoints saved).'
            : 'Auto-accept OFF: agent edits require your review.';
          break;
        }
        case 'setIncludeActiveFile': {
          includeActiveFile = Boolean(message.enabled);
          break;
        }
        case 'fixActiveErrors': {
          const openFile = activeEditorFile();
          if (!openFile) throw Error('Open a permitted workspace file first.');
          const diags = diagnosticsFor(openFile.uri);
          if (!diags.length) throw Error('No errors or warnings found in ' + openFile.label + '.');
          await prepare({
            type: 'prepare', kind: 'agent', requestedTool: 'chat',
            requestedModel: message.requestedModel ?? null,
            instruction: 'Fix the reported editor errors and warnings in ' + openFile.label + ' with minimal changes. Preserve unrelated behavior.',
            forceOpenFile: true
          }, owner);
          await send(draft.id, owner, true);
          break;
        }
        case 'fixPostEditErrors': {
          const bridge = requireBridge(), job = bridge.jobs.get(message.id);
          if (job?.kind !== 'agent' || job.sessionId !== sessions.active || !job.postEditErrors?.length) {
            throw Error('No post-edit errors to fix.');
          }
          const seen = new Set();
          const quickItems = [];
          for (const err of job.postEditErrors) {
            if (!err?.uri || seen.has(err.uri) || quickItems.length >= MAX_FILES) continue;
            seen.add(err.uri);
            const uri = vscode.Uri.parse(err.uri);
            security.assertFile(uri);
            quickItems.push({ uri, label: err.filename || vscode.workspace.asRelativePath(uri) });
          }
          if (!quickItems.length) throw Error('No valid target files for post-edit errors.');
          const summary = job.postEditErrors.slice(0, 12).map(e => `${e.filename}:${e.line} — ${e.message}`).join('\n');
          await prepare({
            type: 'prepare', kind: 'agent', requestedTool: 'chat',
            requestedModel: message.requestedModel ?? job.requestedModel ?? null,
            instruction: 'Fix these newly introduced errors using minimal patches while preserving existing behavior:\n' + summary,
            quickItems
          }, owner);
          await send(draft.id, owner, true);
          break;
        }
        case 'acceptAllProposals': {
          const bridge = requireBridge(), parent = bridge.jobs.get(message.id);
          if (parent?.kind !== 'agent' || parent.sessionId !== sessions.active || parent.status !== 'completed') throw Error('Agent group is not ready.');
          const children = (parent.childIds || []).map(id => bridge.jobs.get(id)).filter(c => c?.status === 'review' && !c.partialReview);
          if (!children.length) throw Error('No pending proposals to accept.');
          let applied = 0;
          if (acceptGroup) {
            applied = await acceptGroup(parent, children);
          } else {
            for (const child of children) {
              await acceptProposal(child);
              applied++;
            }
          }
          notice = 'Applied ' + applied + ' file change' + (applied === 1 ? '' : 's') + '.';
          break;
        }
        case 'rejectAllProposals': {
          const bridge = requireBridge(), parent = bridge.jobs.get(message.id);
          if (parent?.kind !== 'agent' || parent.sessionId !== sessions.active || parent.status !== 'completed') throw Error('Agent group is not ready.');
          const children = (parent.childIds || []).map(id => bridge.jobs.get(id)).filter(c => c?.status === 'review');
          if (!children.length) throw Error('No pending proposals to reject.');
          for (const child of children) await rejectProposal(child);
          notice = 'Rejected ' + children.length + ' proposal' + (children.length === 1 ? '' : 's') + '.';
          break;
        }
        case 'restoreTurnCheckpoint': {
          const bridge = requireBridge(), parent = bridge.jobs.get(message.id);
          if (parent?.kind !== 'agent' || parent.sessionId !== sessions.active) throw Error('Agent turn is not in the active chat.');
          if (!security.checkpoints?.restoreGroup) throw Error('Checkpoint undo is unavailable.');
          const restored = await security.checkpoints.restoreGroup(parent.id);
          if (restored) notice = 'Restored turn changes from checkpoint.';
          break;
        }
        case 'restoreFileCheckpoint': {
          const job = appliedFile(message.id);
          if (!job?.agentParentId || job.sessionId !== sessions.active) throw Error('Proposal file is not in the active chat.');
          if (!security.checkpoints?.restoreEntry) throw Error('Per-file checkpoint undo is unavailable.');
          const restored = await security.checkpoints.restoreEntry(job.id);
          if (restored) notice = 'Restored ' + job.filename + ' from checkpoint.';
          break;
        }
        case 'openProjectRules': {
          const uri = projectRulesUri();
          if (!uri) throw Error('Open a single trusted local workspace folder first.');
          const canonical = security.assertFile(uri, true, false);
          if (!fs.lstatSync(canonical, { throwIfNoEntry: false })) {
            const edit = new vscode.WorkspaceEdit();
            edit.createFile(uri, {
              overwrite: false,
              ignoreIfExists: true,
              contents: Buffer.from('# Gemini Edit Agent Rules\n\n- Keep changes minimal and match existing project conventions.\n- Run relevant checks/tests after edits.\n')
            });
            if (!await vscode.workspace.applyEdit(edit)) throw Error('Could not create .gemini-edit-rules.md.');
          }
          const doc = await vscode.workspace.openTextDocument(uri);
          await vscode.window.showTextDocument(doc, { preview: false });
          break;
        }
        case 'runAgentCommand': {
          const bridge = requireBridge(), job = bridge.jobs.get(message.id);
          if (job?.kind !== 'agent' || job.sessionId !== sessions.active || !Array.isArray(job.commands)) throw Error('Agent commands are unavailable.');
          if (!Number.isInteger(message.index) || message.index < 0 || message.index >= job.commands.length) throw Error('Invalid command selection.');
          const entry = job.commands[message.index];
          if (typeof entry?.command !== 'string' || !entry.command.trim() || /[\x00-\x1f\x7f]/.test(entry.command)) throw Error('Invalid command string.');
          const folders = vscode.workspace?.workspaceFolders?.filter(f => f.uri.scheme === 'file');
          if (!vscode.workspace?.isTrusted || !folders?.length) throw Error('Open a trusted local workspace first.');
          const ok = await vscode.window.showWarningMessage('Run Agent command in terminal?', {
            modal: true,
            detail: folders[0].uri.fsPath + '\n\n' + entry.command + (entry.reason ? '\n\n' + entry.reason : '')
          }, 'Run in terminal');
          if (ok !== 'Run in terminal' || panel !== owner) break;
          if(!vscode.workspace.isTrusted || folders[0].uri.toString()!==vscode.workspace.workspaceFolders?.[0]?.uri.toString())throw Error('Workspace changed.');
          const term = trackTerminal(vscode.window.createTerminal({ name: 'Gemini Edit', cwd: folders[0].uri }));
          terminal.reset();
          term.show();
          if(term.shellIntegration?.executeCommand)term.shellIntegration.executeCommand(entry.command);
          else term.sendText(entry.command, true);
          notice = 'Command sent. After it finishes, attach @terminal to review its output in this chat.';
          break;
        }
        case 'approveAgentTool': {
          const bridge = requireBridge(), job = bridge.jobs.get(message.id);
          if (job?.kind !== 'agent' || job.status !== 'tool-confirm' || !job.pendingTool || job.sessionId !== sessions.active) {
            throw Error('Agent tool confirmation is unavailable.');
          }
          const folders = vscode.workspace?.workspaceFolders?.filter(f => f.uri.scheme === 'file');
          if (!vscode.workspace?.isTrusted || folders?.length !== 1 || job.agentPlan?.root !== folders[0].uri.toString()) {
            throw Error('Open the same trusted local workspace folder first.');
          }
          const pt = job.pendingTool;
          const ok = await vscode.window.showWarningMessage('Run Agent tool command in terminal?', {
            modal: true,
            detail: folders[0].uri.fsPath + '\n\n' + pt.command + (pt.reason ? '\n\n' + pt.reason : '')
          }, 'Run & send output');
          if (ok !== 'Run & send output' || panel !== owner) break;
          if (requireBridge() !== bridge || bridge.jobs.get(job.id) !== job || job.status !== 'tool-confirm') {
            throw Error('Tool confirmation is no longer active.');
          }
          if (!vscode.workspace.isTrusted || folders[0].uri.toString() !== vscode.workspace.workspaceFolders?.[0]?.uri.toString()) {
            throw Error('Workspace changed.');
          }
          const rawTimeout = setting(vscode.workspace, 'agentCommandTimeout', 180);
          const timeoutSec = Number.isInteger(rawTimeout) ? Math.max(10, Math.min(600, rawTimeout)) : 180;
          const timeoutMs = timeoutSec * 1000;
          const { exitCode, output } = await runTool(vscode,pt.command,folders[0].uri.fsPath,timeoutMs);
          if (requireBridge() !== bridge || bridge.jobs.get(job.id) !== job || job.status !== 'tool-confirm') {
            throw Error('Tool confirmation is no longer active.');
          }
          const next = buildToolContinuation(job, pt, { approved: true, exitCode, output }, vscode.workspace);
          bridge.resumeAgentStep(job.id, next);
          notice = 'Command output queued for Gemini.';
          break;
        }
        case 'denyAgentTool': {
          const bridge = requireBridge(), job = bridge.jobs.get(message.id);
          if (job?.kind !== 'agent' || job.status !== 'tool-confirm' || !job.pendingTool || job.sessionId !== sessions.active) {
            throw Error('Agent tool confirmation is unavailable.');
          }
          const next = buildToolContinuation(job, job.pendingTool, { approved: false, deniedReason: 'User declined command execution.' }, vscode.workspace);
          bridge.resumeAgentStep(job.id, next);
          notice = 'Command denied. Continuing without execution.';
          break;
        }
        case 'openProposalFile': {
          const job = appliedFile(message.id);
          if (!job?.agentParentId || job.sessionId !== sessions.active || !job.uri) throw Error('Proposal file is unavailable.');
          const uri = vscode.Uri.parse(job.uri);
          security.assertFile(uri);
          const doc = await vscode.workspace.openTextDocument(uri);
          await vscode.window.showTextDocument(doc, { preview: false });
          break;
        }
        default: throw new Error('Unsupported panel action.');
      }
    }catch(error){notice=error.message;report(error);}
    finally{if(panel!==owner){draft=null;draftItems=null;selected=[];virtualSelected=[];chatContexts.clear();}attachingMention=false;busy=false;render();}
  }
  function bindChat(owner){
    panel=owner;
    owner.webview.onDidReceiveMessage(message=>void handle(message,owner));
    owner.onDidDispose(()=>{if(panel===owner)panel=null;});
    owner.webview.html=html(randomBytes(18).toString('base64'));
    owner.onDidChangeVisibility?.(render);
    owner.onDidChangeViewState?.(render);
    render();
  }
  const viewWaiters=new Set();
  const sidebar=vscode.window.registerWebviewViewProvider?.('geminiEdit.chatView',{
    resolveWebviewView(view){
      view.webview.options={enableScripts:true,localResourceRoots:[]};
      bindChat(view);
      for(const ready of viewWaiters)ready();
      viewWaiters.clear();
    }
  },{webviewOptions:{retainContextWhenHidden:true}});
  async function open(){
    requireBridge();
    if(panel){
      if(panel.show)panel.show(false);
      else panel.reveal?.(panel.viewColumn||vscode.ViewColumn.Beside);
      render();
      return;
    }
    if(sidebar){
      try {
        await vscode.commands.executeCommand('geminiEdit.chatView.focus');
        // VS Code can complete the focus command before resolving the view.
        if(!panel)await new Promise((resolve,reject)=>{
          const ready=()=>{clearTimeout(timer);resolve();};
          const timer=setTimeout(()=>{
            viewWaiters.delete(ready);
            reject(Error('Gemini Edit sidebar did not open.'));
          },5000);
          viewWaiters.add(ready);
        });
        return;
      } catch(error){
        if(!/command .*not found/i.test(error.message))throw error;
      }
    }
    bindChat(vscode.window.createWebviewPanel('geminiEdit.chat','Gemini Edit Chat',vscode.ViewColumn.Beside,{enableScripts:true,localResourceRoots:[],retainContextWhenHidden:true}));
  }
  async function search(){
    await open();
    return handle({type:'searchWorkspace',activeChat:sessions.active},panel);
  }
  async function runQuickAction({ action, uri, range } = {}) {
    const editorAtStart = vscode.window.activeTextEditor;
    const selectionAtStart = editorAtStart?.selection;
    await open();
    const owner = panel;
    if (!owner) return;
    if (action === 'reviewDiff') {
      await handle({
        type: 'sendDirect',
        activeChat: sessions.active,
        kind: 'chat',
        requestedTool: 'chat',
        instruction: 'Review the current Git diff for bugs, regressions, edge cases, and maintainability improvements.',
        autoGitDiff: true
      }, owner);
      return;
    }
    const active = editorAtStart;
    const targetUri = uri?.scheme ? uri : active?.document?.uri;
    if (!targetUri) throw Error('Open a workspace file first.');
    const canonicalPath = security.assertFile(targetUri);
    const doc = active?.document?.uri?.toString() === targetUri.toString()
      ? active.document
      : await vscode.workspace.openTextDocument(targetUri);
    const effectiveRange = range && !range.isEmpty
      ? range
      : (active?.document?.uri?.toString() === targetUri.toString() && !selectionAtStart?.isEmpty ? selectionAtStart : null);
    const baseLabel = (vscode.workspace?.asRelativePath?.(targetUri) || targetUri.fsPath || targetUri.toString()).replace(/\\/g, '/');
    let item = { uri: targetUri, label: baseLabel };
    if (effectiveRange) {
      const lines = (effectiveRange.start.line + 1) + '–' + (effectiveRange.end.line + (effectiveRange.end.character ? 1 : 0));
      const target = { ...captureTarget(doc, effectiveRange), canonicalPath, selectionOnly: true, lines };
      boundedText(target.selectedText, 'Selection', MAX_FILE);
      item = { uri: targetUri, label: baseLabel + ' · L' + lines, target };
    } else if (fs.statSync(canonicalPath).size > MAX_FILE) {
      throw Error('File exceeds 128 KiB. Select a smaller range in the editor.');
    }
    const actions = {
      explain: { kind: 'chat', instruction: 'Explain this code clearly: purpose, inputs/outputs, control flow, and any subtle edge cases.' },
      fix: { kind: 'agent', instruction: 'Fix the reported errors, warnings, or bugs in this code with minimal changes. Preserve unrelated behavior.' },
      refactor: { kind: 'agent', instruction: 'Refactor this code for readability and maintainability while strictly preserving existing behavior.' },
      tests: { kind: 'agent', instruction: 'Write focused unit tests or verification assertions covering normal behavior and edge cases for this code.' }
    };
    const spec = actions[action];
    if (!spec) throw Error('Unknown quick action.');
    await handle({
      type: 'sendDirect',
      activeChat: sessions.active,
      kind: spec.kind,
      requestedTool: 'chat',
      instruction: spec.instruction,
      quickItems: [item]
    }, owner);
  }
  function onStream({ job, text } = {}) {
    if (!panel || !job || job.sessionId !== sessions.active || job.status !== 'delivered') return;
    void panel.webview.postMessage({ type: 'stream', id: job.id, text: typeof text === 'string' ? text : '' });
  }
  return {sessions,attach,open,inSidebar:()=>Boolean(panel?.show),render,onStream,search,runQuickAction,notify,isAutoAccept:()=>autoAccept,dispose:()=>{configTracker?.dispose();terminal.dispose();index?.clear();editorTracker?.dispose();selectionTracker?.dispose();diagnosticsTracker?.dispose();sidebar?.dispose();panel?.dispose?.();},onConversation:async(job,body)=>{
    const next=await nextRead(job,body,vscode.workspace,currentIndex(),exclusions(),{vscode,security});
    if(next?.pendingTool)return next;
    if(next)return {next};
    try {
      return await prepareResult(job,body,async target=>targetSnapshot(target,await openTarget(target)),name=>security.newTarget(job.createRoot,name),async relPath=>{
        const info=security.resolveAgentPath(job.createRoot,relPath);
        if(!info.exists)return info.target;
        const doc=await vscode.workspace.openTextDocument(info.uri);
        if(security.assertFile(info.uri)!==info.canonicalPath)throw new Error('A target file path changed.');
        return {...captureTarget(doc),canonicalPath:info.canonicalPath};
      });
    } catch (error) {
      const recovery = buildPatchRecovery(job, error, vscode.workspace);
      if (recovery) return { next: recovery };
      throw error;
    }}};
}

module.exports={createChatPanel,html};
