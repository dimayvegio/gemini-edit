'use strict';

const { parsePairingCode, isGeminiUrl } = GeminiEditProtocol;
const pages = GeminiEditPageClient.createPageClient(chrome);
const $ = (id) => document.getElementById(id);
const terminal = new Set(['applied', 'rejected', 'cancelled', 'stale', 'completed', 'failed']);
const isConversation = job => job?.kind === 'chat' || job?.kind === 'agent';
let conversationObservation = null;
let conversationProgress = null;
let modelPreference = 'neon-high';
let geminiAccountRoute = '', geminiAccountEmail = null;
const visibleAccounts = new Map();
const accountChecks = new Map();
const accountSlot = value => {
  if (!isGeminiUrl(value)) return '';
  const u = new URL(value);
  const route = /^\/u\/([0-9]+)\/app(?:\/|$)/.exec(u.pathname)?.[1];
  if (route !== undefined) return u.searchParams.getAll('authuser').some(slot => slot !== route) ? '' : '/u/' + route;
  if (/^\/app(?:\/|$)/.test(u.pathname) && !u.searchParams.has('authuser')) return '/app';
  return '';
};
const emailPattern = /^[^\s<>@]+@[^\s<>@]+\.[A-Za-z]{2,}$/;
function tabAccount(tab) {
  const url = tab.url || '';
  const match = visibleAccounts.get(tab.id);
  if (match?.url === url) return match.email;
  return '';
}
function renderAccounts() {
  const menu = $('geminiAccount');
  const known = new Map();
  for (const tab of tabs) {
    const route = accountSlot(tab.url);
    if (!route) continue;
    if (!known.has(route)) known.set(route, new Set());
    const email = tabAccount(tab);
    if (email) known.get(route).add(email);
  }
  if (geminiAccountRoute && !known.has(geminiAccountRoute)) known.set(geminiAccountRoute, new Set());
  const choices = [["", "Use current Gemini account"], ...[...known].map(([route, emails]) => {
    const label = route === geminiAccountRoute && geminiAccountEmail ? geminiAccountEmail : emails.size === 1 ? [...emails][0] : 'Google account slot';
    return [route, label+' ('+route+')'];
  })];
  const signature = JSON.stringify(choices);
  if (menu.dataset.signature !== signature) {
    menu.replaceChildren(...choices.map(([value, label]) => new Option(label, value)));
    menu.dataset.signature = signature;
  }
  menu.value = geminiAccountRoute;
  const tab = tabs.find(item => item.id === selectedTabId);
  const activeEmail = tab ? tabAccount(tab) : '';
  $('accountStatus').textContent = (activeEmail ? 'Selected tab: '+activeEmail+'. ' : '') +
    (geminiAccountRoute ? 'New chats use ' + geminiAccountRoute + ' in the background. Existing chats keep their saved account slot.' : 'Pin an account here to open Gemini automatically in the background, or keep one Gemini tab open.');
}
function discoverAccounts(found) {
  for (const id of visibleAccounts.keys()) if (!found.some(tab => tab.id===id)) visibleAccounts.delete(id);
  for (const tab of found.filter(t => t.status === 'complete').slice(0,12)) {
    if (!tab.url || accountChecks.has(tab.id)) continue;
    const record = visibleAccounts.get(tab.id), url = tab.url;
    if (record?.url === url && Date.now() - record.at < 15000) continue;
    const check = page(tab.id,'account').then(r => {
      if (!tabs.some(t => t.id===tab.id && t.url===url) || r.url!==url) return;
      const email = typeof r.email === 'string' && r.email.length <= 254 && emailPattern.test(r.email) ? r.email : '';
      visibleAccounts.set(tab.id,{url,email,at:Date.now()});
      renderAccounts();
    }).catch(()=>{}).finally(()=>accountChecks.delete(tab.id));
    accountChecks.set(tab.id,check);
  }
}
let credentials = null;
let connected = false;
let state = null;
let selectedId = null;
let selectedByUser = false;
let selectedTabId = null;
let tabs = [];
let reply = null;
let busy = false;
let generation = 0;
let lastTabsRefresh = 0;
let requestSignature = '';
let replySignature = '';
const autoAttempts = new Set();
const loadingTabs = new Set();
let pageNotice = null;
let chooseTarget = false;

