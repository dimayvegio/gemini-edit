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
  const TRANSPORT_SOURCE = 'pre, code, code-block, .code-block, [data-language], [language], div, section';
  const NOT_ANSWER = 'model-thoughts, thinking-panel, .thoughts-container, response-actions, response-footer, .response-actions, .response-footer, nav, [role="dialog"], [role="menu"]';
  // Mirror the VS Code wire parser. Normalize only evidence for transport
  // boundaries, never the body of the user's answer or any code inside it.
  const transportText=value=>clean(value).replace(/\\([<>_])/g,'$1')
    .replace(/&lt;!--/g,'<!--').replace(/--&gt;/g,'-->');
  function transportMarker(line) {
    return /^<!--\s*GEMINI_EDIT_(MD_BEGIN|MD_END|EXTRA_BEGIN|EXTRA_END)\s*-->$/.exec(transportText(line).trim())?.[1];
  }
  function hasTransport(text) {
    const normalized=transportText(text);
    return /<!--\s*GEMINI_EDIT_MD_BEGIN\s*-->/.test(normalized) && /<!--\s*GEMINI_EDIT_MD_END\s*-->/.test(normalized);
  }
  function markdownState(text) {
    const lines=String(text||'').replace(/\r\n?/g,'\n').split('\n');
    let begin=-1,end=-1,extra=false,hasWidget=false,hasPlain=false;
    for(let i=0;i<lines.length;i++){
      const tag=transportMarker(lines[i]);
      if(tag==='MD_BEGIN'){
        if(begin!==-1 || extra || end!==-1)return 'partial';
        begin=i;
      } else if(tag==='MD_END'){
        if(begin===-1 || end!==-1 || extra)return 'partial';
        end=i;
      } else if(begin!==-1 && end===-1)continue;
      else if(tag==='EXTRA_BEGIN'||tag==='EXTRA_END'){
        if(extra===(tag==='EXTRA_BEGIN'))return 'partial';
        extra=tag==='EXTRA_BEGIN';
        hasWidget=true;
      } else if(!extra){
        const line=clean(lines[i]).trim();
        if(line && !/^(?:copy(?: code)?|sao chép(?: mã)?)$/i.test(line))hasPlain=true;
      }
    }
    if(extra)return 'partial';
    if(begin===-1)return hasWidget&&!hasPlain?'widget-only':'plain';
    if(end===-1 || !clean(lines.slice(begin+1,end).join('\n')).trim())return 'partial';
    let first=begin-1,last=end+1;
    while(first>=0&&!clean(lines[first]).trim())first--;
    while(last<lines.length&&!clean(lines[last]).trim())last++;
    const fence=line=>clean(line).trim().replace(/\\([`~])/g,'$1');
    const open=/^(`{3,}|~{3,})[ \t]*(?:markdown|md|text|plaintext|txt)?$/i.exec(fence(lines[first]));
    const close=fence(lines[last]);
    return open && close.length>=open[1].length && [...close].every(c=>c===open[1][0])?'complete':'partial';
  }
  function sourceCandidates(el) {
    const complete=[], partial=[];
    for (const node of el.querySelectorAll(TRANSPORT_SOURCE)) {
      if (!/<!--\s*GEMINI_EDIT_MD_(?:BEGIN|END)\s*-->/.test(transportText(node.textContent)) ||
          !visible(node) || node.closest(NOT_ANSWER+', '+WIDGET)) continue;
      // Hidden source fragments must not authorize an otherwise unrelated
      // shell. Require a marker on its own visible logical line.
      const source=root.GeminiEditReplyFormat.visibleSource(node);
      const markers=source.split(/\r\n?|\n/).map(transportMarker);
      const begin=markers.includes('MD_BEGIN'), end=markers.includes('MD_END');
      if (!begin&&!end) continue;
      (begin&&end ? complete : partial).push(node);
    }
    // Do not lose a lone source edge in an unfamiliar sibling wrapper:
    // the worker must keep polling rather than finalize the widget alone.
    // Prefer the complete wrapper over its individual BEGIN/END children.
    const matches=complete.length ? complete : partial;
    return matches.filter(node=>!matches.some(child=>node!==child && node.contains(child)));
  }
  function responseParts(el) {
    const body = responseBody(el);
    const cards=outermost([...el.querySelectorAll(WIDGET)].filter(node=>visible(node)&&!node.closest(NOT_ANSWER)));
    if (!body) {
      const sources=sourceCandidates(el);
      if(sources.length!==1 || cards.length!==1 || cards[0].contains(sources[0]))return [];
      return [...cards,...sources].sort((a,b)=>a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
    }
    if (body === el) return [body];
    const preceding = [], following = [];
    const section = 'p, ul, ol, blockquote, pre, code-block, table, mat-table, [role="table"], [role="grid"], .markdown, .markdown-main-panel';
    const artifacts = 'generated-image, image-generation-result, [data-testid="generated-image"], [data-test-id="generated-image"], research-report, deep-research-report, [data-testid="research-report"], [data-test-id="research-report"], [data-research-state="completed"]';

    function siblings(current, direction, accepted) {
      const parts = [];
      for (let node = current[direction]; node; node = node[direction]) {
        if (!visible(node)) continue;
        if (node.matches(NOT_ANSWER) || node.matches(MODEL) || node.querySelector(MODEL + ', .presented-response-container') || !node.matches(accepted)) break;
        parts.push(node);
      }
      return parts;
    }
    // Keep adjacent visible sections on either side of the answer. Do not
    // collect prompts, other model turns, alternative answers or toolbars.
    for (let current = body; current !== el; current = current.parentElement) {
      preceding.unshift(...siblings(current, 'previousElementSibling', section + ', ' + WIDGET + ', ' + artifacts).reverse());
      following.push(...siblings(current, 'nextElementSibling', section + ', ' + WIDGET + ', ' + artifacts));
    }
    const parts = [...preceding, body, ...following];
    // Either a card or its Markdown may be inside an unknown sibling shell.
    // Include only the recognized node itself, never the whole shell.
    const sources=sourceCandidates(el);
    if (cards.length===1) sources.push(cards[0]);
    for (const node of sources) {
      if (!parts.some(part => part === node || part.contains(node) || node.contains(part))) parts.push(node);
    }
    return parts.sort((a,b) => a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  }
  function completion(el) {
    if (!el) return 'unknown';
    const active = '[aria-busy="true"], [data-is-streaming="true"], [data-streaming="true"], .response-streaming, .streaming-response';
    if (el.matches(active) || [...el.querySelectorAll(active)].some(visible)) return 'streaming';
    // A forecast meter (e.g. 60% precipitation) is not generation progress.
    // Keep indeterminate bars, explicit busy states and non-weather tools.
    const generatingBar = bar => {
      const value=bar.getAttribute('aria-valuenow')?.trim();
      return !bar.closest(WIDGET) || !value || !Number.isFinite(Number(value));
    };
    if ((el.matches('[role="progressbar"]') && generatingBar(el)) ||
        [...el.querySelectorAll('[role="progressbar"]')].some(bar=>visible(bar)&&generatingBar(bar))) return 'streaming';
    // Only response-local feedback/actions count, not copy buttons inside code.
    const actions = [...el.querySelectorAll('button, [role="button"]')].filter(visible);
    const done = actions.some(button => {
      if (button.closest('pre, code-block, .code-block, .code-block-decoration, ' + WIDGET)) return false;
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
  root.GeminiEditReplyDOM = {users, responses, userText, markerId, responseBody, responseParts, responseText, widgetSelector: WIDGET, transportSelector: TRANSPORT_SOURCE, transportMarker, hasTransport, markdownState, completion};
})(globalThis);
