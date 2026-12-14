'use strict';

// Read public conversation DOM only. Keep exact request boundaries intact.
(function(root) {
  if (root.GeminiEditReplyDOM) return;
  const USER = 'user-query, .user-query-container, [data-message-author-role="user"], [data-message-author="user"], .conversation-turn-user';
  const MODEL = 'model-response, [data-message-author-role="model"], [data-message-author-role="assistant"], [data-message-author="assistant"], .model-response';
  const EXCLUDED = 'nav, [role="dialog"], [role="menu"], [contenteditable="true"], [inert], [hidden], [aria-hidden="true"]';
  const MARKER = /^\s*\[Gemini Edit request:\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]/;
  const clean = value => String(value || '').replace(/[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').replace(/\u00a0/g, ' ');
  const visible = el => Boolean(el?.getClientRects().length && !el.closest(EXCLUDED) && getComputedStyle(el).visibility !== 'hidden');
  function outermost(items) { return items.filter(el => !items.some(other => other !== el && other.contains(el))); }
  function roots(primary, fallback, doc) {
    const strong = [...doc.querySelectorAll(primary)].filter(visible);
    const weak = [...doc.querySelectorAll(fallback)].filter(el => visible(el) && !strong.some(other => other.contains(el) || el.contains(other)));
    return outermost([...strong, ...weak]).sort((a,b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  }
  function users(doc = document) { return roots(USER, '.query-text', doc).filter(el => !el.closest(MODEL)); }
  function responses(doc = document) { return roots(MODEL, 'message-content, .response-content, .model-response-text', doc).filter(el => !el.closest(USER)); }
  function userText(el) {
    const inner = el.matches('.query-text') ? el : el.querySelector('user-query-content .query-text, .query-text');
    // The full prompt often lives inside a collapsed bubble. Do not click it.
    const copy = (inner || el).cloneNode(true);
    for (const chrome of copy.querySelectorAll('button, [role="button"], .cdk-visually-hidden, .sr-only, .visually-hidden, [aria-hidden="true"], prompt-copy-button, prompt-edit-button')) chrome.remove();
    return clean(copy.textContent).trimStart();
  }
  function markerId(el) { return MARKER.exec(userText(el))?.[1] || null; }
  function responseBody(el) {
    for (const selector of ['.presented-response-container message-content .markdown-main-panel', 'message-content .markdown-main-panel', 'message-content .markdown', '.presented-response-container message-content', 'message-content', '.model-response-text', '.response-content']) {
      const found = outermost([...el.querySelectorAll(selector)].filter(visible));
      if (found.length === 1) return found[0];
      if (found.length > 1) return null;
    }
    return el;
  }
  function responseText(el) {
    // Use rendered text to preserve paragraph breaks; do not include toolbar text.
    if (!el) return '';
    return String(el.innerText || el.textContent || '').trim();
  }
  root.GeminiEditReplyDOM = {users, responses, userText, markerId, responseBody, responseText};
})(globalThis);
