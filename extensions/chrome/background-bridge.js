'use strict';

// The service worker is the sole automatic sender and response collector.
// All state-changing operations are serialized; the VS Code bridge remains
// the durable authority for delivery IDs and at-most-once Send claims.
(function(root) {
  const AGENT_TOOL_KEYS = new Set([
    'readFiles',
    'readDependencies',
    'readLines',
    'searchCode',
    'getSymbols',
    'findReferences',
    'gitInfo',
    'runCommand',
    'runTests',
  ]);
  const AGENT_FINAL_KEYS = new Set(['summary', 'edits', 'commands']);
  const AGENT_JSON_HINT =
    /"(?:summary|edits|patches|commands|readFiles|readDependencies|readLines|searchCode|getSymbols|findReferences|gitInfo|runCommand|runTests)"\s*:/;
  function isAgentJsonObject(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const keys = Object.keys(value);
    if (
      typeof value.summary === 'string' &&
      Array.isArray(value.edits) &&
      keys.every(k => AGENT_FINAL_KEYS.has(k))
    ) {
      return true;
    }
    return keys.length === 1 && AGENT_TOOL_KEYS.has(keys[0]);
  }
  function looksLikeAgentJson(str) {
    if (typeof str !== 'string') return false;
    const t = str.trim();
    return t.startsWith('{') && AGENT_JSON_HINT.test(t);
  }
  function looksLikeJsonTreeViewer(str) {
    if (typeof str !== 'string') return false;
    if (
      !/\b(?:summary|edits|patches|commands|readFiles|readDependencies|readLines|searchCode|getSymbols|findReferences|gitInfo|runCommand|runTests)\s*:/i.test(
        str,
      )
    ) {
      return false;
    }
    return (
      /\|\s*\{\s*\|/.test(str) ||
      /\b\d+\s*:\s*\{/.test(str) ||
      /\[\s*\.\.\.\s*\]/.test(str) ||
      (/(?:^|\n)\s*JSON\s*(?:\n|$)/.test(str) && /\bedits\s*:/.test(str))
    );
  }
  function classifyAgentResponse(r) {
    const blocks = Array.isArray(r?.blocks) ? r.blocks : [];
    if (blocks.some(b => b?.oversized)) return { format: 'invalid', text: '' };
    const validAgentBlocks = [];
    const brokenAgentJsonBlocks = [];
    for (const b of blocks) {
      if (typeof b?.text !== 'string') continue;
      try {
        const parsed = JSON.parse(b.text);
        if (isAgentJsonObject(parsed)) {
          validAgentBlocks.push(b);
          continue;
        }
      } catch {}
      if (looksLikeAgentJson(b.text)) brokenAgentJsonBlocks.push(b);
    }
    if (validAgentBlocks.length === 1 && brokenAgentJsonBlocks.length === 0) {
      return { format: 'json', text: validAgentBlocks[0].text };
    }
    if (validAgentBlocks.length > 1) return { format: 'invalid', text: '' };
    if (brokenAgentJsonBlocks.length === 1) {
      return { format: 'json', text: brokenAgentJsonBlocks[0].text };
    }
    if (brokenAgentJsonBlocks.length > 1) return { format: 'invalid', text: '' };
    if (blocks.length === 1 && typeof blocks[0]?.text === 'string' && blocks[0].text.trim().startsWith('{')) {
      return { format: 'json', text: blocks[0].text };
    }
    const hasText = !r?.textOversized && typeof r?.text === 'string' && Boolean(r.text.trim());
    if (hasText) {
      const trimmed = r.text.trim();
      if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
        try {
          if (isAgentJsonObject(JSON.parse(trimmed))) return { format: 'json', text: trimmed };
        } catch {}
      }
      if (looksLikeAgentJson(trimmed)) return { format: 'json', text: trimmed };
      if (r?.hasCollapsedJsonViewer === true || looksLikeJsonTreeViewer(r.text)) {
        return { format: 'invalid', text: '' };
      }
      return { format: 'text', text: r.text };
    }
    return { format: 'invalid', text: '' };
  }
  function createBackgroundBridge(browser, deps = {}) {
    const auth = deps.auth || root.GeminiEditAuth;
    const protocol = deps.protocol || root.GeminiEditProtocol;
    const pages = deps.pages || root.GeminiEditPageClient.createPageClient(browser);
    const fetcher = deps.fetch || root.fetch.bind(root);
    const now = deps.now || Date.now;
    const sleep = deps.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
    const isChat = job => job?.kind === 'chat' || job?.kind === 'agent';
    const origin = 'https://gemini.google.com';
    // /app is the unqualified default. It is not proof of account /u/0.
    function chatRoute(value) {
      try {
        const u = new URL(value);
        const match = /^\/(?:u\/(\d+)\/)?app(?:\/([A-Za-z0-9_-]{1,128}))?\/?$/.exec(u.pathname);
        if (u.origin !== origin || u.username || u.password || !match ||
            u.searchParams.getAll('authuser').some(id => id !== match[1])) return null;
        const fresh = origin + (match[1] === undefined ? '' : '/u/' + match[1]) + '/app';
        return {fresh, url: match[2] ? fresh + '/' + match[2] : fresh};
      } catch { return null; }
    }
    const conversationUrl = value => {
      const route = chatRoute(value);
      return route && route.url !== route.fresh ? route.url : null;
    };
    const freshRoute = (c, tab) => c.account !== null
      ? origin + (c.account === '/app' ? '/app' : c.account + '/app')
      : chatRoute(tab?.url || tab?.pendingUrl)?.fresh || origin + '/app';
    const managedStorage = browser.storage.session || browser.storage.local;
    const miniGuard=(root.GeminiEditMiniGuard || require('./mini-guard')).createMiniGuard({
      browser,storage:managedStorage,getTab:optionalTab,chatRoute,now,sleep,guard
    });
    const sentOrUncertain = job => ['attempted','sent','uncertain'].includes(job.send?.state);
    async function optionalTab(id) {
      if (!Number.isInteger(id)) return null;
      try { return await pages.getTab(id); }
      catch (e) { if (/no tab|invalid tab id/i.test(e.message)) return null; throw e; }
    }
    const deliveryRoute=job=>job.sessionUrl||pageRoute(job.delivery?.url);
    const freshReloaded=new Set();
    const lastStreamed=new Map();
    const maxSendAttempts=3;
    const canAutoRetry=job=>job.sendRequested===true&&job.send?.state==='not-sent'&&['SEND_NOT_READY','SEND_BLOCKED'].includes(job.send.reason)&&Number.isInteger(job.send.attempts)&&job.send.attempts<maxSendAttempts;
    const pageRoute=value=>{try{const u=new URL(value);return u.origin+u.pathname.replace(/\/$/,'');}catch{return '';}};
    const failure = (message, code = 'BLOCKED') => Object.assign(new Error(message), {code});
    let cache = null, connectionKey = '', observation = null, hiddenWait = null, verifiedRead = null, tail = Promise.resolve();
    let lastConfig = '', lastError = '', lastModel = '', lastLogKey = '', retryBlocked = false, routeProbe = null, closingPopupId = null;
    function logEvent(event, detail) {
      const key = event + ':' + JSON.stringify(detail || {});
      if (key === lastLogKey) return;
      lastLogKey = key;
      if (typeof console !== 'undefined' && console.info) console.info('[Gemini Edit]', event, detail || '');
    }
    async function rememberPopup(tabId, windowId) {
      const session = browser.storage.session
      if (!session) return
      const { ownedPopups = [] } = await session.get(["ownedPopups"])
      const live = ownedPopups.length >= 50
        ? new Set((await browser.tabs.query({})).map((tab) => tab.id))
        : null
      const retained = live ? ownedPopups.filter((entry) => live.has(entry.tabId)) : ownedPopups
      await session.set({ ownedPopups: [...retained, { tabId, windowId }] })
    }
    async function closeManagedPopups(c, id) {
      if (!id || closingPopupId === id) return;
      closingPopupId = id;
      try {
        const route = "/v1/close-popups";
        await guard(c);
        const session = browser.storage.session;
        const saved = await session?.get(["ownedPopups", "managedGeminiTabId"]);
        const owned = new Set((saved?.ownedPopups || []).map((p) => p.tabId));
        if (Number.isInteger(saved?.managedGeminiTabId)) owned.add(saved.managedGeminiTabId);
        const openWindows = await browser.windows?.getAll?.({ populate: true }).catch(() => []);
        for (const win of openWindows || []) {
          const single = win?.type === "popup" && win.tabs?.length === 1 ? win.tabs[0] : null;
          if (single && Number.isInteger(single.id) && chatRoute(single.pendingUrl || single.url)) {
            owned.add(single.id);
          }
        }
        let permit;
        try {
          permit = await api(c, route, { id, claim: true, force: true });
        } catch (e) {
          if (e.code === "BRIDGE_REJECTED") return;
          throw e;
        }
        if (!permit?.allowed) return;
        let closed = 0;
        let skipped = 0;
        const closedIds = new Set();
        // Session tab IDs follow moved tabs. Never remove an entire user window.
        await guard(c);
        await Promise.all([...owned].map(async (tabId) => {
          try {
            const tab = await optionalTab(tabId);
            if (!tab) return;
            if (tab.id !== tabId || !chatRoute(tab.pendingUrl || tab.url)) {
              skipped++;
              return;
            }
            await browser.tabs.remove(tabId);
            closedIds.add(tabId);
            closed++;
          } catch {
            skipped++;
          }
        }));
        if (closedIds.size && session) {
          const latest = await session.get(["ownedPopups", "managedGeminiTabId"]).catch(() => ({}));
          const patch = { ownedPopups: (latest.ownedPopups || []).filter((p) => !closedIds.has(p.tabId)) };
          if (closedIds.has(latest.managedGeminiTabId)) patch.managedGeminiTabId = null;
          await session.set(patch).catch(() => {});
        }
        await api(c, route, { id, closed, skipped });
      } finally {
        if (closingPopupId === id) closingPopupId = null;
      }
    }
    async function openManagedTab(url, mode) {
      if (mode === "tab") return openManagedBackgroundTab(url)
      if (browser.windows?.create) {
        try {
          const opt = mode === 'mini'
            ? { url, type: 'popup', state: 'minimized' }
            : mode === 'compact'
              ? { url, type: 'popup', focused: false, width: 256, height: 1 }
              : { url, type: 'popup', focused: false, width: 1024, height: 520 };
          const win = await browser.windows.create(opt);
          if (mode === 'mini' && win && Number.isInteger(win.id) && win.state !== 'minimized' && browser.windows?.update) {
            await browser.windows.update(win.id, { state: 'minimized' }).catch(() => {});
          }
          const created = win?.tabs?.[0];
          if (created && Number.isInteger(created.id)) {
            await rememberPopup(created.id, win.id).catch(() => {})
            logEvent('opened-dedicated-window', { windowId: win.id, tabId: created.id });
            return created;
          }
        } catch {}
      }
      return openManagedBackgroundTab(url)
    }
    async function openManagedBackgroundTab(url) {
      const tab = await browser.tabs.create({ url, active: false })
      await rememberPopup(tab.id, tab.windowId).catch(() => {})
      return tab
    }
    async function wakeHiddenTab(tabId) {
      if (!browser.windows?.get) return null;
      const tab = await optionalTab(tabId);
      if (!tab || tab.active !== false || tab.windowId === undefined) return null;
      const win = await browser.windows.get(tab.windowId).catch(() => null);
      if (!win || win.focused !== false) return null;
      const activeTabs = await browser.tabs.query({ windowId: tab.windowId, active: true }).catch(() => []);
      const prev = activeTabs.find(t => t.windowId === tab.windowId && t.active) || activeTabs[0] || null;
      logEvent('waking-hidden-tab', { tabId, prevTabId: prev?.id ?? null });
      await browser.tabs.update(tabId, { active: true });
      await sleep(1200);
      return async () => {
        if (!prev || prev.id === tabId) return;
        const after = await browser.windows.get(tab.windowId).catch(() => null);
        if (after && after.focused === false) {
          try { await browser.tabs.update(prev.id, { active: true }); } catch {}
        }
      };
    }
    const serialize = fn => { const result = tail.then(fn, fn); tail = result.catch(() => {}); return result; };
    async function config() {
      const stored = await browser.storage.local.get(['connection','quietMode','geminiTabId','modelPreference','geminiAccountRoute','geminiAccountEmail']);
      const c = stored.connection;
      if (c?.protocol !== 2 || !Number.isInteger(c.port) || c.port < 1024 || c.port > 65535 || !/^[A-Za-z0-9_-]{43}$/.test(c.token || '')) return null;
      const account = stored.geminiAccountRoute ?? null;
      if (account !== null && (typeof account !== 'string' || !/^(?:\/u\/\d+|\/app)$/.test(account))) throw failure('Choose a valid Gemini account in Chrome settings.');
      const accountEmail = account !== null && typeof stored.geminiAccountEmail==='string' ? stored.geminiAccountEmail.trim().toLowerCase() : '';
      const mode=stored.quietMode===false?'normal':stored.quietMode==='tab'?'tab':stored.quietMode==='compact'?'compact':'mini';
      return {connection:c, mode, quiet:mode!=='normal', account, accountEmail, tabId:Number.isInteger(stored.geminiTabId)?stored.geminiTabId:null, model:stored.modelPreference==='current'?'current':'neon-high'};
    }
    const key = c => c.connection.port + ':' + c.connection.token;
    const signature = c => `${key(c)}:${c.tabId}:${c.model}:${c.account}:${c.accountEmail}:${c.mode}`;
    async function guard(c) {
      const current = await config();
      if (!current || signature(current)!==signature(c)) throw failure('Connection or Gemini settings changed. Check the original request before retrying.','CONFIG_CHANGED');
    }
    // Keep bindings in the trusted browser session, not in page state or
    // VS Code. Only salted HMACs are retained, never the observed address.
    const verifiedEmails = new WeakMap();
    // Pairing tokens may rotate while a verified conversation is still open.
    // This key and its proofs expire together with the trusted browser session.
    let bindings,bindingKey,sessionMeta;
    async function loadSessionMeta() {
      if (!sessionMeta) {
        const saved = await managedStorage.get(['sessionStartedAt', 'accountChangedAt', 'selectionChangedAt']);
        const sessionStartedAt = typeof saved.sessionStartedAt === 'number' ? saved.sessionStartedAt : started;
        sessionMeta = {
          sessionStartedAt,
          accountChangedAt: Math.max(accountChanged, typeof saved.accountChangedAt === 'number' ? saved.accountChangedAt : 0),
          selectionChangedAt: Math.max(selectionChanged, typeof saved.selectionChangedAt === 'number' ? saved.selectionChangedAt : 0),
        };
        if (typeof saved.sessionStartedAt !== 'number') {
          await managedStorage.set({ sessionStartedAt });
        }
      }
      return sessionMeta;
    }
    async function loadBindings() {
      if (!bindings) {
        const saved=await managedStorage.get(['accountBindings','accountBindingKey']);
        bindingKey=saved.accountBindingKey || root.crypto.randomUUID();
        if(!saved.accountBindingKey)await managedStorage.set({accountBindingKey:bindingKey});
        bindings=saved.accountBindings||{};
      }
      return bindings;
    }
    async function saveBinding(id, value) {
      const entries = await loadBindings();
      delete entries[id];
      entries[id] = value;
      for (const stale of Object.keys(entries).slice(0,-160)) delete entries[stale];
      await managedStorage.set({accountBindings:entries});
    }
    const proof = (id,value) => auth.sign(bindingKey, JSON.stringify(['gemini-edit-account-v1',id,value]));
    const queueId = job => job.sessionId ? job.id : 'target:'+job.id;
    const started=Date.now(), tabChanges=new Map();
    let accountChanged=0, selectionChanged=0;
    function settingsChanged(changes) {
      retryBlocked=false;
      const at=Date.now();
      const patch={};
      if(!changes || 'geminiAccountRoute' in changes || 'geminiAccountEmail' in changes){
        accountChanged=at;
        if(sessionMeta)sessionMeta.accountChangedAt=Math.max(sessionMeta.accountChangedAt,at);
        patch.accountChangedAt=at;
      }
      if(!changes || 'geminiTabId' in changes){
        selectionChanged=at;
        if(sessionMeta)sessionMeta.selectionChangedAt=Math.max(sessionMeta.selectionChangedAt,at);
        patch.selectionChangedAt=at;
      }
      if(Object.keys(patch).length)void managedStorage.set(patch).catch(()=>{});
    }
    function invalidate(id) {
      pages.invalidate(id);
      tabChanges.delete(id);tabChanges.set(id,Date.now());
      if(tabChanges.size>160)tabChanges.delete(tabChanges.keys().next().value);
    }
    // Bind the source of each queued turn, including those behind a slow
    // response. A fresh managed chat follows a slot, an edit an exact tab+URL.
    async function snapshotTarget(c,job,deferred,confirmed=false) {
      const id=queueId(job);
      const managed=job.sessionId && c.account===null
        ? await optionalTab((await managedStorage.get(['managedGeminiTabId'])).managedGeminiTabId) : null;
      const explicit=job.sessionId && c.account!==null;
      let source;
      if(!explicit) {
        source=managed || await optionalTab(c.tabId);
        if(!source && c.tabId===null) {
          const tabs=await browser.tabs.query({url:'https://gemini.google.com/*'});
          if(tabs.length===1)source=tabs[0];
        }
      }
      const meta=await loadSessionMeta();
      const route=chatRoute(source?.url);
      const acctChanged=Math.max(accountChanged,meta.accountChangedAt);
      const selChanged=Math.max(selectionChanged,meta.selectionChangedAt);
      const changed=Math.max(job.sessionId ? acctChanged : 0, explicit || managed ? 0 : selChanged,tabChanges.get(source?.id)||0);
      if(!confirmed && job.createdAt && job.progress) {
        await saveBinding(id,{unverified:true});
        return;
      }
      if((!explicit && !route) || (!confirmed && (job.createdAt<meta.sessionStartedAt || job.createdAt<=changed))) {
        await saveBinding(id,{unconfirmed:true});
        return;
      }
      const binding=job.sessionId
        ? {preference:await proof(id,[c.account,c.accountEmail]),fresh:explicit?freshRoute(c):route.fresh}
        : {urlProof:await proof(id,route.url)};
      if(source){binding.sourceId=source.id;binding.sourceManaged=!!managed;}
      await saveBinding(id,binding);
      // A deferred turn does not otherwise ping until the previous job ends.
      // Capture the visible identity now, not after a possible slot reassignment.
      if(deferred && source && !source.discarded && source.status==='complete' && !source.pendingUrl) {
        try{await bindIdentity(c,job,source.url,await pages.request(source.id,'ping'));}
        catch {await saveBinding(id,{...binding,unverified:true});}
      }
    }
    async function rememberPending(c,jobs) {
      const entries=await loadBindings();
      let deferred=jobs.some(job=>job.status==='delivered');
      for(const job of jobs) {
        if(job.status!=='pending' || !job.sendRequested)continue;
        if(!job.sessionUrl && !entries[queueId(job)])await snapshotTarget(c,job,deferred);
        deferred=true;
      }
    }
    async function verifyPreference(c,job,tab,intent) {
      if(job.sessionUrl)return;
      const id=queueId(job),entries=await loadBindings();
      let saved=entries[id];
      if(saved?.unconfirmed && (intent || job.retryRequested)) {
        await snapshotTarget(c,job,false,true);saved=entries[id];
      }
      if(saved?.unconfirmed)throw failure('Original target unknown after sign-in, account change or restart. Check the Gemini account and tab, then use Retry unsent or Send in Chrome.');
      if(saved?.unverified)throw failure('Could not verify the queued Gemini account. Cancel and create a new request.');
      if(saved?.preference && saved.preference!==await proof(id,[c.account,c.accountEmail])) {
        throw failure('The account changed after this prompt was queued. Switch back and retry, or cancel and create a new request.','ACCOUNT_CHANGED');
      }
      if(saved?.urlProof && tab && (tab.id!==saved.sourceId || saved.urlProof!==await proof(id,chatRoute(tab.url)?.url))) {
        throw failure('Original Gemini tab or conversation changed. Restore it before retrying, or cancel and create a new request.','SESSION_CHANGED');
      }
      return saved;
    }
    async function bindIdentity(c,job,url,ready) {
      const route = chatRoute(url);
      if (!route || chatRoute(ready.url)?.url!==route.url) throw failure('The Gemini tab changed. Select the intended chat again.','SESSION_CHANGED');
      const id = job.sessionId || job.id;
      const pin = (await loadBindings())[id];
      const email = String(ready.accountEmail || '').trim().toLowerCase();
      const fingerprint = email ? await proof(id,email) : '';
      if ((pin?.fresh && pin.fresh!==route.fresh) || (pin?.fingerprint && fingerprint && pin.fingerprint!==fingerprint)) {
        throw failure('This chat belongs to a different Google account or its account cannot be verified. Check the original account.','ACCOUNT_CHANGED');
      }
      if (!pin?.fingerprint && job.sessionId && c.accountEmail && route.fresh===freshRoute(c)) {
        verifyAccount({expectedAccountEmail:c.accountEmail},ready);
      }
      if (email) verifiedEmails.set(job,email);
      if (!pin || (fingerprint && pin.fingerprint!==fingerprint)) await saveBinding(id,{fresh:route.fresh,fingerprint:fingerprint||pin?.fingerprint||''});
    }
    function verifyPanel(c,job,intent) {
      if (!intent) return;
      if (intent.instanceId!==cache.instanceId) throw failure('The paired VS Code window changed. Refresh this panel first.');
      if (job?.sessionId && !job.sessionUrl && (intent.account!==c.account || intent.accountEmail!==c.accountEmail)) {
        throw failure('Google account selection changed in another panel. Refresh before sending.');
      }
      if (!job?.sessionId && (intent.tabId!==c.tabId || (intent.tabId!==null && !chatRoute(intent.url)))) {
        throw failure('The selected tab changed in another panel. Select the intended Gemini tab again.');
      }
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
    async function syncTitles(c,requests){
      if(!Array.isArray(requests)||!requests.length)return;
      const {geminiChatNames}=await browser.storage.local.get(['geminiChatNames']);
      const titles=[];
      for(const {id,url} of requests.slice(0,30)){
        if(!url || conversationUrl(url)!==url)continue;
        const entry=geminiChatNames?.[url];
        if(entry?.verified===true && entry.renamed===true && typeof entry.title==='string')
          titles.push({id,url,title:entry.title});
      }
      if(titles.length)await api(c,'/v1/chat-titles',{titles});
    }
    async function streamChunk(c, job, text) {
      if (!cache?.supportsStream || typeof text !== 'string' || !text.trim()) return;
      const prev = lastStreamed.get(job.id);
      const t = now();
      if (prev && (prev.text === text || t - prev.at < 350)) return;
      lastStreamed.set(job.id, { text, at: t });
      try { await api(c, `/v1/jobs/${job.id}/stream`, { deliveryId: job.delivery?.id || null, text }); } catch { /* Advisory stream only. */ }
    }
    async function state(c, fresh=false) {
      if(connectionKey!==key(c)){connectionKey=key(c);cache=null;observation=null;hiddenWait=null;verifiedRead=null;lastStreamed.clear();}
      const cursor='?client=background'+(!fresh&&cache?`&since=${cache.revision}&instance=${encodeURIComponent(cache.instanceId)}`:'');
      const result=await api(c,'/v1/state'+cursor);
      if(result.protocol!==2)throw failure('Incompatible VS Code bridge.');
      if(!result.unchanged){if(!Array.isArray(result.jobs))throw failure('Invalid bridge state.');if(cache?.instanceId!==result.instanceId){observation=null;hiddenWait=null;verifiedRead=null;}cache=result;}
      if(!cache)throw failure('Missing bridge state.');
      for(const id of lastStreamed.keys()){
        if(!cache.jobs.some(j=>j.id===id && j.status==='delivered'))lastStreamed.delete(id);
      }
      if(!result.unchanged)await syncTitles(c,result.titleRequests).catch(error=>{
        logEvent('chat-title-sync-failed',{error:error.message});
        cache.revision=-1;
      });
      await rememberPending(c,cache.jobs);
      return cache;
    }
    async function progress(c, job, phase, text) {
      text=String(text||'').slice(0,400);
      if(job.progress?.phase===phase&&job.progress?.text===text&&!(phase==='blocked'&&job.retryRequested))return;
      job.progress={phase,text};if(phase==='blocked')job.retryRequested=false;
      if(!cache?.supportsBackground)return;
      try {await api(c,`/v1/jobs/${job.id}/progress`,{phase,text,deliveryId:job.delivery?.id||null});}catch { /* Status is advisory, never permission to send. */ }
    }
    async function managedTarget(c,job,intent) {
      if(job.sessionUrl&&conversationUrl(job.sessionUrl)!==job.sessionUrl)throw failure('Invalid Gemini conversation URL.');
      // The extension owns one managed tab; never navigate a user's existing tab.
      const saved = await managedStorage.get(['managedGeminiTabId','managedNavigation']);
      let tab = await optionalTab(saved.managedGeminiTabId);
      const navigating = saved.managedNavigation?.jobId===job.id && !(job.retryRequested && !job.progress);
      const retained = navigating && c.account===null && chatRoute(saved.managedNavigation.wanted)?.fresh;
      const queued=await verifyPreference(c,job,null,intent);
      const pinned=(await loadBindings())[job.sessionId];
      // With no managed tab, follow the selected user's account slot rather
      // than blindly creating /app on the default account. Never navigate it.
      let selected;
      if(!job.sessionUrl && queued?.sourceId!==undefined && saved.managedNavigation?.jobId!==job.id) {
        // A preceding queued chat can create the managed tab. Still check
        // the original selected source, not that newly opened destination.
        selected=queued.sourceManaged ? tab : await optionalTab(c.tabId ?? queued.sourceId);
        if(selected?.id!==queued.sourceId || chatRoute(selected.url)?.fresh!==queued.fresh) {
          throw failure('The current Gemini account or tab changed while queued. Restore the original target, or cancel and create a new request.','ACCOUNT_CHANGED');
        }
        if(!queued.sourceManaged) {
          if(selected.pendingUrl || selected.status==='loading')throw failure('Waiting for the selected Gemini account.','PAGE_LOADING');
          await bindIdentity(c,job,selected.url,await pages.request(selected.id,'ping'));
        }
      }
      const wanted = job.sessionUrl || pinned?.fresh || queued?.fresh || retained || freshRoute(c,tab||selected);
      const navigation = {jobId: job.id, wanted};
      if(!tab){
        if(job.status==='delivered')throw failure('Original delivery tab is unavailable. Cancel this request before starting another.');
        if(navigating)throw failure('The managed tab closed while opening. Retry the unsent request to reopen it.');
        await guard(c);tab=await openManagedTab(wanted,c.mode);
        await managedStorage.set({managedGeminiTabId:tab.id, managedNavigation:navigation});
        throw failure('Opening the managed Gemini tab…','PAGE_LOADING');
      }
      if(job.status==='delivered'&&job.delivery?.tabId!==tab.id)throw failure('Original delivery tab is unavailable. Cancel this request.');
      if(tab.status==='loading'||tab.pendingUrl)throw failure('Waiting for the managed Gemini tab to load.','PAGE_LOADING');
      if(!protocol.isGeminiUrl(tab.url))throw failure('The managed Gemini tab needs sign-in or was navigated away. Open that tab and return to Gemini.','PAGE_NOT_READY');
      if(tab.discarded){logEvent('tab-sleeping',{tabId:tab.id,discarded:true});await guard(c);await browser.tabs.reload(tab.id);throw failure('Gemini tab is sleeping (discarded). Restoring…','PAGE_LOADING');}
      if(tab.frozen===true){
        logEvent('tab-frozen',{tabId:tab.id,frozen:true});
        if(c.quiet)throw failure('Gemini is suspended. Restore its window to resume the same request.','PAGE_LOADING');
      }
      if(tab.autoDiscardable===true){try{await browser.tabs.update(tab.id,{autoDiscardable:false});}catch{}}
      if(chatRoute(tab.url)?.url!==wanted){
        if(job.status==='delivered')throw failure('Gemini moved to another conversation; do not resend this delivery.');
        if(navigating && saved.managedNavigation.wanted===wanted) {
          throw failure('Gemini redirected away from the selected account or chat. Check the account and chat, then retry the unsent request.');
        }
        const current=await pages.request(tab.id,'ping');
        if(!job.sessionUrl && chatRoute(tab.url)?.fresh===wanted)await bindIdentity(c,job,tab.url,current);
        if(current.busy)throw failure('Waiting for the previous Gemini generation to finish.','GEMINI_BUSY');
        if(current.hasDraft)throw failure('The managed Gemini tab contains an unsent draft. Clear it manually before switching chats.');
        await guard(c);await browser.tabs.update(tab.id,{url:wanted});
        await managedStorage.set({managedNavigation:navigation});
        throw failure('Opening the selected Gemini conversation…','PAGE_LOADING');
      }
      return tab;
    }
    async function target(c,job,intent) {
      if(job?.sessionId&&isChat(job))return managedTarget(c,job,intent);
      const tabs=(await browser.tabs.query({url:'https://gemini.google.com/*'})).filter(t=>protocol.isGeminiUrl(t.url||t.pendingUrl));
      let tab=tabs.find(t=>t.id===c.tabId);
      if(!tab&&c.tabId!==null){try{const previous=await pages.getTab(c.tabId);if(protocol.isGeminiUrl(previous.url||previous.pendingUrl))tab=previous;}catch{}}
      if(!tab&&c.tabId!==null&&tabs.length)throw failure('Original Gemini tab is unavailable. Select the intended tab in Chrome settings.');
      if(!tab&&tabs.length===1&&c.tabId===null)tab=tabs[0];
      if(!tab&&tabs.length>1)throw failure('Choose one Gemini tab in Chrome settings before sending.');
      if(!tab && (await loadBindings())[queueId(job)]?.urlProof)throw failure('Original Gemini tab is unavailable. Restore the tab or cancel this request.');
      if(!tab){await guard(c);tab=await browser.tabs.create({url:freshRoute(c),active:false});}
      if(c.tabId!==tab.id){await guard(c);await browser.storage.local.set({geminiTabId:tab.id});c.tabId=tab.id;lastConfig=signature(c);}
      await verifyPreference(c,job,tab,intent);
      if(tab.discarded||tab.status==='loading'||!protocol.isGeminiUrl(tab.url))throw failure('Waiting for the Gemini tab to load. Sign in if necessary.','PAGE_LOADING');
      return tab;
    }
    function validModelSpec(spec) {
      if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
      const ctrl = /[\u0000-\u001f\u007f]/;
      const clean = (v, max) => typeof v === 'string' && v.trim() && v.trim().length <= max && !ctrl.test(v) ? v.trim() : '';
      const list = (v, maxItems, maxLen) => Array.isArray(v) ? v.slice(0, maxItems).map(x => clean(x, maxLen)).filter(Boolean) : [];
      const model = clean(spec.model, 40);
      const aliases = list(spec.aliases, 8, 40);
      const thinking = spec.thinking == null ? null : (['High','Medium','Low'].includes(spec.thinking) ? spec.thinking : undefined);
      if (!model || !aliases.length || thinking === undefined) return null;
      if (spec.descriptions !== undefined && !Array.isArray(spec.descriptions)) return null;
      if (spec.otherAliases !== undefined && !Array.isArray(spec.otherAliases)) return null;
      return { model, aliases, descriptions: list(spec.descriptions, 9, 80), thinking, otherAliases: list(spec.otherAliases, 32, 40) };
    }
    async function ensure(c,tabId,job) {
      const preference=job?.requestedModel||c.model;
      if(preference==='current')return;
      const hasSpec=job?.requestedModelSpec!==undefined&&job?.requestedModelSpec!==null;
      const modelSpec=hasSpec?validModelSpec(job.requestedModelSpec):null;
      if(hasSpec&&!modelSpec)throw failure('Invalid model specification. Update both extensions.','MODEL_NOT_READY');
      const expected=modelSpec?[modelSpec.model,modelSpec.thinking]:{neon:['Neon',null],'neon-high':['Neon','High'],'neon-medium':['Neon','Medium'],'neon-low':['Neon','Low'],helium:['Helium',null],'helium-high':['Helium','High'],'helium-medium':['Helium','Medium'],'helium-low':['Helium','Low'],auto:['Auto',null]}[preference];
      if(!Array.isArray(expected))throw failure('Unsupported model preference. Update both extensions.','MODEL_NOT_READY');
      await guard(c);
      const original=await pages.getTab(tabId);
      const verify=async()=>{
        const r=await pages.request(tabId,'ensureModel',{preference,...(modelSpec?{modelSpec}:{})});
        if(!r.verified||r.model!==expected[0]||(expected[1]&&r.thinking!==expected[1]))throw failure('Cannot verify '+expected.filter(Boolean).join(' ')+'. Select it manually or use current model.','MODEL_NOT_READY');
      };
      try{await verify();}
      catch(error){
        // Background tabs can delay UI initialization and submenu events.
        // Activate only the exact Gemini tab, once, before any Send claim.
        if(c.quiet||!['MODEL_NOT_READY','PAGE_TIMEOUT'].includes(error.code))throw error;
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
    function sessionExpectation(c,job,url) {
      const expectedUrl = job.sessionUrl || pageRoute(url);
      const pinnedEmail=verifiedEmails.get(job);
      return {expectedUrl,
        ...(job.sessionId ? {freshChat:!job.sessionUrl, toolPreference:job.requestedTool||'chat'} : {}),
        ...(pinnedEmail ? {expectedAccountEmail:pinnedEmail} : {})};
    }
    function verifyAccount(expected,ready) {
      const observed = String(ready.accountEmail || '').trim().toLowerCase();
      if (expected.expectedAccountEmail && observed && observed!==expected.expectedAccountEmail) {
        throw failure('Cannot verify the selected Google account. Check the account shown in Gemini and select it again in Chrome settings.','ACCOUNT_CHANGED');
      }
    }
    async function ensureTool(c,job,tabId,url) {
      if(!job.sessionId)return;
      await guard(c);
      const {toolPreference:preference,...expected}=sessionExpectation(c,job,url);
      if (expected.expectedAccountEmail) verifyAccount(expected,await pages.request(tabId,'ping'));
      const result=await pages.request(tabId,'ensureTool',{preference,...expected});
      if(!result.verified || result.tool!==preference)throw failure('Cannot verify the selected Gemini tool. Check the original chat and retry.','TOOL_NOT_READY');
      const current=await pages.getTab(tabId);
      if(current.status!=='complete' || current.pendingUrl || chatRoute(current.url)?.url!==expected.expectedUrl)throw failure('Gemini changed accounts or chats while selecting the tool. Check the intended chat and retry.');
    }
    async function insert(c,job,intent) {
      if(!['pending','delivered'].includes(job.status)||job.send&&job.send.state!=='not-sent')throw failure('This request was already sent or its result is uncertain.');
      const tab=await target(c,job,intent);
      if(job.status==='delivered'&&job.delivery?.tabId!==tab.id)throw failure('Select the original delivery tab or cancel and create a new request.');
      const targetUrl=tab.url;
      let ready=await pages.request(tab.id,'ping',{requestId:job.id});
      if (!job.sessionId && intent) {
        if (tab.id!==intent.tabId || chatRoute(intent.url)?.url!==chatRoute(targetUrl)?.url) throw failure('The selected Gemini tab or conversation changed. Refresh the panel.');
        verifyAccount({expectedAccountEmail:intent.email},ready);
      }
      if (!job.sessionId && job.delivery && deliveryRoute(job)!==chatRoute(targetUrl)?.url) throw failure('The original delivery conversation changed. Check Gemini before retrying.');
      if(job.sessionId && chatRoute(ready.url)?.url!==(job.sessionUrl || freshRoute(c,tab)))throw failure('Gemini changed accounts or chats while loading. Check the intended chat and retry.');
      if(!ready.composerFound && ready.composerHiddenByOverlay){
        try{
          await pages.request(tab.id,'dismissSidebar');
          ready=await pages.request(tab.id,'ping',{requestId:job.id});
        }catch{}
      }
      if(!ready.composerFound){
        const stateMsg=ready.composerState==='zero-rect'
          ? `Gemini composer has no visible area (${ready.viewport?.w||0}×${ready.viewport?.h||0}). Restore or enlarge the Gemini window.`
          : ready.composerState==='disabled'
            ? 'Gemini composer is temporarily disabled. Waiting…'
            : ready.composerState==='overlay'
              ? 'A Gemini menu, dialog, or sidebar is covering the composer. Close it in the Gemini window.'
              : 'Gemini needs sign-in or its composer is not loaded.';
        throw failure(stateMsg,'PAGE_NOT_READY');
      }
      await bindIdentity(c,job,targetUrl,ready);
      if(job.sessionId && job.sessionUrl && !ready.hasConversation)throw failure('Waiting for Gemini to load the selected chat history. Check that the chat still exists in this account.','PAGE_NOT_READY');
      if(job.sessionId && job.status==='pending' && ready.hasDraft)throw failure('The managed Gemini tab contains an unsent draft. Clear it manually before sending.');
      if(ready.busy)throw failure('Gemini is still generating.','GEMINI_BUSY');
      if(job.sessionId&&!job.sessionUrl&&ready.hasConversation){
        if(!ready.hasDraft&&!freshReloaded.has(job.id)){freshReloaded.add(job.id);await guard(c);await browser.tabs.reload(tab.id);throw failure('Refreshing a fresh Gemini chat…','PAGE_LOADING');}
        throw failure('New chat still has existing turns. Use a fresh Gemini chat before sending.');
      }
      if(job.preferTasks && job.sessionId && !job.sessionUrl && (job.requestedTool||'chat')==='chat'){
        const result=await pages.request(tab.id,'selectTasks',sessionExpectation(c,job,targetUrl));
        if(!result?.selected)throw failure('Gemini Tasks selection failed. Reload FlowRead or disable geminiEdit.preferTasks.');
        await guard(c);
      }
      await ensure(c,tab.id,job);await ensureTool(c,job,tab.id,targetUrl);await guard(c);
      const r=await api(c,`/v1/jobs/${job.id}/delivery`,{tabId:tab.id,url:targetUrl,requestedModel:job.requestedModel||null,requestedTool:job.requestedTool||'chat'});
      job.delivery=r.delivery;job.status='delivered';
      await guard(c);await pages.request(tab.id,'prepare',{requestId:job.id,prompt:job.prompt,...sessionExpectation(c,job,targetUrl)});
      if(job.fileUpload){
        await progress(c,job,'prepared','Uploading '+job.fileUpload.name+' to Gemini…');
        await upload(c,job);
      }
      await progress(c,job,'prepared','Prompt inserted in the original Gemini tab.');
    }
    async function upload(c,job){
      const file=await api(c,'/v1/jobs/'+job.id+'/attachment');
      await guard(c);
      const {tabId,url}=job.delivery;
      let stopped=false,timer,result;
      async function pulseUpload(){
        await miniGuard.keepAlive(c,tabId,url).catch(()=>false);
        if(!stopped)timer=setTimeout(pulseUpload,5000);
      }
      void pulseUpload();
      try {
        result=await pages.request(job.delivery.tabId,'uploadFile',{
          requestId:job.id,prompt:job.prompt,name:file.name,mimeType:file.mimeType,base64:file.base64,
          ...sessionExpectation(c,job,job.delivery.url)
        });
      } finally {
        stopped=true;
        clearTimeout(timer);
      }
      if(!result?.uploaded || result.name!==job.fileUpload.name)throw failure('ZIP upload was not confirmed.','UPLOAD_FAILED');
    }
    async function send(c,job,prepared=false,intent) {
      if(job.status==='pending'){await insert(c,job,intent);prepared=true;}
      if(sentOrUncertain(job))throw failure('Send was already attempted. Check the original Gemini response.');
      if(job.status!=='delivered'||!job.delivery)throw failure('Request no longer has an active delivery.');
      // Recheck before an explicit Send; the automatically prepared turn was
      // just verified. The server claim, not this worker, grants permission.
      if(job.sessionId && (await managedStorage.get(['managedGeminiTabId'])).managedGeminiTabId!==job.delivery.tabId)throw failure('The original delivery tab is no longer managed. Check Gemini before retrying.');
      if(job.sessionId && !job.sessionUrl && c.account!==null && deliveryRoute(job)!==freshRoute(c))throw failure('The selected Gemini account changed. Cancel the original draft or switch back before sending.');
      await verifyPreference(c,job);
      if(!prepared) {
        if(!job.sessionId && intent && (intent.tabId!==job.delivery.tabId || chatRoute(intent.url)?.url!==deliveryRoute(job))) {
          throw failure('Select the original tab and conversation before sending.');
        }
        const ready=await pages.request(job.delivery.tabId,'ping');
        await bindIdentity(c,job,job.delivery.url,ready);
        if(!job.sessionId && intent)verifyAccount({expectedAccountEmail:intent.email},ready);
        await ensure(c,job.delivery.tabId,job);
      }
      await ensureTool(c,job,job.delivery.tabId,job.delivery.url);
      await guard(c);
      const base={deliveryId:job.delivery.id,tabId:job.delivery.tabId};
      const data={requestId:job.id,prompt:job.prompt,...sessionExpectation(c,job,job.delivery.url)};
      if(job.fileUpload){
        if(!prepared && job.retryRequested)await upload(c,job);
        data.attachmentName=job.fileUpload.name;
        const check=await pages.request(base.tabId,'verifyUpload',data);
        if(!check?.verified)throw failure('ZIP was not verified. Retry the upload.','UPLOAD_FAILED');
        base.attachmentName=data.attachmentName;
        await guard(c);
      }
      const claim=await api(c,`/v1/jobs/${job.id}/send`,{...base,action:'claim',clickProtocol:1,requestedModel:job.requestedModel||null,requestedTool:job.requestedTool||'chat'});
      job.send=claim.send;
      let dispatched=false;
      try {
        await guard(c);
        const ready=await pages.request(base.tabId,'waitForSend',data);
        if(ready.ready!==true)throw failure('Update both Gemini Edit extensions and reload Gemini before sending.');
        await guard(c);
        // The signed host owns cancellation. Readiness is only a probe; while
        // it waits, a cancelled/removed delivery cannot obtain this last grant.
        const permit=await api(c,`/v1/jobs/${job.id}/send`,{...base,action:'authorize',claimId:claim.claimId});
        const at=Date.now();
        if(!Number.isSafeInteger(permit.clickBy)||permit.clickBy<=at||permit.clickBy>at+1000){
          throw failure('Send approval missing or expired. Check the draft and update both extensions.','SEND_EXPIRED');
        }
        dispatched=true;
        const result=await pages.request(base.tabId,'submit',{...data,clickBy:permit.clickBy});
        if(result.submitted!==true)throw failure('Gemini did not confirm the click. Check the original chat.','SEND_UNCERTAIN');
      }catch(e){
        const notSent=!dispatched||['UPLOAD_FAILED','SEND_EXPIRED','DRAFT_CHANGED','SEND_NOT_READY','SEND_BLOCKED','SEND_AMBIGUOUS','CONFIG_CHANGED','SESSION_CHANGED','ACCOUNT_CHANGED','TOOL_NOT_READY'].includes(e.code);
        job.send={...claim.send,state:notSent?'not-sent':'uncertain',error:e.message,reason:notSent?e.code:null};
        try{const r=await api(c,`/v1/jobs/${job.id}/send`,{...base,action:'failed',claimId:claim.claimId,notSent,reason:notSent?e.code:null,error:String(e.message).slice(0,400)});job.send=r.send;}catch{job.send={state:'uncertain'};}
        throw e;
      }
      try{const r=await api(c,`/v1/jobs/${job.id}/send`,{...base,action:'confirmed',claimId:claim.claimId});job.send=r.send;}
      catch{job.send={state:'uncertain'};throw failure('Send was clicked, but its confirmation was lost. Never automatically resend.','SEND_UNCERTAIN');}
      verifiedRead={deliveryId:job.delivery.id,tabId:job.delivery.tabId,url:job.delivery.url,tabChangeAt:tabChanges.get(job.delivery.tabId)||0};
      await progress(c,job,'waiting','Sent to Gemini. Waiting for its answer.');
    }
    async function recoverUnsent(c,job) {
      if(!job.sendRequested || (job.send && job.send.state!=='not-sent'))return false;
      const ready=await pages.request(job.delivery.tabId,'ping',{requestId:job.id,prompt:job.prompt});
      if(ready.posted||ready.busy||!ready.composerFound)return false;
      if((job.sessionId?chatRoute(ready.url)?.url:pageRoute(ready.url))!==deliveryRoute(job)||(job.sessionId&&!job.sessionUrl&&ready.hasConversation)){await progress(c,job,'blocked','Original unsent chat is not open. Open its Gemini conversation or cancel; no prompt was resent.');return true;}
      const retry=job.retryRequested===true;
      const automatic=canAutoRetry(job)&&job.progress?.phase!=='blocked';
      if(job.progress?.phase==='blocked'&&!retry)return true;
      if(job.send?.state==='not-sent'&&!retry&&!automatic){await progress(c,job,'blocked',job.send.error||'Send did not occur. Retry the unsent request or cancel it.');return true;}
      if(ready.draftMatches){
        if(automatic)await progress(c,job,'waiting',`Send control not ready. Retrying exact draft (${job.send.attempts+1}/${maxSendAttempts})…`);
        await send(c,job);return true;
      }
      // A worker died before authorization. Do not recreate a missing draft:
      // the user may have sent or discarded it manually while we were away.
      if(job.send?.reason==='CLAIM_EXPIRED'){
        await progress(c,job,'blocked','The original draft is missing or changed. Check Gemini and cancel this request; no new prompt was inserted.');
        return true;
      }
      if(retry&&ready.composerFound&&!ready.hasDraft){await insert(c,job);await send(c,job,true);return true;}
      await progress(c,job,'blocked','Unsent request was interrupted. Retry it explicitly or cancel it; no duplicate Send was attempted.');return true;
    }
    async function readTarget(c,job,manual) {
      const d=job.delivery;
      const saved=await managedStorage.get(['managedGeminiTabId','managedRecovery']);
      const known=job.sessionUrl || d.observedUrl;
      const recovery=saved.managedRecovery?.deliveryId===d.id ? saved.managedRecovery : null;
      const id=d.readTabId!==undefined && d.readTabId!==d.tabId ? d.readTabId : recovery?.tabId ?? d.tabId;
      let tab=await optionalTab(id);
      if(!tab && (!cache.supportsReconnect || !sentOrUncertain(job))) {
        throw failure('Original delivery tab closed. Check Gemini and cancel this request before retrying. No prompt was resent.');
      }
      // If a new chat closed before its first URL was observed, only an
      // explicit Refresh of a selected Gemini tab may supply that route.
      if(manual && cache.supportsReconnect && sentOrUncertain(job) && c.tabId!==null && c.tabId!==id) {
        const selected=await optionalTab(c.tabId);
        if(!tab || (known && conversationUrl(selected?.url)===known))tab=selected;
      }
      if(!tab) {
        if(!known || recovery || id!==d.tabId)throw failure('Open the original chat from Gemini history, select that tab in Chrome settings and click Refresh. No prompt was resent.');
        if(conversationUrl(known)!==known || chatRoute(known).fresh!==chatRoute(d.url)?.fresh)throw failure('Cannot verify the original Gemini account and conversation.');
        await guard(c);
        const opened=await openManagedTab(known,c.mode);
        await managedStorage.set({managedGeminiTabId:opened.id, managedRecovery:{deliveryId:d.id,tabId:opened.id}});
        throw failure('Reopening the original conversation to read its answer. No prompt was resent.','PAGE_LOADING');
      }
      if(tab.status==='loading'||tab.pendingUrl)throw failure('Waiting for the original Gemini chat to load.','PAGE_LOADING');
      const route=chatRoute(tab.url);
      if(!route || route.fresh!==chatRoute(d.url)?.fresh || (known && route.url!==known) ||
          (tab.id!==d.tabId && route.url===route.fresh))throw failure('Return to the original Gemini account and conversation. No prompt was resent.');
      if(tab.discarded) {
        if(tab.id!==saved.managedGeminiTabId)throw failure('Open the selected Gemini tab to restore it.');
        logEvent('tab-sleeping',{tabId:tab.id,discarded:true});
        await guard(c);await browser.tabs.reload(tab.id);
        throw failure('Gemini tab is sleeping (discarded). Restoring…','PAGE_LOADING');
      }
      if(tab.frozen===true){
        logEvent('tab-frozen',{tabId:tab.id,frozen:true});
        if(c.quiet)throw failure('Gemini is suspended. Restore its window to resume the same request.','PAGE_LOADING');
      }
      const pin=(await loadBindings())[job.sessionId];
      const tabChangeAt=tabChanges.get(tab.id)||0;
      const alreadyVerified=verifiedRead && verifiedRead.deliveryId===d.id && verifiedRead.tabId===tab.id && verifiedRead.url===tab.url && verifiedRead.tabChangeAt===tabChangeAt;
      if(!alreadyVerified && (pin?.fingerprint || (c.accountEmail && route.fresh===freshRoute(c)))){
        await bindIdentity(c,job,tab.url,await pages.request(tab.id,'ping'));
        verifiedRead={deliveryId:d.id,tabId:tab.id,url:tab.url,tabChangeAt};
      }
      return tab.id;
    }
    async function collect(c,job,manual=false) {
      if(!job.delivery)return;
      const delivery=job.delivery;
      let r, tabId=delivery.tabId, currentTab=null;
      try{
        if(job.sessionId)tabId=await readTarget(c,job,manual);
        r=await pages.request(tabId,'exactReply',{requestId:job.id,collectMetrics:job.kind==='chat'});
        if(!r.found||r.busy||r.completion==='streaming'){
          currentTab=await optionalTab(tabId);
          if(r.hidden===true||currentTab?.frozen===true){
            if(!hiddenWait||hiddenWait.jobId!==job.id)hiddenWait={jobId:job.id,since:now(),lastWake:0};
            logEvent(currentTab?.frozen?'tab-frozen-waiting':'tab-hidden-waiting',{jobId:job.id,tabId,visibilityState:r.visibilityState||'hidden',frozen:Boolean(currentTab?.frozen),active:currentTab?.active});
            if(!c.quiet&&now()-hiddenWait.since>=6000&&now()-hiddenWait.lastWake>=6000){
              hiddenWait.lastWake=now();
              const restore=await wakeHiddenTab(tabId);
              if(restore){
                try{
                  r=await pages.request(tabId,'exactReply',{requestId:job.id,collectMetrics:job.kind==='chat'});
                  currentTab=await optionalTab(tabId);
                }finally{await restore();}
              }
            }
          }
        }
        if(r.found&&!r.busy&&r.completion!=='streaming')hiddenWait=null;
        if(job.sessionId && r.exact && r.anchorId===job.id) {
          const url=conversationUrl(r.url), known=job.sessionUrl || delivery.observedUrl;
          if(!url || chatRoute(url).fresh!==chatRoute(delivery.url)?.fresh || (known && url!==known))throw failure('Waiting for the exact Gemini account and conversation URL.');
          // During an SPA transition the old marker may remain under a new
          // address for one sample. Do not permanently bind that transient URL.
          const firstObservation=!known && tabId===delivery.tabId;
          if(firstObservation && (routeProbe?.deliveryId!==delivery.id || routeProbe.url!==url)) {
            routeProbe={deliveryId:delivery.id,url,at:now()};
          }
          const stableRoute=!firstObservation || now()-routeProbe.at>=600;
          if(stableRoute && cache.supportsReconnect && sentOrUncertain(job) && (!known || tabId!==(delivery.readTabId ?? delivery.tabId))) {
            await guard(c);
            const bound=await api(c,'/v1/jobs/'+job.id+'/reconnect',{deliveryId:delivery.id,originalTabId:delivery.tabId,tabId,url,anchorId:r.anchorId});
            job.delivery=bound.delivery;
            routeProbe=null;
          }
        } else routeProbe=null;
      }
      catch(e){observation=null;routeProbe=null;await progress(c,job,'waiting','Read response: '+e.message);return;}
      if(!r.found||r.busy||r.completion==='streaming'||!r.exact||r.anchorId!==job.id||!r.responseKey||!protocol.isGeminiUrl(r.url)){
        observation=null;
        if(tabId===delivery.tabId&&!r.busy&&r.completion!=='streaming'){try{if(await recoverUnsent(c,job))return;}catch(e){await progress(c,job,canAutoRetry(job)&&['SEND_NOT_READY','SEND_BLOCKED'].includes(e.code)?'waiting':'blocked',e.message);return;}}
        let waitText=(r.busy||r.completion==='streaming')?'Gemini is thinking…':r.message||'Waiting for the original response.';
        if(currentTab?.frozen===true)waitText='Gemini is suspended. Restore its window to resume the same request.';
        else if((r.busy||r.completion==='streaming')&&r.hidden===true){
          waitText=hiddenWait&&now()-hiddenWait.since>=6000
            ?'Gemini is thinking… (background tab hidden — switch to Gemini tab if stuck)'
            :'Gemini is thinking… (background tab hidden)';
        }
        if((r.busy||r.completion==='streaming')&&typeof r.partialText==='string'&&r.partialText.trim()){
          await streamChunk(c,job,r.partialText);
        }
        await progress(c,job,'waiting',waitText);return;
      }
      // Text describing an image or a research plan is not the requested
      // deliverable. Never press Start/Continue on Gemini on the user's behalf.
      if(job.kind==='chat' && job.sessionId && ['image','deep-research'].includes(job.requestedTool)) {
        const image=job.requestedTool==='image';
        const ready=image ? r.imageReady===true : r.researchReady===true && r.researchState==='completed';
        if(!ready) {
          observation=null;
          if(!image && ['failed','blocked'].includes(r.researchState)) {
            await progress(c,job,'blocked','Deep Research '+(r.researchState==='failed'?'failed or was cancelled':'is blocked')+'. Check Gemini, or cancel this request to free the queue.');
            return;
          }
          if(!image && r.researchState==='running') {
            await progress(c,job,'waiting','Deep Research is in progress. Waiting for the final report.');
            return;
          }
          await progress(c,job,'waiting',image
            ? 'Waiting for a generated image. Open this chat in Gemini to check it, or cancel to free the queue.'
            : 'Waiting for a final research report. Open this chat in Gemini to review the plan and start it yourself, or cancel to free the queue.');
          return;
        }
        if(!r.textOversized&&!r.text?.trim())r={...r,text:'['+(image?'View or download the image in Gemini':'View the research report in Gemini')+']('+conversationUrl(r.url)+')'};
      }
      // A widget may render well before its Markdown source, even with a
      // visible footer. Never turn an incomplete transport into a failed job.
      const widgetOnly=job.kind==='chat' && r.markdownState==='widget-only';
      if(job.kind==='chat' && (r.markdownState==='partial' || (widgetOnly && r.completion!=='finished'))) {
        observation=null;
        await progress(c,job,'waiting','Waiting for the complete Markdown answer. Check the original response in Gemini if it does not appear.');
        return;
      }
      if(!r.textOversized&&!r.text?.trim()&&!r.blocks?.length){observation=null;await progress(c,job,'waiting','Waiting for readable answer content.');return;}
      let format='invalid',text='';
      if(job.kind==='chat'&&!r.textOversized&&typeof r.text==='string'&&r.text.trim()){format='text';text=r.text;}
      else if(job.kind==='agent'){({format,text}=classifyAgentResponse(r));}
      else if(job.kind!=='chat'&&r.blocks?.length===1&&!r.blocks[0].oversized&&typeof r.blocks[0].text==='string'){format='json';text=r.blocks[0].text;}
      const payload={requestId:job.id,deliveryId:delivery.id,tabId,url:r.url,responseKey:r.responseKey,format,text};
      const serialized=JSON.stringify(payload);
      const waitForSource=widgetOnly || (job.kind==='chat' && r.hasWidget && r.markdownState==='plain');
      const completion=waitForSource?'widget':r.completion==='finished'?'finished':'unknown';
      // Gemini can pause between paragraphs or mount a trailing widget later.
      // Require a longer quiet period without a footer or with a widget that
      // may yet acquire its separate Markdown source.
      if(observation?.value!==serialized||observation.completion!==completion){observation={value:serialized,completion,at:now(),samples:1};await progress(c,job,'waiting','Answer found. Verifying the complete response.');return;}
      observation.samples++;
      const quiet=completion==='finished'?(r.markdownState==='complete'&&!r.hasWidget?700:1500):10000;
      if(now()-observation.at<quiet||observation.samples<(completion==='finished'?2:3))return;
      await guard(c);
      if(!isChat(job)&&format==='invalid'){await progress(c,job,'manual-review','Gemini returned zero or multiple code blocks. Open Chrome settings to choose a block, or cancel this request.');observation=null;return;}
      const route=isChat(job)?'complete':'response';
      const result=await api(c,`/v1/jobs/${job.id}/${route}`,payload);
      job.status=result.status;freshReloaded.delete(job.id);lastStreamed.delete(job.id);observation=null;hiddenWait=null;verifiedRead=null;
      if(job.sessionId&&isChat(job)){
        const conv=conversationUrl(r.url)||job.sessionUrl||delivery.observedUrl;
        if(conv && !job.sessionUrl)await ensureManagedChatTitle(c,tabId,conv,job);
      }
    }
    async function inManagedWindow(c,tabId,type,data) {
      const run=()=>pages.request(tabId,type,data);
      if(c.mode!=='mini'||!browser.windows?.get||!browser.windows?.update)return run();
      const saved=await managedStorage.get(['managedGeminiTabId']);
      if(saved.managedGeminiTabId!==tabId)return run();
      const tab=await optionalTab(tabId);
      if(!Number.isInteger(tab?.windowId))return run();
      const id=tab.windowId;
      const win=await browser.windows.get(id);
      if(win?.type!=='popup'||win.state!=='minimized')return run();
      const checkTab=async()=>{
        const current=await optionalTab(tabId);
        if(current?.windowId!==id || current.pendingUrl || (type==='deleteChat' ? chatRoute(current.url)?.fresh!==chatRoute(data.conversationUrl).fresh : conversationUrl(current.url)!==data.conversationUrl))
          throw Error('Gemini đã chuyển cửa sổ hoặc cuộc trò chuyện trước khi xử lý.');
      };
      await checkTab();
      await browser.windows.update(id,{state:'maximized',focused:false});
      try {
        await sleep(350);
        await checkTab();
        return await pages.request(tabId,type,{...data,waitForWindow:true});
      } finally {
        const current=await optionalTab(tabId);
        if(current?.windowId===id)await browser.windows.update(id,{state:'minimized'});
      }
    }
    async function ensureManagedChatTitle(c,tabId,convUrl,job) {
      if(!convUrl||conversationUrl(convUrl)!==convUrl)return;
      try {
        const stored=await browser.storage.local.get(['geminiChatNames']);
        const names=stored.geminiChatNames&&typeof stored.geminiChatNames==='object'&&!Array.isArray(stored.geminiChatNames)?{...stored.geminiChatNames}:{};
        if(names[convUrl]?.attempted || names[convUrl]?.renamed)return;
        names[convUrl]={attempted:true,renamed:false};
        for(const stale of Object.keys(names).slice(0,-200))delete names[stale];
        await browser.storage.local.set({geminiChatNames:names});
        const fallbackTitle=typeof job?.instruction==='string'?job.instruction.replace(/\s+/g,' ').trim().slice(0,60):'';
        const result=await inManagedWindow(c,tabId,'renameChat',{conversationUrl:convUrl,prefixExisting:true,fallbackTitle});
        if(!result?.renamed || !result.title)throw Error('Conversation title not confirmed.');
        names[convUrl]={title:result.title,attempted:true,renamed:true,verified:true};
        await browser.storage.local.set({geminiChatNames:names});
      } catch(e){
        logEvent('rename-chat-skipped',{convUrl,error:e.message});
        const reason=String(e.message || 'Gemini returned no rename confirmation.').slice(0,400);
        try {await browser.storage.local.set({lastChatRenameFailure:{at:Date.now(),reason}});} catch {}
        try {await api(c,'/v1/jobs/'+job.id+'/rename-error',{url:convUrl,reason});}
        catch(reportError){logEvent('rename-report-failed',{error:reportError.message});}
      }
    }
    async function processRemoteDelete(c,item) {
      if(!item||!/^[0-9a-f-]{36}$/.test(item.id||''))return;
      const convUrl=conversationUrl(item.url);
      if(!convUrl){try{await api(c,`/v1/remote-deletions/${item.id}`,{done:false,error:'Invalid Gemini conversation URL.'});}catch{}return;}
      const accountFresh=chatRoute(convUrl).fresh;
      const saved=await managedStorage.get(['managedGeminiTabId']);
      const allTabs=(await browser.tabs.query({url:'https://gemini.google.com/*'})).filter(t=>protocol.isGeminiUrl(t.url||t.pendingUrl));
      const sameAccount=t=>chatRoute(t.url||t.pendingUrl)?.fresh===accountFresh;
      const tab=allTabs.find(t=>t.id===saved.managedGeminiTabId&&sameAccount(t))||allTabs.find(sameAccount);
      if(!tab){await guard(c);const created=await openManagedTab(accountFresh,c.mode);if(!saved.managedGeminiTabId)await managedStorage.set({managedGeminiTabId:created.id});return;}
      if(tab.status==='loading'||tab.pendingUrl)return;
      if(tab.discarded){if(tab.id!==saved.managedGeminiTabId)return;await guard(c);await browser.tabs.reload(tab.id);return;}
      let done=false,errMsg='';
      try {
        const res=await inManagedWindow(c,tab.id,'deleteChat',{conversationUrl:convUrl});
        done=Boolean(res?.deleted);
        if(done){
          const stored=await browser.storage.local.get(['geminiChatNames']);
          if(stored.geminiChatNames&&Object.hasOwn(stored.geminiChatNames,convUrl)){
            const names={...stored.geminiChatNames};
            delete names[convUrl];
            await browser.storage.local.set({geminiChatNames:names});
          }
        }
      } catch(e){errMsg=e.message;}
      try{await api(c,`/v1/remote-deletions/${item.id}`,{done,...(errMsg?{error:errMsg.slice(0,400)}:{})});}catch{}
    }
    async function execute(c,op,id,intent) {
      const s=await state(c,true);
      const job=s.jobs.find(j=>j.id===id);
      if(op==='refresh'){
        const pending=job?.status==='delivered'?job:s.jobs.find(j=>j.status==='delivered');
        if(pending) {
          if(intent) {
            verifyPanel(c,null,intent);
            const selected=await optionalTab(intent.tabId);
            if(selected && chatRoute(selected.url)?.url!==chatRoute(intent.url)?.url)throw failure('The selected chat changed. Refresh this panel.');
          }
          await collect(c,pending,true);
        }
        return {ok:true};
      }
      if(!job)throw failure('Request no longer exists.');
      verifyPanel(c,job,intent);
      if(job.sessionId && s.jobs.some(other=>other.id!==id && other.status==='delivered' && other.progress?.phase!=='manual-review')) {
        throw failure('Finish or cancel the active request before switching the managed Gemini tab.');
      }
      try{if(op==='insert')await insert(c,job,intent);else if(op==='send')await send(c,job,false,intent);else throw failure('Unknown background action.');return {ok:true};}
      catch(e){await progress(c,job,job.status==='pending'?'blocked':'waiting',e.message);throw e;}
    }
    async function tick() {
      const c=await config();
      if(!c){cache=null;connectionKey='';observation=null;hiddenWait=null;verifiedRead=null;lastStreamed.clear();lastConfig='';lastError='';return {paired:false};}
      await loadSessionMeta();
      if(lastConfig!==signature(c)){
        // Switching accounts, tabs or workspaces is never retry consent.
        retryBlocked=connectionKey===key(c) && !!lastModel && lastModel!==c.model;
        lastConfig=signature(c);lastModel=c.model;
      }
      try {
        const s=await state(c);
        if (s.closePopups) {
          await closeManagedPopups(c, s.closePopups)
          return { paired: true, connected: true, active: false }
        }
        const busy=s.jobs.some(j=>['pending','delivered'].includes(j.status))||Boolean(s.remoteDeletions?.length);
        await miniGuard.check(c,busy).catch(e=>logEvent('mini-guard',{error:e.message}));
        const delivered=s.jobs.find(j=>j.status==='delivered'&&isChat(j))||s.jobs.find(j=>j.status==='delivered'&&j.progress?.phase!=='manual-review');
        if(delivered)await collect(c,delivered);
        else {
          const job=s.jobs.find(j=>j.status==='pending'&&j.sendRequested&&(j.progress?.phase!=='blocked'||retryBlocked));
          if(job){retryBlocked=false;try{await insert(c,job);await send(c,job,true);}
            catch(e){const transient=['PAGE_LOADING','PAGE_NOT_READY','GEMINI_BUSY','PAGE_TIMEOUT','CONFIG_CHANGED'].includes(e.code);await progress(c,job,job.status==='pending'&&!transient?'blocked':'waiting',e.message);}}
          else if(Array.isArray(s.remoteDeletions)&&s.remoteDeletions.length){
            await processRemoteDelete(c,s.remoteDeletions[0]);
          }
        }
        lastError='';return {paired:true,connected:true,active:s.jobs.some(j=>['pending','delivered'].includes(j.status))||Boolean(s.remoteDeletions?.length)};
      }catch(e){lastError=String(e.message||e);return {paired:true,connected:false,error:lastError};}
    }
    return {tabHealthChanged:miniGuard.changed,async waitForClose(){const c=await config();if(!c)return false;const command=await api(c,'/v1/close-popups');if(command.id)await closeManagedPopups(c,command.id);return true;},tick:()=>serialize(tick),execute:(op,id,intent)=>serialize(async()=>{const c=await config();if(!c)throw failure('Pair Chrome with VS Code first.');return execute(c,op,id,intent);}),invalidate,settingsChanged,get lastError(){return lastError;}};
  }
  root.GeminiEditBackground={createBackgroundBridge,classifyAgentResponse};
  if(typeof module!=='undefined')module.exports={createBackgroundBridge,classifyAgentResponse};
})(globalThis);