function chatUrl(value) {
  try { const url = new URL(value); return url.origin + url.pathname; } catch { return ''; }
}
function sourceForReply(value = reply) {
  if (!value || chooseTarget) return null;
  return [...(state?.jobs || [])].reverse().find((job) => {
    if (job.delivery?.tabId !== value.tabId) return false;
    const anchor = job.chatRequestId === undefined ? job.id : job.chatRequestId;
    if (value.anchorId) return anchor === value.anchorId;
    return job.origin === 'gemini' && anchor === null && chatUrl(job.delivery.url) === chatUrl(value.url);
  }) || null;
}
function blockIdentity(value = reply, block = currentBlock()) {
  return value?.responseKey && block ? `${value.responseKey}:${block.index}` : null;
}

function clearPageReply(tabId, text) {
  if (activeJob()?.delivery?.tabId !== tabId && reply?.tabId !== tabId && selectedTabId !== tabId) return;
  reply = null;
  replySignature = '';
  pageNotice = { tabId, text };
  renderReply();
}
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === 'loading' || change.url) {
    visibleAccounts.delete(tabId);
    pages.invalidate(tabId);
    clearPageReply(tabId, 'Gemini is reloading. Waiting for its new page connection.');
  }
  if (change.status === 'loading') loadingTabs.add(tabId);
  if (change.status === 'complete') {
    loadingTabs.delete(tabId);
    lastTabsRefresh = 0;
    // A pending request that hit an unready page may now be inserted safely.
    for (const job of state?.jobs || []) if (job.status === 'pending') autoAttempts.delete(job.id);
  }
  if (tabId === selectedTabId || tabId === activeJob()?.delivery?.tabId) {
    if (loadingTabs.has(tabId)) $('tabStatus').textContent = 'Gemini is reloading. Your VS Code connection is still active.';
    renderState();
    renderReply();
  }
});
chrome.tabs.onRemoved.addListener((tabId) => {
  pages.invalidate(tabId);
  visibleAccounts.delete(tabId);
  loadingTabs.delete(tabId);
  clearPageReply(tabId, 'The Gemini tab was closed. VS Code chats restore their saved conversation; an unsent manual draft is not resent.');
  if (selectedTabId === tabId) selectedTabId = null;
  lastTabsRefresh = 0;
  renderState();
});

