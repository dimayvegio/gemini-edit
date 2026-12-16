'use strict';

// DOM-only Send detection. Never use keyboard Enter or a generic submit button.
(function (root) {
  if (root.GeminiEditSendControls) return;
  const BUTTONS = 'button, [role="button"]';
  const SCOPE = 'input-area-v2, input-area, chat-input, message-input, rich-textarea, form, .input-area-container, .input-area, .input-area-v2, .input-area-wrapper, .chat-input, .message-input, .composer, [data-testid="composer"], [data-test-id="composer"]';
  const EXCLUDED = 'user-query, model-response, .user-query-container, .model-response, [data-message-author-role], [role="dialog"], [role="menu"], [role="listbox"], [inert]';
  const sendNames = new Set(['send', 'send message', 'send prompt', 'send request', 'submit prompt', 'gửi', 'gửi tin nhắn', 'gửi lời nhắc', 'gửi câu lệnh', 'gửi yêu cầu', 'gửi thông điệp', 'gửi câu hỏi', 'gửi tới gemini', 'gửi đến gemini', 'send to gemini', 'send message to gemini', 'enviar', 'enviar mensaje', 'envoyer', 'envoyer le message', 'senden', 'nachricht senden', '发送', '发送消息', '送信', '메시지 보내기', '보내기']);
  const stopNames = new Set(['stop', 'stop response', 'stop generating', 'stop generation', 'stop generating response', 'stop generating a response', 'stop answer', 'dừng', 'dừng tạo', 'dừng phản hồi', 'dừng tạo phản hồi', '停止', '停止生成', '生成を停止', '생성 중지']);
  const sendIds = /^(?:send(?:[-_](?:message|prompt|request))?(?:[-_](?:button|btn))?|submit[-_]prompt(?:[-_]button)?)$/i;
  const stopIds = /^(?:stop(?:[-_](?:generating|generation|response))?(?:[-_](?:button|btn))?|cancel[-_]generation(?:[-_]button)?)$/i;
  const unsafeName = /(?:\bstop\b|\bcancel\b|\battach\b|\bupload\b|\bshare\b|\bscroll\b|\bvoice\b|\bmicrophone\b|\brecord\b|\bdictat\w*\b|\bnew chat\b|dừng|hủy|đính kèm|tải lên|chia sẻ|cuộn|giọng nói)/i;
  const normalized = s => String(s || '').normalize('NFC').toLowerCase().trim().replace(/\s+/g, ' ').replace(/\s*\((?:(?:ctrl|cmd|shift|alt)\s*\+\s*)?enter\)$/, '').replace(/[.!:]+$/, '');
  const sendError = (code, message) => Object.assign(new Error(message), {code});

  function visible(el) {
    if (!el?.isConnected || !el.getClientRects().length || el.closest('[aria-hidden="true"], [hidden], [inert]')) return false;
    const style = getComputedStyle(el);
    return style.visibility === 'visible' && style.display !== 'none' && style.opacity !== '0';
  }
  function enabled(el) {
    return visible(el) && !el.matches(':disabled, [disabled]') && !el.closest('[aria-disabled="true"], [data-disabled="true"], .mat-mdc-button-disabled, .mat-button-disabled, .disabled') && getComputedStyle(el).pointerEvents !== 'none';
  }
  function labels(el) {
    const values = ['aria-label', 'title', 'mattooltip', 'data-tooltip', 'data-tooltip-text'].map(name => el.getAttribute(name));
    for (const id of (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)) values.push(el.ownerDocument.getElementById(id)?.textContent);
    return values.map(normalized).filter(Boolean);
  }
  function identifiers(el) {
    return [el.id, el.getAttribute('data-test-id'), el.getAttribute('data-testid'), el.getAttribute('data-test'), ...el.classList].filter(Boolean);
  }
  function icons(el) {
    return [...el.querySelectorAll('mat-icon, [data-mat-icon-name], [data-icon], [fonticon], .material-icons, .material-symbols-outlined')].flatMap(icon => [icon.getAttribute('data-mat-icon-name'), icon.getAttribute('data-icon'), icon.getAttribute('fonticon'), icon.textContent]).map(normalized).filter(Boolean);
  }
  function scoped(editor, el) {
    for (let scope = editor; scope && !['BODY', 'HTML', 'MAIN'].includes(scope.tagName); scope = scope.parentElement) {
      if (scope.matches(SCOPE) && scope.contains(el)) return true;
    }
    return false;
  }
  function controls(doc) { return [...doc.querySelectorAll(BUTTONS)].filter(el => visible(el) && !el.closest(EXCLUDED)); }
  function stop(el, editor) {
    return identifiers(el).some(value => stopIds.test(value)) || el.classList.contains('stop') || labels(el).some(value => stopNames.has(value)) || Boolean(editor && scoped(editor, el) && icons(el).some(value => ['stop', 'stop_circle', 'stop_rounded'].includes(value)));
  }
  function generating(editor, doc = document) {
    return [...doc.querySelectorAll('model-response[aria-busy="true"], [data-message-author-role="model"][aria-busy="true"]')].some(visible) || controls(doc).some(el => stop(el, editor));
  }
  function findSend(editor, doc = document) {
    const candidates = [];
    for (const el of controls(doc)) {
      const name = labels(el), inScope = scoped(editor, el);
      if (stop(el, editor) || name.some(value => unsafeName.test(value))) continue;
      const strong = identifiers(el).some(value => sendIds.test(value)) || name.some(value => sendNames.has(value)) || sendNames.has(normalized(el.textContent));
      const iconOnly = inScope && !name.length && icons(el).some(value => ['send', 'send_rounded', 'send_filled', 'send_message', 'arrow_upward', 'arrow_upward_alt', 'north'].includes(value));
      if (strong || iconOnly) candidates.push({el, priority: inScope ? (strong ? 3 : 2) : 1});
    }
    // A native button may contain a semantic role=button wrapper or vice versa.
    // Collapse only nested recognized controls; unrelated sibling controls remain ambiguous.
    const distinct = candidates.filter(item => !candidates.some(other => other !== item && other.el.matches('button') && !item.el.matches('button') && (other.el.contains(item.el)||item.el.contains(other.el))));
    const priority = Math.max(0, ...distinct.map(item => item.priority));
    const best = distinct.filter(item => item.priority === priority);
    const ready = best.filter(item => enabled(item.el));
    return {button: best.length === 1 && ready.length === 1 ? ready[0].el : null, candidates: best.length, enabled: ready.length, ambiguous: best.length > 1};
  }

  function createSubmitter({composer, draftText, posted, submittedRequests, now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms))}) {
    const same = (actual, expected) => actual.replace(/\n$/, '') === expected.replace(/\n$/, '');
    const marker = id => `[Gemini Edit request: ${id}]`;
    function validate(id, prompt) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id) || typeof prompt !== 'string' || !prompt.startsWith(marker(id)) || new TextEncoder().encode(prompt).length > 2 * 1024 * 1024) throw new Error('Invalid edit request.');
    }
    function readyButton(id, prompt, deadline) {
      validate(id, prompt);
      if (posted(id)) { submittedRequests.add(id); return null; }
      const editor = composer();
      if (!editor || !same(draftText(editor), prompt)) throw sendError('DRAFT_CHANGED', 'The draft changed or was already sent. Insert this request again, or check Gemini for its reply.');
      if (submittedRequests.has(id)) throw sendError('ALREADY_SENT', 'This request was already sent. Check Gemini for its response.');
      if (generating(editor)) throw sendError('SEND_BLOCKED', 'Gemini is still generating.');
      const result = findSend(editor);
      if (now() >= deadline || !result.button) {
        const detail = result.ambiguous ? 'Multiple possible Send buttons were found.' : result.candidates ? 'The matching Send button is not enabled yet.' : 'No recognized Send button was found.';
        throw sendError(result.ambiguous?'SEND_AMBIGUOUS':'SEND_NOT_READY', `${detail} Your draft was kept.`);
      }
      return result.button;
    }
    // This path is synchronous. The caller must obtain fresh authorization
    // AFTER waiting, then recheck the entire draft and button without yielding.
    function submitPrompt(id, prompt, deadline = Infinity) {
      const button = readyButton(id, prompt, deadline);
      if (!button) return {submitted:true, alreadySent:true};
      // Record before the click. An interrupted/uncertain click must never replay.
      submittedRequests.add(id);
      button.click();
      return {submitted: true};
    }
    async function waitForSend(id, prompt, externalDeadline, verifyPage = () => {}) {
      const deadline = Math.min(now() + 8000, Number.isFinite(externalDeadline) ? externalDeadline : Infinity);
      let refreshed = false;
      for (;;) {
        try { verifyPage(); return {ready:true, alreadySent:!readyButton(id, prompt, deadline)}; }
        catch (error) {
          if (error.code !== 'SEND_NOT_READY' || now() >= deadline) throw error;
          // Some controlled composers need an input notification after programmatic insertion.
          // Never modify the existing text, and never simulate Enter.
          if (!refreshed) {
            refreshed = true;
            const editor = composer();
            if (editor && same(draftText(editor), prompt) && !posted(id) && !generating(editor) && now() < deadline) {
              editor.dispatchEvent(new InputEvent('input', {bubbles: true, composed: true, inputType: 'insertText', data: null}));
            }
          }
          await sleep(Math.min(150, Math.max(1, deadline - now())));
        }
      }
    }
    return {submitPrompt, waitForSend};
  }
  root.GeminiEditSendControls = {findSend, generating, createSubmitter};
})(globalThis);
