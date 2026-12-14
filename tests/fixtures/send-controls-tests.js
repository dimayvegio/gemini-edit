'use strict';

(async function () {
  const controls = globalThis.GeminiEditSendControls;
  const results = [];
  const id = '11111111-1111-4111-a111-111111111111';
  const prompt = `[Gemini Edit request: ${id}]\nRewrite my code.`;
  const scope = document.createElement('input-area-v2');
  const editor = document.createElement('textarea');
  const outside = document.createElement('div');
  document.body.append(scope, outside);
  scope.append(editor);
  const assert = (value, message = 'Assertion failed') => { if (!value) throw Error(message); };
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  let sent, submitted, clicks, api;
  function reset() {
    scope.replaceChildren(editor); outside.replaceChildren(); editor.value = prompt;
    sent = false; submitted = new Set(); clicks = 0;
    api = controls.createSubmitter({composer: () => editor, draftText: el => el.value, posted: () => sent, submittedRequests: submitted});
  }
  function button(attrs = {}, parent = scope, icon = null) {
    const el = document.createElement(attrs.role ? 'div' : 'button');
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    if (icon) { const node = document.createElement('mat-icon'); node.textContent = icon; el.append(node); }
    el.addEventListener('click', () => clicks++);
    parent.append(el); return el;
  }
  async function test(name, fn) {
    reset();
    try { await fn(); results.push({name, ok:true}); }
    catch(error) { results.push({name, ok:false, error:error.message}); }
  }
  function rejects(fn, code) { try { fn(); } catch(e) { assert(e.code === code, e.code + ': ' + e.message); return; } throw Error('Expected rejection ' + code); }
  async function rejectsAsync(fn, code) { try { await fn(); } catch(e) { assert(e.code === code, e.code + ': ' + e.message); return; } throw Error('Expected rejection ' + code); }
  await test('legacy Send class and English label', () => {
    button({'class':'send-button','aria-label':'Send message'}); assert(api.submitPrompt(id,prompt).submitted); assert(clicks===1); rejects(()=>api.submitPrompt(id,prompt),'ALREADY_SENT'); editor.value='changed draft'; rejects(()=>api.submitPrompt(id,prompt),'DRAFT_CHANGED'); assert(clicks===1);
  });
  await test('Vietnamese aria-label with keyboard hint', () => {
    button({'aria-label':'Gửi tin nhắn (Enter)'}); api.submitPrompt(id,prompt); assert(clicks===1);
  });
  await test('alternate data-testid and role button', () => {
    button({role:'button','data-testid':'send-prompt-button'},scope); api.submitPrompt(id,prompt); assert(clicks===1);
  });
  await test('mattooltip localized label', () => {
    button({'mattooltip':'Gửi lời nhắc'}); api.submitPrompt(id,prompt); assert(clicks===1);
  });
  await test('scoped icon-only Send, unrelated upload icon is not clicked', () => {
    const good=button({},scope,'send'); button({'aria-label':'Upload file'},scope,'arrow_upward'); button({},outside,'send');
    assert(controls.findSend(editor).button===good); api.submitPrompt(id,prompt); assert(clicks===1);
  });
  await test('ignore history and hidden buttons', () => {
    const history=document.createElement('model-response'); outside.append(history); button({'aria-label':'Send'},history); button({'aria-label':'Send','hidden':''});
    const good=button({'aria-label':'Send'}); assert(controls.findSend(editor).button===good); api.submitPrompt(id,prompt); assert(clicks===1);
  });
  await test('ambiguous controls refuse to click even if one is disabled', () => {
    button({'aria-label':'Send'}); button({'aria-label':'Send','disabled':''}); rejects(()=>api.submitPrompt(id,prompt),'SEND_AMBIGUOUS'); assert(clicks===0);
  });
  await test('disabled scoped button must not fall back to unrelated Send', () => {
    button({'aria-label':'Send','aria-disabled':'true'}); button({'aria-label':'Send'},outside); rejects(()=>api.submitPrompt(id,prompt),'SEND_NOT_READY'); assert(clicks===0);
  });
  await test('generic submit and out-of-scope icons are insufficient', () => {
    button({type:'submit'}); button({},outside,'arrow_upward'); rejects(()=>api.submitPrompt(id,prompt),'SEND_NOT_READY'); assert(clicks===0);
  });
  await test('Vietnamese Stop control blocks sending', () => {
    button({'aria-label':'Dừng phản hồi'}); button({'aria-label':'Send'}); rejects(()=>api.submitPrompt(id,prompt),'SEND_BLOCKED'); assert(clicks===0);
  });
  await test('manual Send is acknowledged without another click', () => {
    sent=true; editor.value=''; button({'aria-label':'Send'}); const reply=api.submitPrompt(id,prompt); assert(reply.alreadySent&&reply.submitted); assert(clicks===0);
  });
  await test('changed draft does not send', () => {
    editor.value='User changed this'; button({'aria-label':'Send'}); rejects(()=>api.submitPrompt(id,prompt),'DRAFT_CHANGED'); assert(clicks===0);
  });
  await test('waits longer than the old 1.5 second window', async () => {
    const el=button({'aria-label':'Send','disabled':''}); setTimeout(()=>el.disabled=false,2100);
    assert((await api.waitForSend(id,prompt)).ready);assert(clicks===0);
    assert(api.submitPrompt(id,prompt).submitted); assert(clicks===1);
  });
  await test('input nudge wakes a controlled composer without changing its draft', async () => {
    const el=button({'aria-label':'Send','disabled':''}); let nudges=0;
    editor.addEventListener('input',()=>{nudges++; el.disabled=false;},{once:true});
    await api.waitForSend(id,prompt); assert(nudges===1&&editor.value===prompt&&clicks===0);
    api.submitPrompt(id,prompt); assert(clicks===1);
  });
  await test('draft changed during wait prevents the click', async () => {
    const el=button({'aria-label':'Send','disabled':''}); setTimeout(()=>{editor.value='Different draft';el.disabled=false;},40);
    await rejectsAsync(()=>api.waitForSend(id,prompt),'DRAFT_CHANGED'); assert(clicks===0);
  });
  await test('manual send during wait is acknowledged without clicking', async () => {
    button({'aria-label':'Send','disabled':''}); setTimeout(()=>{sent=true;editor.value='';},40);
    const reply=await api.waitForSend(id,prompt); assert(reply.alreadySent&&clicks===0);
  });
  await test('expired caller deadline never clicks even if a button becomes enabled later', async () => {
    const el=button({'aria-label':'Send','disabled':''}); setTimeout(()=>el.disabled=false,250);
    await rejectsAsync(()=>api.waitForSend(id,prompt,Date.now()+70),'SEND_NOT_READY'); await delay(300); assert(clicks===0);
    rejects(()=>api.submitPrompt(id,prompt,Date.now()-1),'SEND_NOT_READY'); assert(clicks===0);
  });
  await test('nested role wrapper and native button count as one control',()=>{
    const wrapper=button({role:'button','aria-label':'Gửi tới Gemini'}); const native=button({'aria-label':'Gửi tới Gemini'},wrapper);
    assert(controls.findSend(editor).button===native);api.submitPrompt(id,prompt);assert(submitted.size===1);
  });
  await test('Vietnamese Send question label is recognized',()=>{button({'aria-label':'Gửi câu hỏi'});api.submitPrompt(id,prompt);assert(clicks===1);});
  document.getElementById('test-results').textContent=JSON.stringify({results});
})();
