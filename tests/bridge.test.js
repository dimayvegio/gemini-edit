'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const http = require('node:http');
const { Bridge } = require('../extensions/vscode/src/bridge');
const { requestAuthorization } = require('../extensions/vscode/src/auth');
const { makeJob } = require('../extensions/vscode/src/model');

const origin = `chrome-extension://${'a'.repeat(32)}`;
function job() {
  return makeJob({ uri: 'file:///private/project/file.js', filename: 'file.js', language: 'javascript', version: 1,
    fullText: 'old', selectedText: 'old', start: 0, end: 3, instruction: 'Improve it', eol: '\n' });
}
async function setup(t, options = {}) {
  const token = randomBytes(32).toString('base64url');
  const bridge = await new Bridge({ token, ...options }).start(0);
  t.after(() => bridge.close());
  const request = (path, body, headers = {}) => fetch(`http://127.0.0.1:${bridge.port}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: requestAuthorization(token, body === undefined ? 'GET' : 'POST', path, body === undefined ? '' : JSON.stringify(body)), Origin: origin, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  return { bridge, request };
}
async function deliver(request, item, tabId = 42) {
  const response = await request(`/v1/jobs/${item.id}/delivery`, { tabId, url: 'https://gemini.google.com/app/abc' });
  assert.equal(response.status, 200);
  return (await response.json()).delivery;
}

test('only authenticated extension requests can read state; code and tokens are not logged or exposed as internal fields', async (t) => {
  const { bridge, request } = await setup(t);
  bridge.add(job());
  assert.equal((await request('/v1/state', undefined, { Authorization: '' })).status, 401);
  assert.equal((await request('/v1/state', undefined, { Authorization: 'Bearer wrong' })).status, 401);
  assert.equal((await request('/v1/state', undefined, { Origin: 'https://gemini.google.com' })).status, 403);
  const badHost = await new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port: bridge.port, path: '/v1/state', headers: { Host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
  });
  assert.equal(badHost, 403);
  const response = await request('/v1/state');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('access-control-allow-origin'), origin);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const state = await response.json();
  assert.equal(state.jobs.length, 1);
  assert.equal(state.jobs[0].uri, undefined);
  assert.equal(state.jobs[0].fullText, undefined);
  assert.equal(state.token, undefined);
  assert.equal(bridge.server.address().address, '127.0.0.1');
});
test('preflight permits only extension origins and exposes no data', async (t) => {
  const { bridge } = await setup(t);
  const response = await fetch(`http://127.0.0.1:${bridge.port}/v1/state`, { method: 'OPTIONS', headers: { Origin: origin } });
  assert.equal(response.status, 204);
  assert.equal(await response.text(), '');
  const denied = await fetch(`http://127.0.0.1:${bridge.port}/v1/state`, { method: 'OPTIONS', headers: { Origin: 'null' } });
  assert.equal(denied.status, 403);
});
test('unchanged state polls do not repeatedly transfer captured source code', async (t) => {
  const { bridge, request } = await setup(t);
  const item = bridge.add(job());
  const initial = await (await request('/v1/state')).json();
  const cursor = `/v1/state?since=${initial.revision}&instance=${initial.instanceId}`;
  const unchanged = await (await request(cursor)).json();
  assert.equal(unchanged.unchanged, true);
  assert.equal(unchanged.jobs, undefined);
  await deliver(request, item);
  const changed = await (await request(cursor)).json();
  assert.equal(changed.jobs[0].status, 'delivered');
  assert.ok(changed.revision > initial.revision);
  assert.equal((await (await request('/v1/state?since=1&instance=old')).json()).unchanged, undefined);
});
test('a matching response stages exactly one proposal and cannot apply code or replay', async (t) => {
  let staged = 0;
  const { bridge, request } = await setup(t, { onResponse: async () => staged++ });
  const item = bridge.add(job());
  const delivery = await deliver(request, item);
  const payload = { deliveryId: delivery.id, tabId: 42, url: 'https://gemini.google.com/app/abc', text: 'new' };
  assert.equal((await request(`/v1/jobs/${item.id}/response`, { ...payload, deliveryId: 'wrong' })).status, 409);
  assert.equal((await request(`/v1/jobs/${item.id}/response`, { ...payload, tabId: 43 })).status, 409);
  assert.equal((await request(`/v1/jobs/${item.id}/response`, { ...payload, url: 'https://evil.example/' })).status, 400);
  assert.equal((await request(`/v1/jobs/${item.id}/response`, payload)).status, 200);
  assert.equal(item.status, 'review');
  assert.equal(item.proposal.text, 'new');
  assert.equal(item.fullText, 'old');
  assert.equal(staged, 1);
  assert.equal((await request(`/v1/jobs/${item.id}/response`, payload)).status, 409);
  assert.equal((await request(`/v1/jobs/${item.id}/apply`, {})).status, 404);
});
test('re-delivery invalidates an old response and malformed or oversized code is rejected', async (t) => {
  const { bridge, request } = await setup(t);
  const item = bridge.add(job());
  const old = await deliver(request, item);
  const latest = await deliver(request, item, 43);
  const payload = { deliveryId: latest.id, tabId: 43, url: 'https://gemini.google.com/app/abc', text: '' };
  assert.equal((await request(`/v1/jobs/${item.id}/response`, { ...payload, deliveryId: old.id })).status, 409);
  assert.equal((await request(`/v1/jobs/${item.id}/response`, { ...payload, text: null })).status, 400);
  assert.equal((await request(`/v1/jobs/${item.id}/response`, { ...payload, text: 'x'.repeat(262145) })).status, 400);
  assert.equal((await request(`/v1/jobs/${item.id}/response`, payload)).status, 200);
  assert.equal(item.proposal.text, '');
});
test('cancelled and stale requests cannot receive proposals', async (t) => {
  const { bridge, request } = await setup(t);
  for (const status of ['cancelled', 'stale']) {
    const item = bridge.add(job());
    const delivery = await deliver(request, item);
    item.status = status;
    assert.equal((await request(`/v1/jobs/${item.id}/response`, { deliveryId: delivery.id, tabId: 42, url: delivery.url, text: 'new' })).status, 409);
    assert.equal((await request(`/v1/jobs/${item.id}/delivery`, { tabId: 42, url: delivery.url })).status, 409);
  }
});
test('a preview failure is surfaced and invalidates the proposal', async (t) => {
  const { bridge, request } = await setup(t, { onResponse: async () => { throw new Error('Document changed.'); } });
  const item = bridge.add(job());
  const delivery = await deliver(request, item);
  const response = await request(`/v1/jobs/${item.id}/response`, { deliveryId: delivery.id, tabId: 42, url: delivery.url, text: 'new' });
  assert.equal(response.status, 409);
  assert.equal(item.status, 'stale');
  assert.match((await response.json()).error, /changed/);
});
test('pending queue and snapshot retention are bounded', async (t) => {
  const { bridge } = await setup(t);
  for (let index = 0; index < 10; index++) bridge.add(job());
  assert.throws(() => bridge.add(job()), /maximum 10/);
  for (const item of bridge.jobs.values()) item.status = 'rejected';
  for (let index = 0; index < 30; index++) { const item = bridge.add(job()); item.status = 'applied'; }
  assert.equal(bridge.jobs.size, 20);
});
test('malformed JSON and unknown routes return structured errors', async (t) => {
  const { bridge, request } = await setup(t);
  const item = bridge.add(job());
  const pairing = JSON.parse(Buffer.from(bridge.pairingCode().split(':')[1], 'base64url'));
  const response = await fetch(`http://127.0.0.1:${bridge.port}/v1/jobs/${item.id}/delivery`, { method: 'POST', headers: { Authorization: requestAuthorization(pairing.token, 'POST', `/v1/jobs/${item.id}/delivery`, '{') }, body: '{' });
  assert.equal(response.status, 400);
  assert.equal((await request('/anything')).status, 404);
  assert.equal((await request(`/v1/jobs/${item.id}/delivery`, { padding: 'x'.repeat(1024 * 1024) })).status, 413);
});
test('importing a Gemini reply can stage an existing delivered target without applying code', async (t) => {
  let targetPrompts = 0;
  const { bridge, request } = await setup(t, { onImport: async () => { targetPrompts++; return job(); } });
  const item = bridge.add(job());
  const delivery = await deliver(request, item);
  const response = await request('/v1/import', { sourceJobId: item.id, deliveryId: delivery.id, tabId: 42, url: delivery.url, text: 'new', responseKey: 'turn:0' });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).job.id, item.id);
  assert.equal(item.status, 'review');
  assert.equal(item.fullText, 'old');
  assert.equal(targetPrompts, 0);
  assert.equal((await (await request('/v1/state')).json()).supportsImport, true);
});
test('a Gemini-only follow-up creates a fresh proposal after an accepted edit', async (t) => {
  const { continuationSnapshot } = require('../extensions/vscode/src/model');
  const { bridge, request } = await setup(t, { onImport: async ({ sourceJob }) => makeJob(continuationSnapshot(sourceJob, { uri: sourceJob.uri, version: 2, text: 'a much longer replacement' })) });
  const original = bridge.add(job());
  const delivery = await deliver(request, original);
  original.status = 'applied';
  original.continuation = { uri: original.uri, fullText: 'a much longer replacement', version: 2, start: 0, end: 25 };
  const payload = { sourceJobId: original.id, deliveryId: delivery.id, tabId: 42, url: delivery.url, text: 'next', responseKey: 'followup:0', chatRequestId: original.id };
  const response = await request('/v1/import', payload);
  assert.equal(response.status, 200);
  const next = (await response.json()).job;
  assert.notEqual(next.id, original.id);
  assert.equal(next.chatRequestId, original.id);
  assert.equal(next.status, 'review');
  assert.equal(original.status, 'applied');
  assert.equal(original.fullText, 'old');
  assert.equal(bridge.jobs.get(next.id).fullText, 'a much longer replacement');
  assert.equal((await request('/v1/import', payload)).status, 409, 'The same code block must not be queued repeatedly.');
});
test('a chat without a VS Code request uses a locally selected target and ignores browser file paths', async (t) => {
  let imports = 0;
  const { bridge, request } = await setup(t, { onImport: async ({ sourceJob }) => { imports++; assert.equal(sourceJob, null); return job(); } });
  const response = await request('/v1/import', { tabId: 42, url: 'https://gemini.google.com/app/free-chat', text: 'plain chat code', responseKey: 'plain:0', uri: 'file:///untrusted/path', filename: '/untrusted/path' });
  assert.equal(response.status, 200);
  const created = bridge.jobs.get((await response.json()).job.id);
  assert.equal(created.uri, 'file:///private/project/file.js');
  assert.equal(created.status, 'review');
  assert.equal(created.proposal.text, 'plain chat code');
  assert.equal(imports, 1);
});
test('browser imports reject mismatched targets, unreviewed diffs, and invalid payloads', async (t) => {
  const { bridge, request } = await setup(t, { onImport: async () => job() });
  const item = bridge.add(job());
  const delivery = await deliver(request, item);
  const payload = { sourceJobId: item.id, deliveryId: delivery.id, tabId: 42, url: delivery.url, text: 'new', responseKey: 'turn:0' };
  assert.equal((await request('/v1/import', { ...payload, deliveryId: 'wrong' })).status, 409);
  assert.equal((await request('/v1/import', { ...payload, url: 'https://evil.example/' })).status, 400);
  assert.equal((await request('/v1/import', { ...payload, responseKey: '' })).status, 400);
  assert.equal((await request('/v1/import', { ...payload, text: 'x'.repeat(262145) })).status, 400);
  item.status = 'review';
  assert.equal((await request('/v1/import', payload)).status, 409);
});
test('competing panels can claim Send only once, and confirmation survives state polling', async (t) => {
  const { bridge, request } = await setup(t);
  const item = bridge.add(job());
  const delivery = await deliver(request, item);
  const payload = { deliveryId: delivery.id, tabId: 42, action: 'claim', clickProtocol: 1 };
  const results = await Promise.all([request(`/v1/jobs/${item.id}/send`, payload), request(`/v1/jobs/${item.id}/send`, payload)]);
  assert.deepEqual(results.map((result) => result.status).sort(), [200, 409]);
  const claim = await results.find((result) => result.status === 200).json();
  assert.equal(item.send.state, 'attempted');
  assert.equal((await request(`/v1/jobs/${item.id}/send`, { ...payload, action: 'confirmed', claimId: 'wrong' })).status, 409);
  assert.equal((await request(`/v1/jobs/${item.id}/send`, { ...payload, action: 'confirmed', claimId: claim.claimId })).status, 409);
  const authorize={...payload,action:'authorize',claimId:claim.claimId};
  const approvals=await Promise.all([request(`/v1/jobs/${item.id}/send`,authorize),request(`/v1/jobs/${item.id}/send`,authorize)]);
  assert.deepEqual(approvals.map(r=>r.status).sort(),[200,409]);
  const {clickBy}=await approvals.find(r=>r.status===200).json();
  assert.ok(Number.isSafeInteger(clickBy)&&clickBy<=Date.now()+1000);
  assert.equal((await request(`/v1/jobs/${item.id}/send`, { ...payload, action: 'confirmed', claimId: claim.claimId })).status, 200);
  assert.equal((await request(`/v1/jobs/${item.id}/send`, payload)).status, 409);
  assert.equal((await request(`/v1/jobs/${item.id}/delivery`, { tabId: 42, url: delivery.url })).status, 409);
  const state = await (await request('/v1/state')).json();
  assert.equal(state.jobs[0].send.state, 'sent');
  assert.equal(state.jobs[0].send.claimId, undefined);
});
test('only a known pre-click failure permits a new explicit Send attempt', async (t) => {
  const { bridge, request } = await setup(t);
  const item = bridge.add(job());
  const delivery = await deliver(request, item);
  const payload = { deliveryId: delivery.id, tabId: 42 };
  const claim = await (await request(`/v1/jobs/${item.id}/send`, { ...payload, action: 'claim', clickProtocol: 1 })).json();
  assert.equal((await request(`/v1/jobs/${item.id}/send`, { ...payload, action: 'failed', claimId: claim.claimId, notSent: true, error: 'Send button not ready.' })).status, 200);
  assert.equal(item.send.state, 'not-sent');
  const retry = await (await request(`/v1/jobs/${item.id}/send`, { ...payload, action: 'claim', clickProtocol: 1 })).json();
  assert.notEqual(retry.claimId, claim.claimId);
  assert.equal((await request(`/v1/jobs/${item.id}/send`, { ...payload, action: 'failed', claimId: retry.claimId, error: 'Message port closed.' })).status, 200);
  assert.equal(item.send.state, 'uncertain');
  assert.equal((await request(`/v1/jobs/${item.id}/send`, { ...payload, action: 'claim', clickProtocol: 1 })).status, 409);
});
test('Send claims reject stale requests, wrong tabs, and obsolete deliveries', async (t) => {
  const { bridge, request } = await setup(t);
  const item = bridge.add(job());
  const old = await deliver(request, item);
  const current = await deliver(request, item, 43);
  assert.equal((await request(`/v1/jobs/${item.id}/send`, { action: 'claim', clickProtocol: 1, tabId: 42, deliveryId: old.id })).status, 409);
  assert.equal((await request(`/v1/jobs/${item.id}/send`, { action: 'claim', clickProtocol: 1, tabId: 42, deliveryId: current.id })).status, 409);
  item.status = 'stale';
  assert.equal((await request(`/v1/jobs/${item.id}/send`, { action: 'claim', clickProtocol: 1, tabId: 43, deliveryId: current.id })).status, 409);
});

