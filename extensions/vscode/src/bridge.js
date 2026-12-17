'use strict';

const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { RequestAuth, responseProof } = require('./auth');
const { EventEmitter } = require('node:events');
const { boundedText, publicJob, TERMINAL } = require('./model');
const { isConversation } = require('./conversation');
const {route:sessionRoute}=require('./sessions');

const {archiveTurn,MAX_TURNS}=require('./storage');
const MAX_BODY = 1024 * 1024;
const ORIGIN = /^chrome-extension:\/\/[a-p]{32}$/;

// A bare /app route means the default account, not necessarily /u/0.
// Do not silently drop a conflicting account override when normalizing URLs.
function routeAccount(value) {
  try {
    const u = new URL(value);
    const match = /^\/(?:u\/(\d+)\/)?app(?:\/[A-Za-z0-9_-]{1,128})?\/?$/.exec(u.pathname);
    if (u.origin !== 'https://gemini.google.com' || u.username || u.password || !match ||
        u.searchParams.getAll('authuser').some(id => id !== match[1])) return null;
    return match[1] ?? 'default';
  } catch { return null; }
}

// Never forward raw page messages or DOM content to the editor.
function deletionReason(error) {
  if(typeof error!=='string')return;
  if(/verify the Google account|original account|account binding|prior chat marker/i.test(error))return 'Verify your Google account and open the original Gemini conversation.';
  if(/persist deletion|no longer authorized|not authorized by VS Code/i.test(error))return 'Deletion was not authorized or may already have been attempted.';
  if(/confirmation|delete action|dialog/i.test(error))return 'Gemini could not verify the Delete dialog.';
  if(/menu button|conversation menu|sidebar|đổi tên/i.test(error))return 'Gemini could not open the chat menu.';
  if(/exact Gemini conversation|verify conversation deletion/i.test(error))return 'Could not confirm removal of the exact chat from the sidebar.';
  if(/changed|account mismatch/i.test(error))return 'The chat, account or window changed during deletion.';
  if(/finish loading|timed out|reloaded|background Gemini popup/i.test(error))return 'Gemini did not become ready in time.';
}

class Bridge extends EventEmitter {
  constructor({ token, sessions = null, workspaceName = 'VS Code', onResponse = async () => {}, onImport = null, onConversation = null, retainHistory = false }) {
    super();
    this.auth = new RequestAuth(token);
    this.workspaceName = workspaceName;
    this.onResponse = onResponse;
    this.onImport = onImport;
    this.onConversation = onConversation;
    this.importing = false;
    this.instanceId = randomUUID();
    this.jobs = new Map();
    this.retainHistory=retainHistory;
    this.sessions = sessions;
    this.sessionRoutes = new Map();
    this.finishedSteps = new Map();
    this.remoteDeletions = [];
    this.sseClients = new Set();
    this.ssePing = setInterval(() => {
      for (const client of this.sseClients) {
        if (!client.res.destroyed && !client.res.writableEnded) client.res.write(': ping\n\n');
        else this.sseClients.delete(client);
      }
    }, 25000);
    this.ssePing.unref();
    this.revision = 0;
    this.lastSeen = 0;
    this.lastBackgroundSeen = 0;
    this.server = http.createServer((req, res) => this.handle(req, res));
    this.server.requestTimeout = 15000;
    this.server.headersTimeout = 10000;
  }

  async start(preferredPort = 17373) {
    for (let offset = 0; offset < (preferredPort ? 10 : 1); offset++) {
      try {
        await new Promise((resolve, reject) => {
          const failed = (error) => { this.server.off('listening', ready); reject(error); };
          const ready = () => { this.server.off('error', failed); resolve(); };
          this.server.once('error', failed);
          this.server.once('listening', ready);
          this.server.listen(preferredPort ? preferredPort + offset : 0, '127.0.0.1');
        });
        this.port = this.server.address().port;
        return this;
      } catch (error) {
        if (error.code !== 'EADDRINUSE' || offset === 9) throw error;
      }
    }
  }

  close() {
    clearInterval(this.ssePing);
    this.emit('popupWake');
    this.popupRequest?.finish('Bridge closed.');
    for (const client of this.sseClients) { try { client.res.end(); } catch {} }
    this.sseClients.clear();
    this.server.closeAllConnections();
    return new Promise((resolve) => this.server.close(resolve));
  }

  pairingCode() {
    return 'gemini-edit:' + Buffer.from(JSON.stringify({ protocol: 2, port: this.port, token: this.auth.token })).toString('base64url');
  }

  editCapacity() {
    return Math.max(0, 10 - [...this.jobs.values()].filter(i => !TERMINAL.has(i.status)).length);
  }