function message(kind, text) {
  $(kind).textContent = text || '';
  $(kind).hidden = !text;
}
function errorText(error) {
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'VS Code took too long to respond. Check that its window is still open.';
  if (error instanceof TypeError && /fetch/i.test(error.message)) return 'Cannot reach VS Code. Open its window and check the pairing code. If Chrome asks for local network access, allow it.';
  return error.message || String(error);
}
function activeJob() { return state?.jobs.find((job) => job.id === selectedId); }
function connectionStatus(text, ok) {
  connected = ok;
  $('connectionStatus').textContent = text;
  $('connectionDot').classList.toggle('connected', ok);
}
async function apiWith(connection, path, body) {
  const method = body === undefined ? 'GET' : 'POST';
  const rawBody = body === undefined ? '' : JSON.stringify(body);
  const signed = await GeminiEditAuth.authorize(connection.token, method, path, rawBody);
  const response = await fetch(`http://127.0.0.1:${connection.port}${path}`, {
    method,
    headers: { Authorization: signed.header, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: rawBody }),
    signal: AbortSignal.timeout(path === '/v1/import' ? 120000 : 10000), cache: 'no-store', credentials: 'omit', redirect: 'error'
  });
  const result = await GeminiEditAuth.readSignedResponse(response, connection.token, signed.nonce);
  if (!response.ok) throw new Error(result.error || `Local connection failed (${response.status}).`);
  return result;
}
async function api(path, body) {
  if (!credentials) throw new Error('Connect to VS Code first.');
  return apiWith(credentials, path, body);
}
function renderState() {
  const jobs = state?.jobs || [];
  $('quietMode').disabled = busy;
  $('modelPreference').disabled = busy;
  const previous = activeJob();
  if (!previous || (!selectedByUser && terminal.has(previous.status) && jobs.some((job) => !terminal.has(job.status)))) {
    selectedId = jobs.find((job) => !terminal.has(job.status))?.id || jobs.at(-1)?.id || null;
    selectedByUser = false;
  }
  const signature = jobs.map((job) => `${job.id}:${job.status}`).join('|');
  if ($('requestSelect').dataset.signature !== signature) {
    $('requestSelect').replaceChildren(...jobs.map((job) => {
      const option = document.createElement('option');
      option.value = job.id;
      option.textContent = `${job.filename} · ${job.status}`;
      return option;
    }));
    $('requestSelect').dataset.signature = signature;
  }
  $('requestSelect').value = selectedId || '';
  $('emptyState').hidden = Boolean(jobs.length);
  $('requestSection').hidden = !jobs.length;
  $('queueCount').textContent = `${jobs.filter((job) => !terminal.has(job.status)).length} active`;
  const job = activeJob();
  const nextSignature = job ? `${job.id}:${job.status}:${job.delivery?.id || ''}:${job.send?.state || ''}` : '';
  if (nextSignature !== requestSignature) {
    requestSignature = nextSignature;
    reply = null;
    pageNotice = null;
    replySignature = '';
    renderReply();
    if (job) {
      $('filename').textContent = job.filename;
      $('instruction').textContent = job.instruction;
      $('operation').textContent = job.kind === 'chat' ? 'CHAT' : job.kind === 'agent' ? 'MULTI-FILE AGENT' : job.operation === 'insert' ? 'INSERT AT CURSOR' : 'REPLACE SELECTION';
      $('requestStatus').textContent = job.send?.state === 'sent' && job.status === 'delivered' ? 'sent' : job.status;
      $('promptPreview').textContent = job.prompt;
      $('promptPreview').closest('details').hidden = !job.prompt;
    }
  }
  if (job?.error) $('replyStatus').textContent = job.error;
  const pageLoading = loadingTabs.has(job?.delivery?.tabId ?? selectedTabId);
  const sendFinished = job?.send && job.send.state !== 'not-sent';
  const canSend = connected && !busy && !pageLoading && !sendFinished && job && ['pending', 'delivered'].includes(job.status);
  $('insertPrompt').disabled = !canSend;
  $('sendPrompt').disabled = !canSend;
  $('insertPrompt').textContent = reply?.canRestore ? 'Restore prompt ↗' : 'Insert prompt ↗';
  $('refreshReply').disabled = busy || (!activeJob() && selectedTabId === null);
  $('changeTarget').disabled = busy;
  $('useResponse').disabled = !canUseResponse();
}
function currentBlock() { return reply?.blocks?.find((block) => String(block.index) === $('codeBlock').value); }
function isDedicatedReply() {
  return isConversation(activeJob()) || (state?.jobs || []).some(job => isConversation(job) && job.id === reply?.anchorId);
}
function canUseResponse() {
  if (isDedicatedReply()) return false;
  const block = currentBlock();
  const source = sourceForReply();
  const duplicate = !chooseTarget && (state?.jobs || []).some((job) => ['review', 'applying', 'applied'].includes(job.status) && job.responseKey === blockIdentity() && job.delivery?.tabId === reply?.tabId && chatUrl(job.delivery.url) === chatUrl(reply?.url));
  return connected && !busy && state?.supportsImport && reply?.tabId === selectedTabId && !loadingTabs.has(selectedTabId) && !reply.busy && block && !block.oversized && blockIdentity() && !duplicate && (!source || ['delivered', 'applied', 'rejected'].includes(source.status));
}
function renderReply() {
  const job = activeJob();
  const blocks = isDedicatedReply() ? [] : reply?.blocks || [];
  const signature = JSON.stringify([reply?.requestId, reply?.busy, blocks]);
  if (signature !== replySignature) {
    const previous = $('codeBlock').value;
    $('codeBlock').replaceChildren(...blocks.map((block) => {
      const option = document.createElement('option');
      option.value = String(block.index);
      option.textContent = `Block ${block.index + 1}${block.language ? ` · ${block.language}` : ''} · ${Math.max(1, Math.ceil(block.size / 1024))} KB${block.oversized ? ' · too large' : ''}`;
      return option;
    }));
    if (blocks.some((block) => String(block.index) === previous)) $('codeBlock').value = previous;
    replySignature = signature;
  }
  $('blockPicker').hidden = !blocks.length;
  if (blocks.length) $('emptyState').hidden = true;
  $('codePreview').textContent = isDedicatedReply() ? '' : currentBlock()?.oversized ? 'This block exceeds the edit size limit. Ask Gemini for a smaller replacement.' : currentBlock()?.text || '';
  $('useResponse').disabled = !canUseResponse();
  const statuses = {
    pending: job?.sendRequested ? 'Queued to send in Gemini when the chat is ready.' : 'Insert the prompt to get started.',
    delivered: job?.send?.state === 'sent' ? 'Sent to Gemini. Waiting for its response.' : job?.send?.state === 'uncertain' ? 'Send may have completed. Check Gemini; this request will not be sent again automatically.' : 'Waiting for Gemini. Send the prepared prompt in the chat.',
    review: 'Diff sent to VS Code. Accept or reject it there.', applying: 'VS Code is applying the edit.',
    applied: 'Edit applied. You can undo it in VS Code.', rejected: 'Edit rejected. Your source file was kept.',
    cancelled: 'Request cancelled in VS Code.', stale: 'The target document changed. Capture a new edit in VS Code.',
    completed: 'Response delivered. Read the answer and proposals in Gemini Edit Chat in VS Code.', failed: 'Response rejected. See the error in Gemini Edit Chat in VS Code.'
  };
  const source = sourceForReply();
  const alreadyImported = !chooseTarget && (state?.jobs || []).some((item) => ['review', 'applying', 'applied'].includes(item.status) && item.responseKey === blockIdentity() && item.delivery?.tabId === reply?.tabId && chatUrl(item.delivery.url) === chatUrl(reply?.url));
  $('replyStatus').textContent = (pageNotice?.tabId === selectedTabId ? pageNotice.text : null) || ((source?.status === 'review' || job?.status === 'review') ? 'Diff sent to VS Code. Accept or reject it there; new Gemini code will keep appearing here.' : alreadyImported ? 'This code was already imported. Ask Gemini a follow-up question to get another replacement.' : reply?.message) || job?.error || job?.progress?.text || statuses[job?.status] || 'Ask Gemini for code in the connected chat.';
  $('editTarget').textContent = source ? `Target: ${source.filename}${source.status === 'applied' ? ' · continues the last accepted edit' : ''}` : 'Choose a file or selection in VS Code when reviewing this code.';
  $('changeTarget').hidden = isDedicatedReply() || !reply?.blocks?.length || chooseTarget;
  if (isConversation(job)) {
    $('replyStatus').textContent = job.error || job.progress?.text || statuses[job.status] || 'Waiting for the exact Gemini response.';
    $('editTarget').textContent = 'Use Gemini Edit Chat in VS Code to read answers or review the multi-file proposals.';
  }
  $('insertPrompt').textContent = reply?.canRestore ? 'Restore prompt ↗' : 'Insert prompt ↗';
}
async function refreshTabs() {
  const found = (await chrome.tabs.query({ url: 'https://gemini.google.com/*' })).filter((tab) => isGeminiUrl(tab.url || tab.pendingUrl));
  if (selectedTabId !== null && !found.some((tab) => tab.id === selectedTabId)) {
    // A refresh can briefly remove the URL from tabs.query's results. Do not
    // silently switch to another conversation while the chosen tab is loading.
    try {
      const selected = await pages.getTab(selectedTabId);
      const previous = tabs.find((tab) => tab.id === selectedTabId);
      if (isGeminiUrl(selected.url || selected.pendingUrl) || (selected.status === 'loading' && (previous || (!selected.url && !selected.pendingUrl)))) found.push({ ...previous, ...selected, title: selected.title || previous?.title || 'Gemini (loading)' });
    } catch (error) {
      if (!/No tab with id|Invalid tab ID/i.test(error.message)) throw error;
    }
  }
  tabs = found;
  for (const tab of tabs) {
    if (tab.status === 'loading') loadingTabs.add(tab.id);
    else if (tab.status === 'complete') loadingTabs.delete(tab.id);
  }
  if (!tabs.some((tab) => tab.id === selectedTabId)) selectedTabId = tabs.length === 1 ? tabs[0].id : null;
  const previous = $('geminiTab').value;
  const options = [new Option('Choose a Gemini tab…', ''), ...tabs.map((tab) => new Option((tab.title || 'Gemini') + (accountSlot(tab.url) ? ' · ' + accountSlot(tab.url) : ''), String(tab.id)))];
  const signature = JSON.stringify(tabs.map((tab) => [tab.id,tab.title,accountSlot(tab.url)]));
  if ($('geminiTab').dataset.signature !== signature) {
    $('geminiTab').replaceChildren(...options);
    $('geminiTab').dataset.signature = signature;
  }
  $('geminiTab').value = selectedTabId === null ? '' : String(selectedTabId);
  if (previous !== $('geminiTab').value) await chrome.storage.local.set({ geminiTabId: selectedTabId });
  const target = tabs.find((tab) => tab.id === selectedTabId);
  $('tabStatus').textContent = target && loadingTabs.has(target.id) ? 'Gemini is reloading. Your VS Code connection is still active.' : target ? 'Requests stay in this chat tab.' : tabs.length > 1 ? 'Choose a tab below before inserting.' : 'Open Gemini and sign in to start.';
  renderAccounts();
  discoverAccounts(tabs);
  lastTabsRefresh = Date.now();
}
async function targetTab(create = false) {
  await refreshTabs();
  let target = tabs.find((tab) => tab.id === selectedTabId);
  if (!target && tabs.length === 0 && create) {
    target = await chrome.tabs.create({ url: 'https://gemini.google.com/app', active: true });
    selectedTabId = target.id;
    await chrome.storage.local.set({ geminiTabId: selectedTabId });
    throw new Error('Gemini is opening. Sign in if needed, then click Insert prompt.');
  }
  if (!target) throw new Error('Choose a Gemini tab in the list first.');
  return target;
}
async function page(tabId, type, data = {}) {
  return pages.request(tabId, type, data);
}
async function backgroundAction(type, job = activeJob()) {
  // Chrome's side panel can be open in several windows. Bind every click to
  // what this panel actually displayed, not another panel's last storage write.
  const tab = tabs.find(item => item.id === selectedTabId);
  const intent = {instanceId:state?.instanceId, tabId:selectedTabId, url:tab?.url || null,
    email:tabAccount(tab || {}).toLowerCase(), account:geminiAccountRoute || null,
    accountEmail:(geminiAccountEmail || '').toLowerCase()};
  const result = await chrome.runtime.sendMessage({source:'gemini-edit-panel',type,intent,...(job?{id:job.id}:{})});
  if(!result?.ok)throw new Error(result?.error||'Background bridge is unavailable. Reload the Chrome extension.');
  const fresh=await api('/v1/state');
  if(!fresh.unchanged && Array.isArray(fresh.jobs))state=fresh;
  return result;
}
async function insert(job){ if(!job)throw new Error('Select a request first.');await backgroundAction('insert',job);message('notice','Prompt inserted in the original Gemini tab.'); }
async function sendJob(job){ if(!job)throw new Error('Select a request first.');await backgroundAction('send',job);message('notice','Send requested. The background bridge will collect its response.'); }
async function refreshReply() {
  const tabId = selectedTabId;
  if (tabId === null) return;
  let result;
  try {
    result = await page(tabId, 'latest');
    const job = activeJob();
    if (!result.found && job?.status === 'delivered' && job.delivery?.tabId === tabId) {
      const waiting = await page(tabId, 'reply', { requestId: job.chatRequestId || job.id });
      if (waiting.canRestore || !waiting.found) result = waiting;
    }
  }
  catch (error) {
    if (selectedTabId === tabId) clearPageReply(tabId, errorText(error));
    throw error;
  }
  if (selectedTabId !== tabId) return;
  reply = { ...result, tabId };
  pageNotice = null;
  renderReply();
}
// Dedicated chat/agent responses are matched to the exact request marker and
// original delivery tab. Two identical, non-generating observations are required.
async function action(fn) {
  if (busy) return;
  busy = true;
  message('error', '');
  message('notice', '');
  renderState();
  try { await fn(); }
  catch (error) { message('error', errorText(error)); }
  finally { busy = false; renderState(); renderReply(); }
}
async function poll() {
  const epoch = generation;
  try {
    if (credentials && !busy) {
      const cursor = state?.revision === undefined ? '' : `?since=${state.revision}&instance=${encodeURIComponent(state.instanceId)}`;
      const result = await api('/v1/state' + cursor);
      if (epoch !== generation || !credentials || busy) return;
      if (state?.instanceId !== result.instanceId) { selectedId = null; selectedByUser = false; reply = null; requestSignature = ''; autoAttempts.clear(); conversationObservation = null; conversationProgress = null; }
      if (!result.unchanged) state = result;
      connectionStatus(result.workspaceName, true);
      renderState();
      renderReply();
      if (Date.now() - lastTabsRefresh > 5000) {
        try { await refreshTabs(); }
        catch (error) { $('tabStatus').textContent = `Gemini tab lookup failed. Retrying automatically. ${errorText(error)}`; }
      }
      if (epoch !== generation || busy) return;
      // Read-only panel: the service worker owns all sends and collection.
      if (selectedTabId !== null && !isConversation(activeJob())) {
        try { await refreshReply(); }
        catch (error) { $('replyStatus').textContent = errorText(error); }
      }
    }
  } catch (error) {
    if (epoch === generation && !busy) {
      connectionStatus('VS Code disconnected', false);
      $('tabStatus').textContent = errorText(error);
      renderState();
    }
  } finally { setTimeout(poll, 1800); }
}