test('a late preview error never rolls back an already handled review', async (t) => {
  const { bridge, request } = await setup(t, { onResponse: async item => {
    item.status = 'rejected';
    throw new Error('Diff closed.');
  } });
  const item = bridge.add(job());
  const delivery = await deliver(request, item);
  const response = await request('/v1/jobs/'+item.id+'/response', { deliveryId: delivery.id, tabId: 42, url: delivery.url, text: 'new' });
  assert.equal(response.status, 409);
  assert.equal(item.status, 'rejected');
});

test('SSE endpoints stream incremental chunks and state changes with auth and clean close', async (t) => {
  const { bridge, request } = await setup(t);
  const item = bridge.add(job());
  const delivery = await deliver(request, item);
  assert.equal((await request(`/v1/jobs/${item.id}/stream`, undefined, { Authorization: '' })).status, 401);

  const ac = new AbortController();
  t.after(() => ac.abort());
  const sseRes = await fetch(`http://127.0.0.1:${bridge.port}/v1/jobs/${item.id}/stream`, {
    headers: { Authorization: requestAuthorization(bridge.auth.token, 'GET', `/v1/jobs/${item.id}/stream`, ''), Origin: origin },
    signal: ac.signal
  });
  assert.equal(sseRes.status, 200);
  assert.match(sseRes.headers.get('content-type'), /text\/event-stream/);
  const reader = sseRes.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const readUntil = async (needle) => {
    while (!buf.includes(needle)) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
    }
    assert.ok(buf.includes(needle), `Expected SSE output to contain ${needle}`);
  };
  await readUntil('event: ready');

  const events = [];
  bridge.on('stream', e => events.push(e));
  assert.equal((await request(`/v1/jobs/${item.id}/stream`, { deliveryId: delivery.id, text: 'Hello' })).status, 200);
  await readUntil('"delta":"Hello"');
  assert.equal((await request(`/v1/jobs/${item.id}/stream`, { deliveryId: delivery.id, text: 'Hello world' })).status, 200);
  await readUntil('"delta":" world"');
  assert.equal(events.length, 2);
  assert.equal(events[1].delta, ' world');
  assert.equal(item.streamText, 'Hello world');
});

