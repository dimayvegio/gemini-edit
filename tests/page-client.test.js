'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPageClient } = require('../extensions/chrome/page-client');

function browser(overrides = {}) {
  const calls = { messages: [], injections: 0 };
  return {
    calls,
    tabs: {
      get: async () => ({ id: 7, url: 'https://gemini.google.com/app/chat', status: 'complete' }),
      sendMessage: async (id, payload) => { calls.messages.push(payload); return { ok: true, blocks: [] }; },
      ...overrides
    },
    scripting: { executeScript: async () => { calls.injections++; } }
  };
}
test('a reload is reported without injecting into or mutating a loading document', async () => {
  const chrome = browser({ get: async () => ({ status: 'loading', url: 'https://gemini.google.com/app/chat' }) });
  const client = createPageClient(chrome);
  await assert.rejects(client.request(7, 'prepare'), { code: 'PAGE_LOADING' });
  assert.equal(chrome.calls.messages.length, 0);
  assert.equal(chrome.calls.injections, 0);
});
test('a missing adapter is reattached once and response reading resumes', async () => {
  let count = 0;
  const chrome = browser({ sendMessage: async () => {
    if (++count === 1) throw new Error('Could not establish connection. Receiving end does not exist.');
    return { ok: true, blocks: [{ text: 'restored code' }] };
  } });
  const result = await createPageClient(chrome).request(7, 'reply');
  assert.equal(result.blocks[0].text, 'restored code');
  assert.equal(chrome.calls.injections, 1);
  assert.equal(count, 2);
});
test('a hung content-script message times out instead of freezing the panel', { timeout: 1000 }, async () => {
  const chrome = browser({ sendMessage: () => new Promise(() => {}) });
  await assert.rejects(createPageClient(chrome, { timeoutMs: 20 }).request(7, 'reply'), { code: 'PAGE_TIMEOUT' });
  assert.equal(chrome.calls.injections, 0);
});
test('a reply from the previous document is discarded after a reload', async () => {
  let finish;
  let started;
  const waiting = new Promise((resolve) => { started = resolve; });
  const chrome = browser({ sendMessage: () => { started(); return new Promise((resolve) => { finish = resolve; }); } });
  const client = createPageClient(chrome);
  const pending = client.request(7, 'reply');
  await waiting;
  client.invalidate(7);
  finish({ ok: true, blocks: [{ text: 'obsolete code' }] });
  await assert.rejects(pending, { code: 'PAGE_LOADING' });
  assert.deepEqual((await createPageClient(browser()).request(7, 'reply')).blocks, []);
});
test('Send is never automatically replayed when the page receiver disappears', async () => {
  let sends = 0;
  const chrome = browser({ sendMessage: async () => { sends++; throw new Error('Could not establish connection. Receiving end does not exist.'); } });
  await assert.rejects(createPageClient(chrome).request(7, 'submit'), /Receiving end/);
  assert.equal(sends, 1);
  assert.equal(chrome.calls.injections, 0);
});
test('a timed-out Send explains the uncertain result without retrying', { timeout: 1000 }, async () => {
  let sends = 0;
  const chrome = browser({ sendMessage: () => { sends++; return new Promise(() => {}); } });
  await assert.rejects(createPageClient(chrome, { timeoutMs: 20 }).request(7, 'submit'), /Check Gemini before trying again/);
  assert.equal(sends, 1);
});
test('application errors do not trigger injection or replay', async () => {
  const chrome = browser({ sendMessage: async () => ({ ok: false, code: 'DRAFT_EXISTS', error: 'Your draft was kept.' }) });
  await assert.rejects(createPageClient(chrome).request(7, 'prepare'), { code: 'DRAFT_EXISTS' });
  assert.equal(chrome.calls.injections, 0);
});

test('Send gets its own timeout and a bounded deadline while other operations retain a short timeout', async () => {
  const calls = [];
  const chrome = browser({ sendMessage: async (_id, payload) => {
    calls.push(payload);
    await new Promise(resolve => setTimeout(resolve, 60));
    return {ok:true, submitted:true};
  } });
  const client = createPageClient(chrome, {timeoutMs:20, submitTimeoutMs:150});
  const start = Date.now();
  assert.equal((await client.request(7, 'submit')).submitted, true);
  assert.ok(calls[0].deadline > start && calls[0].deadline <= start + 150);
  await assert.rejects(client.request(7, 'reply'), {code:'PAGE_TIMEOUT'});
  assert.equal(calls.length, 2);
});

test('send readiness cannot reinject a receiver and final dispatch never uses legacy submit or extends a grant',async()=>{
  const noReceiver=browser({sendMessage:async()=>{throw Error('Receiving end does not exist.');}});
  await assert.rejects(createPageClient(noReceiver).request(7,'waitForSend'),/Receiving end/);
  assert.equal(noReceiver.calls.injections,0);
  const chrome=browser(), clickBy=Date.now()+500;
  await createPageClient(chrome).request(7,'submit',{clickBy});
  assert.equal(chrome.calls.messages[0].type,'submitAuthorized');
  assert.equal(chrome.calls.messages[0].clickBy,clickBy);
});


test('FlowRead hosts returning undefined inject gemini-edit/ prefixed scripts while submit never replays', async () => {
  let count = 0;
  let injectedFiles = null;
  const chrome = {
    runtime: { getManifest: () => ({ content_scripts: [{ js: ['content-scripts/loader.js'] }] }) },
    tabs: {
      get: async () => ({ id: 7, url: 'https://gemini.google.com/app/chat', status: 'complete' }),
      sendMessage: async () => (++count === 1 ? undefined : { ok: true, attached: true })
    },
    scripting: { executeScript: async ({ files }) => { injectedFiles = files; } }
  };
  const res = await createPageClient(chrome).request(7, 'prepare', { requestId: '1', prompt: 'hi' });
  assert.equal(res.attached, true);
  assert.equal(count, 2);
  assert.ok(injectedFiles.every(f => f.startsWith('gemini-edit/')));

  let submitSends = 0;
  let submitInjected = 0;
  const chromeSubmit = {
    runtime: { getManifest: () => ({ content_scripts: [{ js: ['content-scripts/loader.js'] }] }) },
    tabs: {
      get: async () => ({ id: 7, url: 'https://gemini.google.com/app/chat', status: 'complete' }),
      sendMessage: async () => { submitSends++; return undefined; }
    },
    scripting: { executeScript: async () => { submitInjected++; } }
  };
  await assert.rejects(createPageClient(chromeSubmit).request(7, 'submit'), /Receiving end/);
  assert.equal(submitSends, 1);
  assert.equal(submitInjected, 0);
});

test('uploadFile receives 15s deadline and 17s send window', async () => {
  const seen = [];
  const chrome = browser({
    sendMessage: async (_id, payload) => { seen.push(payload); return { ok: true, uploaded: true }; }
  });
  const now = Date.now();
  await createPageClient(chrome).request(7, 'uploadFile', { name: 'proj.zip', mimeType: 'application/zip', base64: 'QQ==' });
  assert.ok(seen[0].deadline >= now + 14000 && seen[0].deadline <= Date.now() + 16000);
});