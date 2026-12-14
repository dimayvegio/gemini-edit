'use strict';
const fs = require('node:fs');
const {html} = require('./chat-view');
const {createSessions,route}=require('./sessions');
const {boundedText} = require('./model');
const {historyParents, historyEntries, removeHistory} = require('./history');
const { randomBytes } = require('node:crypto');
const { assertFresh } = require('./model');
const { MAX_FILES, MAX_FILE, isConversation, makeConversation, prepareResult } = require('./conversation');

function createChatPanel({ vscode, security, requireBridge, captureTarget, documentSnapshot, preview, report }) {
  const sessions=createSessions(), chatContexts=new Map();
  let panel = null, selected = [], draft = null, busy = false, notice = '', lastQueuedId = null;
  function render() {
    let bridge;
    try { bridge = requireBridge(); } catch { return; }
    sessions.sync(bridge.jobs);
    if (!panel) return;
    const jobs = [...bridge.jobs.values()].filter(job=>isConversation(job)&&job.sessionId===sessions.active).map(job => ({
      id: job.id, kind: job.kind, requestedTool: job.requestedTool || 'chat',
      geminiUrl: route(job.delivery?.observedUrl) || route(job.conversationUrl) || route(job.sessionUrl),
      requestedModel:job.requestedModel||null, status: job.status, instruction: job.instruction, reply: job.reply || '', error: job.error || '', progress:job.progress||null, send: job.send?.state || '',
      files: (job.childIds || []).map(id => bridge.jobs.get(id)).filter(Boolean).map(child => ({id:child.id, filename:child.filename, status:child.status}))
    }));
    void panel.webview.postMessage({type:'state', busy, notice, lastQueuedId, activeChat:sessions.active, chats:sessions.list(bridge.jobs), chatTitle:sessions.get().title, hasContext:Boolean(sessions.get().url||sessions.get().uncertain), connected:Date.now()-bridge.lastSeen<8000, backgroundAge:bridge.lastBackgroundSeen?Math.max(0,Math.round((Date.now()-bridge.lastBackgroundSeen)/1000)):null, files:selected.map(item=>item.label), historyCount:historyParents(new Map([...bridge.jobs].filter(([,job])=>job.sessionId===sessions.active))).length, draft:draft?{id:draft.id,prompt:draft.prompt,kind:draft.kind,requestedTool:draft.requestedTool,requestedModel:draft.requestedModel}:null, jobs});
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
  async function pickFiles() {
    if (draft) throw new Error('Discard the prompt preview before changing its context.');
    const found = await vscode.workspace.findFiles('**/*', '**/{.git,.ssh,.aws,.gnupg,.kube,.vscode,node_modules,dist,build,.venv}/**', 500);
    const choices = found.filter(uri => security.isAllowed(uri)).map(uri=>({uri,label:vscode.workspace.asRelativePath(uri),picked:selected.some(item=>item.uri.toString()===uri.toString())}));
    const result = await vscode.window.showQuickPick(choices, {canPickMany:true,title:'Gemini Edit: Select up to five context / agent files',placeHolder:'Search by filename; selected files may be sent after review'});
    if (result === undefined) return;
    if (result.length > MAX_FILES) throw new Error('Choose at most five files.');
    selected = result.map(({uri,label})=>({uri,label}));
  }
  async function prepare(message,owner) {
    if (draft) throw new Error('Send or discard the current draft first.');
    const bridge = requireBridge();
    sessions.sync(bridge.jobs);
    const session=sessions.get();
    if(session.uncertain)throw Error('This chat has an uncertain first send. Start a New chat to avoid mixing conversations.');
    if ([...bridge.jobs.values()].some(job=>isConversation(job)&&job.sessionId===session.id&&['pending','delivered'].includes(job.status))) throw new Error('Finish or cancel the current chat/agent request first.');
    const targets=[], canonicalPaths=new Set();
    for (const item of selected) {
      const canonicalPath=security.assertFile(item.uri);
      const key=process.platform==='win32'?canonicalPath.toLowerCase():canonicalPath;
      if(canonicalPaths.has(key)) throw new Error('Two selected paths resolve to the same file.');
      canonicalPaths.add(key);
      if(fs.statSync(canonicalPath).size>MAX_FILE) throw new Error('Context file exceeds 64 KiB: '+item.label);
      const doc=await vscode.workspace.openTextDocument(item.uri);
      if(security.assertFile(item.uri)!==canonicalPath) throw new Error('A selected file path changed.');
      targets.push({...captureTarget(doc),canonicalPath});
    }
    if(panel!==owner) throw new Error('The chat panel was closed.');
    draft=makeConversation({kind:message.kind,instruction:message.instruction,targets,sessionId:session.id,sessionUrl:session.url,requestedTool:message.requestedTool,requestedModel:message.requestedModel??null});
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
    bridge.add(item); sessions.titleFrom(item.sessionId,item.instruction); lastQueuedId=item.id; draft=null; selected=[];
    notice=(direct?'Prompt queued.':'Reviewed prompt queued.')+' Keep Chrome running.' +
      (item.requestedTool==='deep-research'?' Review the plan and start research in Gemini Web.':
        item.requestedTool==='image'?' View and save the image in Gemini Web.':'');
  }
  async function handle(message, owner) {
    if(panel!==owner||!message||typeof message.type!=='string') return;
    if(message.type==='ready'){render();return;}
    // Clipboard and explicit external navigation do not mutate conversation state.
    // Allow them while a prompt preview/send/review is busy, and acknowledge the result.
    if(message.type==='copyText'||message.type==='openLink'){
      let result;
      try{
        if(message.type==='copyText'){
          await vscode.env.clipboard.writeText(boundedText(message.text,'Clipboard text'));
          result='Copied to clipboard';
        }else{
          const raw=boundedText(message.url,'Link',16384);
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
    busy=true; notice='';render();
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
        case 'pair': await vscode.commands.executeCommand('geminiEdit.pair');break;
        case 'files': await pickFiles();break;
        case 'clear': if(draft)throw new Error('Discard the preview first.');selected=[];break;
        case 'prepare': await prepare(message,owner);break;
        case 'sendDirect': {
          await prepare(message,owner);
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
          job.status='cancelled';job.prompt='';job.targets=[];bridge.changed(job);
          notice='Local request cancelled. An already submitted Gemini generation cannot be recalled.';break;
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
        case 'review': {
          const job=requireBridge().jobs.get(message.id);
          if(!job?.agentParentId||job.sessionId!==sessions.active||job.status!=='review')throw new Error('Proposal is no longer available.');
          await preview(job,false);break;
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
    if(panel){panel.reveal(vscode.ViewColumn.Beside);render();return;}
    const owner=vscode.window.createWebviewPanel('geminiEdit.chat','Gemini Edit Chat',vscode.ViewColumn.Beside,{enableScripts:true,localResourceRoots:[],retainContextWhenHidden:true});
    panel=owner;
    owner.webview.html=html(randomBytes(18).toString('base64'));
    owner.webview.onDidReceiveMessage(message=>void handle(message,owner));
    owner.onDidDispose(()=>{if(panel===owner){panel=null;draft=null;selected=[];chatContexts.clear();}});
    owner.onDidChangeViewState(render);
  }
  return {open,render,dispose:()=>panel?.dispose(),onConversation:(job,body)=>prepareResult(job,body,async target=>targetSnapshot(target,await openTarget(target)))};
}

module.exports={createChatPanel,html};
