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
    // Capture the entire presented answer, including trailing sibling sections.
    for (const selector of ['.presented-response-container', 'message-content, .model-response-text, .response-content', '.markdown-main-panel, .markdown']) {
      const found = outermost([...el.querySelectorAll(selector)].filter(visible));
      if (found.length === 1) return found[0];
      if (found.length > 1) return null;
    }
    return el;
  }
  const WIDGET = 'weather-card, weather-widget, weather-answer, [data-widget-type="weather"], [data-testid="weather-widget"], [data-test-id="weather-widget"], .weather-widget, .weather-card';
  function responseParts(el) {
    const body = responseBody(el);
    if (!body) return [];
    if (body === el) return [body];
    const preceding = [], following = [];
    const section = 'p, ul, ol, blockquote, pre, code-block, table, mat-table, [role="table"], [role="grid"], .markdown, .markdown-main-panel';
    const artifacts = 'generated-image, image-generation-result, [data-testid="generated-image"], [data-test-id="generated-image"], research-report, deep-research-report, [data-testid="research-report"], [data-test-id="research-report"], [data-research-state="completed"]';

    function siblings(current, direction, accepted) {
      const parts = [];
      for (let node = current[direction]; node; node = node[direction]) {
        if (!visible(node)) continue;
        if (node.matches(MODEL) || node.querySelector(MODEL + ', .presented-response-container') || !node.matches(accepted)) break;
        parts.push(node);
      }
      return parts;
    }
    // Recognize visible rich cards adjacent to the Markdown answer. Do not
    // collect prompts, other model turns, alternative answers or toolbars.
    for (let current = body; current !== el; current = current.parentElement) {
      preceding.unshift(...siblings(current, 'previousElementSibling', WIDGET+', '+artifacts).reverse());
      following.push(...siblings(current, 'nextElementSibling', section + ', ' + WIDGET + ', ' + artifacts));
    }
    return [...preceding, body, ...following];
  }
  function completion(el) {
    if (!el) return 'unknown';
    const active = '[aria-busy="true"], [data-is-streaming="true"], [data-streaming="true"], [role="progressbar"], .response-streaming, .streaming-response';
    if (el.matches(active) || [...el.querySelectorAll(active)].some(visible)) return 'streaming';
    // Only response-local feedback/actions count, not copy buttons inside code.
    const actions = [...el.querySelectorAll('button, [role="button"]')].filter(visible);
    const done = actions.some(button => {
      if (button.closest('pre, code-block, .code-block, .code-block-decoration')) return false;
      const values = ['aria-label','title','mattooltip','data-test-id','data-testid'].map(k=>button.getAttribute(k)||'');
      return values.some(value=>/^(?:good response|bad response|like response|dislike response|copy response|copy answer|thumbs[-_ ]?up(?:[-_ ]?button)?|thumbs[-_ ]?down(?:[-_ ]?button)?|good[-_]response[-_]button|bad[-_]response[-_]button|sao chép câu trả lời|câu trả lời hay|câu trả lời không hay|thích|không thích)$/i.test(value.trim()));
    });
    return done ? 'finished' : 'unknown';
  }
  function responseText(el) {
    // Use rendered text to preserve paragraph breaks; do not include toolbar text.
    if (!el) return '';
    return String(el.innerText || el.textContent || '').trim();
  }
  root.GeminiEditReplyDOM = {users, responses, userText, markerId, responseBody, responseParts, responseText, widgetSelector: WIDGET, completion};
})(globalThis);
