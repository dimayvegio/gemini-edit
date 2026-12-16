'use strict';

(async function () {
  const api = globalThis.__geminiEditAdapter;
  const id = '11111111-1111-4111-a111-111111111111';
  const other = '22222222-2222-4222-a222-222222222222';
  const prompt = `[Gemini Edit request: ${id}]\n\nRewrite this:\n\n  const a = 1;\n  const b = 2;`;
  const conversation = document.getElementById('conversation');
  const results = [];
  const tabs=document.createElement('div');
  tabs.innerHTML='<button>Cuộc trò chuyện</button><button aria-selected="false">Nhiệm vụ</button>';
  document.body.append(tabs);
  let clicks=0;
  tabs.lastChild.onclick=()=>{clicks++;tabs.lastChild.setAttribute('aria-selected','true');};
  await api.selectTasks();await api.selectTasks();
  results.push({name:'select Gemini Tasks once on Vietnamese landing screen',ok:clicks===1});
  tabs.remove();
  const wrong=document.createElement('uploader-file-preview');
  wrong.textContent='not-demo-project.zip';
  document.body.append(wrong);
  let rejected=false;
  try{await api.uploadFile({requestId:id,name:'demo-project.zip',base64:btoa('demo')});}
  catch(error){rejected=error.code==='UPLOAD_FAILED';}
  results.push({name:'a different attachment cannot satisfy a ZIP request',ok:rejected});
  wrong.remove();
  const upInput=document.createElement('input');
  upInput.type='file';
  upInput.style.display='none';
  upInput.addEventListener('change',()=>{
    const chip=document.createElement('uploader-file-preview');
    chip.textContent=upInput.files[0]?.name||'';
    document.body.append(chip);
  });
  document.body.append(upInput);
  const upRes=await api.uploadFile({requestId:id,name:'demo-project.zip',mimeType:'application/zip',base64:btoa('PKdemo')});
  results.push({name:'uploadFile attaches ZIP via hidden file input and confirms preview',ok:upRes.uploaded===true && upInput.files[0]?.name==='demo-project.zip'});
  const verifyZip=()=>new Promise(resolve=>globalThis.messageListener({source:'gemini-edit',type:'verifyUpload',requestId:id,attachmentName:'demo-project.zip'},{id:'test-extension'},resolve));
  const preview=document.querySelector('uploader-file-preview');
  results.push({name:'upload verified for the original request',ok:(await verifyZip()).verified===true});
  preview.setAttribute('aria-busy','true');
  results.push({name:'pending uploads block send',ok:(await verifyZip()).ok===false});
  preview.removeAttribute('aria-busy');
  preview.replaceWith(preview.cloneNode(true));
  results.push({name:'a replaced attachment with the same name is rejected',ok:(await verifyZip()).ok===false});
  document.querySelector('uploader-file-preview')?.remove();
  const scoped='demo-project-'+id+'.zip';
  await api.uploadFile({requestId:id,name:scoped,base64:btoa('PKdemo')});
  const verifyScoped=(requestId=id)=>new Promise(resolve=>globalThis.messageListener(
    {source:'gemini-edit',type:'verifyUpload',requestId,attachmentName:scoped},{id:'test-extension'},resolve));
  const nextChip=document.createElement('uploader-file-preview');
  nextChip.innerHTML='<span>'+scoped.slice(0,-4)+'</span> <span>.zip</span> · 1,2 MB';
  document.querySelector('uploader-file-preview').replaceWith(nextChip);
  results.push({name:'request-specific ZIP survives remount and split extension with localized size',ok:(await verifyScoped()).verified===true});
  nextChip.textContent=scoped+' (12 KiB)';
  results.push({name:'ZIP and size in one label',ok:(await verifyScoped()).verified===true});
  results.push({name:'same chip cannot cross requests',ok:(await verifyScoped(other)).ok===false});
  nextChip.setAttribute('data-file-name','other.zip');
  results.push({name:'conflicting filename blocks a matching display label',ok:(await verifyScoped()).ok===false});
  nextChip.removeAttribute('data-file-name');
  nextChip.innerHTML='<span>'+scoped+'</span>.exe';
  results.push({name:'filename fragment cannot authorize a different extension',ok:(await verifyScoped()).ok===false});
  nextChip.textContent=scoped;
  nextChip.setAttribute('data-file-id','first');
  await verifyScoped();
  nextChip.setAttribute('data-file-id','second');
  results.push({name:'changed file identifier blocks a same-name replacement',ok:(await verifyScoped()).ok===false});
  nextChip.remove();
  upInput.remove();
  const plusBtn=document.createElement('button');
  plusBtn.setAttribute('aria-label','Add files');
  plusBtn.textContent='+';
  plusBtn.onclick=()=>{
    const lazy=document.createElement('input');
    lazy.type='file';
    lazy.style.display='none';
    lazy.addEventListener('change',()=>{
      const chip=document.createElement('uploader-file-preview');
      chip.textContent=lazy.files[0]?.name||'';
      document.body.append(chip);
    });
    document.body.append(lazy);
  };
  api.composer().parentElement.append(plusBtn);
  const lazyRes=await api.uploadFile({name:'lazy-project.zip',mimeType:'application/zip',base64:btoa('PKlazy')});
  results.push({name:'uploadFile clicks composer + button fallback to mount lazy file input',ok:lazyRes.uploaded===true && document.querySelector('uploader-file-preview')?.textContent==='lazy-project.zip'});
  document.querySelector('uploader-file-preview')?.remove();
  document.querySelector('input[type="file"]')?.remove();
  plusBtn.remove();
  const delayedInput=document.createElement('input');
  delayedInput.type='file';
  delayedInput.style.display='none';
  let extraEvents=0;
  const countExtra=()=>{extraEvents++;};
  const ed=api.composer();
  const area=ed.closest('input-area-v2, .input-area-container, form')||ed;
  area.addEventListener('drop',countExtra);
  ed.addEventListener('paste',countExtra);
  delayedInput.addEventListener('change',()=>{
    setTimeout(()=>{
      const chip=document.createElement('uploader-file-preview');
      chip.textContent=delayedInput.files[0]?.name||'';
      document.body.append(chip);
    },900);
  });
  document.body.append(delayedInput);
  const delayedRes=await api.uploadFile({name:'slow-project.zip',mimeType:'application/zip',base64:btoa('PKslow')});
  const chips=[...document.querySelectorAll('uploader-file-preview')];
  results.push({name:'uploadFile waits for delayed preview without duplicate drop or paste events',ok:delayedRes.uploaded===true && chips.length===1 && chips[0].textContent==='slow-project.zip' && extraEvents===0});
  area.removeEventListener('drop',countExtra);
  ed.removeEventListener('paste',countExtra);
  chips.forEach(c=>c.remove());
  delayedInput.remove();
  function assert(condition, message = 'Assertion failed') { if (!condition) throw new Error(message); }
  function test(name, fn) {
    try { fn(); results.push({ name, ok: true }); }
    catch (error) { results.push({ name, ok: false, error: error.message }); }
  }
  function throws(fn, expected) {
    try { fn(); } catch (error) { assert(expected.test(error.message), error.message); return; }
    throw new Error('Expected a failure.');
  }
  function user(value) { const node = document.createElement('user-query'); node.textContent = value; conversation.append(node); return node; }
  function response(value) {
    const node = document.createElement('model-response');
    const pre = document.createElement('pre');
    const code = document.createElement('code');
    code.className = 'language-javascript';
    code.textContent = value;
    pre.append(code); node.append(pre); conversation.append(node); return node;
  }

  test('finds the Gemini rich text composer', () => assert(api.composer()?.classList.contains('ql-editor')));
  test('fills a multiline prompt without losing indentation', () => {
    api.fillPrompt(id, prompt);
    assert(api.draftText() === prompt, 'Multiline input changed.');
    assert(api.fillPrompt(id, prompt).alreadyFilled, 'A retry should be idempotent.');
  });
  test('preserves a draft belonging to the user', () => {
    api.composer().textContent = 'My unsent draft';
    throws(() => api.fillPrompt(id, prompt), /already contains a draft/);
    assert(api.composer().textContent === 'My unsent draft');
    api.composer().textContent = '';
  });
  test('submits only the exact captured draft, once per explicit click', () => {
    let clicked = 0;
    const button = document.querySelector('.send-button');
    const handler = () => clicked++;
    button.addEventListener('click', handler);
    api.fillPrompt(id, prompt);
    api.submitPrompt(id, prompt);
    assert(clicked === 1);
    throws(() => api.submitPrompt(id, prompt), /already sent/);
    assert(clicked === 1, 'The same exact draft must not be submitted twice.');
    api.composer().textContent = 'A changed draft';
    throws(() => api.submitPrompt(id, prompt), /draft changed/);
    assert(clicked === 1);
    api.composer().textContent = '';
    button.removeEventListener('click', handler);
  });
  test('does not import code from an older conversation turn', () => {
    user('Earlier question'); response('old and unrelated');
    assert(!api.replyFor(id).found);
    user(prompt);
    assert(!api.replyFor(id).found);
  });
  test('matches the request marker and preserves code whitespace and HTML-like text', () => {
    response('  const html = "<script>safe text</script>";\n\n');
    const reply = api.replyFor(id);
    assert(reply.found && reply.blocks.length === 1);
    assert(reply.blocks[0].text === '  const html = "<script>safe text</script>";\n\n');
    assert(reply.blocks[0].language === 'javascript');
  });
  test('refuses to send a captured request again after it appears in the conversation', () => throws(() => api.fillPrompt(id, prompt), /already sent/));
  test('waits for generation to finish before exposing code', () => {
    const stop = document.createElement('button'); stop.setAttribute('aria-label', 'Stop response'); document.body.append(stop);
    assert(api.replyFor(id).busy && !api.replyFor(id).blocks.length);
    stop.remove();
  });
  test('follows a refinement in the same chat, waiting for its own response', () => {
    user('Make that shorter');
    assert(!api.replyFor(id).found);
    response('refined code');
    assert(api.replyFor(id).blocks[0].text === 'refined code');
  });
  test('keeps different captured requests separate', () => {
    user(`[Gemini Edit request: ${other}]\nDifferent file`); response('another request');
    assert(api.replyFor(id).blocks[0].text === 'refined code');
    assert(api.replyFor(other).blocks[0].text === 'another request');
  });
  test('does not silently truncate oversized code blocks', () => {
    user('Return a larger version'); response('x'.repeat(262145));
    const reply = api.replyFor(other);
    assert(reply.blocks[0].oversized && reply.blocks[0].text === '');
  });
  test('reports the exact posted marker before a reply exists but not for duplicates', () => {
    const key = '55555555-5555-4555-a555-555555555555';
    user(`[Gemini Edit request: ${key}]\nA new question`);
    const waiting = api.replyFor(key, true);
    assert(!waiting.found && waiting.exact && waiting.anchorId === key && waiting.url === location.href);
    user(`[Gemini Edit request: ${key}]\nDuplicate question`);
    const duplicate = api.replyFor(key, true);
    assert(!duplicate.found && !duplicate.anchorId && !duplicate.url);
  });
  test('collects trailing presented answer sections without crossing the response footer or next turn', () => {
    const key = '44444444-4444-4444-a444-444444444444';
    user(`[Gemini Edit request: ${key}]\nShow output`);
    const turn = document.createElement('model-response');
    turn.innerHTML = '<div class="presented-response-container"><p>First section</p></div><p hidden>Hidden alternative</p><p>Final section</p><pre><code class="language-sv">logic ready;</code></pre><response-footer><button aria-label="Good response">Good</button></response-footer><p>Unrelated widget</p>';
    conversation.append(turn);
    user('Another question'); response('another answer');
    const result = api.replyFor(key, true);
    assert(result.found && result.text.includes('First section') && result.text.includes('Final section'));
    assert(!/Hidden alternative|Unrelated widget|another answer/.test(result.text));
    assert(result.blocks.length === 1 && result.blocks[0].text === 'logic ready;');
  });
  test('captures visible weather card content next to raw Markdown without exposing hidden rows', () => {
    const key = '66666666-6666-4666-a666-666666666666';
    user(`[Gemini Edit request: ${key}]\nWeather`);
    const turn = document.createElement('model-response');
    turn.innerHTML = '<weather-card style="display:block"><p>Current temperature 32°C</p><weather-forecast-hour><span>4 PM</span><span>31°C</span><span>60%</span></weather-forecast-hour><p hidden>Hidden setting</p></weather-card><div class="presented-response-container"><p>Brief summary</p></div>';
    conversation.append(turn);
    const result = api.replyFor(key, true);
    assert(result.found && result.text.includes('GEMINI_EDIT_EXTRA_BEGIN') && result.text.includes('32°C') && result.text.includes('4 PM · 31°C · 60%') && result.text.includes('Brief summary'));
    assert(!result.text.includes('Hidden setting'));
  });
  test('reads only an unambiguous visible Google Account email', () => {
    const button = document.createElement('button');
    button.setAttribute('aria-label','Tài khoản Google: Work (work@example.com)');
    button.textContent = 'Account';
    document.body.append(button);
    const read = () => { let r; globalThis.messageListener({source:'gemini-edit',type:'account'},{id:'test-extension'},value=>r=value);return r.email; };
    try {
      assert(read() === 'work@example.com');
      let refused;
      globalThis.messageListener({source:'gemini-edit',type:'prepare',requestId:id,prompt,expectedUrl:location.origin+location.pathname,expectedAccountEmail:'personal@example.com'},{id:'test-extension'},value=>refused=value);
      assert(!refused.ok && refused.code==='ACCOUNT_CHANGED');

      const other=button.cloneNode(true);
      other.setAttribute('aria-label','Google Account: Personal (personal@example.com)');
      document.body.append(other);
      try {assert(read()===null, 'A competing email should not be guessed.');} finally {other.remove();}
      button.hidden=true;
      assert(read()===null, 'Hidden account picker data should not be returned.');

      const sidenav = document.createElement('side-navigation-v2');
      const navAccount = document.createElement('button');
      navAccount.setAttribute('title', 'Tiến Phan (tien@example.com)');
      navAccount.textContent = 'Tiến Phan';
      const navAccountUpper = document.createElement('button');
      navAccountUpper.setAttribute('aria-label', 'Google Account: Tien (Tien@example.com)');
      navAccountUpper.textContent = 'Account';
      const convList = document.createElement('conversations-list');
      const convItem = document.createElement('a');
      convItem.setAttribute('data-test-id', 'conversation');
      convItem.setAttribute('href', 'https://gemini.google.com/app/c1');
      convItem.setAttribute('title', 'Email boss@example.com');
      convItem.textContent = 'Email boss@example.com';
      convList.append(convItem);
      sidenav.append(navAccount, navAccountUpper, convList);
      const modelTurn = document.createElement('model-response');
      const fakeInReply = document.createElement('button');
      fakeInReply.setAttribute('aria-label', 'Google Account: Fake (fake@example.com)');
      fakeInReply.textContent = 'Fake';
      modelTurn.append(fakeInReply);
      document.body.append(sidenav, modelTurn);
      try { assert(read().toLowerCase() === 'tien@example.com'); }
      finally { sidenav.remove(); modelTurn.remove(); }
    } finally {button.remove();}
  });
  test('research plan is not a report, and actual completion is scoped to the exact answer', () => {
    const key = 'bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb';
    user(`[Gemini Edit request: ${key}]\nResearch topic`);
    const turn = document.createElement('model-response');
    turn.innerHTML = '<message-content><p>Research plan</p><button>Start research</button><img alt="Decoration"></message-content>';
    conversation.append(turn);
    let result = api.replyFor(key,true);
    assert(result.found && !result.researchReady && !result.imageReady && result.researchState === 'planning');
    const start = turn.querySelector('button');
    let approvals = 0;
    start.onclick = () => approvals++;
    turn.querySelector('message-content').insertAdjacentHTML('beforeend','<research-report data-research-state="completed"><h2>Report</h2><p>The findings</p></research-report>');
    assert(!api.replyFor(key,true).researchReady, 'Start research is still visible');
    start.hidden = true;
    result = api.replyFor(key,true);
    assert(result.researchReady && result.researchState === 'completed' && !result.imageReady && approvals === 0);
  });
  test('a report heading, article or draft with a nested completion marker is not a finished report', () => {
    const key = 'beefbeef-1234-4234-8234-000000000001';
    user(`[Gemini Edit request: ${key}]\nResearch`);
    const turn = document.createElement('model-response');
    turn.innerHTML = '<message-content><deep-research-report><article><h1>Research plan</h1><p>First step</p></article></deep-research-report></message-content>';
    conversation.append(turn);
    assert(!api.replyFor(key,true).researchReady);
    const report = turn.querySelector('deep-research-report');
    report.querySelector('article').dataset.researchState = 'completed';
    for (const [state, expected] of [['draft','planning'],['awaiting_approval','planning'],['running','running'],['failed','failed'],['blocked','blocked'],['cancelled','failed']]) {
      report.dataset.researchState = state;
      const found = api.replyFor(key,true);
      assert(!found.researchReady && found.researchState === expected, state);
    }
    report.removeAttribute('data-research-state');
    report.querySelector('article').removeAttribute('data-research-state');
    report.insertAdjacentHTML('afterend', '<research-report data-research-state="completed"></research-report>');
    assert(!api.replyFor(key,true).researchReady, 'An unrelated empty completed shell is not this answer.');
    report.removeChild(report.firstElementChild);
    report.innerHTML = '<button aria-label="Mở báo cáo">Open</button><button>Chỉnh sửa kế hoạch</button>';
    assert(!api.replyFor(key,true).researchReady);
    report.lastElementChild.hidden = true;
    assert(api.replyFor(key,true).researchReady);
    report.insertAdjacentHTML('afterend', '<div role="alert">Deep Research is blocked</div>');
    assert(api.replyFor(key,true).researchState === 'blocked');
  });
  test('native report completion needs report content or a genuine report action, not a shell or article link', () => {
    const key = 'beefbeef-1234-4234-8234-000000000004';
    user(`[Gemini Edit request: ${key}]\nResearch`);
    const turn = document.createElement('model-response');
    conversation.append(turn);
    const read = html => {
      turn.innerHTML = '<message-content>' + html + '</message-content><response-footer><button aria-label="Good response">Good</button></response-footer>';
      return api.replyFor(key, true);
    };
    for (const body of ['<button>Close</button>', '<h2>Report</h2><article hidden>Draft</article>', '<div role="status">Loading</div>']) {
      assert(!read('<research-report data-research-state="completed">'+body+'</research-report>').researchReady, body);
    }
    assert(!read('<div data-research-state="completed">Research started</div>').researchReady);
    assert(!read('<research-report><article>Draft: <a href="https://example.org/">Open report</a></article></research-report>').researchReady);
    assert(!read('<research-report><button disabled>View report</button></research-report>').researchReady);
    assert(read('<research-report><button>View report</button></research-report>').researchReady);
    assert(read('<article data-research-state="completed"><p>Findings</p></article>').researchReady);
  });
  test('review and approval actions or explicit plan statuses override a stale report marker', () => {
    const key = 'beefbeef-1234-4234-8234-000000000005';
    user(`[Gemini Edit request: ${key}]\nResearch`);
    const turn = document.createElement('model-response');
    conversation.append(turn);
    let clicks = 0;
    turn.onclick = () => clicks++;
    for (const control of ['<button>Review plan</button>', '<button>Approve plan</button>', '<button>Phê duyệt kế hoạch</button>',
        '<div role="status">Awaiting approval</div>', '<div role="status">Research plan</div>', '<div role="status">Chờ phê duyệt</div>']) {
      turn.innerHTML = '<research-report data-research-state="completed"><p>Pending</p><button>Open report</button>'+control+'</research-report>';
      const result = api.replyFor(key,true);
      assert(result.researchState === 'planning' && !result.researchReady && !clicks, control);
    }
  });
  test('a widget Copy action and a partial source never certify the complete answer', () => {
    const key = 'beefbeef-1234-4234-8234-000000000002';
    user(`[Gemini Edit request: ${key}]\nForecast`);
    const turn = document.createElement('model-response');
    turn.innerHTML = '<weather-card style="display:block"><p>32°C</p><button aria-label="Copy response">Copy</button></weather-card>';
    conversation.append(turn);
    let found = api.replyFor(key,true);
    assert(found.markdownState === 'widget-only' && found.completion !== 'finished');
    turn.insertAdjacentHTML('beforeend','<pre><code class="language-markdown"></code></pre><response-footer><button aria-label="Good response">Good</button></response-footer>');
    const code = turn.querySelector('code');
    code.textContent = '<!-- GEMINI_EDIT_MD_BEGIN -->\nFirst line';
    found = api.replyFor(key,true);
    assert(found.markdownState === 'partial' && found.completion === 'finished');
    code.textContent += '\nLast line\n<!-- GEMINI_EDIT_MD_END -->';
    found = api.replyFor(key,true);
    assert(found.markdownState === 'complete' && found.text.includes('Last line'));
  });
  test('a hidden first code draft cannot hide or replace the visible code block', () => {
    const key = 'beefbeef-1234-4234-8234-000000000003';
    user(`[Gemini Edit request: ${key}]\nCode`);
    const turn = document.createElement('model-response');
    turn.innerHTML = '<pre><code hidden>old draft</code><code class="language-sv">logic clk;<span hidden>secret</span></code></pre>';
    conversation.append(turn);
    const found = api.replyFor(key,true);
    assert(found.blocks.length === 1 && found.blocks[0].language === 'sv' && found.blocks[0].text === 'logic clk;');
    assert(!found.text.includes('old draft') && !found.text.includes('secret'));
  });
  test('a missing unsent draft after refresh can be restored without resubmission', () => {
    const fresh = '33333333-3333-4333-a333-333333333333';
    api.composer().textContent = '';
    const lost = api.replyFor(fresh);
    assert(!lost.found && lost.canRestore && /refresh/i.test(lost.message));
    api.composer().textContent = 'A different draft';
    assert(!api.replyFor(fresh).canRestore);
    assert(api.composer().textContent === 'A different draft');
    api.composer().textContent = '';
  });
  test('restored conversation DOM is sufficient to reconnect a sent request', () => {
    const saved = conversation.cloneNode(true);
    conversation.replaceChildren(...saved.childNodes);
    assert(api.replyFor(id).blocks[0].text === 'refined code');
  });
  test('keeps messages from other extensions out of the adapter', () => {
    let replied = false;
    globalThis.messageListener({ source: 'gemini-edit', type: 'ping' }, { id: 'different' }, () => replied = true);
    assert(!replied);
    globalThis.messageListener({ source: 'gemini-edit', type: 'ping' }, { id: 'test-extension' }, (value) => { replied = value.ok; });
    assert(replied);
  });
  test('latest code is detected in a chat started directly in Gemini without a request marker', () => {
    conversation.replaceChildren();
    user('Write a simple loop'); response('for (let i = 0; i < 5; i++) {}');
    const reply = api.replyFor();
    assert(reply.blocks[0].text === 'for (let i = 0; i < 5; i++) {}');
    assert(reply.anchorId === null);
    assert(Boolean(reply.responseKey));
    const previousKey = reply.responseKey;
    user('Keep the same code, explain it'); response('for (let i = 0; i < 5; i++) {}');
    assert(api.replyFor().responseKey !== previousKey, 'A new turn must have its own response identity.');
  });
  test('a direct Gemini follow-up never falls back to code from the preceding answer', () => {
    user('Make the loop shorter');
    assert(!api.replyFor().found);
    response('for (;;) break;');
    assert(api.replyFor().blocks[0].text === 'for (;;) break;');
  });
  try {
    const readyId = '77777777-7777-4777-a777-777777777777';
    const readyPrompt = `[Gemini Edit request: ${readyId}]\nSend after the composer enables its button.`;
    const button = document.querySelector('.send-button');
    let clicked = 0;
    button.addEventListener('click', () => clicked++);
    api.fillPrompt(readyId, readyPrompt);
    button.disabled = true;
    setTimeout(() => { button.disabled = false; }, 50);
    const result = await new Promise((resolve) => {
      const keepAlive = globalThis.messageListener({ source: 'gemini-edit', type: 'waitForSend', requestId: readyId, prompt: readyPrompt }, { id: 'test-extension' }, resolve);
      assert(keepAlive === true, 'The asynchronous message channel must stay open.');
    });
    assert(result.ok && result.ready && clicked===0,'A readiness probe must never click.');
    const commit=(clickBy,type='submitAuthorized')=>new Promise(resolve=>globalThis.messageListener({
      source:'gemini-edit', type, requestId:readyId, prompt:readyPrompt, clickBy
    },{id:'test-extension'},resolve));
    for(const expires of [undefined,Date.now()-1,Date.now()+99999]){
      assert(!(await commit(expires)).ok&&clicked===0,'Invalid or stale permit clicked.');
    }
    assert(!(await commit(undefined,'submit')).ok&&clicked===0,'Legacy submit bypassed final authorization.');
    button.disabled=true;
    assert(!(await commit(Date.now()+1000)).ok&&clicked===0,'Disabled button clicked.');
    button.disabled=false;
    await new Promise(resolve=>setTimeout(resolve,200));
    assert(clicked===0,'A commit waited and clicked later.');
    assert((await commit(Date.now()+1000)).submitted && clicked===1,'Fresh authorization did not click once.');
    assert(!(await commit(Date.now()+1000)).ok&&clicked===1,'Repeated Send clicked again.');
    results.push({ name: 'automatic Send waits briefly for Gemini’s button to become enabled', ok: true });
  } catch (error) { results.push({ name: 'automatic Send waits briefly for Gemini’s button to become enabled', ok: false, error: error.message }); }
  try {
    const key='cccccccc-cccc-4ccc-accc-cccccccccccc';
    user(`[Gemini Edit request: ${key}]\nCreate an image`);
    const turn=document.createElement('model-response');
    turn.innerHTML='<message-content><generated-image><img alt="Generated sample" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"></generated-image></message-content>';
    conversation.append(turn);
    await turn.querySelector('img').decode();
    const answer=api.replyFor(key,true);
    assert(answer.imageReady && !answer.researchReady && answer.text.includes('Generated sample'));
    results.push({name:'matches a loaded generated image without treating it as a research report',ok:true});
  } catch (error) { results.push({name:'matches a loaded generated image without treating it as a research report',ok:false,error:error.message}); }
  test('loaded previews are not delivered when image generation failed, is pending, or the preview has no area', () => {
    const key = 'cccccccc-cccc-4ccc-accc-cccccccccccc';
    const card = conversation.querySelector('generated-image');
    const image = card.querySelector('img');
    const ready = () => api.replyFor(key,true).imageReady;
    assert(ready());
    for (const [name, value] of [['data-state','failed'], ['data-image-state','generating'], ['data-status','blocked'], ['data-generation-state','pending']]) {
      card.setAttribute(name,value);
      assert(!ready(),name+'='+value);
      card.removeAttribute(name);
    }
    card.insertAdjacentHTML('beforeend', '<p role="alert">Image generation failed</p>');
    assert(!ready(), 'visible failure alert');
    card.lastElementChild.hidden = true;
    image.classList.add('placeholder');
    assert(!ready(), 'placeholder');
    image.classList.remove('placeholder');
    image.style.width = '0px';
    assert(!ready(), 'zero width');
    image.style.width = '';
    image.style.height = '0px';
    assert(!ready(), 'zero height');
    image.style.height = '';
    card.insertAdjacentHTML('afterend', '<image-generation-result data-state="pending"><img alt="Pending"></image-generation-result>');
    assert(!ready(), 'another image still pending');
    card.nextElementSibling.hidden = true;
    card.dataset.imageState = 'completed';
    assert(ready(), 'valid result remains selectable');
  });
  test('scoped forecast tabs capture visible wind speed and direction then restore temperature',()=>{
    conversation.innerHTML='<weather-card style="display:block"><div role="tablist"><button role="tab" aria-selected="true">Nhiệt độ</button><button role="tab">Lượng mưa</button><button role="tab">Gió</button></div><button aria-pressed="true">°C</button><ul></ul></weather-card>';
    const card=conversation.firstChild,[temp,rain,wind]=card.querySelectorAll('[role=tab]');
    const show=active=>{
      for(const tab of [temp,rain,wind])tab.setAttribute('aria-selected',String(active===tab));
      card.querySelector('ul').innerHTML=active===wind?'<li>12 SA Đ 6 km/h</li><li>1 SA ĐB 5 km/h</li>':'<li>12 SA 10% 27°</li><li>1 SA 10% 27°</li>';
    };
    temp.onclick=()=>show(temp);wind.onclick=()=>show(wind);show(temp);
    GeminiEditReplyFormat.readWind(card);
    const md=GeminiEditReplyFormat.toMarkdown(card);
    assert(temp.getAttribute('aria-selected')==='true'&&md.includes('| 12 SA | Đ 6 km/h |')&&md.includes('| 1 SA | ĐB 5 km/h |'),md);
  });
  document.getElementById('test-results').textContent = JSON.stringify({ results });
})();