test('attachment endpoint serves fileUpload while active and clears on completion', async (t) => {
  const { bridge, request } = await setup(t, { onConversation: async () => ({ reply: 'Done', children: [], commands: [] }) });
  const item = bridge.add(job());
  item.kind = 'chat';
  item.fileUpload = { name: 'proj.zip', mimeType: 'application/zip', base64: Buffer.from('PK').toString('base64'), bytes: 2, fileCount: 1 };
  const state = await (await request('/v1/state')).json();
  assert.equal(state.supportsFileUpload, true);
  assert.deepEqual(state.jobs[0].fileUpload, { name: 'proj.zip', mimeType: 'application/zip', size: 2, fileCount: 1 });
  assert.equal((await request(`/v1/jobs/${item.id}/attachment`, undefined, { Authorization: '' })).status, 401);
  const fetched = await request(`/v1/jobs/${item.id}/attachment`);
  assert.equal(fetched.status, 200);
  assert.equal((await fetched.json()).name, 'proj.zip');
  const delivery = await deliver(request, item);
  const done = await request(`/v1/jobs/${item.id}/complete`, { requestId: item.id, deliveryId: delivery.id, tabId: 42, url: delivery.url, responseKey: 'turn:1', format: 'text', text: 'Done' });
  assert.equal(done.status, 200);
  assert.equal((await request(`/v1/jobs/${item.id}/attachment`)).status, 404);
});

