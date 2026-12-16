'use strict';

(async function () {
  const results = [];
  const fixture = document.getElementById('fixture');
  function assert(value, message = 'Assertion failed') { if (!value) throw new Error(message); }
  async function test(name, fn) {
    try { await fn(); results.push({ name, ok: true }); }
    catch (error) { results.push({ name, ok: false, error: error.message }); }
  }

  function buildGeminiDom({ collapsed = false, lang = 'en', asyncSave = false } = {}) {
    fixture.innerHTML = '';
    const toggle = document.createElement('button');
    toggle.setAttribute('data-test-id', 'side-nav-menu-button');
    toggle.setAttribute('aria-label', lang === 'vi' ? 'Trình đơn chính' : 'Main menu');

    const nav = document.createElement('side-navigation-v2');
    if (collapsed) nav.hidden = true;
    toggle.addEventListener('click', () => { nav.hidden = !nav.hidden; });

    const list = document.createElement('conversations-list');
    nav.append(list);

    function addConv(id, titleText) {
      const row = document.createElement('div');
      row.className = 'conversation-items-container';
      const link = document.createElement('a');
      link.setAttribute('data-test-id', 'conversation');
      link.href = 'https://gemini.google.com/app/' + id;
      const titleSpan = document.createElement('span');
      titleSpan.className = 'conversation-title';
      titleSpan.textContent = titleText;
      link.append(titleSpan);

      const menuBtn = document.createElement('button');
      menuBtn.setAttribute('data-test-id', 'actions-menu-button');
      menuBtn.setAttribute('aria-label', lang === 'vi' ? 'Tùy chọn khác' : 'More options');
      menuBtn.addEventListener('click', () => {
        document.querySelectorAll('.test-menu').forEach(el => el.remove());
        const menu = document.createElement('div');
        menu.className = 'test-menu';
        if(lang==='vi')menu.classList.add('cdk-overlay-pane');else menu.setAttribute('role', 'menu');

        const renameBtn = document.createElement('button');
        renameBtn.setAttribute('role', 'menuitem');
        renameBtn.setAttribute('data-test-id', 'rename-button');
        renameBtn.textContent = lang === 'vi' ? 'Đổi tên' : 'Rename';
        renameBtn.addEventListener('click', () => {
          menu.remove();
          const dialog = document.createElement('div');
          dialog.setAttribute('role', 'dialog');
          const input = document.createElement('input');
          input.value = titleSpan.textContent;
          const save = document.createElement('button');
          save.setAttribute('data-test-id', 'confirm-button');
          save.textContent = lang === 'vi' ? 'Đổi tên' : 'Rename';
          if (asyncSave) {
            save.disabled = true;
            input.addEventListener('input', () => setTimeout(() => { save.disabled = false; }, 50));
          }
          save.addEventListener('click', () => {
            if (!titleSpan.dataset.ignoreSave) titleSpan.textContent = input.value;
            dialog.remove();
          });
          dialog.append(input, save);
          fixture.append(dialog);
        });

        const deleteBtn = document.createElement('button');
        deleteBtn.setAttribute('role', 'menuitem');
        deleteBtn.setAttribute('data-test-id', 'delete-button');
        deleteBtn.textContent = lang === 'vi' ? 'Xóa' : 'Delete';
        deleteBtn.addEventListener('click', () => {
          menu.remove();
          const dialog = document.createElement('div');
          dialog.setAttribute('role', 'dialog');
          const confirm = document.createElement('button');
          confirm.setAttribute('data-test-id', 'confirm-button');
          confirm.textContent = lang === 'vi' ? 'Xóa' : 'Delete';
          confirm.addEventListener('click', () => {
            row.remove();
            dialog.remove();
          });
          dialog.append(confirm);
          fixture.append(dialog);
        });

        menu.append(renameBtn, deleteBtn);
        if(lang==='plain-vi'){
          menu.removeAttribute('role');
          const rename=document.createElement('div');
          rename.innerHTML='<span>Đổi tên</span>';
          rename.addEventListener('click',()=>renameBtn.click());
          menu.replaceChildren(...['Chia sẻ','Ghim',rename,'Đánh dấu là chưa đọc','Thêm vào sổ ghi chú','Xoá'].map(v=>{
            if(typeof v!=='string')return v;
            const el=document.createElement('div');el.textContent=v;return el;
          }));
        }
        fixture.append(menu);
      });

      row.append(link, menuBtn);
      list.append(row);
      return titleSpan;
    }

    fixture.append(toggle, nav);
    return { addConv, nav };
  }

  await test('listManagedChats returns only [Gemini-Edit-*] conversations', async () => {
    const dom = buildGeminiDom();
    dom.addConv('conv1', '[Gemini-Edit] : Explain APB');
    dom.addConv('conv2', 'Personal recipe ideas');
    dom.addConv('conv3', '[Gemini-Edit-2]');
    const res = await GeminiEditChatManager.listManagedChats();
    assert(res.chats.length === 2, 'Expected 2 managed chats');
    assert(res.chats[0].id === 'conv1' && res.chats[0].title === '[Gemini-Edit] : Explain APB');
    assert(res.chats[1].id === 'conv3' && res.chats[1].title === '[Gemini-Edit-2]');
  });

  await test('renameChat opens collapsed sidebar, waits for async Save button, and closes sidebar back', async () => {
    const dom = buildGeminiDom({ collapsed: true, asyncSave: true });
    const titleSpan = dom.addConv('conv99', 'Explain APB protocol');
    const res = await GeminiEditChatManager.renameChat({
      conversationUrl: 'https://gemini.google.com/app/conv99',
      title: '[Gemini-Edit] : Explain APB'
    });
    assert(res.renamed === true);
    assert(titleSpan.textContent === '[Gemini-Edit] : Explain APB');
    assert(dom.nav.hidden, 'Expected collapsed sidebar to close back after rename');
  });

  await test('prefixes an existing Vietnamese chat once even with hover-only actions', async () => {
    const dom = buildGeminiDom({lang:'vi'});
    const span = dom.addConv('sva123', 'Giải thích code SVA');
    dom.nav.querySelector('[data-test-id="actions-menu-button"]').style.opacity='0';
    const args = {conversationUrl:'https://gemini.google.com/app/sva123',prefixExisting:true};
    await GeminiEditChatManager.renameChat(args);
    assert(span.textContent === '[Gemini-Edit] : Giải thích code SVA');
    assert((await GeminiEditChatManager.renameChat(args)).alreadyNamed);
  });

  await test('closing the dialog without saving is not a successful rename', async () => {
    const dom = buildGeminiDom({});
    dom.addConv('noSave','Original').dataset.ignoreSave='true';
    let reason;
    try {
      await GeminiEditChatManager.renameChat({conversationUrl:'https://gemini.google.com/app/noSave',prefixExisting:true,deadline:Date.now()+500});
    } catch(e) { reason=e.message; }
    assert(reason?.includes('saved conversation title'));
    assert(!dom.nav.textContent.includes('[Gemini-Edit]'));
    assert(!dom.nav.querySelector('[data-gemini-edit-badge]'));
  });

  await test('native Vietnamese rename works without menu roles or action IDs',async()=>{
    const dom=buildGeminiDom({lang:'plain-vi'});
    const title=dom.addConv('native123','Giải thích mã SVA');
    const other=dom.addConv('other123','Giải thích mã SVA');
    await GeminiEditChatManager.renameChat({conversationUrl:'https://gemini.google.com/u/1/app/native123',prefixExisting:true});
    assert(title.textContent==='[Gemini-Edit] : Giải thích mã SVA');
    assert(other.textContent==='Giải thích mã SVA');
  });

  await test('keyboard fallback prefixes only the requested Gemini title after ignored clicks',async()=>{
    const dom=buildGeminiDom({lang:'vi'});
    const a=dom.addConv('key1','Giải thích mã SVA');
    const b=dom.addConv('key2','Giải thích mã SVA');
    const btn=dom.nav.querySelector('[data-test-id="actions-menu-button"]');
    let unlocked=false;
    btn.addEventListener('click',e=>{if(!unlocked)e.stopImmediatePropagation();},true);
    btn.addEventListener('keydown',e=>{if(e.key==='Enter'){unlocked=true;btn.click();}});
    const args={conversationUrl:'https://gemini.google.com/app/key1',prefixExisting:true};
    await GeminiEditChatManager.renameChat(args);
    assert(unlocked && a.textContent==='[Gemini-Edit] : Giải thích mã SVA');
    assert(b.textContent==='Giải thích mã SVA');
    assert((await GeminiEditChatManager.renameChat(args)).alreadyNamed);
  });

  await test('delete script uses keyboard fallback and rejects an unrelated confirmation',async()=>{
    const dom=buildGeminiDom({lang:'vi'});
    const a=dom.addConv('delete1','A'), b=dom.addConv('delete2','B');
    const btn=dom.nav.querySelector('[data-test-id="actions-menu-button"]');
    let unlocked=false;
    btn.addEventListener('click',e=>{if(!unlocked)e.stopImmediatePropagation();},true);
    btn.addEventListener('keydown',e=>{if(e.key==='Enter'){unlocked=true;btn.click();}});
    const result=await GeminiEditChatManager.deleteChat({conversationUrl:'https://gemini.google.com/app/delete1'});
    assert(unlocked && result.deleted && !a.isConnected && b.isConnected);
    const alter=()=>{const el=fixture.querySelector('[data-test-id="confirm-button"]');if(el)el.textContent='Save';};
    fixture.addEventListener('click',alter);
    let refused=false;
    try {await GeminiEditChatManager.deleteChat({conversationUrl:'https://gemini.google.com/app/delete2',deadline:Date.now()+200});}
    catch(e){refused=true;}
    finally{fixture.removeEventListener('click',alter);}
    assert(refused && b.isConnected);
  });

  await test('duplicate tagged titles require an exact conversation ID', async () => {
    const dom = buildGeminiDom({});
    const title = '[Gemini-Edit] : Explain APB';
    dom.addConv('same1', title);
    dom.addConv('same2', title);
    let refused = false;
    try { await GeminiEditChatManager.deleteChat({title}); } catch { refused = true; }
    assert(refused);
    const result = await GeminiEditChatManager.deleteChat({conversationUrl:'https://gemini.google.com/app/same2',title});
    assert(result.deleted && result.id === 'same2');
    const list = await GeminiEditChatManager.listManagedChats();
    assert(list.chats.length === 1 && list.chats[0].id === 'same1');
  });

  await test('deleteChat deletes [Gemini-Edit-*] chat in English and Vietnamese UIs', async () => {
    const domEn = buildGeminiDom({ lang: 'en' });
    domEn.addConv('convA', '[Gemini-Edit] : Explain APB');
    domEn.addConv('convB', 'Normal chat');
    const enRes = await GeminiEditChatManager.deleteChat({ conversationUrl: 'https://gemini.google.com/app/convA' });
    assert(enRes.deleted === true && enRes.id === 'convA');
    assert(!fixture.querySelector('a[href*="/app/convA"]'));
    assert(fixture.querySelector('a[href*="/app/convB"]'));

    const domVi = buildGeminiDom({ lang: 'vi' });
    domVi.addConv('convC', '[Gemini-Edit-2]');
    const viRes = await GeminiEditChatManager.deleteChat({ title: '[Gemini-Edit-2]' });
    assert(viRes.deleted === true && viRes.id === 'convC');
    assert(!fixture.querySelector('a[href*="/app/convC"]'));
  });

  await test('deleteChat refuses to delete a normal chat by title alone', async () => {
    const dom = buildGeminiDom();
    dom.addConv('convUser', 'Normal chat');
    let rejected = false;
    try {
      await GeminiEditChatManager.deleteChat({ title: 'Normal chat' });
    } catch (err) {
      rejected = err.code === 'FORBIDDEN';
    }
    assert(rejected, 'Expected FORBIDDEN error when deleting non-managed chat without URL');
    assert(fixture.querySelector('a[href*="/app/convUser"]'));
  });

  await test('dismissOverlays closes sidebar drawer and leftover dialog blocking composer', async () => {
    const dom = buildGeminiDom({ collapsed: false });
    dom.addConv('convOpen', '[Gemini-Edit] : Explain APB');
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const cancel = document.createElement('button');
    cancel.textContent = 'Hủy bỏ';
    cancel.addEventListener('click', () => dialog.remove());
    dialog.append(cancel);
    fixture.append(dialog);
    await GeminiEditChatManager.dismissOverlays({ closeSidebar: true });
    assert(dom.nav.hidden, 'Expected sidebar drawer to collapse');
    assert(!dialog.isConnected, 'Expected dialog to close');
  });

  await test('dismissOverlays does not toggle collapsed icon rail when no drawer or conversations are open', async () => {
    fixture.innerHTML = '';
    let toggled = 0;
    const toggle = document.createElement('button');
    toggle.setAttribute('data-test-id', 'side-nav-menu-button');
    toggle.textContent = 'Main menu';
    toggle.addEventListener('click', () => { toggled++; });
    const rail = document.createElement('side-navigation-v2');
    rail.textContent = 'Rail';
    fixture.append(toggle, rail);
    await GeminiEditChatManager.dismissOverlays({ closeSidebar: true });
    assert(toggled === 0, 'Expected visible collapsed rail without conversations not to be toggled');
  });

  await test('prefixExisting replaces raw Gemini Edit request header with concise fallbackTitle and caps long titles', async () => {
    const dom = buildGeminiDom();
    dom.addConv('convRaw', '[Gemini Edit request: df670749-2290-4355-872d-d18a7887b4ef] Answer the latest user request...');
    const rawRes = await GeminiEditChatManager.renameChat({
      conversationUrl: 'https://gemini.google.com/app/convRaw',
      prefixExisting: true,
      fallbackTitle: 'Phân tích và đề xuất giải pháp tối ưu cho file SVA'
    });
    assert(rawRes.title === '[Gemini-Edit] : Phân tích và đề xuất giải pháp tối ưu cho file SVA');

    const long = 'A'.repeat(90);
    assert(GeminiEditTitlePrefix.prefixed(long) === '[Gemini-Edit] : ' + 'A'.repeat(57) + '…');
  });

  document.getElementById('test-results').textContent = JSON.stringify({ results });
})();
