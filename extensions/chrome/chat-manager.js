'use strict';

// Manage [Gemini-Edit-*] conversations in Gemini's sidebar using only isolated-world DOM.
(function (root) {
  if (root.GeminiEditChatManager) return;

  const MANAGED_TITLE = /^\[Gemini-Edit(?:-[A-Za-z0-9_-]{1,64}\]|\] : [^\x00-\x1f\x7f]{1,200})$/;
  const SIDEBAR = 'nav, [role="navigation"], side-navigation-v2, bard-sidenav, mat-sidenav, conversations-list, .conversations-container, .conversation-items-container, [data-test-id="conversation-list"], side-navigation-content';
  const MENU = '[role="menu"], .mat-mdc-menu-panel, gem-menu';
  const DIALOG = '[role="dialog"], [role="alertdialog"], mat-dialog-container, dialog[open]';
  const EXCLUDED = DIALOG + ', ' + MENU;

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const normalize = text => String(text || '').normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
  const cleanTitle = text => String(text || '').normalize('NFC').replace(/\s+/g, ' ').trim();
  const error = (message, code = 'CHAT_MANAGER_ERROR') => Object.assign(new Error(message), { code });

  function visible(el) {
    if (!el?.isConnected || !el.getClientRects().length || el.closest('[hidden], [aria-hidden="true"], [inert]')) return false;
    return el.checkVisibility
      ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      : getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).opacity !== '0';
  }

  function available(el) {
    return visible(el) && !el.matches(':disabled')
      && !el.closest('[disabled], [aria-disabled="true"], [data-disabled="true"], .disabled, .mat-mdc-button-disabled')
      && getComputedStyle(el).pointerEvents !== 'none';
  }

  function rawText(node, isRoot = true) {
    if (!node) return '';
    if (node.nodeType === 3) return node.data;
    if (node.nodeType !== 1 || node.matches('mat-icon, svg, .material-icons, .material-symbols-outlined, [aria-hidden="true"], [hidden]')) return '';
    if (!isRoot && node.matches('button, [role="button"]')) return '';
    return [...node.childNodes].map(child => rawText(child, false)).join(' ');
  }

  function labels(el) {
    const labelled = (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)
      .map(id => el.ownerDocument.getElementById(id)?.textContent).join(' ');
    return [el.getAttribute('aria-label'), labelled, el.getAttribute('title'), rawText(el)]
      .map(normalize).filter(Boolean);
  }

  function conversationIdFromUrl(value, base = 'https://gemini.google.com') {
    if (!value) return '';
    try {
      const u = new URL(value, base);
      if (u.origin !== 'https://gemini.google.com') return '';
      const match = /^\/(?:u\/\d+\/)?app\/([A-Za-z0-9_-]{1,128})\/?$/.exec(u.pathname);
      return match ? match[1] : '';
    } catch { return ''; }
  }

  function findConversations(doc = document) {
    const base = doc.location?.href && /^https:\/\/gemini\.google\.com\//.test(doc.location.href)
      ? doc.location.href : 'https://gemini.google.com';
    const seen = new Set();
    const items = [];
    for (const rootEl of doc.querySelectorAll(SIDEBAR)) {
      if (!visible(rootEl) || rootEl.closest(EXCLUDED)) continue;
      for (const el of rootEl.querySelectorAll('[data-test-id="conversation"], a[href*="/app/"]')) {
        if (!visible(el) || el.closest(EXCLUDED)) continue;
        const link = el.matches('a[href*="/app/"]') ? el : el.querySelector('a[href*="/app/"]');
        const href = link?.getAttribute('href') || el.getAttribute('href') || '';
        let id = conversationIdFromUrl(link?.href || href, base);
        if (!id) {
          const rawId = el.getAttribute('data-conversation-id') || el.getAttribute('data-id') || '';
          if (/^[A-Za-z0-9_-]{1,128}$/.test(rawId)) id = rawId;
        }
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const row = el.closest('.conversation-items-container, [data-test-id="conversation-item"], mat-list-item, li') || el.parentElement || el;
        const titleEl = el.querySelector('.conversation-title, [data-test-id="conversation-title"]')
          || row.querySelector('.conversation-title, [data-test-id="conversation-title"]');
        const title = cleanTitle(titleEl ? rawText(titleEl) || titleEl.textContent : rawText(link || el) || (link || el).textContent);
        items.push({ id, title, isManaged: MANAGED_TITLE.test(title), row, link: link || el });
      }
    }
    return items;
  }

  async function waitUntil(fn, deadline, step = 40) {
    while (true) {
      const value = fn();
      if (value) return value;
      if (Date.now() >= deadline) return null;
      await sleep(Math.min(step, Math.max(10, deadline - Date.now())));
    }
  }

  async function ensureSidebar(doc, deadline) {
    const existing = findConversations(doc);
    if (existing.length) return { items: existing, openedByUs: false, toggle: null };
    const toggle = [...doc.querySelectorAll('[data-test-id="side-nav-menu-button"], button, [role="button"]')]
      .find(el => available(el) && !el.closest(EXCLUDED) && (
        el.matches('[data-test-id="side-nav-menu-button"]')
        || labels(el).some(v => /^(?:main menu|expand menu|open menu|show menu|trình đơn chính|mở rộng trình đơn|mở trình đơn)$/.test(v))
      ));
    if (toggle) {
      toggle.click();
      const loaded = await waitUntil(() => {
        const list = findConversations(doc);
        return list.length ? list : null;
      }, Math.min(deadline, Date.now() + 1500));
      return { items: loaded || findConversations(doc), openedByUs: true, toggle };
    }
    return { items: findConversations(doc), openedByUs: false, toggle: null };
  }

  async function dismissOverlays({ doc = document, closeSidebar = true, toggle = null, deadline = Date.now() + 2500 } = {}) {
    const esc = () => {
      const targets = [doc.activeElement, doc.body, doc, doc.defaultView].filter(Boolean);
      const target = targets[0];
      if (!target) return;
      for (const type of ['keydown', 'keyup']) {
        target.dispatchEvent(new KeyboardEvent(type, { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));
      }
    };
    const dialog = [...doc.querySelectorAll(DIALOG)].find(visible);
    if (dialog) {
      const cancelBtn = [...dialog.querySelectorAll('button, [role="button"]')]
        .find(el => available(el) && (el.matches('[data-test-id="cancel-button"]') || labels(el).some(v => /^(?:cancel|close|dismiss|hủy(?:\s+bỏ)?|huỷ(?:\s+bỏ)?|đóng(?:\s+hộp\s+thoại)?)$/.test(v))));
      if (cancelBtn) cancelBtn.click();
      else esc();
      await waitUntil(() => !dialog.isConnected || !visible(dialog), Math.min(deadline, Date.now() + 500));
    }
    for (const backdrop of doc.querySelectorAll('.cdk-overlay-backdrop-showing, .cdk-overlay-backdrop')) {
      if (visible(backdrop)) backdrop.click();
    }
    if ([...doc.querySelectorAll(MENU)].some(visible)) esc();
    const drawerOpen = () => findConversations(doc).length > 0
      || [...doc.querySelectorAll('.mat-drawer-backdrop.mat-drawer-shown, mat-sidenav.mat-drawer-opened')].some(visible);
    if (closeSidebar && drawerOpen()) {
      const matBackdrop = [...doc.querySelectorAll('.mat-drawer-backdrop.mat-drawer-shown, .mat-drawer-backdrop, .sidenav-backdrop')].find(visible);
      if (matBackdrop) {
        matBackdrop.click();
        await waitUntil(() => !drawerOpen(), Math.min(deadline, Date.now() + 250));
      }
      if (drawerOpen()) {
        const insideToggle = [...doc.querySelectorAll(SIDEBAR)]
          .filter(visible)
          .flatMap(root => [...root.querySelectorAll('[data-test-id="side-nav-menu-button"], button, [role="button"]')])
          .find(el => available(el) && !el.closest(EXCLUDED) && (
            el.matches('[data-test-id="side-nav-menu-button"]')
            || labels(el).some(v => /^(?:main menu|collapse menu|close menu|hide menu|trình đơn chính|thu gọn trình đơn|ẩn trình đơn|đóng trình đơn)$/.test(v))
          ));
        const closeBtn = insideToggle
          || (toggle && available(toggle) ? toggle : null)
          || [...doc.querySelectorAll('[data-test-id="side-nav-menu-button"], button, [role="button"]')]
            .find(el => available(el) && !el.closest(EXCLUDED) && (
              el.matches('[data-test-id="side-nav-menu-button"]')
              || labels(el).some(v => /^(?:main menu|collapse menu|close menu|hide menu|trình đơn chính|thu gọn trình đơn|ẩn trình đơn|đóng trình đơn)$/.test(v))
            ));
        if (closeBtn) {
          closeBtn.click();
          await waitUntil(() => !drawerOpen(), Math.min(deadline, Date.now() + 350));
        }
      }
      if (drawerOpen()) {
        esc();
        await waitUntil(() => !drawerOpen(), Math.min(deadline, Date.now() + 250));
      }
    }
    return { dismissed: true };
  }

  function findRowMenuButton(item, allowHover) {
    const candidates = [...item.row.querySelectorAll('[data-test-id="actions-menu-button"], button, [role="button"]')];
    const exact = candidates.filter(el => el.matches('[data-test-id="actions-menu-button"]'));
    // Background tabs cannot trigger CSS :hover. Only use the unique row-specific action.
    if (allowHover && exact.length === 1 && exact[0].isConnected && !exact[0].closest('[disabled],[aria-disabled="true"],[inert]')) return exact[0];
    return candidates.find(el => available(el) && (
      el.matches('[data-test-id="actions-menu-button"]')
      || labels(el).some(v => /^(?:more options|options|menu|conversation options|tùy chọn khác|tuỳ chọn khác|tùy chọn|tuỳ chọn|các tuỳ chọn khác|các tùy chọn khác)$/.test(v))
    )) || null;
  }

  // Some Gemini menus use plain elements without role or test attributes.
  // Accept only an exact Rename label grouped with other conversation actions.
  function renameByText(root) {
    const doc=root.ownerDocument || root;
    const walker=doc.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    for(let node=walker.nextNode();node;node=walker.nextNode()){
      if(!/^(?:đổi tên|rename)$/.test(normalize(node.data)))continue;
      const label=node.parentElement;
      if(!label || label.closest('article,main model-response,user-query,pre,script,style') || !visible(label))continue;
      for(let group=label.parentElement,depth=0;group && group!==doc.body && depth<6;group=group.parentElement,depth++){
        if(group.childElementCount<2 || group.childElementCount>18 || group.textContent.length>800)continue;
        const text=normalize(rawText(group))+' '+normalize(group.innerText);
        if(!/(?:chia sẻ|share)/.test(text) || !/(?:ghim|pin)/.test(text) || !/(?:xoá|xóa|delete)/.test(text))continue;
        const action=label.closest('button,[role="menuitem"],[role="button"],[tabindex]');
        if(action && action!==group && group.contains(action) && available(action))return action;
        if(available(label))return label;
      }
    }
    return null;
  }

  async function openItemMenu(item, doc, deadline, allowHover = false) {
    for (const target of [item.row, item.link]) {
      if (!target) continue;
      target.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
      target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    }
    const button = await waitUntil(() => findRowMenuButton(item, allowHover), Math.min(deadline, Date.now() + 600));
    if (!button) throw error('Could not find the conversation menu button in Gemini.');
    const overlays = MENU + ', .cdk-overlay-pane, [role="listbox"], [popover], .mat-menu-panel';
    const before = new Set([...doc.querySelectorAll(overlays)].filter(visible));
    const renameSelector='[data-test-id="rename-button"], [role="menuitem"]';
    const existingActions=allowHover ? new Set([...doc.querySelectorAll(renameSelector)].filter(visible)) : null;
    const prefixScript=allowHover && root.GeminiEditTitlePrefix.prepare(item,button,doc);
    const oldRename=allowHover && renameByText(doc.body);
    let changed=true;
    const observer=new MutationObserver(()=>{changed=true;});
    if(allowHover)observer.observe(doc.body,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['class','hidden','aria-hidden','style']});
    const rect=button.getBoundingClientRect();
    const point={bubbles:true,cancelable:true,composed:true,clientX:rect.left+rect.width/2,clientY:rect.top+rect.height/2,view:doc.defaultView};
    if(allowHover){
      button.dispatchEvent(new PointerEvent('pointerdown',{...point,pointerType:'mouse',isPrimary:true,buttons:1}));
      button.dispatchEvent(new MouseEvent('mousedown',{...point,buttons:1}));
      button.dispatchEvent(new PointerEvent('pointerup',{...point,pointerType:'mouse',isPrimary:true}));
      button.dispatchEvent(new MouseEvent('mouseup',point));
      const opened=renameByText(doc.body);
      if(button.getAttribute('aria-expanded')!=='true' && (!opened || opened===oldRename))button.dispatchEvent(new MouseEvent('click',point));
    }else button.click();
    const menu = await waitUntil(() => {
      if(allowHover && changed){
        changed=false;
        const action=renameByText(doc.body);
        if(action && action!==oldRename)return {renameAction:action};
      }
      const controlled = doc.getElementById(button.getAttribute('aria-controls') || button.getAttribute('aria-owns') || '');
      if (controlled && visible(controlled)) return controlled;
      if (allowHover) {
        const rename=[...doc.querySelectorAll(renameSelector)].find(el=>!existingActions.has(el) && available(el) &&
          (el.matches('[data-test-id="rename-button"]') || labels(el).some(v=>/^(?:rename|đổi tên)$/.test(v))));
        if(rename)return rename.parentElement;
      }
      return [...doc.querySelectorAll(overlays)].find(el => !before.has(el) && visible(el) &&
        el.querySelector('[role="menuitem"], button, [data-test-id="rename-button"], [data-test-id="delete-button"]'));
    }, Math.min(deadline, Date.now() + 2600)).finally(()=>observer.disconnect());
    if (!menu && prefixScript) {
      const found=prefixScript.locate();
      if(found)return {renameAction:found};
      await prefixScript.retry();
      const action=await waitUntil(prefixScript.locate,Math.min(deadline,Date.now()+1200),180);
      if(action)return {renameAction:action};
      const expanded=button.getAttribute('aria-expanded');
      throw error(expanded==='true' ? 'Menu đã mở nhưng không tìm thấy mục Đổi tên.' :
        'Không thấy mục Đổi tên sau khi thử lại nút ⋮. Cửa sổ '+doc.defaultView.innerWidth+'×'+doc.defaultView.innerHeight+', '+doc.visibilityState+', aria-expanded='+(expanded||'n/a')+'.');
    }
    if (!menu) throw error('Could not open the conversation menu in Gemini.');
    return menu;
  }

  function findMenuAction(menu, testIdSelector, pattern) {
    const items = [...menu.querySelectorAll(testIdSelector+', [role="menuitem"], [role="menuitemradio"], button, [role="button"]')];
    return items.find(el => available(el) && (
      el.matches(testIdSelector) || labels(el).some(v => pattern.test(v))
    )) || null;
  }

  async function waitForDialog(doc, deadline) {
    const dialog = await waitUntil(() => [...doc.querySelectorAll(DIALOG)].find(visible), Math.min(deadline, Date.now() + 2500));
    if (!dialog) throw error('Gemini dialog did not open.');
    return dialog;
  }

  async function waitForDialogClose(dialog, deadline) {
    const closed = await waitUntil(() => !dialog.isConnected || !visible(dialog), Math.min(deadline, Date.now() + 3000));
    if (!closed) throw error('Gemini dialog did not close.');
  }

  async function listManagedChats({ doc = document, deadline = Date.now() + 8000 } = {}) {
    const sidebar = await ensureSidebar(doc, deadline);
    try {
      return { chats: sidebar.items.filter(item => item.isManaged).map(({ id, title }) => ({ id, title })) };
    } finally {
      await dismissOverlays({ doc, closeSidebar: sidebar.openedByUs, toggle: sidebar.toggle, deadline: Math.min(deadline + 1000, Date.now() + 1500) });
    }
  }

  async function renameChat({ doc = document, waitForWindow = false, prefixExisting = false, fallbackTitle = '', conversationUrl = '', title = '', deadline = Date.now() + 10000 } = {}) {
    if (waitForWindow) {
      const ready = await waitUntil(() => !doc.hidden && doc.defaultView.innerHeight > 240 && doc.defaultView.innerWidth > 320,
        Math.min(deadline,Date.now()+2000));
      if (!ready) throw error('Cửa sổ Gemini vẫn bị ẩn hoặc quá nhỏ sau khi yêu cầu phóng to.');
    }
    if (!prefixExisting && !MANAGED_TITLE.test(title)) throw error('Invalid managed chat title.');
    const convId = conversationIdFromUrl(conversationUrl || doc.location?.href || '');
    if (!convId) throw error('Cannot identify the Gemini conversation to rename.');
    const sidebar = await ensureSidebar(doc, deadline);
    try {
      const item = await waitUntil(
        () => findConversations(doc).find(c => c.id === convId),
        Math.min(deadline, Date.now() + 2500)
      );
      if (!item) throw error('Gemini conversation not found in sidebar.');
      if (prefixExisting) {
        if (!item.title) throw error('Waiting for the Gemini conversation title.');
        title = root.GeminiEditTitlePrefix.prefixed(item.title, fallbackTitle);
      }
      title = cleanTitle(title);
      if (!MANAGED_TITLE.test(title)) throw error('Invalid managed chat title.');
      if (item.title === title) return { renamed: true, alreadyNamed: true, title };
      const menu = await openItemMenu(item, doc, deadline, true);
      const renameBtn = menu.renameAction || findMenuAction(menu, '[data-test-id="rename-button"]', /^(?:rename|đổi tên)$/);
      if (!renameBtn) throw error('Could not find Rename in the Gemini conversation menu.');
      renameBtn.click();
      const dialog = await waitForDialog(doc, deadline);
      const input = await waitUntil(
        () => [...dialog.querySelectorAll('input:not([type="hidden"]), textarea')].find(available),
        Math.min(deadline, Date.now() + 1500)
      );
      if (!input) throw error('Could not find the rename input in Gemini.');
      if (prefixExisting && input.value.trim()) {
        const original=cleanTitle(input.value);
        if(original!==item.title && !original.startsWith(item.title.replace(/…$/, '')))
          throw error('Tên trong hộp thoại không khớp với cuộc trò chuyện đã chọn.');
        title=root.GeminiEditTitlePrefix.prefixed(original, fallbackTitle);
        if(input.maxLength>0 && title.length>input.maxLength)throw error('Tên sau khi thêm tiền tố vượt giới hạn '+input.maxLength+' ký tự của Gemini.');
      }
      input.focus();
      const proto = input instanceof doc.defaultView.HTMLTextAreaElement
        ? doc.defaultView.HTMLTextAreaElement.prototype : doc.defaultView.HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, title);
      input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: title }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      const confirmBtn = await waitUntil(
        () => [...dialog.querySelectorAll('button, [role="button"]')]
          .find(el => available(el) && (el.matches('[data-test-id="confirm-button"]') || labels(el).some(v => /^(?:rename|save|đổi tên|lưu)$/.test(v)))),
        Math.min(deadline, Date.now() + 1500)
      );
      if (!confirmBtn) throw error('Could not find the Rename confirmation button in Gemini.');
      confirmBtn.click();
      await waitForDialogClose(dialog, deadline);
      const saved = await waitUntil(
        () => findConversations(doc).some(c => c.id === convId && c.title === title),
        Math.min(deadline, Date.now() + 2000)
      );
      if (!saved) throw error('Gemini did not show the saved conversation title.');
      return { renamed: true, title };
    } finally {
      await dismissOverlays({ doc, closeSidebar: sidebar.openedByUs, toggle: sidebar.toggle, deadline: Math.min(deadline + 1000, Date.now() + 1500) });
    }
  }

  async function deleteChat({ doc = document, waitForWindow = false, conversationUrl = '', title = '', deadline = Date.now() + 10000 } = {}) {
    if (waitForWindow && !await waitUntil(()=>!doc.hidden && doc.defaultView.innerHeight>240, Math.min(deadline,Date.now()+2000)))
      throw error('Gemini window is not visible for deletion.');
    if (conversationUrl && doc.location?.origin==='https://gemini.google.com') {
      const account=url=>new URL(url).pathname.match(/^\/(?:u\/\d+\/)?app(?:\/|$)/)?.[0].replace(/\/$/,'');
      if (!account(conversationUrl) || account(conversationUrl)!==account(doc.location.href))throw error('Gemini account changed before deletion.','FORBIDDEN');
    }
    const convId = conversationUrl ? conversationIdFromUrl(conversationUrl) : '';
    if (conversationUrl && !convId) throw error('Invalid conversation URL.', 'FORBIDDEN');
    if (!convId && !MANAGED_TITLE.test(title || '')) {
      throw error('Refusing to delete a non-Gemini-Edit chat without an exact conversation URL.', 'FORBIDDEN');
    }
    const sidebar = await ensureSidebar(doc, deadline);
    try {
      const items = findConversations(doc);
      if (!convId && items.filter(c => c.title === title).length > 1) throw error('Duplicate titles require a conversation ID.', 'FORBIDDEN');
      const item = convId
        ? items.find(c => c.id === convId)
        : items.find(c => c.isManaged && c.title === title);
      if (!item) return { deleted: false, notFound: true };
      if (title && item.title!==title)throw error('Conversation title changed. Scan again before deleting.');
      return await root.GeminiEditDeleteChat.run({doc,item,deadline,openItemMenu,findConversations,available,visible,labels,waitUntil,waitForDialogClose,dialogSelector:DIALOG});
    } finally {
      await dismissOverlays({ doc, closeSidebar: sidebar.openedByUs, toggle: sidebar.toggle, deadline: Math.min(deadline + 1000, Date.now() + 1500) });
    }
  }

  const api = { MANAGED_TITLE, conversationIdFromUrl, findConversations, listManagedChats, renameChat, deleteChat, dismissOverlays };
  root.GeminiEditChatManager = api;
  if (typeof module !== 'undefined') module.exports = api;
})(globalThis);
