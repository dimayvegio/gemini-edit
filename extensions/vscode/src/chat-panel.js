'use strict';
const fs = require('node:fs');
const {html} = require('./chat-view');
const {createSessions,route}=require('./sessions');
const {boundedText} = require('./model');
const {historyParents, historyEntries, removeHistory} = require('./history');
const { randomBytes } = require('node:crypto');
const { assertFresh } = require('./model');
const { MAX_FILES, MAX_FILE, isConversation, makeConversation, prepareResult } = require('./conversation');

function createChatPanel({ vscode, security, requireBridge, captureTarget, documentSnapshot, preview, reviewInline, acceptProposal, rejectProposal, report, storage }) {
  const sessions=createSessions(), chatContexts=new Map();
  let panel = null, selected = [], draft = null, busy = false, notice = '', lastQueuedId = null;
  let queueNotice = '',focusRequest=null;
  const proposalView=require('./proposal-view').proposalView;
  const notified=new WeakSet();
  async function notify(job){
    if(!job || !isConversation(job) || !job.sessionId || job.archived ||
        !['completed','failed'].includes(job.status) || notified.has(job))return;
    notified.add(job);
    if(panel?.active && vscode.window.state?.focused!==false && sessions.active===job.sessionId)return;
    if(!vscode.workspace.getConfiguration('geminiEdit').get('notifyOnCompletion',true))return;
    const text=job.status==='failed'?'Gemini Edit: Request failed. Check the chat for details.':
      job.kind==='agent'?'Gemini Edit: '+(job.childIds?.length||0)+' file proposals ready to review.':'Gemini Edit: Your reply is ready.';
    const action=await vscode.window.showInformationMessage(text,'Open chat');
    if(action!=='Open chat' || requireBridge().jobs.get(job.id)!==job)return;
    if(busy)throw Error('Finish the current chat action before switching chats.');
    sessions.get(job.sessionId);
    open();
    if(sessions.active!==job.sessionId)await handle({type:'switchChat',id:job.sessionId,activeChat:sessions.active},panel);
  }
  let lastEditor=vscode.window.activeTextEditor;
  const editorTracker=vscode.window.onDidChangeActiveTextEditor?.(editor=>{
    if(editor?.document.uri.scheme==='file')lastEditor=editor;
  });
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
  function render() {
    let bridge;
    try { bridge = requireBridge(); } catch { return; }
    sessions.sync(bridge.jobs);
    storage?.save(sessions,bridge.jobs,bridge.revision);
    if (!panel) return;
    // A queue acknowledgement is not a permanent notice. Once Chrome has
    // reported progress, let the turn show its real status (or its answer).
    const queued=bridge.jobs.get(lastQueuedId);
    if(queued?.status!=='pending'||queued.sessionId!==sessions.active||queued.progress)queueNotice='';
    const jobs = [...bridge.jobs.values()].filter(job=>isConversation(job)&&job.sessionId===sessions.active).map(job => ({
      id: job.id, contextLabels:job.contextLabels||[], kind: job.kind, requestedTool: job.requestedTool || 'chat',
      geminiUrl: sourceFor(job)||(job.archived?sessions.get().url:null),
      requestedModel:job.requestedModel||null, status: job.status, instruction: job.instruction, reply: job.reply || '', error: job.error || '', progress:job.progress||null, send: job.send?.state || '',
      files: (job.childIds || []).map(id => bridge.jobs.get(id)).filter(Boolean).map(proposalView)
    }));
    void panel.webview.postMessage({type:'state', focusRequest:focusRequest?.chat===sessions.active?focusRequest.id:null, busy, notice:notice||queueNotice, lastQueuedId, sourceUrl:latestSource(bridge), activeChat:sessions.active, chats:sessions.list(bridge.jobs), chatTitle:sessions.get().title, hasContext:Boolean(sessions.get().url||sessions.get().uncertain), connected:Date.now()-bridge.lastSeen<8000, backgroundAge:bridge.lastBackgroundSeen?Math.max(0,Math.round((Date.now()-bridge.lastBackgroundSeen)/1000)):null, files:selected.map(item=>item.label), historyCount:historyParents(new Map([...bridge.jobs].filter(([,job])=>job.sessionId===sessions.active))).length, draft:draft?{id:draft.id,prompt:draft.prompt,kind:draft.kind,requestedTool:draft.requestedTool,requestedModel:draft.requestedModel}:null, jobs});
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
    let item={uri,label};
    if(editor&&!editor.selection.isEmpty){
      if(editor.selections.length!==1)throw Error('Select a single range first.');
      const {start,end}=editor.selection;
      const lines=(start.line+1)+'–'+(end.line+(end.character?1:0));
      const target={...captureTarget(editor.document,editor.selection),canonicalPath,selectionOnly:true,lines};
      boundedText(target.selectedText,'Selection',MAX_FILE);
      item={uri,label:label+' · L'+lines,target};
    }else if(fs.statSync(canonicalPath).size>MAX_FILE)throw Error('File exceeds 64 KiB. Select a smaller range in the editor.');
    const rest=selected.filter(entry=>entry.uri.toString()!==uri.toString());
    if(rest.length>=MAX_FILES)throw Error('Choose at most five files.');
    open();
    selected=[...rest,item];
    if(quick)focusRequest={chat:sessions.active,id:randomBytes(8).toString('hex')};
    notice=quick?'':'Attached to this chat. Preview prompt to check what will be sent.';
    render();
  }
  async function pickFiles() {
    if (draft) throw new Error('Discard the prompt preview before changing its context.');
    const found = await vscode.workspace.findFiles('**/*', '**/{.git,.ssh,.aws,.gnupg,.kube,.vscode,node_modules,dist,build,.venv}/**', 500);
    const existing=new Map(selected.map(item=>[item.uri.toString(),item]));
    const candidates=new Map(selected.map(item=>[item.uri.toString(),item.uri]));
    for(const uri of found)candidates.set(uri.toString(),uri);
    const choices = [...candidates.values()].filter(uri => security.isAllowed(uri)).map(uri=>({uri,label:existing.get(uri.toString())?.label||vscode.workspace.asRelativePath(uri),picked:existing.has(uri.toString())}));
    const result = await vscode.window.showQuickPick(choices, {canPickMany:true,title:'Gemini Edit: Select up to five context / agent files',placeHolder:'Search by filename; selected files may be sent after review'});
    if (result === undefined) return;
    if (result.length > MAX_FILES) throw new Error('Choose at most five files.');
    selected = result.map(({uri,label})=>existing.get(uri.toString())||{uri,label});
  }
  async function prepare(message,owner) {
    if (draft) throw new Error('Send or discard the current draft first.');
    const bridge = requireBridge();
    sessions.sync(bridge.jobs);
    const session=sessions.get();
    if(session.uncertain)throw Error('This chat has an uncertain first send. Start a New chat to avoid mixing conversations.');
    if ([...bridge.jobs.values()].some(job=>isConversation(job)&&job.sessionId===session.id&&['pending','delivered'].includes(job.status))) throw new Error('Finish or cancel the current chat/agent request first.');
    const targets=[], canonicalPaths=new Set();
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
      target.diagnostics=vscode.languages.getDiagnostics(document.uri)
        .filter(d=>d.severity<=vscode.DiagnosticSeverity.Warning && (selection.isEmpty || selection.contains(d.range)))
        .slice(0,20).map(d=>({line:d.range.start.line+1,level:d.severity===0?'error':'warning',message:d.message.slice(0,500)}));
      if(!message.instruction?.trim()){
        if(!target.diagnostics.length)throw Error('No errors or warnings here. Enter a request to preview with editor context.');
        message={...message,kind:'agent',requestedTool:'chat',instruction:'Fix the reported editor errors and warnings with minimal changes. Preserve unrelated behavior.'};
      }
      items=[...selected.filter(item=>item.uri.toString()!==target.uri),{uri:document.uri,target}];
    }
    for (const item of items) {
      const canonicalPath=security.assertFile(item.uri);
      const key=process.platform==='win32'?canonicalPath.toLowerCase():canonicalPath;
      if(canonicalPaths.has(key)) throw new Error('Two selected paths resolve to the same file.');
      canonicalPaths.add(key);
      if(item.target){
        const doc=await openTarget(item.target);
        assertFresh(item.target,targetSnapshot(item.target,doc));
        targets.push(item.target);
        continue;
      }
      if(fs.statSync(canonicalPath).size>MAX_FILE) throw new Error('Context file exceeds 64 KiB: '+item.label);
      const doc=await vscode.workspace.openTextDocument(item.uri);
      if(security.assertFile(item.uri)!==canonicalPath) throw new Error('A selected file path changed.');
      targets.push({...captureTarget(doc),canonicalPath});
    }
    if(panel!==owner) throw new Error('The chat panel was closed.');
    const folders=vscode.workspace?.workspaceFolders;
    const createRoot=message.kind==='agent' && folders?.length===1 && vscode.workspace.isTrusted && folders[0].uri.scheme==='file' ? folders[0].uri.toString() : null;
    draft=makeConversation({kind:message.kind,createRoot,instruction:message.instruction,targets,sessionId:session.id,sessionUrl:session.url,requestedTool:message.requestedTool,requestedModel:message.requestedModel??null});
    notice='Review the exact prompt below. It has not been queued or sent.';
  }
  async function send(id, owner, direct = false) {
    const item=draft;
    if(!item||item.id!==id) throw new Error('This preview is no longer current.');
    // Opening later files can yield to an edit or rename of an earlier one.
    // Take all snapshots together, immediately before queuing the prompt.
    const docs=await Promise.all(item.targets.map(openTarget));
    item.targets.forEach((target,i)=>assertFresh(target,targetSnapshot(target,docs[i])));
    if(draft!==item||panel!==owner||item.sessionId!==sessions.active) throw new Error('The preview was closed or discarded.');
    if(sessions.get().uncertain||item.sessionUrl!==sessions.get().url)throw Error('Chat context changed after preview. Discard and capture a new prompt.');
    const bridge=requireBridge();
    if([...bridge.jobs.values()].some(job=>isConversation(job)&&job.sessionId===item.sessionId&&['pending','delivered'].includes(job.status))) throw new Error('Another conversation is still pending.');
    focusRequest=null;
    bridge.add(item); sessions.titleFrom(item.sessionId,item.instruction); lastQueuedId=item.id; draft=null; selected=[];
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
    busy=true; notice='';queueNotice='';render();
    try {
      // Webview messages are asynchronous. A click/Enter from the previous
      // render must never send a prompt or modify files in the new chat.
      if(message.activeChat!==sessions.active) throw Error('Chat changed. Check the active conversation and try again.');
      switch(message.type){
        case 'newChat':
        case 'switchChat': {
          chatContexts.set(sessions.active,{selected,draft,lastQueuedId});
          if(message.type==='newChat')sessions.create();else sessions.select(message.id);
          const saved=chatContexts.get(sessions.active);selected=saved?.selected||[];draft=saved?.draft||null;lastQueuedId=saved?.lastQueuedId||null;break;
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
          const parents=historyParents(new Map([...bridge.jobs].filter(([,job])=>job.sessionId===item.id)));
          const confirm=await vscode.window.showWarningMessage('Delete local chat?',{modal:true,detail:item.title+' — Gemini Web history and applied changes are not deleted. Unapproved proposals will be discarded.'},'Delete chat');
          if(confirm!=='Delete chat'||panel!==owner||requireBridge()!==bridge)break;
          removeHistory(bridge,parents,security.forgetJobs);const wasActive=sessions.active===item.id;sessions.remove(item.id);chatContexts.delete(item.id);
          if(wasActive){const saved=chatContexts.get(sessions.active);selected=saved?.selected||[];draft=saved?.draft||null;lastQueuedId=saved?.lastQueuedId||null;}
          notice='Local chat deleted.';break;
        }
        case 'exportMarkdown': await exportMarkdown(owner);break;
        case 'pair': await vscode.commands.executeCommand('geminiEdit.pair');break;
        case 'removeFile':
          if(!draft&&Number.isInteger(message.index)&&selected[message.index]?.label===message.label)selected.splice(message.index,1);
          break;
        case 'files': await pickFiles();break;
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
        case 'clear': if(draft)throw new Error('Discard the preview first.');selected=[];break;
        case 'previewEditor':
        case 'prepare': await prepare(message,owner);break;
        case 'sendDirect': {
          await prepare(message,owner);
          if(selected.some(item=>item.fromSearch))break;
          await send(draft.id,owner,true);
          break;
        }
        case 'send': await send(message.id,owner);break;
        case 'discard': if(draft?.id===message.id)draft=null;break;
        case 'retry': {
          const bridge=requireBridge(),job=bridge.jobs.get(message.id);
          if(!isConversation(job)||job.sessionId!==sessions.active||!['pending','delivered'].includes(job.status)||job.send&&!['not-sent'].includes(job.send.state))throw Error('Only a known unsent request may be retried.');
          job.retryRequested=true;job.progress=null;bridge.changed(job);notice='Retry requested. The background worker will verify the original draft and chat before sending.';break;
        }
        case 'cancel': {
          const bridge=requireBridge(),job=bridge.jobs.get(message.id);
          if(!isConversation(job)||job.sessionId!==sessions.active||!['pending','delivered'].includes(job.status))throw new Error('Request is no longer waiting.');
          const inFlight=job.send?.state!=='not-sent'&&Boolean(job.send?.clickBy||['sent','uncertain'].includes(job.send?.state));
          if(job.send?.state==='attempted'&&!inFlight)job.send.state='not-sent';
          job.status='cancelled';job.retryRequested=false;job.prompt='';job.targets=[];bridge.changed(job);
          notice=inFlight?'Stopped waiting locally. Send was already authorized and may have reached Gemini. Check the original chat before resending.':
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
          const active=entries.some(job=>['pending','delivered','review','applying'].includes(job.status));
          if(active||message.type==='clearHistory') {
            const confirm=await vscode.window.showWarningMessage(message.type==='clearHistory'?'Clear messages and start a fresh Gemini context?':'Delete this local conversation?',{modal:true,detail:message.type==='clearHistory'?'Local messages, drafts and unapproved proposals will be discarded. This chat will use a new Gemini conversation. Applied changes and Gemini Web history are not deleted.':'This removes the selected local message only. Gemini Web context and applied changes are not affected.'},'Delete history');
            if(confirm!=='Delete history'||panel!==owner||requireBridge()!==bridge)break;
          }
          const removed=removeHistory(bridge,parents,security.forgetJobs);
          if(message.type==='clearHistory'){const old=sessions.active; sessions.reset(old);chatContexts.delete(old);selected=[];draft=null;lastQueuedId=null;notice='Local messages cleared. This chat now starts with a fresh Gemini context.';}else notice=removed?'Local message removed. Gemini Web still retains its context. Clear messages to start fresh.':'No conversation history remains.';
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
          else if(message.type==='rejectProposal')rejectProposal(job);
          else if(message.type==='reviewInline')await reviewInline(job);
          else await preview(job,false);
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
        default: throw new Error('Unsupported panel action.');
      }
    }catch(error){notice=error.message;report(error);}
    finally{if(panel!==owner){draft=null;selected=[];chatContexts.clear();}busy=false;render();}
  }
  function open(){
    requireBridge();
    if(panel){panel.reveal(panel.viewColumn||vscode.ViewColumn.Beside);render();return;}
    const owner=vscode.window.createWebviewPanel('geminiEdit.chat','Gemini Edit Chat',vscode.ViewColumn.Beside,{enableScripts:true,localResourceRoots:[],retainContextWhenHidden:true});
    panel=owner;
    owner.webview.html=html(randomBytes(18).toString('base64'));
    owner.webview.onDidReceiveMessage(message=>void handle(message,owner));
    owner.onDidDispose(()=>{if(panel===owner){panel=null;focusRequest=null;draft=null;selected=[];chatContexts.clear();}});
    owner.onDidChangeViewState(render);
  }
  function search(){
    open();
    return handle({type:'searchWorkspace',activeChat:sessions.active},panel);
  }
  return {sessions,attach,open,render,search,notify,dispose:()=>{editorTracker?.dispose();panel?.dispose();},onConversation:(job,body)=>prepareResult(job,body,async target=>targetSnapshot(target,await openTarget(target)),name=>security.newTarget(job.createRoot,name))};
}

module.exports={createChatPanel,html};