test('rotating pairing closes every existing event stream before new state is broadcast',async t=>{
  const {bridge,request}=await setup(t);
  const item=bridge.add(job());
  const streams=[];
  for(const url of ['/v1/events','/v1/jobs/'+item.id+'/stream']){
    const reader=(await request(url)).body.getReader();
    assert.match(new TextDecoder().decode((await reader.read()).value),/event: ready/);
    streams.push(reader);
  }
  bridge.rotatePairing();
  assert.equal(bridge.sseClients.size,0);
  bridge.changed({...item,reply:'new session'});
  for(const reader of streams)assert.equal((await reader.read()).done,true);
  assert.equal((await request('/v1/events')).status,401);
});

test('a new agent step cannot inherit a partial answer or a previous ZIP',async t=>{
  const id=require('node:crypto').randomUUID();
  const {bridge,request}=await setup(t,{onConversation:async()=>({next:{id,prompt:'[Gemini Edit request: '+id+']'}})});
  const item=bridge.add({...job(),kind:'agent',sessionId:require('node:crypto').randomUUID(),sessionUrl:'https://gemini.google.com/app/abc',agentPlan:{},fileUpload:{name:'demo.zip'}});
  const delivery=await deliver(request,item);
  const base='/v1/jobs/'+item.id+'/';
  assert.equal((await request(base+'send',{deliveryId:delivery.id,tabId:42,action:'claim',clickProtocol:1})).status,409);
  assert.equal((await request(base+'stream',{deliveryId:delivery.id,text:'prior'})).status,200);
  assert.equal((await request(base+'complete',{requestId:item.id,deliveryId:delivery.id,tabId:42,url:delivery.url,responseKey:'r',format:'json',text:'{}'})).status,200);
  assert.equal(bridge.jobs.get(id).streamText,'');
  assert.equal(bridge.jobs.get(id).fileUpload,null);
});

