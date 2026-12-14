'use strict';

// Only select a visible Gemini composer tool. Never submit, start a research
// plan, follow a link to another conversation, or accept an upgrade/consent.
(function (root) {
  if (root.GeminiEditToolPicker) return;
  const AREA = 'input-area-v2, input-area, chat-input, message-input, .input-area-container, .input-area, .input-area-v2, .input-area-wrapper, .chat-input, .message-input, .composer, [data-testid="composer"], [data-test-id="composer"], [data-test-id="input-area"]';
  const EXCLUDED = 'user-query, model-response, [data-message-author-role], [role="dialog"], [role="alertdialog"], dialog, [contenteditable="true"]';
  const MENU = 'gem-menu, [role="menu"], [role="listbox"], .mat-mdc-menu-panel';
  const BUTTON = 'button, [role="button"]';
  const ITEM = BUTTON + ', gem-menu-item, [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"]';
  const CHIP = '.selected-tool, .active-tool, .selected-tool-chip, [data-test-id*="selected-tool"], [data-testid*="selected-tool"], [data-test-id*="active-tool"]';
  const SELECTED = '[aria-pressed="true"], [aria-checked="true"], [aria-selected="true"], [data-selected="true"]';
  const TOOLS = /^(?:(?:open |show )?tools(?: menu)?|(?:mở |hiển thị )?(?:trình đơn )?công cụ)$/;
  const FILES = /^(?:add files?(?: and tools)?|thêm tệp(?: và công cụ)?)$/;
  const names = {
    'deep-research': /^(?:deep research|nghiên cứu (?:chuyên )?sâu)$/,
    image: /^(?:(?:create|generate) (?:an? )?images?|tạo (?:hình )?ảnh)$/
  };
  const remove = /^(?:remove|deselect|turn off|exit|bỏ chọn|tắt|xoá|xóa|thoát) (?:the |công cụ )?/;
  const selectedName = value => value.replace(remove, '').replace(/ tool$/, '').replace(/^(?:selected tool|công cụ đã chọn): /, '');
  const imageChip = /^(?:images?|image generation|tạo ảnh|hình ảnh|ảnh)$/;
  const normalize = text => String(text || '').normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
  const error = message => Object.assign(new Error(message), {code: 'TOOL_NOT_READY'});
  const missing = tool => error(tool === 'image'
    ? 'Could not verify Create images in this composer. Select it in Gemini and retry, or use Images directly in Gemini Web. Nothing was sent.'
    : 'Could not verify Deep Research. Select it in Gemini’s Tools or Add files menu and retry. Nothing was sent.');
  function visible(el) {
    if (!el?.isConnected || !el.getClientRects().length || el.closest('[hidden], [aria-hidden="true"], [inert]')) return false;
    return el.checkVisibility ? el.checkVisibility({opacityProperty: true, visibilityProperty: true})
      : getComputedStyle(el).visibility === 'visible' && getComputedStyle(el).opacity !== '0';
  }
  function available(el) {
    return visible(el) && !el.matches(':disabled') && !el.closest('[disabled], [aria-disabled="true"], [data-disabled="true"], .disabled, .mat-mdc-button-disabled')
      && getComputedStyle(el).pointerEvents !== 'none';
  }
  function labels(el) {
    // Ignore decorative Material icon ligatures, but not a qualifier such as
    // "Upgrade" next to a tool name. Action labels must agree in full.
    const text = node => node.nodeType === Node.TEXT_NODE ? node.data
      : node.nodeType !== Node.ELEMENT_NODE || node.matches('mat-icon, svg, .material-icons, .material-symbols-outlined, [aria-hidden="true"], [hidden]') ? ''
      : [...node.childNodes].map(text).join(' ');
    const labelled = (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)
      .map(id => el.ownerDocument.getElementById(id)?.textContent).join(' ');
    return [el.getAttribute('aria-label'), labelled, el.getAttribute('title'), text(el)].map(normalize).filter(Boolean);
  }
  function named(el, pattern) {
    const values = labels(el);
    return values.length > 0 && values.every(value => pattern.test(value));
  }
  function selected(area) {
    const active = new Set();
    if (!area) return active;
    for (const el of area.querySelectorAll([CHIP, SELECTED, BUTTON].join(', '))) {
      if (el.closest(EXCLUDED + ', ' + MENU) || !visible(el)) continue;
      const explicit = el.matches(CHIP), pressed = el.matches(SELECTED), values = labels(el);
      if (!explicit && !pressed && !values.some(value => remove.test(value))) continue;
      // "Remove image" is also an attachment control, not proof of an
      // image generation tool. Short names require positive selection state.
      const toolLabel = explicit || pressed || values.some(value => value.endsWith(' tool') || value.includes('công cụ '));
      const normalized = values.map(selectedName);
      const matches = Object.keys(names).filter(key => normalized.some(value =>
        names[key].test(value) || (key === 'image' && toolLabel && imageChip.test(value))));
      if (matches.length) {
        for (const tool of matches) active.add(available(el) ? tool : 'unavailable');
      } else if (explicit) active.add('other');
    }
    return active;
  }
  function inspect(composer, preference) {
    const editor = composer();
    if (!visible(editor)) throw error('Open the Gemini message box and retry.');
    const area = editor.closest(AREA) || editor.closest('form') || editor.closest('rich-textarea');
    // Chat and prompt-only web search do not require a tool picker. An
    // unrecognized layout may veto a send but must never authorize a click.
    const plain = preference === 'chat' || preference === 'deep-search';
    if (!plain && (typeof preference !== 'string' || !Object.hasOwn(names, preference))) throw error('Unsupported Gemini tool.');
    if (!plain && !area) throw missing(preference);
    const active = selected(area || editor.parentElement);
    if (active.size && (active.size !== 1 || !active.has(preference))) {
      throw error('Another or unavailable tool is selected. Clear the tool in Gemini and retry. Nothing was sent.');
    }
    return {editor, area, ready: plain || active.has(preference)};
  }
  function assertSelected({composer, preference = 'chat'}) {
    const {editor, ready} = inspect(composer, preference);
    if (!ready) throw missing(preference);
    if (dialogs(editor.ownerDocument) || menus(editor.ownerDocument).length) throw error('Close the open Gemini menu or dialog and retry. Nothing was sent.');
    return {verified: true, tool: preference};
  }
  function dialogs(doc) {
    return [...doc.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open]')].some(visible);
  }
  function menus(doc) {
    return [...doc.querySelectorAll(MENU)].filter(el => visible(el) && !el.closest(EXCLUDED) && !el.parentElement?.closest(MENU));
  }
  function safe(el) {
    if (!available(el) || el.closest(EXCLUDED + ', a, label, [formaction], [type="submit"], [type="reset"]')
      || el.querySelector('a, input, [formaction], [type="submit"], [type="reset"]')) return false;
    return !(el.form && el.type !== 'button') && ![...el.querySelectorAll('button')].some(button => button.form && button.type !== 'button');
  }
  async function ensure({composer, generating, preference = 'chat', deadline = Date.now() + 5000, guard = () => {}}) {
    const until = Math.min(Date.now() + 5000, Number.isFinite(deadline) ? deadline : Infinity);
    function check() {
      guard();
      if (Date.now() >= until || generating()) throw error('Gemini is busy or tool selection timed out. Nothing was sent.');
      const state = inspect(composer, preference);
      if (dialogs(state.editor.ownerDocument)) {
        throw error('Dismiss the dialog in Gemini before choosing a tool.');
      }
      return state;
    }
    const start = check();
    if (start.ready) return assertSelected({composer, preference});
    const {editor, area} = start;
    const doc = editor.ownerDocument;
    function beforeAction() {
      const state = check();
      if (state.editor !== editor || state.area !== area || state.ready) throw error('Gemini’s composer changed. Check the selected tool and retry.');
      if ((editor.value ?? editor.innerText ?? '').trim()) throw error('Gemini has an existing draft. Select the tool manually or clear the draft first.');
    }
    if (menus(doc).length) throw error('Close the open Gemini menu before choosing a tool.');
    const buttons = [...area.querySelectorAll(BUTTON)].filter(el => visible(el) && !el.closest(EXCLUDED + ', ' + MENU));
    const tools = buttons.filter(el => named(el, TOOLS));
    // "Add files" without menu semantics may launch an OS file chooser.
    const targets = tools.length ? tools : buttons.filter(el => named(el, FILES) && el.matches('[aria-haspopup="menu"], [aria-haspopup="listbox"], [aria-haspopup="true"]'));
    if (targets.length !== 1 || !safe(targets[0])) throw missing(preference);
    const trigger = targets[0];
    beforeAction();
    trigger.click();
    const pause = () => new Promise(resolve => setTimeout(resolve, 80));
    const menuDeadline = Math.min(until, Date.now() + 2400);
    while (Date.now() < menuDeadline) {
      beforeAction();
      const popups = menus(doc);
      if (popups.length > 1 || !available(trigger)) throw missing(preference);
      const menu = popups[0];
      const controlled = trigger.getAttribute('aria-controls') || trigger.getAttribute('aria-owns');
      const owner = controlled && doc.getElementById(controlled);
      // Never choose from an unrelated menu that was already open or popped
      // up while waiting for this one.
      const owned = controlled ? owner && (owner.contains(menu) || menu?.contains(owner)) : trigger.getAttribute('aria-expanded') === 'true';
      if (!menu || !owned) { await pause(); continue; }
      const rows = [...menu.querySelectorAll(ITEM)].filter(el => visible(el) && !el.closest(EXCLUDED));
      const choices = rows.filter(el => named(el, names[preference]) && !rows.some(other => other !== el &&
        (el.contains(other) || (other.contains(el) && (!safe(other) || !named(other, names[preference]))))));
      if (!choices.length) { await pause(); continue; }
      if (choices.length !== 1 || !safe(choices[0]) || choices[0].matches(SELECTED)) throw missing(preference);
      beforeAction();
      choices[0].click();
      // A click, an entry in a menu, or a suggestion is not proof of selection.
      while (Date.now() < until) {
        if (check().ready && !menus(doc).length) return assertSelected({composer, preference});
        await pause();
      }
      break;
    }
    throw missing(preference);
  }
  root.GeminiEditToolPicker = {ensure, assertSelected};
})(globalThis);