  rotatePairing() {
    this.auth.rotate();
    for (const {res} of this.sseClients) res.end();
    this.sseClients.clear();
    this.emit('popupWake');
    this.popupRequest?.finish('Connection revoked.');
    this.remoteDeletions.length=0;
    this.lastSeen = 0;
    this.lastBackgroundSeen = 0;
    for (const job of this.jobs.values()) {
      if (['pending', 'delivered', 'tool-confirm'].includes(job.status)) { job.status = 'cancelled'; job.pendingTool = null; job.fileUpload = null; job.streamText = ''; job.error = 'Pairing changed; capture and approve a new prompt.'; }
    }
    this.revision++;
    this.emit('revoked');
    this.emit('change');
  }

  reserveSnapshots(count, completingId = null) {
    // A completed agent turn is still the only route to its pending diffs
    // in Chat. Keep the parent while any child can be reviewed or applied.
    const keep = new Set([completingId]);
    for (const job of this.jobs.values()) {
      if (job.agentParentId && !TERMINAL.has(job.status)) keep.add(job.agentParentId);
    }
    let live=[...this.jobs.values()].filter(job=>!job.archived).length;
    for (const [id,item] of this.jobs) {
      if(live+count<=20)break;
      if(item.archived||keep.has(id)||!TERMINAL.has(item.status))continue;
      if(this.retainHistory&&isConversation(item))this.jobs.set(id,archiveTurn(item));
      else this.jobs.delete(id);
      live--;
    }
    // Archived turns carry no file snapshots or executable actions.
    let retained=0,bytes=0;
    for(const item of [...this.jobs.values()].reverse()){
      if(!item.archived)continue;
      bytes+=Buffer.byteLength(item.reply||'')+Buffer.byteLength(item.instruction||'');
      if(++retained>MAX_TURNS||bytes>4*1024*1024)this.jobs.delete(item.id);
    }
  }

  add(job) {
    if(isConversation(job)&&job.sessionId){
      if([...this.jobs.values()].some(other=>other.sessionId===job.sessionId && other.status==='tool-confirm')){
        throw Error('Finish or cancel the pending Agent command first.');
      }
      if(this.sessions && job.sessionUrl){
        const chat=this.sessions.get(job.sessionId);
        if(chat.uncertain || chat.url!==job.sessionUrl)throw Error('Chat context changed. Reopen the chat before sending.');
        job.previousAnchor=chat.anchor;
        if(typeof chat.tasks==='boolean')job.preferTasks=chat.tasks;
        else job.legacyMode=true;
      }
      if(job.sessionUrl && this.remoteDeletions.some(item=>item.url===job.sessionUrl))throw Error('Deletion is pending for this conversation.');
      const bound=this.sessionRoutes.get(job.sessionId);
      if(bound&&job.sessionUrl!==bound)throw Error('Chat context changed. Reopen the chat before sending.');
      if(job.sessionUrl&&[...this.sessionRoutes].some(([id,url])=>id!==job.sessionId&&url===job.sessionUrl))throw Error('Gemini conversation belongs to another chat.');
      if(job.sessionUrl)this.sessionRoutes.set(job.sessionId,job.sessionUrl);
    }
    if ([...this.jobs.values()].filter((item) => !TERMINAL.has(item.status)).length >= 10) throw new Error('Finish or cancel an existing request first (maximum 10).');
    this.reserveSnapshots(1);
    this.jobs.set(job.id, job);
    this.changed(job);
    return job;
  }

