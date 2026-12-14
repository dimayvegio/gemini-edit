'use strict';
const fs = require('node:fs');
const {historyParents, historyEntries, removeHistory} = require('./history');
const { randomBytes } = require('node:crypto');
const { assertFresh } = require('./model');
const { MAX_FILES, MAX_FILE, isConversation, makeConversation, prepareResult } = require('./conversation');

function createChatPanel({ vscode, security, requireBridge, captureTarget, documentSnapshot, preview, report }) {
  let panel = null, selected = [], draft = null, busy = false, notice = '', lastQueuedId = null;
  function render() {
    if (!panel) return;
    let bridge;
    try { bridge = requireBridge(); } catch { return; }
    const jobs = [...bridge.jobs.values()].filter(isConversation).map(job => ({
      id: job.id, kind: job.kind, status: job.status, instruction: job.instruction, reply: job.reply || '', error: job.error || '', send: job.send?.state || '',
      files: (job.childIds || []).map(id => bridge.jobs.get(id)).filter(Boolean).map(child => ({id:child.id, filename:child.filename, status:child.status}))
    }));
    void panel.webview.postMessage({type:'state', busy, notice, lastQueuedId, connected:Date.now()-bridge.lastSeen<8000, files:selected.map(item=>item.label), historyCount:historyParents(bridge.jobs).length, draft:draft?{id:draft.id,prompt:draft.prompt,kind:draft.kind}:null, jobs});
  }
  async function checkTarget(target) {
    const uri = vscode.Uri.parse(target.uri);
    if (security.assertFile(uri) !== target.canonicalPath) throw new Error('A selected file path changed. Capture the request again.');
    const doc = await vscode.workspace.openTextDocument(uri);
    if (security.assertFile(uri) !== target.canonicalPath) throw new Error('A selected file path changed. Capture the request again.');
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
  async function prepare(message) {
    if (draft) throw new Error('Send or discard the current draft first.');
    const bridge = requireBridge();
    if ([...bridge.jobs.values()].some(job=>isConversation(job)&&['pending','delivered'].includes(job.status))) throw new Error('Finish or cancel the current chat/agent request first.');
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
    draft=makeConversation({kind:message.kind,instruction:message.instruction,targets});
    notice='Review the exact prompt below. It has not been queued or sent.';
  }
  async function send(id, owner, direct = false) {
    const item=draft;
    if(!item||item.id!==id) throw new Error('This preview is no longer current.');
    const current=await Promise.all(item.targets.map(checkTarget));
    for(let i=0;i<current.length;i++) assertFresh(item.targets[i],current[i]);
    if(draft!==item||panel!==owner) throw new Error('The preview was closed or discarded.');
    const bridge=requireBridge();
    if([...bridge.jobs.values()].some(job=>isConversation(job)&&['pending','delivered'].includes(job.status))) throw new Error('Another conversation is still pending.');
    bridge.add(item); lastQueuedId=item.id; draft=null; selected=[];
    notice=(direct?'Prompt queued.':'Reviewed prompt queued.')+' Keep the paired Chrome side panel open in the intended Gemini conversation.';
  }
  async function handle(message, owner) {
    if(panel!==owner||!message||typeof message.type!=='string') return;
    if(message.type==='ready'){render();return;}
    if(busy)return;
    busy=true; notice='';render();
    try {
      switch(message.type){
        case 'pair': await vscode.commands.executeCommand('geminiEdit.pair');break;
        case 'files': await pickFiles();break;
        case 'clear': if(draft)throw new Error('Discard the preview first.');selected=[];break;
        case 'prepare': await prepare(message);break;
        case 'sendDirect': {
          await prepare(message);
          await send(draft.id,owner,true);
          break;
        }
        case 'send': await send(message.id,owner);break;
        case 'discard': if(draft?.id===message.id)draft=null;break;
        case 'cancel': {
          const bridge=requireBridge(),job=bridge.jobs.get(message.id);
          if(!isConversation(job)||!['pending','delivered'].includes(job.status))throw new Error('Request is no longer waiting.');
          job.status='cancelled';job.prompt='';job.targets=[];bridge.changed(job);
          notice='Local request cancelled. An already submitted Gemini generation cannot be recalled.';break;
        }
        case 'deleteHistory':
        case 'clearHistory': {
          const bridge=requireBridge();
          const parents=message.type==='clearHistory'?historyParents(bridge.jobs):[message.id];
          const entries=historyEntries(bridge.jobs,parents);
          if(!entries.length)throw new Error('No conversation history to remove.');
          const active=entries.some(job=>['pending','delivered','review','applying'].includes(job.status));
          if(active||message.type==='clearHistory') {
            const confirm=await vscode.window.showWarningMessage(message.type==='clearHistory'?'Clear all local conversation history?':'Delete this local conversation?',{modal:true,detail:'Pending requests and unapproved proposals will be discarded. Already applied changes and Gemini Web history are not affected.'},'Delete history');
            if(confirm!=='Delete history'||panel!==owner||requireBridge()!==bridge)break;
          }
          const removed=removeHistory(bridge,parents,security.forgetJobs);
          notice=removed?'Local history removed. Gemini Web history and applied changes are unchanged.':'No conversation history remains.';
          break;
        }
        case 'review': {
          const job=requireBridge().jobs.get(message.id);
          if(!job?.agentParentId||job.status!=='review')throw new Error('Proposal is no longer available.');
          await preview(job,false);break;
        }
        case 'reviewGroup': {
          const bridge=requireBridge(), parent=bridge.jobs.get(message.id);
          if(parent?.kind!=='agent'||parent.status!=='completed')throw new Error('Agent group is not ready.');
          const jobs=(parent.childIds||[]).map(id=>bridge.jobs.get(id)).filter(job=>job?.status==='review');
          if(!jobs.length)throw new Error('No remaining pending proposals.');
          await security.reviewBatch(jobs);break;
        }
        case 'applyBatch': {
          const parent=requireBridge().jobs.get(message.id);
          if(parent?.kind!=='agent'||parent.status!=='completed')throw new Error('Agent group is not ready.');
          await security.applyBatch(parent.id);break;
        }
        default: throw new Error('Unsupported panel action.');
      }
    }catch(error){notice=error.message;report(error);}
    finally{if(panel!==owner){draft=null;selected=[];}busy=false;render();}
  }
  function open(){
    requireBridge();
    if(panel){panel.reveal(vscode.ViewColumn.Beside);render();return;}
    const owner=vscode.window.createWebviewPanel('geminiEdit.chat','Gemini Edit Chat',vscode.ViewColumn.Beside,{enableScripts:true,localResourceRoots:[]});
    panel=owner;
    owner.webview.html=html(randomBytes(18).toString('base64'));
    owner.webview.onDidReceiveMessage(message=>void handle(message,owner));
    owner.onDidDispose(()=>{if(panel===owner){panel=null;draft=null;selected=[];}});
    owner.onDidChangeViewState(render);
  }
  return {open,render,dispose:()=>panel?.dispose(),onConversation:(job,body)=>prepareResult(job,body,checkTarget)};
}

function html(nonce){return `<!doctype html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';"><style nonce="${nonce}">
body{font:var(--vscode-font-size) var(--vscode-font-family);color:var(--vscode-foreground);background:var(--vscode-editor-background);padding:14px;line-height:1.45} h1{font-size:19px;margin:0} h2{font-size:14px}.history-title{flex:1;margin:0} button,select,textarea{font:inherit;color:var(--vscode-input-foreground);background:var(--vscode-input-background);border:1px solid var(--vscode-input-border,transparent);border-radius:4px;padding:7px} button{background:var(--vscode-button-background);color:var(--vscode-button-foreground);cursor:pointer} button:hover{background:var(--vscode-button-hoverBackground)} button:disabled{opacity:.5;cursor:default} textarea{width:100%;box-sizing:border-box;min-height:85px;resize:vertical} .row{display:flex;gap:6px;flex-wrap:wrap;margin:8px 0;align-items:center} .card{border:1px solid var(--vscode-panel-border);border-radius:6px;padding:10px;margin:12px 0} pre{white-space:pre-wrap;overflow-wrap:anywhere;margin:7px 0;font-family:var(--vscode-editor-font-family,monospace);font-size:var(--vscode-editor-font-size,12px)} #preview{max-height:300px;overflow:auto} .muted{color:var(--vscode-descriptionForeground)} #notice{white-space:pre-wrap} [hidden]{display:none!important} button.secondary{background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground)}
</style></head><body><h1>Gemini Edit Chat</h1><p id="connection" class="muted"></p><div class="row"><button id="pair" class="secondary">Copy pairing code</button><button id="files" class="secondary">Select workspace files</button><button id="clear" class="secondary">Clear files</button></div><pre id="context" class="muted"></pre><label for="mode">Mode</label><div class="row"><select id="mode"><option value="chat">Ask / explain</option><option value="agent">Multi-file edit</option></select></div><textarea id="message" placeholder="Ask about code or describe coordinated changes"></textarea><div class="row"><button id="sendDirect">Send</button><button id="prepare" class="secondary">Preview prompt</button></div><p class="muted">Send immediately queues your message and all selected file snapshots for Gemini Web. Preview is optional. Security checks still apply; file changes require separate review. Ctrl+Enter to send.</p><section id="draft" class="card" hidden><h2>Review exact outgoing prompt</h2><pre id="preview"></pre><div class="row"><button id="send">Send reviewed prompt</button><button id="discard" class="secondary">Discard</button></div></section><p id="notice" role="status"></p><div class="row"><h2 class="history-title">Conversation &amp; proposals</h2><button id="clearHistory" class="secondary">Clear history</button></div><div id="history"></div><script nonce="${nonce}">
const vscode=acquireVsCodeApi(),$=id=>document.getElementById(id);let state={};const post=(type,extra={})=>vscode.postMessage({type,...extra});for(const type of ['pair','files','clear','clearHistory'])$(type).addEventListener('click',()=>post(type));const submit=type=>post(type,{kind:$('mode').value,instruction:$('message').value});$('prepare').addEventListener('click',()=>submit('prepare'));$('sendDirect').addEventListener('click',()=>submit('sendDirect'));$('message').addEventListener('keydown',event=>{if((event.ctrlKey||event.metaKey)&&event.key==='Enter'&&!$('sendDirect').disabled){event.preventDefault();submit('sendDirect');}});$('send').addEventListener('click',()=>post('send',{id:state.draft?.id}));$('discard').addEventListener('click',()=>post('discard',{id:state.draft?.id}));function el(tag,text,parent){const node=document.createElement(tag);node.textContent=text;parent.append(node);return node}function button(label,type,id,parent){const node=el('button',label,parent);node.disabled=state.busy;node.addEventListener('click',()=>post(type,{id}));return node}window.addEventListener('message',event=>{if(event.data?.type!=='state')return;const previous=state.draft,previousQueued=state.lastQueuedId;state=event.data;$('connection').textContent=state.connected?'Chrome bridge connected':'Open and pair the Chrome side panel';$('context').textContent=state.files.length?state.files.join('\\n'):'No selected files';$('notice').textContent=state.notice||'';$('draft').hidden=!state.draft;$('preview').textContent=state.draft?.prompt||'';if((state.lastQueuedId&&state.lastQueuedId!==previousQueued)||(previous&&!state.draft&&state.jobs.some(job=>job.id===previous.id)))$('message').value='';for(const id of ['pair','files','clear','prepare','sendDirect','send','discard','mode','message'])$(id).disabled=state.busy||(['files','clear','prepare','sendDirect','mode','message'].includes(id)&&!!state.draft);$('clearHistory').disabled=state.busy||!state.historyCount;const history=$('history');history.replaceChildren();if(!state.jobs.length)el('p','No conversations yet.',history).className='muted';for(const job of state.jobs){const card=el('section','',history);card.className='card';const heading=el('div','',card);heading.className='row';el('strong',(job.kind==='agent'?'Agent':'Chat')+' · '+job.status+(job.send?' / '+job.send:''),heading);button('Delete','deleteHistory',job.id,heading).className='secondary';el('pre',job.instruction,card);if(job.reply)el('pre',job.reply,card);if(job.error)el('p',job.error,card);if(['pending','delivered'].includes(job.status))button('Cancel local request','cancel',job.id,card);for(const file of job.files){const row=el('div','',card);row.className='row';el('span',file.filename+' · '+file.status,row);if(file.status==='review')button('Review diff','review',file.id,row)}if(job.files.some(file=>file.status==='review')){const row=el('div','',card);row.className='row';button('Review group','reviewGroup',job.id,row);button('Apply reviewed batch','applyBatch',job.id,row)}}});post('ready');
</script></body></html>`;}
module.exports={createChatPanel,html};
