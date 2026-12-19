'use strict';

// All Gemini DOM assumptions live here. No cookies, private endpoints, or page
// JavaScript globals are accessed. This script runs in Chrome's isolated world.
(function () {
  if (globalThis.__geminiEditAdapter) return;
  const dom = GeminiEditReplyDOM;
  const MAX_TEXT = 256 * 1024;
  const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const submittedRequests = new Set();
  const bytes = (text) => new TextEncoder().encode(text).length;
  const marker = (id) => `[Gemini Edit request: ${id}]`;
  const visible = (element) => Boolean(element && element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden' && !element.closest('[aria-hidden="true"]'));
  function text(element) {
    if (!element) return '';
    // innerText adds spurious blank lines for contenteditable DIVs in Chrome.
    // Quill / contenteditable paragraphs represent one line each, including
    // empty paragraphs containing a sentinel BR.
    const serialize = (node) => {
      if (node.nodeType === Node.TEXT_NODE) return node.data;
      if (node.nodeName === 'BR') return '\n';
      if (node.childNodes.length === 1 && node.firstChild.nodeName === 'BR') return '';
      const lines = [];
      let inline = '';
      for (const child of node.childNodes) {
        if (['DIV', 'P', 'LI'].includes(child.nodeName)) {
          if (inline) { lines.push(inline); inline = ''; }
          lines.push(serialize(child));
        } else inline += serialize(child);
      }
      if (inline) lines.push(inline);
      return lines.join('\n');
    };
    return serialize(element).replace(/\u00a0/g, ' ').replace(/\r\n/g, '\n');
  }

  function composer() {
    const selectors = [
      'rich-textarea .ql-editor[contenteditable="true"]',
      'rich-textarea [contenteditable="true"]',
      '[contenteditable="true"][role="textbox"]',
      '.ql-editor[contenteditable="true"]',
      'textarea[placeholder]'
    ];
    for (const selector of selectors) {
      const found = [...document.querySelectorAll(selector)].find((element) => visible(element) && !element.disabled && element.getAttribute('aria-disabled') !== 'true');
      if (found) return found;
    }
    return null;
  }

  function composerStatus() {
    const selectors = [
      'rich-textarea .ql-editor[contenteditable="true"]',
      'rich-textarea [contenteditable="true"]',
      '[contenteditable="true"][role="textbox"]',
      '.ql-editor[contenteditable="true"]',
      'textarea[placeholder]'
    ];
    const viewport = { w: window.innerWidth || 0, h: window.innerHeight || 0 };
    const editor = composer();
    if (editor) return { editor, state: 'ready', hiddenByOverlay: false, viewport };
    const elements = selectors.flatMap(sel => [...document.querySelectorAll(sel)]);
    if (!elements.length) return { editor: null, state: 'missing', hiddenByOverlay: false, viewport };
    if (elements.some(el => visible(el) && !el.closest('[inert]'))) {
      return { editor: null, state: 'disabled', hiddenByOverlay: false, viewport };
    }
    const inert = elements.some(el => Boolean(el.closest('[aria-hidden="true"], [inert]')));
    const blockingOverlay = [...document.querySelectorAll('.mat-drawer-backdrop.mat-drawer-shown, .cdk-overlay-backdrop-showing, [role="dialog"], [role="menu"], mat-sidenav.mat-drawer-opened')].some(visible)
      || (typeof GeminiEditChatManager !== 'undefined' && GeminiEditChatManager.findConversations().length > 0 && elements.some(el => el.closest('[aria-hidden="true"], [inert]') || !el.getClientRects().length));
    if (inert || blockingOverlay) return { editor: null, state: 'overlay', hiddenByOverlay: true, viewport };
    return { editor: null, state: 'zero-rect', hiddenByOverlay: false, viewport };
  }

  function accountEmail() {
    // Read only the visible Google Account control, never cookies or page globals.
    const values = new Map();
    const excluded = 'user-query, model-response, [data-message-author-role], [contenteditable="true"], [role="dialog"], [role="menu"], conversations-list, .conversations-container, [data-test-id="conversation"], [data-test-id="conversation-item"], a[href*="/app/"]';
    const chromeArea = 'nav, [role="navigation"], side-navigation-v2, bard-sidenav, mat-sidenav, header, [role="banner"]';
    for (const control of document.querySelectorAll('[aria-label], [title], img[alt]')) {
      if (!visible(control) || control.closest(excluded)) continue;
      const rawLabels = [control.getAttribute('aria-label'), control.getAttribute('title'), control.matches('img') ? control.getAttribute('alt') : null].filter(Boolean);
      const isAccountControl = rawLabels.some(v => /^(?:Google Account|Tài khoản Google)(?=[:(\s]|$)/i.test(v))
        || (control.matches('a[href]') && /^https:\/\/accounts\.google\.com\/SignOutOptions\b/i.test(control.href))
        || Boolean(control.closest(chromeArea));
      if (!isAccountControl) continue;
      const found = rawLabels.flatMap(v => v.match(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || []);
      const unique = new Set(found.map(a => a.toLowerCase()));
      if (unique.size === 1 && found[0].length <= 254) values.set(found[0].toLowerCase(), found[0]);
    }
    return values.size === 1 ? [...values.values()][0] : null;
  }

  function generating() { return GeminiEditSendControls.generating(composer()); }

  function fillPrompt(requestId, prompt) {
    if (!REQUEST_ID.test(requestId) || typeof prompt !== 'string' || bytes(prompt) > 256 * 1024 || !prompt.startsWith(marker(requestId))) throw new Error('Invalid edit request.');
    if (submittedRequests.has(requestId) || dom.users().some(element => dom.markerId(element) === requestId)) throw new Error('This request was already sent. Use its response, or capture a new edit in VS Code.');
    if (generating()) throw new Error('Gemini is still generating. Wait for it to finish.');
    const editor = composer();
    if (!editor) throw new Error('Cannot find Gemini’s message box. Sign in, open a chat, and try again. Gemini may have changed its page layout.');
    const current = editor instanceof HTMLTextAreaElement ? editor.value : text(editor);
    if (current.trim() && current !== prompt) throw new Error('Gemini’s message box already contains a draft. Send or clear it first; your draft was kept.');
    if (current === prompt) return { url: location.href, alreadyFilled: true };
    editor.focus();
    if (editor instanceof HTMLTextAreaElement) {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(editor, prompt);
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: prompt }));
    } else {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(editor);
      selection.removeAllRanges();
      selection.addRange(range);
      // insertText lets rich text editors observe their normal editing events.
      const inserted = document.execCommand('insertText', false, prompt);
      if (!inserted) {
        editor.textContent = prompt;
        editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: prompt }));
      }
    }
    const result = editor instanceof HTMLTextAreaElement ? editor.value : text(editor);
    if (result.replace(/\n$/, '') !== prompt.replace(/\n$/, '')) throw new Error('Gemini did not accept the complete prompt. Check the message box before sending.');
    return { url: location.href, alreadyFilled: false };
  }

  const { submitPrompt, waitForSend } = GeminiEditSendControls.createSubmitter({
    composer,
    draftText: editor => editor instanceof HTMLTextAreaElement ? editor.value : text(editor),
    posted: id => dom.users().some(element => dom.markerId(element) === id),
    submittedRequests
  });

  const assertTool = message => {
    if (message.toolPreference !== undefined) GeminiEditToolPicker.assertSelected({composer, preference:message.toolPreference});
  };
  const reportCard = 'research-report, deep-research-report, [data-testid="research-report"], [data-test-id="research-report"]';
  const reportSelector = reportCard + ', [data-research-state], [data-research-status]';
  const imageCard = 'generated-image, image-generation-result, [data-testid="generated-image"], [data-test-id="generated-image"]';
  function presented(node) {
    return visible(node) && !node.closest('[hidden], [aria-hidden="true"], [inert], thinking-panel, model-thoughts, .thoughts-container, .sr-only, .cdk-visually-hidden')
      && (!node.checkVisibility || node.checkVisibility({opacityProperty:true, visibilityProperty:true}));
  }
  function reportContent(report) {
    // Ignore the title, status and controls of an otherwise empty shell.
    // A generic state marker must also identify an actual report/document.
    const content = reportCard + ', article, [role="document"]';
    const skip = 'button, [role="button"], [role="status"], [role="alert"], [role="heading"], h1, h2, h3, h4, h5, h6, a, [role="link"], mat-icon, svg, response-footer, response-actions';
    const walker = report.ownerDocument.createTreeWalker(report, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (node.data.trim() && parent.closest(content) && !parent.closest(skip) && presented(parent)) return true;
    }
    return false;
  }
  function imageComplete(card) {
    // Gemini can retain a decoded thumbnail while generating, or when the
    // native tool reports a failure. Never accept it as the final image.
    const states = ['data-image-state','data-image-status','data-generation-state','data-generation-status','data-state','data-status'];
    const unfinished = el => states.some(name => {
      const value = el.getAttribute(name)?.trim();
      return value && !/^(?:ready|complete|completed|finished|loaded|success|succeeded|done)$/i.test(value);
    });
    if (unfinished(card) || [...card.querySelectorAll('[role="alert"]')].some(presented)) return false;
    const images = card.matches('img') ? [card] : [...card.querySelectorAll('img')];
    return images.some(image => {
      if (!presented(image) || unfinished(image) || !image.complete || !image.naturalWidth || !image.naturalHeight ||
          image.closest('.placeholder, .image-placeholder, .skeleton, [data-placeholder="true"], [role="presentation"], [role="none"]')) return false;
      const {width, height} = image.getBoundingClientRect();
      return width > 0 && height > 0;
    });
  }
  function researchStatus(response, reports) {
    // The plan can have headings, paragraphs, a Copy action and even an
    // article. An approval action anywhere in this turn vetoes completion;
    // never press Start research or modify the plan.
    const normalize = text => (text || '').normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
    const visibleInTurn = selector => [...response.querySelectorAll(selector)].filter(presented);
    const actions = visibleInTurn('button, a, [role="button"], [role="link"]');
    const labels = el => [el.getAttribute('aria-label'), el.getAttribute('title'), el.innerText].map(normalize);
    const cards = visibleInTurn(reportSelector);
    if (response.matches(reportSelector)) cards.push(response);
    const cardStates = card => ['data-research-state','data-research-status','data-state','data-status']
      .map(key => normalize(card.getAttribute(key)).replace(/[ _]+/g,'-')).filter(Boolean);
    const states = cards.flatMap(cardStates);
    const alerts = visibleInTurn('[role="alert"], [role="status"]').flatMap(labels);
    if (states.some(value => /^(blocked|restricted|denied|unavailable|quota-exceeded|limit-reached)$/.test(value)) ||
        alerts.some(value => /^(?:deep research (?:is )?(?:blocked|unavailable)|research limit reached|đã đạt giới hạn nghiên cứu)\b/.test(value))) return 'blocked';
    if (states.some(value => /^(failed|error|aborted|cancelled|canceled)$/.test(value)) ||
        alerts.some(value => /^(?:(?:deep )?research (?:failed|cancelled|canceled)|nghiên cứu (?:không thành công|đã bị huỷ|đã bị hủy))/.test(value))) return 'failed';
    const planAction = /^(?:start (?:deep )?research|(?:edit|review|approve|confirm) (?:the )?(?:research )?plan|bắt đầu nghiên cứu|(?:chỉnh sửa|xem xét|phê duyệt|xác nhận) kế hoạch(?: nghiên cứu)?)$/;
    const planStatus = /^(?:research plan|draft|planning|(?:waiting for|awaiting|pending) (?:your )?approval|kế hoạch nghiên cứu|chờ phê duyệt)(?:[.:… ]|$)/;
    if (states.some(value => /(?:plan|draft|approval|confirmation)/.test(value)) ||
        alerts.some(value => planStatus.test(value) || planAction.test(value)) ||
        actions.some(el => labels(el).some(value => planAction.test(value)))) return 'planning';
    // Unrecognized and in-progress states cannot be promoted by an inner
    // heading, nested "completed" marker, or a stale Open report link.
    if (states.some(value => /^(running|in-progress|researching|generating)$/.test(value))) return 'running';
    if (states.some(value => !/^(completed|complete|finished)$/.test(value))) return 'unknown';
    for (const report of reports) {
      if (report.getAttribute('aria-busy') === 'true') continue;
      // An empty shell or a completed marker elsewhere in the same turn is
      // not evidence that this specific report has been presented.
      if (cardStates(report).length && reportContent(report)) return 'completed';
      // Ordinary links in the model's prose are not native report actions.
      if (report.matches(reportCard) && actions.some(action => report.contains(action) && action.matches('button, [role="button"]') &&
          !action.closest('a, pre, [disabled], [aria-disabled="true"], [data-disabled="true"]') && !action.matches(':disabled') &&
          labels(action).some(value => /^(?:(?:view|open) (?:research )?report|(?:mở|xem) báo cáo(?: nghiên cứu)?)$/.test(value)))) return 'completed';
    }
    return 'unknown';
  }
  function readyArtifacts(parts, response) {
    const within = selector => parts.flatMap(part => [
      ...(part.matches(selector) ? [part] : []), ...part.querySelectorAll(selector)
    ]).filter(presented);
    const images = within(imageCard);
    const researchState = researchStatus(response, within(reportSelector));
    return {
      imageReady: images.length > 0 && images.every(imageComplete),
      hasWidget: within(dom.widgetSelector).length > 0,
      researchReady: researchState === 'completed', researchState
    };
  }

  const after = (node, other) => Boolean(node.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING);
  const switchedJsonBlocks = new WeakSet();
  const JSON_TREE_KEYS = /\b(?:summary|edits|patches|commands|readFiles|readDependencies|readLines|searchCode|getSymbols|findReferences|gitInfo|runCommand|runTests)\s*:/i;
  function isJsonTreeContainer(el) {
    if (!el || !presented(el) || el.closest('response-footer, .response-footer, ' + dom.widgetSelector)) return false;
    const trees = [
      ...(el.matches('[role="treegrid"], [role="tree"]') ? [el] : []),
      ...el.querySelectorAll('[role="treegrid"], [role="tree"]')
    ].filter(node => presented(node) && !node.closest('response-footer, .response-footer'));
    return trees.some(tree => {
      const txt = tree.textContent || '';
      return txt.includes('{') && JSON_TREE_KEYS.test(txt);
    });
  }
  function extractHiddenJsonFromCodeBlock(container) {
    if (!container) return null;
    const candidates = [container, ...container.querySelectorAll('[data-code], pre, code')];
    for (const el of candidates) {
      const raw = (el.getAttribute?.('data-code') || el.textContent || '').trim();
      if (!raw.startsWith('{') || !raw.endsWith('}')) continue;
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return raw;
      } catch {}
    }
    return null;
  }
  function trySwitchJsonViewerToCode(container) {
    if (!container || switchedJsonBlocks.has(container)) return false;
    const controls = [...container.querySelectorAll('button, [role="button"], [role="tab"]')].filter(
      el => presented(el) &&
        !el.closest('[role="treegrid"], [role="tree"], response-footer, .response-footer, nav, [role="dialog"]') &&
        !el.matches(':disabled, [aria-disabled="true"], [aria-pressed="true"], [aria-selected="true"]')
    );
    const matches = controls.filter(el => {
      const label = (el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('mattooltip') || el.innerText || el.textContent || '').trim();
      if (!label || /(?:copy|sao chép)/i.test(label)) return false;
      return /\b(?:raw|raw json|code view|view code|show code|plain ?text|source|xem mã|chế độ mã|mã nguồn)\b|^(?:code|text|mã|văn bản)$/i.test(label);
    });
    if (matches.length !== 1) return false;
    switchedJsonBlocks.add(container);
    matches[0].click();
    return true;
  }

  function replyFor(requestId = null, exact = false, collectMetrics = false) {
    if (requestId !== null && !REQUEST_ID.test(requestId)) throw new Error('Invalid request ID.');
    const users = dom.users();
    const matching = requestId === null ? [] : users.filter(element => dom.markerId(element) === requestId);
    const anchor = requestId === null ? users.at(-1) : exact ? (matching.length === 1 ? matching[0] : null) : matching.at(-1);
    const busy = generating();
    if (!anchor) {
      if (exact && matching.length > 1) return { found: false, busy, blocks: [], message: 'Multiple matching request markers are visible. Open the original Gemini chat before importing.' };
      if (exact && requestId && !matching.length) return { found: false, busy, blocks: [], message: 'Waiting for the exact request marker in the original Gemini tab. Check that its conversation is open.' };
      const editor = composer();
      const draft = editor instanceof HTMLTextAreaElement ? editor.value : text(editor);
      const prepared = requestId !== null && draft.includes(marker(requestId));
      const canRestore = Boolean(requestId && editor && !draft.trim());
      return { found: false, busy, blocks: [], canRestore,
        message: !editor ? 'Gemini’s chat is still loading or needs sign-in. Waiting for its message box.' : prepared ? 'Prompt ready. Send it in Gemini to begin.' : canRestore ? 'This request is not in the loaded chat. Refreshing may have cleared its unsent draft. Use Restore prompt, or open the original conversation if you already sent it.' : requestId === null ? 'Ask Gemini for code in this chat. Replacement code will appear here when it finishes.' : 'This request is not in the loaded chat. Your current Gemini draft has been kept.' };
    }
    const matched = exact && requestId !== null ? { exact: true, anchorId: requestId, url: location.href } : {};
    const nextRequest = users.find((element) => after(anchor, element) && (exact || dom.markerId(element)));
    const latestUser = exact ? anchor : users.filter((element) => (element === anchor || after(anchor, element)) && (!nextRequest || after(element, nextRequest))).at(-1);
    const turn = exact ? anchor.closest('.conversation-container') : null;
    const candidates = dom.responses().filter(element => after(latestUser, element) && (!nextRequest || after(element, nextRequest)));
    const scoped = turn ? candidates.filter(element => turn.contains(element)) : [];
    const matchingResponses = scoped.length ? scoped : candidates;
    if (exact && matchingResponses.length > 1) return { found: false, busy, blocks: [], ...matched, message: 'Multiple response containers match this request. Waiting for a unique presented answer.' };
    const response = matchingResponses.at(-1);
    if (!response) return { found: false, busy, blocks: [], ...matched, message: 'Request found. Waiting for its response container.' };
    const completion = dom.completion(response);
    if (busy || completion === 'streaming') {
      let partialText = '';
      if (exact && typeof GeminiEditReplyFormat !== 'undefined') {
        try {
          const md = dom.responseParts(response).map(GeminiEditReplyFormat.toMarkdown).filter(Boolean).join('\n\n');
          if (md) {
            if (bytes(md) <= MAX_TEXT) partialText = md;
            else {
              let end = Math.min(md.length, MAX_TEXT);
              while (end > 0 && bytes(md.slice(0, end)) > MAX_TEXT) end = Math.floor(end * 0.8);
              partialText = md.slice(0, end);
            }
          }
        } catch { partialText = ''; }
      }
      return { found: true, busy: true, completion:'streaming', blocks: [], ...matched, ...(partialText ? { partialText } : {}), message: 'Gemini is generating. The full answer will be collected when it finishes.' };
    }
    // Read only the presented answer, not accessibility headings or hidden drafts.
    const parts = dom.responseParts(response);
    if(exact&&collectMetrics&&completion==='finished'){
      for(const part of parts){
        const card=part.matches(dom.widgetSelector)?part:part.querySelector(dom.widgetSelector);
        if(card&&presented(card))GeminiEditReplyFormat.readWind(card);
      }
    }
    if (!parts.length) return { found: false, busy, blocks: [], ...matched, message: 'Waiting for a unique visible response body.' };
    const combined = parts.flatMap(part => [
      ...(part.matches('pre') ? [part] : []), ...part.querySelectorAll('pre')
    ].filter(el => presented(el) && !el.closest('response-footer, .response-footer, ' + dom.widgetSelector)));
    const blocks = [];
    let total = 0;
    for (const pre of combined) {
      const source = GeminiEditReplyFormat.codeSource(pre);
      if (!source) continue;
      const size = bytes(source.text);
      total += size;
      const oversized = size > MAX_TEXT || total > 1024 * 1024;
      blocks.push({index: blocks.length, language: source.language, text: oversized ? '' : source.text, oversized, size});
      if (blocks.length === 20) break;
    }
    const blockContainers = parts
      .flatMap(part => [...(part.matches('code-block, .code-block') ? [part] : []), ...part.querySelectorAll('code-block, .code-block')])
      .filter((el, idx, arr) =>
        arr.indexOf(el) === idx &&
        presented(el) &&
        !el.closest('response-footer, .response-footer, ' + dom.widgetSelector) &&
        !combined.some(pre => el.contains(pre))
      );
    let hasCollapsedJsonViewer = false;
    for (const container of blockContainers) {
      if (!isJsonTreeContainer(container)) continue;
      const rawJson = extractHiddenJsonFromCodeBlock(container);
      if (rawJson) {
        const size = bytes(rawJson);
        total += size;
        const oversized = size > MAX_TEXT || total > 1024 * 1024;
        if (blocks.length < 20) {
          blocks.push({ index: blocks.length, language: 'json', text: oversized ? '' : rawJson, oversized, size });
        }
      } else if (exact && completion === 'finished' && trySwitchJsonViewerToCode(container)) {
        return { found: true, busy: true, completion: 'streaming', blocks: [], ...matched, message: 'Switching Gemini JSON viewer to raw code view.' };
      } else {
        hasCollapsedJsonViewer = true;
      }
    }
    if (!blocks.length && parts.some(isJsonTreeContainer)) hasCollapsedJsonViewer = true;
    const preceding = users.filter((element) => element === latestUser || after(element, latestUser));
    const anchorId = exact ? requestId : preceding.map(dom.markerId).filter(Boolean).at(-1) || null;
    // Identifies the response across reloads, so already-reviewed code is not
    // offered again while a genuinely new turn (even identical code) is.
    let hash = 2166136261;
    const responseText = exact ? parts.map(GeminiEditReplyFormat.toMarkdown).filter(Boolean).join('\n\n') : '';
    const textOversized = bytes(responseText) > MAX_TEXT;
    const identity = dom.userText(latestUser) + '\n' + blocks.map((block) => `${block.index}:${block.size}:${block.text}`).join('\n') + (exact ? '\n' + responseText : '');
    for (let index = 0; index < identity.length; index++) hash = Math.imul(hash ^ identity.charCodeAt(index), 16777619);
    const responseKey = `${users.indexOf(latestUser)}:${identity.length}:${hash >>> 0}`;
    return { found: true, busy: false, completion, blocks, url: location.href, anchorId, responseKey,
      ...(exact ? { exact: true, ...readyArtifacts(parts, response), ...(hasCollapsedJsonViewer ? { hasCollapsedJsonViewer: true } : {}), markdownState: dom.markdownState(responseText), text: textOversized ? '' : responseText, textOversized } : {}),
      message: exact && responseText ? 'Matching answer found.' : blocks.length ? 'Choose the replacement code to review in VS Code.' : 'No fenced code block found. Ask Gemini to return the complete replacement in one code block.' };
  }

  // Notify the worker when a pending answer changes, even in a hidden tab.
  // The worker still reads and verifies the exact turn before accepting it.
  let watch,until=0,lastNotice=0;
  function watchAnswer(result){
    if(result.found&&!result.busy&&result.completion==='finished'&&result.markdownState!=='partial'){
      watch?.disconnect();watch=null;return;
    }
    until=Date.now()+15000;
    if(watch||!chrome.runtime.sendMessage)return;
    watch=new MutationObserver(()=>{
      const now=Date.now();
      if(now>until||!chrome.runtime.id){watch.disconnect();watch=null;return;}
      if(now-lastNotice<500)return;
      lastNotice=now;
      void chrome.runtime.sendMessage({source:'gemini-edit-answer',type:'changed'}).catch(()=>{});
    });
    watch.observe(document.body,{subtree:true,childList:true,characterData:true});
  }
  async function selectTasks(guard=()=>{}){
    function pair(){
      const controls=[...document.querySelectorAll('button,[role="button"],[role="tab"],[role="radio"]')]
        .filter(n=>visible(n)&&!n.closest('nav,aside,[role="dialog"],model-response,user-query'));
      const named=re=>controls.filter(n=>re.test((n.innerText||n.getAttribute('aria-label')||'').trim()));
      const tasks=named(/^(tasks|nhiệm vụ)$/i), chats=named(/^(chats?|conversation|cuộc trò chuyện)$/i);
      if(tasks.length!==1||chats.length!==1||!tasks[0].parentElement.parentElement?.contains(chats[0]))return;
      return [tasks[0],chats[0]];
    }
    function selected([task,chat]){
      for(const key of ['aria-selected','aria-pressed','aria-checked'])
        if(task.hasAttribute(key))return task.getAttribute(key)==='true';
      const active=n=>/(^|[-_ ])(selected|active|checked)($|[-_ ])/.test(n.className);
      return active(task)&&!active(chat);
    }
    let clicked=false;
    for(let i=0;i<25;i++){
      guard();
      const buttons=pair();
      if(buttons&&selected(buttons))return {selected:true};
      if(buttons&&!clicked&&!buttons[0].matches(':disabled,[aria-disabled="true"]')){
        buttons[0].click();clicked=true;
      }
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    throw Error((clicked?'Chưa xác nhận được lựa chọn Nhiệm vụ.':'Không tìm thấy cặp nút Cuộc trò chuyện / Nhiệm vụ.')+' Kiểm tra Gemini Web hoặc tắt geminiEdit.preferTasks.');
  }
  let uploadReceipt=null;
  const uploadError=msg=>Object.assign(Error(msg),{code:'UPLOAD_FAILED'});
  function attachments(){
    const selector='uploader-file-preview, file-preview, .file-chip, .attachment-chip, [data-test-id*="file-preview"], [data-testid*="file-preview"]';
    return [...document.querySelectorAll(selector)].filter(el=>visible(el) &&
      !el.closest('user-query, model-response, nav, [role="navigation"], [role="menu"]') &&
      !el.parentElement?.closest(selector));
  }
  function matchingPreview(name){
    const chips=attachments();
    if(!chips.length)return null;
    const el=chips[0];
    if(chips.length!==1)throw uploadError('Unexpected attachments. Remove other files before retrying.');
    const failed='[aria-invalid="true"],[data-state="error"],.upload-error,[role="alert"]';
    if(el.matches(failed)||el.querySelector(failed))throw uploadError('Gemini reported an upload error.');
    const pending='[aria-busy="true"],[role="progressbar"],progress,mat-spinner,mat-progress-spinner,[data-state="uploading"]';
    if(el.matches(pending)||el.querySelector(pending))return null;
    const nodes=[el,...el.querySelectorAll('[aria-label],[title],[data-file-name],span')];
    const names=nodes.map(node=>node.getAttribute('data-file-name')).filter(Boolean);
    const matches=value=>{
      const label=value?.trim().replace(/\s+\.zip(?=$|\s|[·•(])/i,'.zip');
      if(!label?.startsWith(name))return false;
      const rest=label.slice(name.length);
      return !rest || /^(?:\s+|[·•(])[\s·•(]*\d+(?:[.,]\d+)?\s*(?:bytes?|[kmgt]?i?b)\s*\)?$/i.test(rest);
    };
    // A filename fragment in a child span cannot override a conflicting name.
    const labels=nodes.flatMap(node=>[node.getAttribute('title'),node.getAttribute('aria-label')]);
    const ok=names.length ? names.every(value=>value.trim()===name)
      : matches(el.textContent) || labels.some(matches);
    if(!ok)throw uploadError('Unexpected attachment. Check the uploaded filename before retrying.');
    return el;
  }
  function verifyAttachment(message){
    const name=message.attachmentName;
    if(!name){
      if(attachments().length)throw uploadError('Remove unrelated attachments before sending.');
      return;
    }
    const receipt=uploadReceipt;
    if(!receipt || receipt.id!==message.requestId || receipt.name!==name)
      throw uploadError('ZIP is missing or changed. Retry the upload.');
    const chip=matchingPreview(name);
    const unique=/^[0-9a-f-]{36}$/i.test(receipt.id) && name.endsWith('-'+receipt.id+'.zip');
    if(!chip || (chip!==receipt.chip && !unique) ||
       (receipt.fileId && receipt.fileId!==chip.getAttribute('data-file-id')))
      throw uploadError('ZIP is missing or changed. Retry the upload.');
    receipt.chip=chip;
    receipt.fileId ||= chip.getAttribute('data-file-id');
  }
  async function uploadFile({ requestId, verify=()=>{}, name, mimeType = 'application/zip', base64, deadline = Date.now() + 60000 } = {}) {
    if (typeof name !== 'string' || !name.trim() || name.length > 160 || /[\\/\x00-\x1f\x7f]/.test(name)) {
      throw Object.assign(new Error('Invalid upload file name.'), { code: 'UPLOAD_FAILED' });
    }
    if (typeof base64 !== 'string' || !base64 || base64.length > 6 * 1024 * 1024) {
      throw Object.assign(new Error('Invalid upload file payload.'), { code: 'UPLOAD_FAILED' });
    }
    const editor = composer();
    if (!editor) throw Object.assign(new Error('Cannot find Gemini’s message box before uploading file.'), { code: 'UPLOAD_FAILED' });
    const attachmentPresent=()=>{
      verify();
      const chip=matchingPreview(name);
      if(!chip)return false;
      uploadReceipt={id:requestId,name,chip,fileId:chip.getAttribute('data-file-id')};
      return true;
    };
    if(attachments().length){
      if(!requestId)throw uploadError('Remove existing attachments before uploading.');
      verifyAttachment({requestId,attachmentName:name});
      return {uploaded:true,alreadyAttached:true,name};
    }
    uploadReceipt=null;
    verify();
    const bin = atob(base64);
    const bytesOut = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytesOut[i] = bin.charCodeAt(i);
    const file = new File([bytesOut], name, { type: mimeType || 'application/zip' });
    const dt = new DataTransfer();
    dt.items.add(file);

    const until = Math.min(deadline, Date.now() + 60000);
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const checkUntil = async (limit) => {
      while (Date.now() < limit || (Date.now()<until && attachments().length)) {
        if (attachmentPresent()) return true;
        await wait(120);
      }
      return attachmentPresent();
    };

    const inputs = [...document.querySelectorAll('input[type="file"]')]
      .filter(el => !el.disabled && !el.closest('nav, [role="dialog"], user-query, model-response'));
    if (inputs.length) {
      const targetInput = inputs.find(el => !el.accept || el.accept.includes('zip') || el.accept.includes('*')) || inputs[0];
      targetInput.files = dt.files;
      targetInput.dispatchEvent(new Event('input', { bubbles: true }));
      targetInput.dispatchEvent(new Event('change', { bubbles: true }));
      if (await checkUntil(Math.min(until, Date.now() + 3000))) return { uploaded: true, name };
    }

    if (attachmentPresent()) return { uploaded: true, name };
    if(attachments().length)throw uploadError('Upload still pending.');
    const dropTarget = editor.closest('input-area-v2, .input-area-container, form') || editor;
    for (const type of ['dragenter', 'dragover', 'drop']) {
      try {
        dropTarget.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
      } catch {}
    }
    if (await checkUntil(Math.min(until, Date.now() + 2000))) return { uploaded: true, name };

    if (attachmentPresent()) return { uploaded: true, name };
    try {
      editor.focus();
      editor.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
    } catch {}
    if (await checkUntil(Math.min(until, Date.now() + 2000))) return { uploaded: true, name };

    if (attachmentPresent()) return { uploaded: true, name };
    // Fallback: click composer "+" / Upload button if Gemini only mounts input[type="file"] lazily (never click menu items).
    const area = editor.closest('input-area-v2, .input-area-container, form') || editor.closest('rich-textarea')?.parentElement || editor.parentElement || editor;
    const uploadBtn = [...area.querySelectorAll('button, [role="button"]')]
      .find(el => visible(el) && !el.closest('nav, [role="dialog"], user-query, model-response') && !el.matches(':disabled,[aria-disabled="true"],.send-button') && (
        el.matches('[data-test-id*="upload"], [data-testid*="upload"]') ||
        /^(?:upload|add files?|attach|open upload file menu|tải tệp.*|thêm tệp|đính kèm|mở trình đơn tải tệp.*|\+)$/i.test(((el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '').trim()))
      ));
    if (uploadBtn) {
      uploadBtn.click();
      await wait(250);
      const lazyInputs = [...document.querySelectorAll('input[type="file"]')]
        .filter(el => !el.disabled && !el.closest('nav, [role="dialog"], user-query, model-response'));
      if (lazyInputs.length) {
        const targetInput = lazyInputs.find(el => !el.accept || el.accept.includes('zip') || el.accept.includes('*')) || lazyInputs[0];
        targetInput.files = dt.files;
        targetInput.dispatchEvent(new Event('input', { bubbles: true }));
        targetInput.dispatchEvent(new Event('change', { bubbles: true }));
      }
      const openMenu = [...document.querySelectorAll('[role="menu"]')].find(el => visible(el));
      if (openMenu) {
        for (const type of ['keydown', 'keyup']) {
          openMenu.dispatchEvent(new KeyboardEvent(type, { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));
          document.dispatchEvent(new KeyboardEvent(type, { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));
        }
      }
    }
    if (await checkUntil(until)) return { uploaded: true, name };
    throw Object.assign(new Error('Could not verify file upload in Gemini. Attach ' + name + ' manually or check Gemini UI.'), { code: 'UPLOAD_FAILED' });
  }
  const api = { selectTasks, uploadFile, composer, draftText: () => { const editor = composer(); return editor instanceof HTMLTextAreaElement ? editor.value : text(editor); }, generating, fillPrompt, submitPrompt, replyFor };
  function assertSession(message) {
    if (message.expectedUrl === undefined) return;
    const u = new URL(location.href);
    const route = u.origin + u.pathname.replace(/\/$/, '');
    const observedEmail = accountEmail();
    if (message.expectedAccountEmail && observedEmail && observedEmail.toLowerCase() !== message.expectedAccountEmail.toLowerCase()) {
      throw Object.assign(new Error('The selected Google account could not be verified. Open Gemini and select the correct account before retrying.'), {code:'ACCOUNT_CHANGED'});
    }
    const accountSlot = /^\/u\/(\d+)\//.exec(u.pathname)?.[1];
    if (u.searchParams.getAll('authuser').some(value => value !== accountSlot) || route !== message.expectedUrl || (message.freshChat && dom.users().length)) {
      throw Object.assign(new Error('Gemini conversation changed. Start a new chat or recover the original conversation before sending.'), {code:'SESSION_CHANGED'});
    }
  }
  globalThis.__geminiEditAdapter = api;
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id || !message || message.source !== 'gemini-edit') return;
    try {
      let result;
      switch (message.type) {
        case 'ping': {
          const draft=api.draftText(), users=dom.users(), status=composerStatus();
          const valid=REQUEST_ID.test(message.requestId||'');
          result={url:location.href,accountEmail:accountEmail(),composerFound:Boolean(status.editor),composerHiddenByOverlay:status.hiddenByOverlay,composerState:status.state,viewport:status.viewport,busy:generating(),hasDraft:Boolean(draft.trim()),hasConversation:Boolean(users.length),
            hidden:document.hidden,visibilityState:document.visibilityState,
            draftMatches:valid&&typeof message.prompt==='string'&&draft.replace(/\n$/,'')===message.prompt.replace(/\n$/,''),
            posted:valid&&(submittedRequests.has(message.requestId)||users.some(el=>dom.markerId(el)===message.requestId))};
          break;
        }
        case 'dismissSidebar':
          void GeminiEditChatManager.dismissOverlays({closeSidebar:true,deadline:Math.min(Date.now()+3000,Number.isFinite(message.deadline)?message.deadline:Infinity)}).then(value=>sendResponse({ok:true,...value}),error=>sendResponse({ok:false,error:error.message,code:error.code}));
          return true;
        case 'account': result = { url: location.href, email: accountEmail() }; break;
        case 'prepare': assertSession(message); assertTool(message); result = fillPrompt(message.requestId, message.prompt); break;
        case 'verifyUpload':
          assertSession(message);
          verifyAttachment(message);
          result={verified:true};
          break;
        case 'uploadFile':
          assertSession(message);
          void uploadFile({
            requestId: message.requestId,
            verify: ()=>{
              assertSession(message);
              if(api.draftText().replace(/\n$/,'')!==message.prompt?.replace(/\n$/,''))throw uploadError('Upload draft changed.');
            },
            name: message.name,
            mimeType: message.mimeType,
            base64: message.base64,
            deadline: Math.min(Date.now() + 60000, Number.isFinite(message.deadline) ? message.deadline : Infinity)
          }).then(value => sendResponse({ ok: true, ...value }), error => sendResponse({ ok: false, error: error.message, code: error.code }));
          return true;
        case 'selectTasks':
          void selectTasks(()=>assertSession(message)).then(value=>sendResponse({ok:true,...value}),error=>sendResponse({ok:false,error:error.message}));
          return true;
        case 'ensureModel':
          void GeminiEditModelPicker.ensure({composer,generating,preference:message.preference??'neon-high',modelSpec:message.modelSpec||null,deadline:Math.min(Date.now()+9000,Number.isFinite(message.deadline)?message.deadline:Infinity)}).then(value=>sendResponse({ok:true,...value}),error=>sendResponse({ok:false,error:error.message,code:error.code}));
          return true;
        case 'ensureTool':
          assertSession(message);
          void GeminiEditToolPicker.ensure({composer,generating,preference:message.preference,guard:()=>assertSession(message),deadline:Math.min(Date.now()+9000,Number.isFinite(message.deadline)?message.deadline:Infinity)}).then(value=>sendResponse({ok:true,...value}),error=>sendResponse({ok:false,error:error.message,code:error.code}));
          return true;
        case 'waitForSend':
          void waitForSend(message.requestId, message.prompt, message.deadline, () => {assertSession(message);assertTool(message);verifyAttachment(message);}).then(
            (value) => sendResponse({ ok: true, ...value }),
            (error) => sendResponse({ ok: false, error: error.message, code: error.code })
          );
          return true;
        case 'submitAuthorized': {
          // No waits or input nudges here. Delayed messages and legacy workers
          // must never get a fresh deadline from the content script.
          const now=Date.now();
          if(!Number.isSafeInteger(message.clickBy)||message.clickBy<=now||message.clickBy>now+1000){
            throw Object.assign(Error('Send approval expired. Your draft was kept.'),{code:'SEND_EXPIRED'});
          }
          assertSession(message);
          assertTool(message);
          verifyAttachment(message);
          result=submitPrompt(message.requestId,message.prompt,message.clickBy);
          break;
        }
        case 'reply': result = replyFor(message.requestId); break;
        case 'exactReply':
          result={...replyFor(message.requestId,true,message.collectMetrics===true),hidden:document.hidden,visibilityState:document.visibilityState};
          watchAnswer(result);
          break;
        case 'latest': result = replyFor(); break;
        case 'listChats':
          void GeminiEditChatManager.listManagedChats({deadline:Math.min(Date.now()+9000,Number.isFinite(message.deadline)?message.deadline:Infinity)}).then(value=>sendResponse({ok:true,...value}),error=>sendResponse({ok:false,error:error.message,code:error.code}));
          return true;
        case 'renameChat':
          void GeminiEditChatManager.renameChat({waitForWindow:message.waitForWindow===true,prefixExisting:message.prefixExisting===true,fallbackTitle:typeof message.fallbackTitle==='string'?message.fallbackTitle:'',conversationUrl:message.conversationUrl,title:message.title,deadline:Math.min(Date.now()+9000,Number.isFinite(message.deadline)?message.deadline:Infinity)}).then(value=>sendResponse({ok:true,...value}),error=>sendResponse({ok:false,error:error.message,code:error.code}));
          return true;
        case 'deleteChat':
          void GeminiEditChatManager.deleteChat({waitForWindow:message.waitForWindow===true,conversationUrl:message.conversationUrl,title:message.title,deadline:Math.min(Date.now()+9000,Number.isFinite(message.deadline)?message.deadline:Infinity)}).then(value=>sendResponse({ok:true,...value}),error=>sendResponse({ok:false,error:error.message,code:error.code}));
          return true;
        default: throw new Error('Unknown Gemini Edit command.');
      }
      sendResponse({ ok: true, ...result });
    } catch (error) { sendResponse({ ok: false, error: error.message, code: error.code }); }
  });
})();
