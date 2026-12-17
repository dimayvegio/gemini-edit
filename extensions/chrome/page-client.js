'use strict';

(function (root) {
  const { isGeminiUrl } = typeof module !== 'undefined' ? require('./protocol') : root.GeminiEditProtocol;
  function pageError(code, message) { return Object.assign(new Error(message), { code }); }

  function createPageClient(browser, { timeoutMs = 4000, submitTimeoutMs = timeoutMs === 4000 ? 12000 : timeoutMs } = {}) {
    const epochs = new Map();
    const injections = new Map();
    const epoch = (id) => epochs.get(id) || 0;
    const invalidate = (id) => epochs.set(id, epoch(id) + 1);
    function timed(operation, duration = timeoutMs) {
      let timer;
      return Promise.race([
        Promise.resolve().then(operation),
        new Promise((_, reject) => { timer = setTimeout(() => reject(pageError('PAGE_TIMEOUT', 'Gemini’s page connection timed out. Wait for the page to finish loading, then try again.')), duration); })
      ]).finally(() => clearTimeout(timer));
    }
    const getTab = (id) => timed(() => browser.tabs.get(id));
    async function request(tabId, type, data = {}) {
      const captured = epoch(tabId);
      const checkNavigation = () => {
        if (epoch(tabId) !== captured) throw pageError('PAGE_LOADING', 'Gemini reloaded during this operation. Waiting for its new page connection.');
      };
      try {
        const tab = await getTab(tabId);
        checkNavigation();
        if (tab.status === 'loading') throw pageError('PAGE_LOADING', 'Gemini is reloading. Its page connection will recover automatically.');
        if (!isGeminiUrl(tab.url)) throw pageError('WRONG_PAGE', 'The connected tab is no longer on Gemini.');
        // A pre-upgrade adapter's 'submit' could wait another eight seconds
        // before clicking. Never send it that command, even after a reload.
        const payload = { ...data, source: 'gemini-edit', type: type==='submit'?'submitAuthorized':type };
        const sendPhase = type==='submit'||type==='waitForSend';
        if (type === 'uploadFile') payload.deadline = Date.now() + 60000;
        else if (['ensureModel','ensureTool','renameChat','deleteChat','listChats'].includes(type)) payload.deadline = Date.now() + 10000;
        if (sendPhase) payload.deadline = Date.now() + Math.max(1, submitTimeoutMs - Math.min(1500, submitTimeoutMs / 4));
        const send = () => timed(() => browser.tabs.sendMessage(tabId, payload), type === 'uploadFile' ? 65000 : ['ensureModel','ensureTool','renameChat','deleteChat','listChats'].includes(type) ? 12000 : sendPhase ? submitTimeoutMs : timeoutMs);
        let response;
        try { response = await send(); if (response === undefined) throw Error('Receiving end does not exist'); }
        catch (error) {
          checkNavigation();
          // A Send action might already have reached the website. Never replay
          // it on a timeout, navigation, or closed message port.
          const missingReceiver = /receiving end does not exist|could not establish connection/i.test(error.message);
          if (sendPhase || !missingReceiver) throw error;
          if (!injections.has(tabId)) {
            const manifest = browser.runtime?.getManifest?.();
            const prefix = manifest && !(manifest.content_scripts || []).some(c => (c.js || []).includes('gemini-adapter.js')) ? 'gemini-edit/' : '';
            const files = ['send-controls.js', 'reply-dom.js', 'model-picker.js', 'tool-picker.js', 'reply-format.js', 'title-prefix.js', 'delete-chat.js', 'chat-manager.js', 'gemini-adapter.js'].map(file => prefix + file);
            const injection = timed(() => browser.scripting.executeScript({ target: { tabId }, files }));
            injections.set(tabId, injection);
            void injection.finally(() => { if (injections.get(tabId) === injection) injections.delete(tabId); }).catch(() => {});
          }
          await injections.get(tabId);
          checkNavigation();
          response = await send();
        }
        checkNavigation();
        if (!response?.ok) throw pageError(response?.code || 'PAGE_ERROR', response?.error || 'Gemini’s page adapter is unavailable. Wait for the page to load, then try again.');
        return response;
      } catch (error) {
        if (type === 'submit' && ['PAGE_TIMEOUT', 'PAGE_LOADING'].includes(error.code)) {
          throw pageError(error.code, 'Sending was interrupted by a reload or lost connection. Check Gemini before trying again; this extension has not retried Send.');
        }
        throw error;
      }
    }
    return { request, getTab, invalidate };
  }
  root.GeminiEditPageClient = { createPageClient };
  if (typeof module !== 'undefined') module.exports = { createPageClient };
})(globalThis);