  broadcastSse(event, data, targetJobId = null) {
    if (!this.sseClients.size) return;
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of this.sseClients) {
      if (client.res.destroyed || client.res.writableEnded) { this.sseClients.delete(client); continue; }
      if (client.jobId && (!targetJobId || client.jobId !== targetJobId)) continue;
      client.res.write(payload);
    }
  }

  resumeAgentStep(jobId, next) {
    const job = this.jobs.get(jobId);
    if (!job || job.kind !== 'agent' || job.status !== 'tool-confirm' || !job.conversationUrl) {
      throw Error('Agent tool confirmation is no longer active.');
    }
    if (!next?.id || this.jobs.has(next.id) || !next.prompt?.startsWith('[Gemini Edit request: ' + next.id + ']')) {
      throw Error('Invalid Agent continuation.');
    }
    const turn = {
      ...job,
      ...next,
      initialId: job.initialId || job.id,
      previousAnchor:job.id,
      sessionUrl: job.conversationUrl,
      conversationUrl: job.conversationUrl,
      pendingTool: null,
      fileUpload: null,
      status: 'pending',
      delivery: null,
      completing: false,
      send: null,
      progress: null,
      streamText: '',
      retryRequested: false,
      sessionTitle: undefined
    };
    this.jobs.delete(job.id);
    this.jobs.set(turn.id, turn);
    this.changed(turn);
    return turn;
  }

  changed(job) {
    this.revision++;
    this.emit('change', job);
    if (job && this.sseClients.size) {
      this.broadcastSse('state', { jobId: job.id, status: job.status, progress: job.progress || null, reply: job.reply || '' }, job.id);
    }
  }

  queueRemoteDelete(url,sessionId,anchor) {
    const normalized = sessionRoute(url);
    if (!normalized || normalized !== url) return false;
    if (this.remoteDeletions.some(item => item.url === normalized)) return false;
    if (this.remoteDeletions.length >= 30) return false;
    this.remoteDeletions.push({ id: randomUUID(), url: normalized, ...(sessionId?{sessionId}:{}), ...(anchor?{anchor}:{}), createdAt: Date.now() });
    this.revision++;
    this.emit('change');
    return true;
  }

  closePopups(){
    if(this.popupRequest)throw Error('Already closing Gemini windows.');
    return new Promise(resolve=>{
      const timer=setTimeout(()=>this.popupRequest?.finish(this.popupRequest.claimed?'FlowRead received Close All but did not report the result.':'FlowRead did not receive Close All. Check pairing with this VS Code window.'),15000);
      this.popupRequest={id:randomUUID(),finish:message=>{
        clearTimeout(timer);
        this.popupRequest=null;
        resolve(message);
        this.changed();
      }};
      this.emit('popupWake');
      this.changed();
    });
  }
  expireUncommittedClaims(now) {
    for (const job of this.jobs.values()) {
      const send=job.send;
      // Only a reservation that could never have clicked may be released.
      // A lost acknowledgement after a grant, an observed turn or an older
      // client's claim is ambiguous; keep the original no-replay behavior.
      if (job.status!=='delivered'||job.completing||!job.delivery||job.delivery.observedUrl||
          send?.state!=='attempted'||send.deliveryId!==job.delivery.id||Object.hasOwn(send,'clickBy')||
          !Number.isSafeInteger(send.claimExpires)||now<send.claimExpires) continue;
      send.state='not-sent';
      send.reason='CLAIM_EXPIRED';
      send.error='Send approval expired before the click. Check the original draft, then retry explicitly or cancel.';
      job.retryRequested=false;
      job.progress={phase:'blocked',text:send.error};
      this.changed(job);
    }
  }

  async body(req) {
    if (Number(req.headers['content-length']) > MAX_BODY) {
      req.resume();
      throw Object.assign(new Error('Request is too large.'), { status: 413 });
    }
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size <= MAX_BODY) chunks.push(chunk);
    }
    if (size > MAX_BODY) throw Object.assign(new Error('Request is too large.'), { status: 413 });
    return Buffer.concat(chunks).toString('utf8');
  }

  async handle(req, res) {
    let signing = null;
    const reply = (status, value) => {
      if (res.destroyed || res.writableEnded) return;
      const text = value === undefined ? '' : JSON.stringify(value);
      if (signing) res.setHeader('X-Gemini-Edit-Proof', responseProof(signing.token, signing.nonce, status, text));
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(text);
    };
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      if (req.headers.host !== `127.0.0.1:${this.port}`) return reply(403, { error: 'Invalid host.' });
      const origin = req.headers.origin;
      if (origin && !ORIGIN.test(origin)) return reply(403, { error: 'Only the paired Chrome extension may connect.' });
      if (origin) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
        res.setHeader('Access-Control-Expose-Headers', 'X-Gemini-Edit-Proof');
        res.setHeader('Access-Control-Allow-Private-Network', 'true');
      }
      if (req.method === 'OPTIONS') return reply(204);
      if (!['GET', 'POST'].includes(req.method)) return reply(405, { error: 'Unsupported method.' });
      const rawBody = req.method === 'POST' ? await this.body(req) : '';
      signing = this.auth.verify(req.headers.authorization, req.method, req.url, rawBody);
      if (!signing) return reply(401, { error: 'Pair Chrome with VS Code first (protocol 2).' });
      this.lastSeen = Date.now();
      const url = new URL(req.url, `http://127.0.0.1:${this.port}`);
      let decoded;
      if (req.method === 'POST') {
        try { decoded = JSON.parse(rawBody); } catch { return reply(400, { error: 'Invalid JSON.' }); }
      }
      if (req.method === 'POST' && url.pathname === '/v1/disconnect') {
        this.rotatePairing();
        await this.revocation;
        return reply(200, { revoked: true });
      }
      if (req.method === 'GET' && url.pathname === '/v1/state') {
        if(url.searchParams.get('client')==='background')this.lastBackgroundSeen=Date.now();
        // Run before the revision short-circuit even on a resumed worker's
        // conditional poll. A vanished worker cannot acknowledge its own timeout.
        this.expireUncommittedClaims(this.lastSeen);
        const metadata = { protocol: 2, instanceId: this.instanceId, workspaceName: this.workspaceName, revision: this.revision, supportsImport: Boolean(this.onImport), supportsConversation: Boolean(this.onConversation), supportsBackground: true, supportsReconnect: true, supportsStream: true, supportsFileUpload: true };
        if (url.searchParams.get('instance') === this.instanceId && url.searchParams.get('since') === String(this.revision)) return reply(200, { ...metadata, unchanged: true });
        return reply(200, { ...metadata, ...(url.searchParams.get('client')==='background'&&this.popupRequest&&!this.popupRequest.claimed?{closePopups:this.popupRequest.id}:{}), jobs: [...this.jobs.values()].filter(job=>!job.archived).map(publicJob), remoteDeletions: this.remoteDeletions.filter(item=>!item.sessionId || url.searchParams.get('chatSafety')==='1'),
          titleRequests:this.sessions?.titleRequests().filter(item=>this.sessionRoutes.get(item.id)===item.url) });
      }
      const attachMatch = /^\/v1\/jobs\/([0-9a-f-]{36})\/attachment$/.exec(url.pathname);
      if (req.method === 'GET' && attachMatch) {
        const job = this.jobs.get(attachMatch[1]);
        if (!job || !['pending', 'delivered'].includes(job.status) || !job.fileUpload) {
          return reply(404, { error: 'Attachment is unavailable.' });
        }
        const { name, mimeType, base64 } = job.fileUpload;
        return reply(200, { name, mimeType, base64 });
      }
      const streamMatch = /^\/v1\/jobs\/([0-9a-f-]{36})\/stream$/.exec(url.pathname);
      if (req.method === 'GET' && (url.pathname === '/v1/events' || streamMatch)) {
        const jobId = streamMatch ? streamMatch[1] : null;
        if (jobId && !this.jobs.has(jobId)) return reply(404, { error: 'Request no longer exists.' });
        req.socket?.setTimeout?.(0);
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no'
        });
        const client = { res, jobId };
        this.sseClients.add(client);
        const drop = () => this.sseClients.delete(client);
        req.on('close', drop);
        res.on('close', drop);
        res.write(`event: ready\ndata: ${JSON.stringify({ instanceId: this.instanceId, revision: this.revision })}\n\n`);
        if (jobId) {
          const current = this.jobs.get(jobId);
          if (current?.streamText) {
            res.write(`event: stream\ndata: ${JSON.stringify({ jobId, text: current.streamText, delta: current.streamText })}\n\n`);
          } else if (current?.reply) {
            res.write(`event: state\ndata: ${JSON.stringify({ jobId, status: current.status, progress: current.progress || null, reply: current.reply })}\n\n`);
          }
        }
        return;
      }
      if(req.method==='GET'&&url.pathname==='/v1/close-popups'){
        // Respond independently of the background job queue and revision cache.
        if(this.popupRequest&&!this.popupRequest.claimed){
          return reply(200,{id:this.popupRequest.id});
        }
        const cleanup=()=>{
          clearTimeout(timer);
          this.off('popupWake',respond);
          req.off('close',cleanup);
          res.off('close',cleanup);
        };
        const respond=()=>{
          cleanup();
          reply(200,{id:this.popupRequest&&!this.popupRequest.claimed?this.popupRequest.id:null});
        };
        const timer=setTimeout(respond,8000);
        timer.unref?.();
        req.once('close',cleanup);
        res.once('close',cleanup);
        this.once('popupWake',respond);
        return;
      }
      if(req.method==='POST'&&url.pathname==='/v1/close-popups'){
        const task=this.popupRequest;
        if(!task||decoded?.id!==task.id)return reply(409,{error:'Request expired.'});
        if(decoded.claim===true&&!task.claimed){
          task.claimed=true;
          if(decoded.force===true){
            for(const job of this.jobs.values()){
              if(!job.sessionId||!isConversation(job)||!['pending','delivered'].includes(job.status))continue;
              if(job.send?.state==='attempted'&&!job.send.clickBy)job.send.state='not-sent';
              Object.assign(job,{status:'cancelled',retryRequested:false,pendingTool:null,fileUpload:null,
                streamText:'',prompt:'',targets:[],error:'Closed locally. Check Gemini before resending.'});
              this.changed(job);
            }
          }
          this.changed();
          return reply(200,{allowed:true});
        }
        if(!task.claimed||!Number.isSafeInteger(decoded.closed)||decoded.closed<0)return reply(409,{error:'Invalid report.'});
        task.finish('FlowRead Gemini tabs closed: '+decoded.closed+(decoded.skipped?' · Some tabs could not be verified or closed.':''));
        return reply(200,{ok:true});
      }
      if(req.method==='POST' && url.pathname==='/v1/chat-titles'){
        if(!this.sessions || !Array.isArray(decoded?.titles) || decoded.titles.length>30)return reply(400,{error:'Invalid chat titles.'});
        let updated=0;
        for(const item of decoded.titles){
          if(item && this.sessionRoutes.get(item.id)===item.url && this.sessions.applyGeminiTitle(item.id,item.url,item.title))updated++;
        }
        if(updated)this.changed();
        return reply(200,{updated});
      }
      if (req.method === 'POST' && url.pathname === '/v1/import') {
        if (!this.onImport) return reply(409, { error: 'Update the VS Code extension to import Gemini-only follow-ups.' });
        const body = decoded;
        if (!body || typeof body !== 'object' || Array.isArray(body)) return reply(400, { error: 'Expected an import request.' });
        try {
          boundedText(body.text, 'Replacement');
          boundedText(body.responseKey, 'Response identity', 512);
          if (!body.responseKey) throw new Error('Missing response identity.');
        } catch (error) { return reply(400, { error: error.message }); }
        if (!Number.isInteger(body.tabId) || body.tabId < 0 || typeof body.url !== 'string' || !/^https:\/\/gemini\.google\.com\//.test(body.url)) return reply(400, { error: 'Expected a Gemini response.' });
        if (body.chatRequestId != null && !/^[0-9a-f-]{36}$/.test(body.chatRequestId)) return reply(400, { error: 'Invalid conversation request.' });
        const sourceJob = body.sourceJobId ? this.jobs.get(body.sourceJobId) : null;
        if (body.sourceJobId && (!sourceJob || !sourceJob.delivery || sourceJob.delivery.id !== body.deliveryId || sourceJob.delivery.tabId !== body.tabId)) return reply(409, { error: 'The edit target no longer matches this conversation. Choose a target in VS Code.' });
        if (sourceJob && (isConversation(sourceJob) || sourceJob.agentParentId)) return reply(409, { error: 'Use the VS Code conversation panel to review these results.' });
        if (sourceJob && !['delivered', 'applied', 'rejected'].includes(sourceJob.status)) return reply(409, { error: 'Finish the current diff or choose a new target in VS Code.' });
        if (!body.chooseTarget && [...this.jobs.values()].some((item) => ['review', 'applying', 'applied'].includes(item.status) && item.proposal?.responseKey === body.responseKey && item.proposal.sourceUrl === body.url && item.delivery?.tabId === body.tabId && item.proposal.text === body.text)) return reply(409, { error: 'This code block was already imported. Ask Gemini for a new response or choose another code block.' });
        if (this.importing) return reply(409, { error: 'An import is already waiting in VS Code. Finish or cancel it first.' });
        this.importing = true;
        try {
          let job = sourceJob;
          if (!job || job.status !== 'delivered') {
            job = await this.onImport({ sourceJob, text: body.text, chatRequestId: body.chatRequestId || null });
            if (signing.token !== this.auth.token) return reply(409, { error: 'Pairing changed while selecting a target.' });
            if (!job) return reply(409, { error: 'No edit target was selected in VS Code.' });
            if (job === sourceJob || this.jobs.has(job.id)) throw new Error('An import must create a new proposal.');
            job.origin = 'gemini';
            job.delivery = { id: randomUUID(), tabId: body.tabId, url: body.url };
            job.status = 'review';
            this.add(job);
          }
          job.proposal = { text: body.text, responseKey: body.responseKey, sourceUrl: body.url, receivedAt: Date.now() };
          job.status = 'review';
          this.changed(job);
          try { await this.onResponse(job); }
          catch (error) { if (job.status === 'review') { job.status = 'stale'; job.error = error.message; this.changed(job); } return reply(409, { error: error.message }); }
          return reply(200, { job: publicJob(job) });
        } catch (error) { return reply(409, { error: error.message }); }
        finally { this.importing = false; }
      }
      const deleteMatch = /^\/v1\/remote-deletions\/([0-9a-f-]{36})$/.exec(url.pathname);
      if (req.method === 'POST' && deleteMatch) {
        const index = this.remoteDeletions.findIndex(item => item.id === deleteMatch[1]);
        if(decoded?.claim===true){
          const item=this.remoteDeletions[index];
          if(!item || item.claimed || !item.sessionId || decoded.url!==item.url || decoded.sessionId!==item.sessionId ||
             Date.now()-item.createdAt>86400000 || Date.now()<item.createdAt || this.sessions?.snapshot().items.some(x=>x.url===item.url))
            return reply(409,{error:'Deletion no longer authorized.'});
          item.claimed=true;
          this.revision++;
          const saved=await this.persistDeletion?.();
          if(!saved || !this.remoteDeletions.includes(item))return reply(409,{error:'Cannot persist deletion state.'});
          return reply(200,{granted:true});
        }
        if (index >= 0) {
          const [removed] = this.remoteDeletions.splice(index, 1);
          const done=decoded?.done===true;
          const reason=!done && deletionReason(decoded?.error);
          this.emit('remoteDeleteResult', {url:removed.url,done,...(reason?{reason}:{})});
          this.revision++;
          this.emit('change');
        }
        return reply(200, { ok: true });
      }
      const match = /^\/v1\/jobs\/([0-9a-f-]{36})\/(delivery|response|send|complete|progress|reconnect|rename-error|stream)$/.exec(req.url);
      if (req.method !== 'POST' || !match) return reply(404, { error: 'Unknown route.' });
      const step=this.finishedSteps.get(match[1]);
      if(step && match[2]==='complete' && decoded?.requestId===match[1] && decoded.deliveryId===step.delivery &&
         decoded.tabId===step.tab && sessionRoute(decoded.url)===step.url)return reply(200,{status:'completed'});
      const job = this.jobs.get(match[1]);
      if (!job) return reply(404, { error: 'Request no longer exists.' });
      const body = decoded;
      if (!body || typeof body !== 'object' || Array.isArray(body)) return reply(400, { error: 'Expected a JSON object.' });
      if (match[2] === 'rename-error') {
        if (!isConversation(job) || !job.sessionId || !job.conversationUrl || job.conversationUrl !== body.url ||
            !['completed','failed'].includes(job.status)) return reply(409,{error:'Chat does not match the completed request.'});
        if (typeof body.reason !== 'string' || !body.reason.trim() || body.reason.length > 400) return reply(400,{error:'Invalid rename error.'});
        job.renameError = body.reason.trim();
        this.changed();
        return reply(200,{ok:true});
      }
      if (match[2] === 'stream') {
        if (job.status !== 'delivered' || !job.delivery || body.deliveryId !== job.delivery.id) return reply(409, { error: 'Request or delivery changed.' });
        try { boundedText(body.text, 'Stream chunk'); } catch (error) { return reply(400, { error: error.message }); }
        const prev = typeof job.streamText === 'string' ? job.streamText : '';
        const delta = body.text.startsWith(prev) ? body.text.slice(prev.length) : body.text;
        job.streamText = body.text;
        this.emit('stream', { job, text: body.text, delta });
        this.broadcastSse('stream', { jobId: job.id, text: body.text, delta }, job.id);
        return reply(200, { ok: true });
      }
      if (match[2] === 'progress') {
        if (!['pending','delivered'].includes(job.status) || (job.delivery?.id || null) !== body.deliveryId) return reply(409,{error:'Request or delivery changed.'});
        if (!['waiting','blocked','prepared','manual-review'].includes(body.phase)) return reply(400,{error:'Invalid progress phase.'});
        try { boundedText(body.text,'Progress',2048); } catch(error) { return reply(400,{error:error.message}); }
        if (job.progress?.phase !== body.phase || job.progress?.text !== body.text || (body.phase==='blocked'&&job.retryRequested)) { job.progress={phase:body.phase,text:body.text};if(body.phase==='blocked')job.retryRequested=false;this.changed(job); }
        return reply(200,{ok:true});
      }
      if (match[2] === 'reconnect') {
        // This only records where the exact posted marker was observed. It
        // must never replace the delivery, grant a Send claim or reset one.
        const d = job.delivery;
        if (!isConversation(job) || !job.sessionId || !d || job.status !== 'delivered' || job.completing ||
            !['sent','attempted','uncertain'].includes(job.send?.state) || body.deliveryId !== d.id ||
            body.originalTabId !== d.tabId || body.anchorId !== job.id || !Number.isInteger(body.tabId) || body.tabId < 0) {
          return reply(409, { error: 'Cannot reconnect this conversation delivery.' });
        }
        const url = sessionRoute(body.url);
        const bound = job.sessionUrl || d.observedUrl;
        if (!url || url !== body.url || (bound && bound !== url) || routeAccount(d.url)!==routeAccount(url) ||
            [...this.sessionRoutes].some(([id,other]) => id !== job.sessionId && other === url)) {
          return reply(409, {error:'Gemini conversation or account does not match this delivery.'});
        }
        if (d.observedUrl !== url || d.readTabId !== body.tabId) {
          if(this.sessions && !job.sessionUrl){
            const chat=this.sessions.get(job.sessionId);
            if(chat.url && chat.url!==url)return reply(409,{error:'Original chat changed.'});
            // Preserve the confirmed first turn even if the user stops waiting
            // before the final reply, or the original delivery is evicted.
            Object.assign(chat,{url,anchor:job.id,uncertain:false});
          }
          this.sessionRoutes.set(job.sessionId,url);
          d.observedUrl = url;
          d.readTabId = body.tabId;
          this.changed(job);
        }
        return reply(200, {delivery:d});
      }
      if (match[2] === 'complete') {
        if (!this.onConversation || !isConversation(job)) return reply(409, { error: 'Not a conversation request.' });
        if (!job.delivery || body.deliveryId !== job.delivery.id || body.tabId !== (job.delivery.readTabId ?? job.delivery.tabId) || body.requestId !== job.id) return reply(409, { error: 'Response does not match the exact conversation delivery.' });
        if (['completed', 'failed'].includes(job.status)) return reply(200, { status: job.status });
        if (job.status !== 'delivered' || job.completing) return reply(409, { error: 'Conversation is not ready to complete.' });
        if (!['text', 'json', 'invalid'].includes(body.format) || typeof body.url !== 'string' || !/^https:\/\/gemini\.google\.com\//.test(body.url)) return reply(400, { error: 'Invalid conversation response.' });
        try { boundedText(body.text, 'Conversation reply'); boundedText(body.responseKey, 'Response identity', 512); if (!body.responseKey) throw new Error('Missing response identity.'); }
        catch (error) { return reply(400, { error: error.message }); }
        const conversationUrl = job.sessionId ? sessionRoute(body.url) : null;
        const boundUrl = job.sessionUrl || job.delivery.observedUrl;
        if(job.sessionId && (!conversationUrl || routeAccount(job.delivery.url)!==routeAccount(body.url) || boundUrl && conversationUrl!==boundUrl))return reply(409,{error:'Response does not match the selected chat session URL.'});
        if(conversationUrl&&[...this.sessionRoutes].some(([id,url])=>id!==job.sessionId&&url===conversationUrl)){job.status='failed';job.error='Gemini returned a conversation already bound to a different local chat. Start a new chat.';job.prompt='';job.targets=[];this.changed(job);return reply(200,{status:job.status});}
        const delivery = job.delivery;
        const valid = () => this.auth.token === signing.token && this.jobs.get(job.id) === job && job.status === 'delivered' && job.delivery === delivery;
        job.completing = true;
        try {
          const result = await this.onConversation(job, body);
          if (!valid()) return reply(409, { error: 'Conversation was cancelled or its delivery changed.' });
          if (result.pendingTool) {
            const pt = result.pendingTool;
            if (job.kind !== 'agent' || !job.agentPlan || !conversationUrl || !pt.command) {
              throw Error('Invalid Agent tool request.');
            }
            this.sessionRoutes.set(job.sessionId, conversationUrl);
            this.finishedSteps.set(job.id, { delivery: delivery.id, tab: body.tabId, url: conversationUrl });
            if (this.finishedSteps.size > 100) this.finishedSteps.delete(this.finishedSteps.keys().next().value);
            job.status = 'tool-confirm';
            job.conversationUrl = conversationUrl;
            job.sessionUrl = conversationUrl;
            job.pendingTool = pt;
            job.steps = pt.steps;
            job.delivery = null;
            job.progress = null;
            job.fileUpload = null;
            job.streamText = '';
            this.changed(job);
            return reply(200, { status: 'completed' });
          }
          if(result.next){
            const next=result.next;
            if(job.kind!=='agent' || !job.agentPlan || !conversationUrl || this.jobs.has(next.id) ||
               !next.prompt.startsWith('[Gemini Edit request: '+next.id+']'))throw Error('Invalid Agent continuation.');
            // Consume each delivery once. Only the new request is visible to the browser and local history.
            const turn={...job,...next,previousAnchor:job.id,initialId:job.initialId||job.id,sessionUrl:conversationUrl,conversationUrl,
              fileUpload:null,streamText:'',status:'pending',delivery:null,completing:false,send:null,progress:null,retryRequested:false,sessionTitle:undefined};
            this.sessionRoutes.set(job.sessionId,conversationUrl);
            this.finishedSteps.set(job.id,{delivery:delivery.id,tab:body.tabId,url:conversationUrl});
            if(this.finishedSteps.size>100)this.finishedSteps.delete(this.finishedSteps.keys().next().value);
            this.jobs.delete(job.id);
            this.jobs.set(turn.id,turn);
            this.changed(turn);
            return reply(200,{status:'completed'});
          }
          const children = result.children;
          if (!Array.isArray(children) || children.length > 10 || children.some(child => child.status !== 'review' || child.agentParentId !== job.id || this.jobs.has(child.id)) || new Set(children.map(child => child.id)).size !== children.length) throw new Error('Invalid conversation proposals.');
          if ([...this.jobs.values()].filter(item => !TERMINAL.has(item.status)).length - 1 + children.length > 10) throw new Error('Too many pending edits. Finish or cancel existing proposals before retrying.');
          // Commit the result and all children together, only after validation.
          if(conversationUrl)this.sessionRoutes.set(job.sessionId,conversationUrl);
          job.status = 'completed'; job.conversationUrl=conversationUrl; job.reply = result.reply; job.fileUpload = null; job.streamText = ''; job.commands = Array.isArray(result.commands) ? result.commands : []; job.childIds = children.map(child => child.id); job.targets = []; job.prompt = '';
          this.reserveSnapshots(children.length, job.id);
          for (const child of children) this.jobs.set(child.id, child);
          this.changed(job);
          return reply(200, { status: job.status });
        } catch (error) {
          if (!valid()) return reply(409, { error: 'Conversation was cancelled or its delivery changed.' });
          if(conversationUrl)this.sessionRoutes.set(job.sessionId,conversationUrl);
          job.status = 'failed'; job.conversationUrl=conversationUrl; job.error = error.message; job.fileUpload = null; job.streamText = ''; job.targets = []; job.prompt = '';
          this.changed(job);
          return reply(200, { status: job.status });
        } finally { job.completing = false; }
      }
      if ((match[2] === 'delivery' || (match[2] === 'send' && body.action === 'claim')) &&
          job.requestedTool && job.requestedTool !== 'chat' && body.requestedTool !== job.requestedTool) {
        return reply(409, {error:'Tool preference not verified. Update both Gemini Edit extensions.'});
      }
      if (match[2] === 'send') {
        if (!job.delivery || body.deliveryId !== job.delivery.id || body.tabId !== job.delivery.tabId) return reply(409, { error: 'Send does not match the current Gemini delivery.' });
        if (job.status !== 'delivered') return reply(409, {error:'This request is no longer waiting to be sent.'});
        if (body.action === 'claim') {
          if(job.fileUpload && body.attachmentName!==job.fileUpload.name)return reply(409,{error:'Verify the ZIP attachment before sending.'});
          // Legacy workers would click immediately after their reservation.
          if (body.clickProtocol !== 1) return reply(409, {error:'Update both Gemini Edit extensions before sending.'});
          if(job.requestedModel&&body.requestedModel!==job.requestedModel)return reply(409,{error:'Model preference not verified. Update both Gemini Edit extensions.'});
          if (job.send && job.send.state !== 'not-sent') return reply(409, { error: 'Send was already attempted for this request. Check Gemini before creating another request.' });
          job.retryRequested=false;
          job.send = { state: 'attempted', claimId: randomUUID(), claimExpires:Date.now()+15000, deliveryId: job.delivery.id, attempts: (job.send?.attempts || 0) + 1 };
          this.changed(job);
          return reply(200, { send: publicJob(job).send, claimId: job.send.claimId });
        }
        if (!job.send || job.send.state !== 'attempted' || body.claimId !== job.send.claimId) return reply(409, { error: 'This Send acknowledgement is no longer valid.' });
        if (body.action === 'authorize') {
          // A single short-lived grant commits Send. Cancellation before this
          // point revokes the reservation; after it the click may be in flight.
          const now=Date.now();
          if(job.send.clickBy || !(now<job.send.claimExpires))return reply(409,{error:'Send authorization expired or already used.'});
          job.send.clickBy=now+1000;
          this.changed(job);
          return reply(200,{clickBy:job.send.clickBy});
        }
        if (body.action === 'confirmed') {
          if(!job.send.clickBy)return reply(409,{error:'Send was not authorized.'});
          job.send.state='sent';
        }
        else if (body.action === 'failed') {
          try { boundedText(body.error || '', 'Send error', 2048); }
          catch (error) { return reply(400, { error: error.message }); }
          job.send.state = body.notSent === true ? 'not-sent' : 'uncertain';
          job.send.error = body.error || 'Check Gemini before trying again.';
          job.send.reason = body.notSent === true && ['SEND_NOT_READY','SEND_BLOCKED','SEND_AMBIGUOUS','DRAFT_CHANGED','CONFIG_CHANGED','SESSION_CHANGED','ACCOUNT_CHANGED','TOOL_NOT_READY'].includes(body.reason) ? body.reason : null;
        } else return reply(400, { error: 'Unknown Send action.' });
        this.changed(job);
        return reply(200, { send: publicJob(job).send });
      }
      if (match[2] === 'delivery') {
        if(job.requestedModel&&body.requestedModel!==job.requestedModel)return reply(409,{error:'Model preference not verified. Update both Gemini Edit extensions.'});
        if (!['pending', 'delivered'].includes(job.status)) return reply(409, { error: 'This request is no longer waiting for Gemini.' });
        if (job.send && job.send.state !== 'not-sent') return reply(409, { error: 'This request was already sent or its Send result is uncertain. Check Gemini before creating another request.' });
        if (!Number.isInteger(body.tabId) || body.tabId < 0 || typeof body.url !== 'string' || !/^https:\/\/gemini\.google\.com\//.test(body.url)) return reply(400, { error: 'Expected a Gemini tab.' });
        if (isConversation(job) && job.sessionId && (!routeAccount(body.url) ||
            (job.sessionUrl ? sessionRoute(body.url) !== job.sessionUrl : sessionRoute(body.url)))) {
          return reply(409, {error:'Delivery does not match the selected Gemini conversation.'});
        }
        job.delivery = { id: randomUUID(), tabId: body.tabId, url: body.url };
        job.progress = null;
        job.status = 'delivered';
        this.changed(job);
        return reply(200, { delivery: job.delivery });
      }
      if (isConversation(job)) return reply(409, { error: 'Use the conversation completion route.' });
      if (job.status !== 'delivered' || !job.delivery || body.deliveryId !== job.delivery.id || body.tabId !== job.delivery.tabId) return reply(409, { error: 'Response does not belong to the current delivery.' });
      if (typeof body.url !== 'string' || !/^https:\/\/gemini\.google\.com\//.test(body.url)) return reply(400, { error: 'Expected a Gemini response.' });
      try { boundedText(body.text, 'Replacement'); }
      catch (error) { return reply(400, { error: error.message }); }
      job.proposal = { text: body.text, receivedAt: Date.now() };
      job.streamText = '';
      job.status = 'review';
      this.changed(job);
      // A response only stages a proposal. The browser has no apply-edit endpoint.
      try { await this.onResponse(job); }
      catch (error) {
        if (job.status === 'review') { job.status = 'stale'; job.error = error.message; this.changed(job); }
        return reply(409, { error: error.message });
      }
      return reply(200, { status: job.status });
    } catch (error) {
      reply(error.status || 500, { error: error.status ? error.message : 'The local bridge could not process this request.' });
      this.emit('bridgeError', error);
    }
  }
}

module.exports = { Bridge };