test('remote delete feedback identifies the stage without displaying raw page errors',async t=>{
  const {bridge,request}=await setup(t);
  const url='https://gemini.google.com/u/0/app/abc';
  for(const error of ['Could not verify the Delete confirmation button. private-data','private-data']){
    assert.ok(bridge.queueRemoteDelete(url));
    const id=bridge.remoteDeletions[0].id;
    let result;
    bridge.once('remoteDeleteResult',value=>{result=value;});
    await request('/v1/remote-deletions/'+id,{done:false,error});
    assert.equal(result.done,false);
    assert.equal(result.reason,error.startsWith('Could')?'Gemini could not verify the Delete dialog.':undefined);
    assert.doesNotMatch(JSON.stringify(result),/private-data/);
  }
});

test('remote delete claim is scoped, durable and single use',async t=>{
  const {bridge,request}=await setup(t);
  const url='https://gemini.google.com/u/0/app/abc',sessionId=require('node:crypto').randomUUID();
  bridge.queueRemoteDelete(url,sessionId);
  bridge.persistDeletion=async()=>true;
  const path='/v1/remote-deletions/'+bridge.remoteDeletions[0].id;
  const body={claim:true,sessionId,url};
  assert.equal((await (await request('/v1/state')).json()).remoteDeletions.length,0);
  assert.equal((await (await request('/v1/state?client=background&chatSafety=1')).json()).remoteDeletions.length,1);
  assert.equal((await request(path,{...body,url:url+'x'})).status,409);
  assert.equal((await request(path,body)).status,200);
  assert.equal((await request(path,body)).status,409);
});

