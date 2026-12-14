'use strict';

// The service worker is the sole automatic sender and response collector.
// All state-changing operations are serialized; the VS Code bridge remains
// the durable authority for delivery IDs and at-most-once Send claims.
(function(root) {
  function createBackgroundBridge(browser, deps = {}) {
    const auth = deps.auth || root.GeminiEditAuth;
    const protocol = deps.protocol || root.GeminiEditProtocol;
    const pages = deps.pages || root.GeminiEditPageClient.createPageClient(browser);
    const fetcher = deps.fetch || root.fetch.bind(root);
    const now = deps.now || Date.now;
    const isChat = job => job?.kind === 'chat' || job?.kind === 'agent';
    const conversationUrl=value=>{try{const u=new URL(value);return u.origin==='https://gemini.google.com'&&!u.username&&!u.password&&/^\/(?:u\/\d+\/)?app\/[A-Za-z0-9_-]{1,128}\/?$/.test(u.pathname)?u.origin+u.pathname.replace(/\/$/,''):null;}catch{return null;}};
    const freshUrl='https://gemini.google.com/app';
    const freshRoute=value=>{const route=pageRoute(value);return /^https:\/\/gemini\.google\.com\/u\/\d+\/app(?:\/|$)/.test(route)?route.replace(/(\/app)(?:\/.*)?$/,'$1'):freshUrl;};
    const deliveryRoute=job=>job.sessionUrl||pageRoute(job.delivery?.url);
    const freshReloaded=new Set();
    const maxSendAttempts=3;
    const canAutoRetry=job=>job.sendRequested===true&&job.send?.state==='not-sent'&&['SEND_NOT_READY','SEND_BLOCKED'].includes(job.send.reason)&&Number.isInteger(job.send.attempts)&&job.send.attempts<maxSendAttempts;
    const pageRoute=value=>{try{const u=new URL(value);return u.origin+u.pathname.replace(/\/$/,'');}catch{return '';}};
    const failure = (message, code = 'BLOCKED') => Object.assign(new Error(message), {code});
    let cache = null, connectionKey = '', observation = null, tail = Promise.resolve();
    let lastConfig = '', lastError = '', retryBlocked = false;
    const serialize = fn => { const result = tail.then(fn, fn); tail = result.catch(() => {}); return result; };
    async function config() {
      const stored = await browser.storage.local.get(['connection','geminiTabId','modelPreference']);
      const c = stored.connection;
      if (c?.protocol !== 2 || !Number.isInteger(c.port) || c.port < 1024 || c.port > 65535 || !/^[A-Za-z0-9_-]{43}$/.test(c.token || '')) return null;
      return {connection:c, tabId:Number.isInteger(stored.geminiTabId)?stored.geminiTabId:null, model:stored.modelPreference==='current'?'current':'neon-high'};
    }
    const key = c => c.connection.port + ':' + c.connection.token;
    const signature = c => `${key(c)}:${c.tabId}:${c.model}`;
    async function guard(c) {
      const current = await config();
      if (!current || signature(current)!==signature(c)) throw failure('Connection or Gemini settings changed. Check the original request before retrying.','CONFIG_CHANGED');
    }
    async function api(c, route, body) {
      const method = body===undefined?'GET':'POST';
      const raw = body===undefined?'':JSON.stringify(body);
      const signed = await auth.authorize(c.connection.token,method,route,raw);
      const response = await fetcher(`http://127.0.0.1:${c.connection.port}${route}`,{method,headers:{Authorization:signed.header,...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:raw}),signal:AbortSignal.timeout(12000),cache:'no-store',credentials:'omit',redirect:'error'});
      const result = await auth.readSignedResponse(response,c.connection.token,signed.nonce);
      if(!response.ok)throw failure(result.error||`Local bridge error (${response.status}).`,'BRIDGE_REJECTED');
      return result;
    }
    async function state(c, fresh=false) {
      if(connectionKey!==key(c)){connectionKey=key(c);cache=null;observation=null;}
      const cursor='?client=background'+(!fresh&&cache?`&since=${cache.revision}&instance=${encodeURIComponent(cache.instanceId)}`:'');
      const result=await api(c,'/v1/state'+cursor);
      if(result.protocol!==2)throw failure('Incompatible VS Code bridge.');
      if(!result.unchanged){if(!Array.isArray(result.jobs))throw failure('Invalid bridge state.');if(cache?.instanceId!==result.instanceId)observation=null;cache=result;}
      if(!cache)throw failure('Missing bridge state.');
      return cache;
    }
    async function progress(c, job, phase, text) {
      text=String(text||'').slice(0,400);
      if(job.progress?.phase===phase&&job.progress?.text===text&&!(phase==='blocked'&&job.retryRequested))return;
      job.progress={phase,text};if(phase==='blocked')job.retryRequested=false;
      if(!cache?.supportsBackground)return;
      try {await api(c,`/v1/jobs/${job.id}/progress`,{phase,text,deliveryId:job.delivery?.id||null});}catch { /* Status is advisory, never permission to send. */ }
    }
    async function managedTarget(c,job) {
      if(job.sessionUrl&&conversationUrl(job.sessionUrl)!==job.sessionUrl)throw failure('Invalid Gemini conversation URL.');
      // The extension owns one managed tab; never navigate a user's existing tab.
      const storage=browser.storage.session||browser.storage.local;
      const saved=await storage.get(['managedGeminiTabId']);
      let tab;
      if(Number.isInteger(saved.managedGeminiTabId))try{tab=await pages.getTab(saved.managedGeminiTabId);}catch(error){if(!/no tab|invalid tab id/i.test(error.message))throw error;}
      const wanted=job.sessionUrl||freshRoute(tab?.url||tab?.pendingUrl);
      if(!tab){
        if(job.status==='delivered')throw failure('Original delivery tab is unavailable. Cancel this request before starting another.');
        await guard(c);tab=await browser.tabs.create({url:wanted,active:true});
        await storage.set({managedGeminiTabId:tab.id});
        throw failure('Opening the managed Gemini tab…','PAGE_LOADING');
      }
      if(job.status==='delivered'&&job.delivery?.tabId!==tab.id)throw failure('Original delivery tab is unavailable. Cancel this request.');
      if(tab.discarded){await guard(c);await browser.tabs.reload(tab.id);throw failure('Restoring the sleeping Gemini tab…','PAGE_LOADING');}
      if(tab.status==='loading')throw failure('Waiting for the managed Gemini tab to load.','PAGE_LOADING');
      if(!protocol.isGeminiUrl(tab.url))throw failure('The managed Gemini tab needs sign-in or was navigated away. Open that tab and return to Gemini.','PAGE_NOT_READY');
      if(tab.autoDiscardable===true){try{await browser.tabs.update(tab.id,{autoDiscardable:false});}catch{}}
      if(pageRoute(tab.url)!==wanted){
        if(job.status==='delivered')throw failure('Gemini moved to another conversation; do not resend this delivery.');
        const current=await pages.request(tab.id,'ping');
        if(current.busy)throw failure('Waiting for the previous Gemini generation to finish.','GEMINI_BUSY');
        if(current.hasDraft)throw failure('The managed Gemini tab contains an unsent draft. Clear it manually before switching chats.');
        await guard(c);await browser.tabs.update(tab.id,{url:wanted});
        throw failure('Opening the selected Gemini conversation…','PAGE_LOADING');
      }
      return tab;
    }
    async function target(c,job) {
      if(job?.sessionId&&isChat(job))return managedTarget(c,job);
      const tabs=(await browser.tabs.query({url:'https://gemini.google.com/*'})).filter(t=>protocol.isGeminiUrl(t.url||t.pendingUrl));
      let tab=tabs.find(t=>t.id===c.tabId);
      if(!tab&&c.tabId!==null){try{const previous=await pages.getTab(c.tabId);if(protocol.isGeminiUrl(previous.url||previous.pendingUrl))tab=previous;}catch{}}
      if(!tab&&c.tabId!==null&&tabs.length)throw failure('Original Gemini tab is unavailable. Select the intended tab in Chrome settings.');
      if(!tab&&tabs.length===1&&c.tabId===null)tab=tabs[0];
      if(!tab&&tabs.length>1)throw failure('Choose one Gemini tab in Chrome settings before sending.');
      if(!tab){await guard(c);tab=await browser.tabs.create({url:'https://gemini.google.com/app',active:true});}
      if(c.tabId!==tab.id){await guard(c);await browser.storage.local.set({geminiTabId:tab.id});c.tabId=tab.id;lastConfig=signature(c);}
      if(tab.discarded||tab.status==='loading'||!protocol.isGeminiUrl(tab.url))throw failure('Waiting for the Gemini tab to load. Sign in if necessary.','PAGE_LOADING');
      return tab;
    }
    async function ensure(c,tabId,job) {
      const preference=job?.requestedModel||c.model;
      if(preference==='current')return;
      const expected={'neon-high':['Neon','High'],'neon-medium':['Neon','Medium'],'neon-low':['Neon','Low'],hydrogen:['Hydrogen',null],auto:['Auto',null]}[preference];
      if(!Array.isArray(expected))throw failure('Unsupported model preference. Update both extensions.','MODEL_NOT_READY');
      await guard(c);
      const original=await pages.getTab(tabId);
      const verify=async()=>{
        const r=await pages.request(tabId,'ensureModel',{preference});
        if(!r.verified||r.model!==expected[0]||(expected[1]&&r.thinking!==expected[1]))throw failure('Cannot verify '+expected.filter(Boolean).join(' ')+'. Select it manually or use current model.','MODEL_NOT_READY');
      };
      try{await verify();}
      catch(error){
        // Background tabs can delay UI initialization and submenu events.
        // Activate only the exact Gemini tab, once, before any Send claim.
        if(!['MODEL_NOT_READY','PAGE_TIMEOUT'].includes(error.code))throw error;
        const tab=await pages.getTab(tabId);
        if(tab.active!==false||tab.status!=='complete'||!protocol.isGeminiUrl(tab.url)||pageRoute(tab.url)!==pageRoute(original.url))throw error;
        await guard(c);
        await browser.tabs.update(tabId,{active:true});
        const active=await pages.getTab(tabId);
        if(active.status!=='complete'||pageRoute(active.url)!==pageRoute(original.url))throw failure('Gemini navigated while activating its tab. Waiting for the page.','PAGE_LOADING');
        if(active.active!==true)throw failure('Cannot activate the Gemini tab. Open it and retry the unsent request.','MODEL_NOT_READY');
        await guard(c);
        await verify();
      }
    }
    async function insert(c,job) {
      if(!['pending','delivered'].includes(job.status)||job.send&&job.send.state!=='not-sent')throw failure('This request was already sent or its result is uncertain.');
      const tab=await target(c,job);
      if(job.status==='delivered'&&job.delivery?.tabId!==tab.id)throw failure('Select the original delivery tab or cancel and create a new request.');
      const ready=await pages.request(tab.id,'ping',{requestId:job.id});
      if(!ready.composerFound)throw failure('Gemini needs sign-in or its composer is not loaded.','PAGE_NOT_READY');
      if(ready.busy)throw failure('Gemini is still generating.','GEMINI_BUSY');
      if(job.sessionId&&!job.sessionUrl&&ready.hasConversation){
        if(!ready.hasDraft&&!freshReloaded.has(job.id)){freshReloaded.add(job.id);await guard(c);await browser.tabs.reload(tab.id);throw failure('Refreshing a fresh Gemini chat…','PAGE_LOADING');}
        throw failure('New chat still has existing turns. Use a fresh Gemini chat before sending.');
      }
      await ensure(c,tab.id,job);await guard(c);
      const r=await api(c,`/v1/jobs/${job.id}/delivery`,{tabId:tab.id,url:tab.url,requestedModel:job.requestedModel||null});
      job.delivery=r.delivery;job.status='delivered';
      await guard(c);await pages.request(tab.id,'prepare',{requestId:job.id,prompt:job.prompt,...(job.sessionId?{expectedUrl:job.sessionUrl||pageRoute(tab.url),freshChat:!job.sessionUrl}:{})});
      await progress(c,job,'prepared','Prompt inserted in the original Gemini tab.');
    }
    async function send(c,job,prepared=false) {
      if(job.status==='pending'){await insert(c,job);prepared=true;}
      if(job.status!=='delivered'||!job.delivery)throw failure('Request no longer has an active delivery.');
      // Recheck before an explicit Send; the automatically prepared turn was
      // just verified. The server claim, not this worker, grants permission.
      if(!prepared)await ensure(c,job.delivery.tabId,job);
      await guard(c);
      const base={deliveryId:job.delivery.id,tabId:job.delivery.tabId};
      const claim=await api(c,`/v1/jobs/${job.id}/send`,{...base,action:'claim',requestedModel:job.requestedModel||null});
      job.send=claim.send;
      try {
        await guard(c);
        await pages.request(base.tabId,'submit',{requestId:job.id,prompt:job.prompt,...(job.sessionId?{expectedUrl:deliveryRoute(job),freshChat:!job.sessionUrl}:{})});
      }catch(e){
        const notSent=['DRAFT_CHANGED','SEND_NOT_READY','SEND_BLOCKED','SEND_AMBIGUOUS','CONFIG_CHANGED','SESSION_CHANGED'].includes(e.code);
        job.send={...claim.send,state:notSent?'not-sent':'uncertain',error:e.message,reason:notSent?e.code:null};
        try{const r=await api(c,`/v1/jobs/${job.id}/send`,{...base,action:'failed',claimId:claim.claimId,notSent,reason:notSent?e.code:null,error:String(e.message).slice(0,400)});job.send=r.send;}catch{job.send={state:'uncertain'};}
        throw e;
      }
      try{const r=await api(c,`/v1/jobs/${job.id}/send`,{...base,action:'confirmed',claimId:claim.claimId});job.send=r.send;}
      catch{job.send={state:'uncertain'};throw failure('Send was clicked, but its confirmation was lost. Never automatically resend.','SEND_UNCERTAIN');}
      await progress(c,job,'waiting','Sent to Gemini. Waiting for its answer.');
    }
    async function recoverUnsent(c,job) {
      if(!job.sendRequested || (job.send && job.send.state!=='not-sent'))return false;
      const ready=await pages.request(job.delivery.tabId,'ping',{requestId:job.id,prompt:job.prompt});
      if(ready.posted||ready.busy||!ready.composerFound)return false;
      if(pageRoute(ready.url)!==deliveryRoute(job)||(job.sessionId&&!job.sessionUrl&&ready.hasConversation)){await progress(c,job,'blocked','Original unsent chat is not open. Open its Gemini conversation or cancel; no prompt was resent.');return true;}
      const retry=job.retryRequested===true;
      const automatic=canAutoRetry(job)&&job.progress?.phase!=='blocked';
      if(job.progress?.phase==='blocked'&&!retry)return true;
      if(job.send?.state==='not-sent'&&!retry&&!automatic){await progress(c,job,'blocked',job.send.error||'Send did not occur. Retry the unsent request or cancel it.');return true;}
      if(ready.draftMatches){
        if(automatic)await progress(c,job,'waiting',`Send control not ready. Retrying exact draft (${job.send.attempts+1}/${maxSendAttempts})…`);
        await send(c,job);return true;
      }
      if(retry&&ready.composerFound&&!ready.hasDraft){await insert(c,job);await send(c,job,true);return true;}
      await progress(c,job,'blocked','Unsent request was interrupted. Retry it explicitly or cancel it; no duplicate Send was attempted.');return true;
    }
    async function collect(c,job) {
      if(!job.delivery)return;
      const delivery=job.delivery;
      let r;
      try{
        if(job.sessionId){const tab=await pages.getTab(delivery.tabId);if(tab.discarded){await guard(c);await browser.tabs.reload(delivery.tabId);observation=null;await progress(c,job,'waiting','Restoring the original sleeping Gemini tab…');return;}}
        r=await pages.request(delivery.tabId,'exactReply',{requestId:job.id});
      }
      catch(e){observation=null;await progress(c,job,'waiting','Read response: '+e.message);return;}
      if(!r.found||r.busy||r.completion==='streaming'||!r.exact||r.anchorId!==job.id||!r.responseKey||!protocol.isGeminiUrl(r.url)){
        observation=null;
        if(!r.busy&&r.completion!=='streaming'){try{if(await recoverUnsent(c,job))return;}catch(e){await progress(c,job,canAutoRetry(job)&&['SEND_NOT_READY','SEND_BLOCKED'].includes(e.code)?'waiting':'blocked',e.message);return;}}
        await progress(c,job,'waiting',(r.busy||r.completion==='streaming')?'Gemini is thinking…':r.message||'Waiting for the original response.');return;
      }
      if(job.sessionId&&(!conversationUrl(r.url)||job.sessionUrl&&conversationUrl(r.url)!==job.sessionUrl)){observation=null;await progress(c,job,'waiting','Waiting for the exact Gemini conversation URL.');return;}
      if(!r.textOversized&&!r.text?.trim()&&!r.blocks?.length){observation=null;await progress(c,job,'waiting','Waiting for readable answer content.');return;}
      let format='invalid',text='';
      if(job.kind==='chat'&&!r.textOversized&&typeof r.text==='string'&&r.text.trim()){format='text';text=r.text;}
      else if(job.kind!=='chat'&&r.blocks?.length===1&&!r.blocks[0].oversized&&typeof r.blocks[0].text==='string'){format='json';text=r.blocks[0].text;}
      const payload={requestId:job.id,deliveryId:delivery.id,tabId:delivery.tabId,url:r.url,responseKey:r.responseKey,format,text};
      const serialized=JSON.stringify(payload);
      const completion=r.completion==='finished'?'finished':'unknown';
      // Gemini can pause between paragraphs or mount a trailing widget later.
      // Require a longer quiet period if the response has no recognized footer.
      if(observation?.value!==serialized||observation.completion!==completion){observation={value:serialized,completion,at:now(),samples:1};await progress(c,job,'waiting','Answer found. Verifying the complete response.');return;}
      observation.samples++;
      if(now()-observation.at<(completion==='finished'?1500:10000)||observation.samples<(completion==='finished'?2:3))return;
      await guard(c);
      if(!isChat(job)&&format==='invalid'){await progress(c,job,'manual-review','Gemini returned zero or multiple code blocks. Open Chrome settings to choose a block, or cancel this request.');observation=null;return;}
      const route=isChat(job)?'complete':'response';
      const result=await api(c,`/v1/jobs/${job.id}/${route}`,payload);
      job.status=result.status;freshReloaded.delete(job.id);observation=null;
    }
    async function execute(c,op,id) {
      const s=await state(c,true);
      const job=s.jobs.find(j=>j.id===id);
      if(op==='refresh'){const pending=job?.status==='delivered'?job:s.jobs.find(j=>j.status==='delivered');if(pending)await collect(c,pending);return {ok:true};}
      if(!job)throw failure('Request no longer exists.');
      try{if(op==='insert')await insert(c,job);else if(op==='send')await send(c,job);else throw failure('Unknown background action.');return {ok:true};}
      catch(e){await progress(c,job,job.status==='pending'?'blocked':'waiting',e.message);throw e;}
    }
    async function tick() {
      const c=await config();
      if(!c){cache=null;connectionKey='';observation=null;lastConfig='';lastError='';return {paired:false};}
      if(lastConfig!==signature(c)){retryBlocked=!!lastConfig;lastConfig=signature(c);}
      try {
        const s=await state(c);
        const delivered=s.jobs.find(j=>j.status==='delivered'&&isChat(j))||s.jobs.find(j=>j.status==='delivered'&&j.progress?.phase!=='manual-review');
        if(delivered)await collect(c,delivered);
        else {
          const job=s.jobs.find(j=>j.status==='pending'&&j.sendRequested&&(j.progress?.phase!=='blocked'||retryBlocked));
          if(job){retryBlocked=false;try{await insert(c,job);await send(c,job,true);}
            catch(e){const transient=['PAGE_LOADING','PAGE_NOT_READY','GEMINI_BUSY','PAGE_TIMEOUT','CONFIG_CHANGED'].includes(e.code);await progress(c,job,job.status==='pending'&&!transient?'blocked':'waiting',e.message);}}
        }
        lastError='';return {paired:true,connected:true,active:s.jobs.some(j=>['pending','delivered'].includes(j.status))};
      }catch(e){lastError=String(e.message||e);return {paired:true,connected:false,error:lastError};}
    }
    return {tick:()=>serialize(tick),execute:(op,id)=>serialize(async()=>{const c=await config();if(!c)throw failure('Pair Chrome with VS Code first.');return execute(c,op,id);}),invalidate:tabId=>pages.invalidate(tabId),settingsChanged:()=>{retryBlocked=true;},get lastError(){return lastError;}};
  }
  root.GeminiEditBackground={createBackgroundBridge};
  if(typeof module!=='undefined')module.exports={createBackgroundBridge};
})(globalThis);
