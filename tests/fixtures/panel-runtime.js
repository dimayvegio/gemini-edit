'use strict';

globalThis.panelFixture = {
  storedTabId:7, prepared: [], submitted: 0, proposals: [], accountTabs: [], accountPreference: null, accountEmail: null, knownGeminiAccounts: {}, createdTabs: [], managedChats: [{ id: 'c1', title: '[Gemini-Edit-1]' }, { id: 'c2', title: '[Gemini-Edit-2]' }], deletedManagedChats: [],
  queryFailures: globalThis.panelFixtureOptions?.queryFailures || 0,
  queries: 0, injections: 0, deliveries: 0,
  tabStatus: 'complete', receiverPresent: true, composerReady: true,
  draftLost: false, hideSelected: false, hangReply: false, pendingReply: null,
  noJobs: false, moreJobs: [], responseKey: 'turn-1',
  geminiBusy: Boolean(globalThis.panelFixtureOptions?.geminiBusy),
  draftExists: false, submitFailure: null, submitAttempts: 0,
  responseText: 'const greeting = "new";\n', anchorId: '11111111-1111-4111-a111-111111111111',
  connection: { protocol: 2, port: 17373, token: 'a'.repeat(43) },
  job: { id: '11111111-1111-4111-a111-111111111111', status: 'pending', filename: 'example.js', language: 'javascript',
    instruction: 'Change the greeting', prompt: '[Gemini Edit request: 11111111-1111-4111-a111-111111111111]\nEdit this code.', operation: 'replace', delivery: null,
    sendRequested: Boolean(globalThis.panelFixtureOptions?.sendRequested) }
};
function fixtureEvent() {
  const listeners = new Set();
  return { addListener: (listener) => listeners.add(listener), removeListener: (listener) => listeners.delete(listener), emit: (...args) => { for (const listener of listeners) listener(...args); } };
}
globalThis.chrome = {
  storage: { local: {
    async get() { return { connection: panelFixture.connection, geminiTabId: panelFixture.storedTabId, autoInsert: false, modelPreference: 'current', geminiAccountRoute: panelFixture.accountPreference, geminiAccountEmail: panelFixture.accountEmail, knownGeminiAccounts: panelFixture.knownGeminiAccounts }; },
    async set(values) {
      if ('geminiAccountRoute' in values) panelFixture.accountPreference = values.geminiAccountRoute;
      if ('geminiAccountEmail' in values) panelFixture.accountEmail = values.geminiAccountEmail;
      if ('knownGeminiAccounts' in values) panelFixture.knownGeminiAccounts = values.knownGeminiAccounts;
    }, async remove() {}
  } },
  tabs: {
    onUpdated: fixtureEvent(), onRemoved: fixtureEvent(),
    async query() {
      panelFixture.queries++;
      if (panelFixture.queryFailures > 0) { panelFixture.queryFailures--; throw new Error('Tab unavailable during reload'); }
      if(panelFixture.accountTabs.length) return panelFixture.accountTabs;
      return panelFixture.hideSelected ? [{ id: 8, title: 'Another Gemini chat', url: 'https://gemini.google.com/app/other', status: 'complete' }] : [{ id: 7, windowId: 1, title: 'Gemini fixture', url: 'https://gemini.google.com/app/fixture', status: panelFixture.tabStatus }];
    },
    async get(id) { const account=panelFixture.accountTabs.find(t=>t.id===id);if(account)return account; if (id !== 7) throw new Error('No tab with id: ' + id); return { id, title: 'Gemini fixture', windowId: 1, status: panelFixture.tabStatus, ...(panelFixture.hideSelected ? {} : { url: 'https://gemini.google.com/app/fixture' }) }; },
    async sendMessage(id, payload) {
      if (payload.type==='account') {
        const tab=panelFixture.accountTabs.find(t=>t.id===id);
        if(tab) return {ok:true,url:tab.url,email:tab.email};
        return {ok:true,url:'https://gemini.google.com/app/fixture',email:null};
      }
      if (payload.type === 'listChats') {
        return { ok: true, chats: panelFixture.managedChats.slice() };
      }
      if (payload.type === 'deleteChat') {
        const idx = panelFixture.managedChats.findIndex(c => (payload.conversationUrl && payload.conversationUrl.endsWith('/' + c.id)) || (payload.title && c.title === payload.title));
        if (idx < 0) return { ok: true, deleted: false, notFound: true };
        const [removed] = panelFixture.managedChats.splice(idx, 1);
        panelFixture.deletedManagedChats.push(removed.id);
        return { ok: true, deleted: true, id: removed.id, title: removed.title };
      }
      if (id !== 7) throw new Error('Wrong tab');
      if ('token' in payload || JSON.stringify(payload).includes(panelFixture.connection.token)) throw new Error('Token leaked to the content script.');
      if (!panelFixture.receiverPresent) throw new Error('Could not establish connection. Receiving end does not exist.');
      if (payload.type === 'ping') return { ok: true, url:'https://gemini.google.com/app/fixture', composerFound: panelFixture.composerReady, busy: panelFixture.geminiBusy, readyState: 'complete' };
      if (payload.type === 'prepare') {
        if (panelFixture.draftExists) return { ok: false, code: 'DRAFT_EXISTS', error: 'An existing Gemini draft was kept.' };
        panelFixture.prepared.push(payload); panelFixture.draftLost = false; return { ok: true };
      }
      if (payload.type==='waitForSend')return {ok:true,ready:true};
      if (payload.type === 'submitAuthorized') {
        panelFixture.submitAttempts++;
        const job = [panelFixture.job, ...panelFixture.moreJobs].find((item) => item.id === payload.requestId);
        if (job?.send?.state !== 'attempted') throw new Error('Send was not claimed before clicking.');
        if(!job.clickBy || job.clickBy!==payload.clickBy)throw Error('Send was not authorized.');
        panelFixture.submitted++;
        if (panelFixture.submitFailure === 'port') throw new Error('The message port closed before a response was received.');
        return { ok: true, submitted:true };
      }
      if (payload.type === 'reply' || payload.type === 'latest' || payload.type === 'exactReply') {
        if (panelFixture.hangReply) { panelFixture.hangReply = false; return new Promise((resolve) => { panelFixture.pendingReply = resolve; }); }
        if (panelFixture.draftLost) return { ok: true, found: false, busy: false, canRestore: true, blocks: [], message: 'Refreshing cleared the unsent draft. Use Restore prompt.' };
        return { ok: true, exact: payload.type === 'exactReply', found: true, busy: false, message: 'Ready to review.', url: 'https://gemini.google.com/app/fixture', anchorId: panelFixture.anchorId, responseKey: panelFixture.responseKey, blocks: [{ index: 0, language: 'javascript', text: panelFixture.responseText, size: panelFixture.responseText.length, oversized: false }] };
      }
      throw new Error('Unknown page message');
    },
    async update() {},
    async create(opt) {
      const created = { id: 900 + panelFixture.createdTabs.length, windowId: 1, title: 'Gemini', url: opt.url, status: 'complete' };
      panelFixture.createdTabs.push(opt.url);
      panelFixture.accountTabs.push(created);
      return created;
    }
  },
  windows: { async update() {} },
  scripting: { async executeScript() { panelFixture.injections++; panelFixture.receiverPresent = true; } }
};
const fixtureFetch = async (url, options = {}) => {
  if (!url.startsWith('http://127.0.0.1:17373/v1/')) throw new Error('Unexpected remote request');
  if (new URL(url).pathname.endsWith('/state')) return new Response(JSON.stringify({ protocol: 2, supportsBackground: true, supportsImport: true, instanceId: 'fixture', revision: 1, workspaceName: 'Fixture workspace', jobs: [...(panelFixture.noJobs ? [] : [panelFixture.job]), ...panelFixture.moreJobs] }));
  const body = JSON.parse(options.body);
  const requestedJobId = /\/jobs\/([^/]+)\//.exec(url)?.[1];
  const requestedJob = [panelFixture.job, ...panelFixture.moreJobs].find((job) => job.id === requestedJobId);
  if (url.endsWith('/progress')) { if(requestedJob) requestedJob.progress={phase:body.phase,text:body.text};return new Response(JSON.stringify({ok:true})); }
  if (url.endsWith('/send')) {
    if (!requestedJob || requestedJob.delivery?.id !== body.deliveryId || body.tabId !== 7) throw new Error('Wrong Send delivery.');
    if (body.action === 'claim') {
      if (requestedJob.send && requestedJob.send.state !== 'not-sent') return new Response(JSON.stringify({ error: 'Send was already attempted.' }), { status: 409 });
      if(body.clickProtocol!==1)throw Error('Missing click protocol.');
      requestedJob.send = { state: 'attempted' };
      return new Response(JSON.stringify({ send: requestedJob.send, claimId: 'claim-' + requestedJob.id }));
    }
    if (body.claimId !== 'claim-' + requestedJob.id) throw new Error('Wrong Send claim.');
    if(body.action==='authorize'){
      requestedJob.clickBy=Date.now()+1000;
      return new Response(JSON.stringify({clickBy:requestedJob.clickBy}));
    }
    requestedJob.send = body.action === 'confirmed' ? { state: 'sent' } : { state: body.notSent ? 'not-sent' : 'uncertain', error: body.error };
    return new Response(JSON.stringify({ send: requestedJob.send }));
  }
  if (new URL(url).pathname === '/v1/import') {
    const parent = [panelFixture.job, ...panelFixture.moreJobs].find((job) => job.id === body.sourceJobId);
    if (parent && (body.deliveryId !== parent.delivery?.id || body.tabId !== 7)) throw new Error('Mismatched proposal delivery');
    panelFixture.proposals.push(body);
    let created = parent;
    if (!parent || parent.status !== 'delivered') {
      created = { id: `33333333-3333-4333-a333-${String(panelFixture.proposals.length).padStart(12,'0')}`, origin: 'gemini', filename: 'example.js', status: 'review',
        delivery: { id: 'followup-' + panelFixture.proposals.length, tabId: 7, url: body.url }, chatRequestId: body.chatRequestId || null, prompt: '', instruction: 'Code from Gemini chat', operation: 'replace' };
      panelFixture.moreJobs.push(created);
    }
    created.status = 'review';
    created.responseKey = body.responseKey;
    return new Response(JSON.stringify({ job: created }));
  }
  if (url.endsWith('/delivery')) {
    panelFixture.deliveries++;
    requestedJob.status = 'delivered';
    requestedJob.delivery = { id: '22222222-2222-4222-a222-222222222222', tabId: body.tabId, url: body.url };
    return new Response(JSON.stringify({ delivery: requestedJob.delivery }));
  }
  if (url.endsWith('/response')) {
    if (body.deliveryId !== panelFixture.job.delivery.id || body.tabId !== 7) throw new Error('Mismatched proposal delivery');
    panelFixture.proposals.push(body);
    panelFixture.job.status = 'review';
    return new Response(JSON.stringify({ status: 'review' }));
  }
  throw new Error('Unknown bridge route');
};

// Authenticate the real protocol in browser fixtures too.
globalThis.fetch = async (url, options = {}) => {
  const match = /^GeminiEdit (\d{13}\.[a-f0-9]{32})\.([a-f0-9]{64})$/.exec(options.headers?.Authorization || '');
  if (!match) throw new Error('Missing signed request');
  const target = new URL(url);
  const token = panelFixture.connection.token;
  const message = ['gemini-edit-v2-request', options.method, target.pathname + target.search, match[1], options.body || ''].join('\n');
  if (match[2] !== await GeminiEditAuth.sign(token, message)) throw new Error('Invalid request signature');
  const result = await fixtureFetch(url, options);
  const body = await result.text();
  const proof = await GeminiEditAuth.sign(token, GeminiEditAuth.responseMessage(match[1], result.status, body));
  return new Response(body, { status: result.status, headers: { 'X-Gemini-Edit-Proof': proof } });
};
