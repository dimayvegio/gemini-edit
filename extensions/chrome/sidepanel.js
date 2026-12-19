'use strict';

const { parsePairingCode, isGeminiUrl } = GeminiEditProtocol;
const pages = GeminiEditPageClient.createPageClient(chrome);
const $ = (id) => document.getElementById(id);
const terminal = new Set(['applied', 'rejected', 'cancelled', 'stale', 'completed', 'failed']);
const isConversation = job => job?.kind === 'chat' || job?.kind === 'agent';
let conversationObservation = null;
let conversationProgress = null;
let modelPreference = 'neon-high';
const quietModeHints = {
  mini: 'Stays minimized on the taskbar and restores suspended Gemini popups automatically when possible. Applies to new windows only.',
  compact: 'Requests the smallest possible popup window without stealing focus. Applies to new windows only.',
  tab: 'Uses an inactive background tab in the current browser window. Applies to new windows only.',
  normal: 'Opens a standard separate desktop window for Gemini. Applies to new windows only.'
};
function renderQuietModeHint() {
  const hint = $('quietModeHint');
  if (hint) hint.textContent = quietModeHints[$('quietMode').value] || quietModeHints.mini;
}
let lastLegacyActivity = "";
function renderLegacyBadge() {
  const pending = (state?.jobs || []).filter(job => !isConversation(job) && !terminal.has(job.status));
  const manual = !isDedicatedReply() && reply?.blocks?.length ? replySignature : "";
  const activity = JSON.stringify([pending.map(job => job.id), manual]);
  const hasActivity = pending.length > 0 || Boolean(manual);
  const badge = $('legacyBadge');
  if (badge) {
    badge.textContent = hasActivity ? 'Active' : 'Optional';
    badge.classList.toggle('active', Boolean(hasActivity));
  }
  const tools = $('legacyTools');
  if (tools && hasActivity && activity !== lastLegacyActivity) tools.open = true;
  lastLegacyActivity = activity;
}
let managedChats = [], managedChatsTabId = null, managedChatsAccount = null, confirmDeleteAll = false;
let geminiAccountRoute = '', geminiAccountEmail = null;
let pendingAccountRoute = '';
const visibleAccounts = new Map();
const knownAccounts = new Map();
const accountChecks = new Map();
const defaultAccountSlots = ['/u/0', '/u/1', '/u/2', '/u/3', '/u/4'];
const accountUrl = route => !route || route === '/app' ? 'https://gemini.google.com/app' : 'https://gemini.google.com' + route + '/app';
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
function emailForRoute(route) {
  if (!route) return '';
  const liveEmails = new Set(tabs.filter(tab => accountSlot(tab.url) === route).map(tabAccount).filter(Boolean));
  if (liveEmails.size === 1) return [...liveEmails][0];
  return knownAccounts.get(route) || (route === geminiAccountRoute ? geminiAccountEmail : '') || '';
}
function saveableEmailForRoute(route) {
  if (!route) return null;
  const matching = tabs.filter(tab => accountSlot(tab.url) === route);
  if (matching.length > 0) {
    const emails = new Set(matching.map(tabAccount).filter(Boolean));
    return emails.size === 1 ? [...emails][0] : null;
  }
  return knownAccounts.get(route) || (route === geminiAccountRoute ? geminiAccountEmail : null) || null;
}
function renderAccounts() {
  const menu = $('geminiAccount');
  const routes = new Set(defaultAccountSlots);
  for (const tab of tabs) {
    const route = accountSlot(tab.url);
    if (route) routes.add(route);
  }
  for (const route of knownAccounts.keys()) routes.add(route);
  if (geminiAccountRoute) routes.add(geminiAccountRoute);
  if (pendingAccountRoute) routes.add(pendingAccountRoute);
  const orderedRoutes = [...routes].sort((a, b) => {
    if (a === '/app') return -1;
    if (b === '/app') return 1;
    return Number(a.slice(3)) - Number(b.slice(3));
  });
  const choices = [['', 'Use current Gemini account'], ...orderedRoutes.map(route => {
    const email = emailForRoute(route);
    const base = email
      ? `${email} (${route})`
      : route === '/app'
        ? 'Default Google account (/app)'
        : `Google account #${Number(route.slice(3)) + 1} (${route})`;
    return [route, route === geminiAccountRoute ? `${base} · Default` : base];
  })];
  const signature = JSON.stringify(choices);
  if (menu.dataset.signature !== signature) {
    menu.replaceChildren(...choices.map(([value, label]) => new Option(label, value)));
    menu.dataset.signature = signature;
  }
  menu.value = pendingAccountRoute;
  const resolvedEmail = saveableEmailForRoute(pendingAccountRoute);
  const labelEmail = pendingAccountRoute ? emailForRoute(pendingAccountRoute) : '';
  const isSaved = pendingAccountRoute === geminiAccountRoute && resolvedEmail === (geminiAccountEmail || null);
  $('saveDefaultAccount').disabled = busy || isSaved;
  $('saveDefaultAccount').textContent = isSaved ? 'Saved as default' : 'Save as default';
  $('openAccountGemini').disabled = busy;
  const tab = tabs.find(item => item.id === selectedTabId);
  const activeEmail = tab ? tabAccount(tab) : '';
  const prefix = activeEmail ? 'Selected tab: ' + activeEmail + '. ' : '';
  const pendingLabel = pendingAccountRoute ? (labelEmail ? `${labelEmail} (${pendingAccountRoute})` : pendingAccountRoute) : 'Use current Gemini account';
  const savedLabel = geminiAccountRoute ? (geminiAccountEmail ? `${geminiAccountEmail} (${geminiAccountRoute})` : geminiAccountRoute) : '';
  $('accountStatus').textContent = !isSaved
    ? `${prefix}Selected ${pendingLabel}. Click "Save as default" to use it for new chats.`
    : geminiAccountRoute
      ? `${prefix}Default for new chats: ${savedLabel}. Existing chats keep their saved account slot.`
      : `${prefix}Choose a Gmail account and click "Save as default" to open Gemini automatically in the background, or keep one Gemini tab open.`;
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
      const route = accountSlot(url);
      if (route && email && knownAccounts.get(route) !== email) {
        knownAccounts.set(route, email);
        void chrome.storage.local.set({ knownGeminiAccounts: Object.fromEntries(knownAccounts) }).catch(() => {});
      }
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
  $('geminiAccount').disabled = busy;
  if (busy) {
    $('saveDefaultAccount').disabled = true;
    $('openAccountGemini').disabled = true;
  } else {
    renderAccounts();
  }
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
  $('useResponse').disabled = !canUseResponse(); renderLegacyBadge();
  renderManagedChats();
}
async function findManagedChatTab() {
  await refreshTabs();
  const managed = await chrome.storage.session?.get(['managedGeminiTabId']);
  return (managed?.managedGeminiTabId ? tabs.find(t => t.id === managed.managedGeminiTabId) : null)
    || tabs.find(t => t.id === selectedTabId)
    || (geminiAccountRoute ? tabs.find(t => accountSlot(t.url) === geminiAccountRoute) : null)
    || tabs[0]
    || null;
}
function renderManagedChats() {
  const list = $('managedChatsList');
  const delAll = $('deleteAllManagedChats');
  $('scanManagedChats').disabled = busy;
  delAll.disabled = busy;
  delAll.hidden = managedChats.length === 0;
  delAll.textContent = confirmDeleteAll ? `Confirm delete all (${managedChats.length})?` : `Delete all (${managedChats.length})`;
  if (!managedChats.length) {
    list.hidden = true;
    list.replaceChildren();
    return;
  }
  list.hidden = false;
  list.replaceChildren(...managedChats.map(item => {
    const li = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = item.title;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'text-button danger-text';
    btn.textContent = 'Delete';
    btn.disabled = busy;
    btn.addEventListener('click', () => void action(async () => {
      const tab = tabs.find(t => t.id === managedChatsTabId) || await findManagedChatTab();
      if (!tab) throw new Error('Open a Gemini tab first.');
      const slot = accountSlot(tab.url);
      if (!item.id || !slot || slot !== managedChatsAccount) throw new Error('Scan this Gemini account again before deleting chats.');
      const conversationUrl = accountUrl(slot) + '/' + item.id;
      const res = await page(tab.id, 'deleteChat', { conversationUrl, title: item.title });
      confirmDeleteAll = false;
      if (res?.deleted || res?.notFound) {
        managedChats = managedChats.filter(c => (item.id ? c.id !== item.id : c.title !== item.title));
      }
      renderManagedChats();
      $('managedChatsStatus').textContent = res?.deleted
        ? `Deleted ${item.title} in Gemini.`
        : `${item.title} was already absent in Gemini.`;
    }));
    li.append(label, btn);
    return li;
  }));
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
  if (blocks.length) $('emptyState').hidden = true; renderLegacyBadge();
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
    target = await chrome.tabs.create({ url: accountUrl(geminiAccountRoute), active: true });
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
  else { const created = await chrome.tabs.create({ url: accountUrl(geminiAccountRoute) }); selectedTabId = created.id; await refreshTabs(); }
}));
$('geminiAccount').addEventListener('change', () => {
  const value = $('geminiAccount').value;
  pendingAccountRoute = /^(?:\/u\/[0-9]+|\/app)$/.test(value) ? value : '';
  renderAccounts();
});
$('saveDefaultAccount').addEventListener('click', () => void action(async () => {
  const matching = tabs.filter(tab => accountSlot(tab.url) === pendingAccountRoute);
  if (pendingAccountRoute) await Promise.all(matching.map(tab => accountChecks.get(tab.id)));
  const resolved = saveableEmailForRoute(pendingAccountRoute);
  geminiAccountRoute = pendingAccountRoute;
  geminiAccountEmail = geminiAccountRoute ? resolved : null;
  if (geminiAccountRoute && geminiAccountEmail) knownAccounts.set(geminiAccountRoute, geminiAccountEmail);
  await chrome.storage.local.set({
    geminiAccountRoute: geminiAccountRoute || null,
    geminiAccountEmail,
    ...(geminiAccountRoute && geminiAccountEmail ? { knownGeminiAccounts: Object.fromEntries(knownAccounts) } : {})
  });
  renderAccounts();
  message('notice', geminiAccountRoute
    ? `Default Gemini account saved: ${geminiAccountEmail ? `${geminiAccountEmail} (${geminiAccountRoute})` : geminiAccountRoute}.`
    : 'Cleared default Gemini account. New chats will use the current Gemini account.');
}));
$('openAccountGemini').addEventListener('click', () => void action(async () => {
  await refreshTabs();
  const route = pendingAccountRoute || geminiAccountRoute;
  const managed = await chrome.storage.session?.get(['managedGeminiTabId']);
  const tab = route
    ? tabs.find(item => item.id === managed?.managedGeminiTabId && accountSlot(item.url) === route) || tabs.find(item => accountSlot(item.url) === route)
    : tabs.find(item => item.id === managed?.managedGeminiTabId) || tabs.find(item => item.id === selectedTabId);
  if (tab) {
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows?.update?.(tab.windowId, { focused: true });
  } else {
    const created = await chrome.tabs.create({ url: accountUrl(route), active: true });
    selectedTabId = created.id;
    await refreshTabs();
  }
}));
$('scanManagedChats').addEventListener('click', () => void action(async () => {
  const tab = await findManagedChatTab();
  if (!tab) throw new Error('Open a Gemini tab first.');
  managedChatsTabId = tab.id;
  confirmDeleteAll = false;
  const res = await page(tab.id, 'listChats');
  managedChatsTabId = tab.id;
  managedChatsAccount = accountSlot(tab.url);
  managedChats = Array.isArray(res?.chats) ? res.chats : [];
  renderManagedChats();
  $('managedChatsStatus').textContent = managedChats.length
    ? `Found ${managedChats.length} [Gemini-Edit] chat(s) in Gemini.`
    : 'No saved [Gemini-Edit] titles found in this Gemini sidebar.';
  const {lastChatRenameFailure} = await chrome.storage.local.get(['lastChatRenameFailure']);
  if (lastChatRenameFailure?.reason) {
    $('managedChatsStatus').textContent += ' Last rename error (' + new Date(lastChatRenameFailure.at).toLocaleString() + '): ' + lastChatRenameFailure.reason;
  }
}));
$('deleteAllManagedChats').addEventListener('click', () => {
  if (!managedChats.length) return;
  if (!confirmDeleteAll) {
    confirmDeleteAll = true;
    renderManagedChats();
    $('managedChatsStatus').textContent = `Click again to permanently delete ${managedChats.length} [Gemini-Edit] chat(s) in Gemini.`;
    return;
  }
  void action(async () => {
    confirmDeleteAll = false;
    const tab = tabs.find(t => t.id === managedChatsTabId) || await findManagedChatTab();
    if (!tab) throw new Error('Open a Gemini tab first.');
    const slot = accountSlot(tab.url);
    const targets = [...managedChats];
    let deletedCount = 0;
    const remaining = [];
    for (const item of targets) {
      if (!item.id || !slot || slot !== managedChatsAccount) throw new Error('Scan this Gemini account again before deleting chats.');
      const conversationUrl = accountUrl(slot) + '/' + item.id;
      try {
        const res = await page(tab.id, 'deleteChat', { conversationUrl, title: item.title });
        if (res?.deleted) deletedCount++;
        else if (!res?.notFound) remaining.push(item);
      } catch {
        remaining.push(item);
      }
    }
    managedChats = remaining;
    renderManagedChats();
    $('managedChatsStatus').textContent = `Deleted ${deletedCount} of ${targets.length} [Gemini-Edit] chats in Gemini.`;
  });
});
$('quietMode').addEventListener('change', () => void action(async () => {
  renderQuietModeHint(); await chrome.storage.local.set({quietMode: $('quietMode').value === 'normal' ? false : $('quietMode').value});
}));
$('modelPreference').addEventListener('change', () => void action(async () => {
  modelPreference = $('modelPreference').value === 'current' ? 'current' : 'neon-high';
  await chrome.storage.local.set({modelPreference});
  $('modelStatus').textContent = modelPreference === 'current' ? 'Using current Gemini model (legacy edits).' : 'Will verify Neon · High for legacy edits; VS Code Chat uses its own model selector.';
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
  const saved = await chrome.storage.local.get(['connection', 'quietMode', 'geminiTabId', 'modelPreference', 'geminiAccountRoute', 'geminiAccountEmail', 'knownGeminiAccounts']);
  geminiAccountRoute = /^(?:\/u\/[0-9]+|\/app)$/.test(saved.geminiAccountRoute || '') ? saved.geminiAccountRoute : '';
  geminiAccountEmail = geminiAccountRoute && typeof saved.geminiAccountEmail==='string' && emailPattern.test(saved.geminiAccountEmail) ? saved.geminiAccountEmail : null;
  if (saved.knownGeminiAccounts && typeof saved.knownGeminiAccounts === 'object') {
    for (const [route, email] of Object.entries(saved.knownGeminiAccounts)) {
      if (/^(?:\/u\/[0-9]+|\/app)$/.test(route) && typeof email === 'string' && email.length <= 254 && emailPattern.test(email)) {
        knownAccounts.set(route, email);
      }
    }
  }
  if (geminiAccountRoute && geminiAccountEmail && !knownAccounts.has(geminiAccountRoute)) {
    knownAccounts.set(geminiAccountRoute, geminiAccountEmail);
  }
  pendingAccountRoute = geminiAccountRoute;
  $('quietMode').value = saved.quietMode === false ? 'normal' : saved.quietMode === 'tab' ? 'tab' : saved.quietMode === 'compact' ? 'compact' : 'mini'; renderQuietModeHint();
  modelPreference = saved.modelPreference === 'current' ? 'current' : 'neon-high';
  $('modelPreference').value = modelPreference;
  $('modelStatus').textContent = modelPreference === 'current' ? 'Using current Gemini model (legacy edits).' : 'Will verify Neon · High for legacy edits; VS Code Chat uses its own model selector.';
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