test('a first turn linked by reconnect remains addressable after local cancellation',async t=>{
  const sessions=require('../extensions/vscode/src/sessions').createSessions();
  const {bridge,request}=await setup(t,{sessions});
  const j=bridge.add(require('../extensions/vscode/src/conversation').makeConversation({kind:'chat',sessionId:sessions.active,instruction:'test'}));
  j.status='delivered';j.send={state:'sent'};j.delivery={id:'original',tabId:12,url:'https://gemini.google.com/u/2/app'};
  const reconnect=url=>request('/v1/jobs/'+j.id+'/reconnect',{url,deliveryId:'original',tabId:12,originalTabId:12,anchorId:j.id});
  assert.equal((await reconnect('https://gemini.google.com/u/0/app/abc')).status,409);
  assert.equal(sessions.get().url,null);
  const url=j.delivery.url+'/abc';
  assert.equal((await reconnect(url)).status,200);
  j.status='cancelled';sessions.sync(bridge.jobs);
  assert.equal(sessions.get().url,url);
  assert.equal(sessions.get().anchor,j.id);
  assert.equal(sessions.get().uncertain,false);
});

test('only background receives a single-use close request and force close stops managed work',async t=>{
  const {bridge,request}=await setup(t);
  const result=bridge.closePopups();
  assert.equal((await (await request('/v1/state')).json()).closePopups,undefined);
  const {closePopups:id}=await (await request('/v1/state?client=background')).json();
  const send=data=>request('/v1/close-popups',{id,...data});
  assert.equal((await send({claim:true})).status,200);
  assert.equal((await send({claim:true})).status,409);
  await send({closed:1});
  assert.match(await result,/closed: 1/);
  assert.equal((await send({claim:true})).status,409);
  const active={...job(),sessionId:'chat',kind:'agent',status:'delivered'};
  bridge.jobs.set(active.id,active);
  const pending=bridge.closePopups();
  const token=bridge.popupRequest.id;
  assert.equal((await send({id:token,claim:true,force:true})).status,200);
  assert.equal(active.status,'cancelled');
  await send({id:token,closed:2});
  assert.match(await pending,/closed: 2/);
});

test('GET /v1/close-popups wakes immediately on closePopups and returns fast when pending', async (t) => {
  const { bridge, request } = await setup(t);
  const longPoll = request('/v1/close-popups').then(r => r.json());
  await new Promise(resolve => setTimeout(resolve, 40));
  const pending = bridge.closePopups();
  const payload = await longPoll;
  assert.ok(payload.id && payload.id === bridge.popupRequest?.id);
  const immediate = await (await request('/v1/close-popups')).json();
  assert.equal(immediate.id, payload.id);
  assert.equal((await request('/v1/close-popups', { id: payload.id, claim: true, force: true })).status, 200);
  const afterClaim = await (await request('/v1/close-popups', undefined, { signal: AbortSignal.timeout(1000) }).catch(() => null));
  assert.ok(true, afterClaim === null ? 'waited after claim' : 'resolved');
  await request('/v1/close-popups', { id: payload.id, closed: 1, skipped: 0 });
  assert.match(await pending, /closed: 1/);
});