$('pairForm').addEventListener('submit', (event) => {
  event.preventDefault();
  void action(async () => {
    const value = parsePairingCode($('pairingCode').value);
    const result = await apiWith(value, '/v1/state');
    if (result.protocol !== 2 || !Array.isArray(result.jobs)) throw new Error('VS Code is running an incompatible Gemini Edit version.');
    generation++;
    credentials = value;
    state = result;
    selectedId = null;
    selectedByUser = false;
    requestSignature = '';
    autoAttempts.clear();
    await chrome.storage.local.set({ connection: value });
    $('pairingCode').value = '';
    $('pairing').hidden = true;
    $('settingsButton').setAttribute('aria-expanded', 'false');
    $('disconnectButton').hidden = false;
    connectionStatus(result.workspaceName, true);
    message('notice', 'Connected. Select code in VS Code and press Cmd/Ctrl+K.');
  });
});
$('settingsButton').addEventListener('click', () => {
  $('pairing').hidden = !$('pairing').hidden;
  $('settingsButton').setAttribute('aria-expanded', String(!$('pairing').hidden));
});
$('disconnectButton').addEventListener('click', () => void action(async () => {
  let revoked = false;
  if (credentials) {
    try { revoked = (await api('/v1/disconnect', {})).revoked === true; } catch {}
  }
  generation++;
  credentials = null;
  state = null;
  selectedId = null;
  selectedByUser = false;
  reply = null;
  requestSignature = '';
  await chrome.storage.local.remove('connection');
  $('disconnectButton').hidden = true;
  $('pairing').hidden = false;
  $('settingsButton').setAttribute('aria-expanded', 'true');
  connectionStatus('Not connected', false);
  if (!revoked) message('notice', 'Disconnected locally. To revoke the previous token, run Gemini Edit: Rotate Pairing in VS Code.');
}));
$('openGemini').addEventListener('click', () => void action(async () => {
  await refreshTabs();
  const managed = await chrome.storage.session?.get(['managedGeminiTabId']);
  const tab = geminiAccountRoute
    ? tabs.find(item => item.id === managed?.managedGeminiTabId && accountSlot(item.url) === geminiAccountRoute) || tabs.find(item => accountSlot(item.url) === geminiAccountRoute)
    : tabs.find(item => item.id === managed?.managedGeminiTabId) || tabs.find(item => item.id === selectedTabId);
  if (tab) { await chrome.tabs.update(tab.id, { active: true }); await chrome.windows.update(tab.windowId, { focused: true }); }
  else if (!geminiAccountRoute && tabs.length) { $('geminiTab').focus(); message('notice', 'Choose the Gemini chat tab you want to use.'); }
  else { const targetUrl = geminiAccountRoute === '/app' ? 'https://gemini.google.com/app' : 'https://gemini.google.com' + geminiAccountRoute + '/app'; const created = await chrome.tabs.create({ url: targetUrl }); selectedTabId = created.id; await refreshTabs(); }
}));
$('geminiAccount').addEventListener('change', () => void action(async () => {
  const value = $('geminiAccount').value;
  geminiAccountRoute = /^(?:\/u\/[0-9]+|\/app)$/.test(value) ? value : '';
  const matching=tabs.filter(tab=>accountSlot(tab.url)===geminiAccountRoute);
  if(geminiAccountRoute)await Promise.all(matching.map(tab=>accountChecks.get(tab.id)));
  const emails = new Set(matching.map(tabAccount).filter(Boolean));
  geminiAccountEmail = geminiAccountRoute && emails.size === 1 ? [...emails][0] : null;
  await chrome.storage.local.set({geminiAccountRoute: geminiAccountRoute || null,geminiAccountEmail});
  renderAccounts();
}));
$('quietMode').addEventListener('change', () => void action(async () => {
  await chrome.storage.local.set({quietMode: $('quietMode').value === 'normal' ? false : $('quietMode').value});
}));
$('modelPreference').addEventListener('change', () => void action(async () => {
  modelPreference = $('modelPreference').value === 'current' ? 'current' : 'neon-high';
  await chrome.storage.local.set({modelPreference});
  $('modelStatus').textContent = modelPreference === 'current' ? 'Using current Gemini model' : 'Will verify Neon · High before sending';
  for (const job of state?.jobs || []) if (job.status === 'pending') autoAttempts.delete(job.id);
}));
$('geminiTab').addEventListener('change', () => void action(async () => {
  reply = null;
  pageNotice = null;
  chooseTarget = false;
  selectedTabId = $('geminiTab').value ? Number($('geminiTab').value) : null;
  await chrome.storage.local.set({ geminiTabId: selectedTabId });
  await refreshTabs();
  await refreshReply();
}));
$('requestSelect').addEventListener('change', () => {
  selectedId = $('requestSelect').value;
  selectedByUser = true;
  requestSignature = '';
  reply = null;
  renderState();
  void action(refreshReply);
});
$('insertPrompt').addEventListener('click', () => void action(() => insert(activeJob())));
$('sendPrompt').addEventListener('click', () => void action(() => sendJob(activeJob())));
$('refreshReply').addEventListener('click', () => void action(async () => { await backgroundAction('refresh'); if (!isConversation(activeJob())) await refreshReply(); }));
$('codeBlock').addEventListener('change', renderReply);
$('changeTarget').addEventListener('click', () => { chooseTarget = true; renderState(); renderReply(); });
$('useResponse').addEventListener('click', () => {
  if (!canUseResponse()) return;
  const source = sourceForReply();
  const chosen = { ...currentBlock() };
  const captured = { ...reply };
  void action(async () => {
    const fresh = await page(captured.tabId, 'latest');
    const block = fresh.blocks?.find((item) => item.index === chosen.index);
    if (selectedTabId !== captured.tabId || fresh.busy || !block || block.oversized || block.text !== chosen.text || fresh.responseKey !== captured.responseKey) {
      reply = { ...fresh, tabId: captured.tabId };
      throw new Error('Gemini’s response changed. Review the current code block, then try again.');
    }
    if (!source) message('notice', 'Switch to VS Code and choose a file or selection for this code.');
    const result = await api('/v1/import', {
      ...(source ? { sourceJobId: source.id, deliveryId: source.delivery.id } : {}),
      tabId: captured.tabId, url: fresh.url, text: block.text, responseKey: blockIdentity(captured, chosen), chatRequestId: fresh.anchorId || null, chooseTarget
    });
    const existing = state.jobs.findIndex((job) => job.id === result.job.id);
    if (existing < 0) state.jobs.push(result.job); else state.jobs[existing] = result.job;
    selectedId = result.job.id;
    selectedByUser = true;
    chooseTarget = false;
    requestSignature = '';
    reply = null;
    message('notice', 'Diff opened in VS Code. Switch to your editor to accept or reject it.');
  });
});

async function initialize() {
  const manifestVersion = chrome.runtime?.getManifest?.()?.version;
  if (manifestVersion && $('panelVersion')) $('panelVersion').textContent = ' / ' + manifestVersion;
  if (chrome.storage.local.setAccessLevel) await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  const saved = await chrome.storage.local.get(['connection', 'quietMode', 'geminiTabId', 'modelPreference', 'geminiAccountRoute', 'geminiAccountEmail']);
  geminiAccountRoute = /^(?:\/u\/[0-9]+|\/app)$/.test(saved.geminiAccountRoute || '') ? saved.geminiAccountRoute : '';
  geminiAccountEmail = geminiAccountRoute && typeof saved.geminiAccountEmail==='string' && emailPattern.test(saved.geminiAccountEmail) ? saved.geminiAccountEmail : null;
  $('quietMode').value = saved.quietMode === false ? 'normal' : saved.quietMode === 'tab' ? 'tab' : 'mini';
  modelPreference = saved.modelPreference === 'current' ? 'current' : 'neon-high';
  $('modelPreference').value = modelPreference;
  $('modelStatus').textContent = modelPreference === 'current' ? 'Using current Gemini model' : 'Will verify Neon · High before sending';
  credentials = saved.connection?.protocol === 2 ? saved.connection : null;
  if (saved.connection && !credentials) await chrome.storage.local.remove('connection');
  selectedTabId = Number.isInteger(saved.geminiTabId) ? saved.geminiTabId : null;
  $('shortcut').textContent = /Mac/i.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
  if (credentials) {
    $('pairing').hidden = true;
    $('settingsButton').setAttribute('aria-expanded', 'false');
    $('disconnectButton').hidden = false;
  }
  try { await refreshTabs(); }
  catch (error) { $('tabStatus').textContent = `Gemini tab lookup failed. Retrying automatically. ${errorText(error)}`; }
  finally { renderState(); void poll(); }
}
void initialize().catch((error) => message('error', errorText(error)));
