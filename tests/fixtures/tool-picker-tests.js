'use strict';
(async function () {
  const fixture = document.querySelector('#fixture'), results = [];
  const picker = globalThis.GeminiEditToolPicker;
  let area, editor, trigger, menu, choice, opened, clicked, forbidden, changed, busy;
  const composer = () => editor;
  const assert = (ok, message = 'Assertion failed') => { if (!ok) throw new Error(message); };
  const guard = () => { if (changed) throw Object.assign(new Error('Session changed'), {code: 'SESSION_CHANGED'}); };
  const ensure = (preference = 'deep-research', options = {}) => picker.ensure({
    composer, generating: () => busy, guard, preference, deadline: Date.now() + 700, ...options
  });
  async function reject(fn, code = 'TOOL_NOT_READY') {
    try { await fn(); } catch (e) { assert(e.code === code, e.message); return; }
    throw new Error('Expected blocked tool selection.');
  }
  function chip(text = 'Deep Research') {
    const el = document.createElement('button');
    el.setAttribute('aria-label', 'Remove ' + text);
    el.textContent = text;
    el.onclick = () => forbidden++;
    area.append(el);
    return el;
  }
  function reset() {
    fixture.innerHTML = '<model-response><button>Tools</button><button>Deep Research</button><button>Start research</button></model-response>' +
      '<input-area-v2><textarea></textarea><button type="button" id="tools" aria-haspopup="menu" aria-expanded="false" aria-controls="popup">Tools</button>' +
      '<button type="button">Send</button></input-area-v2><gem-menu id="popup" hidden><gem-menu-item role="menuitem">Deep Research</gem-menu-item>' +
      '<button>Start research</button><button>Upgrade</button></gem-menu>';
    area = fixture.querySelector('input-area-v2');
    editor = area.querySelector('textarea');
    trigger = fixture.querySelector('#tools');
    menu = fixture.querySelector('#popup');
    choice = menu.firstElementChild;
    opened = clicked = forbidden = 0;
    changed = busy = false;
    for (const button of fixture.querySelectorAll('button')) button.onclick = () => forbidden++;
    trigger.onclick = () => { opened++; trigger.setAttribute('aria-expanded', 'true'); menu.hidden = false; };
    choice.onclick = () => { clicked++; menu.hidden = true; trigger.setAttribute('aria-expanded', 'false'); chip(choice.textContent); };
  }
  async function test(name, fn) {
    reset();
    try {
      await fn();
      assert(!forbidden, 'Touched an unrelated, confirmation, or Send control.');
      results.push({name, ok: true});
    } catch (e) { results.push({name, ok: false, error: e.message}); }
  }
  await test('Deep Research opens only the composer menu and verifies the chip without starting a plan', async () => {
    const value = await ensure();
    assert(value.verified && value.tool === 'deep-research' && opened === 1 && clicked === 1);
    assert((await ensure()).verified && clicked === 1 && opened === 1);
  });
  await test('Vietnamese image selection waits for a real pressed state, ignoring hidden duplicates', async () => {
    trigger.textContent = 'Công cụ';
    trigger.removeAttribute('aria-controls');
    choice.textContent = 'Tạo hình ảnh';
    menu.insertAdjacentHTML('beforeend', '<button hidden>Tạo hình ảnh</button>');
    choice.onclick = () => {
      clicked++; menu.hidden = true;
      setTimeout(() => area.insertAdjacentHTML('beforeend', '<button aria-pressed="true">Tạo ảnh</button>'), 120);
    };
    assert((await ensure('image')).verified && clicked === 1);
    area.lastElementChild.setAttribute('aria-pressed', 'false');
    await reject(() => picker.assertSelected({composer, preference: 'image'}));
  });
  await test('Add files menu supports localized research labels, not a bare file picker', async () => {
    trigger.textContent = 'Thêm tệp';
    choice.textContent = 'Nghiên cứu chuyên sâu';
    trigger.removeAttribute('aria-haspopup');
    await reject(() => ensure());
    assert(!opened);
    trigger.setAttribute('aria-haspopup', 'menu');
    assert((await ensure()).verified && clicked === 1);
  });
  await test('chat and prompt-only search work without any tool UI and never inspect the draft as a chip', async () => {
    area.remove();
    editor = document.createElement('div');
    editor.contentEditable = 'true';
    editor.innerHTML = '<button aria-pressed="true">Deep Research</button>';
    fixture.append(editor);
    for (const mode of ['chat', 'deep-search']) assert((await ensure(mode)).verified);
    await reject(() => ensure('image'));
    assert(!opened);
  });
  await test('an image chip blocks chat, prompt-only search and research; never silently clears it', async () => {
    chip('Create images');
    for (const mode of ['chat', 'deep-search', 'deep-research']) await reject(() => ensure(mode));
    assert((await ensure('image')).verified && !opened);
  });
  await test('ambiguous or unavailable active tools fail closed', async () => {
    const active = chip();
    active.disabled = true;
    await reject(() => ensure());
    active.disabled = false;
    chip('Generate an image');
    await reject(() => ensure());
    assert(!opened);
  });
  await test('unknown preferences, busy sessions, drafts and deadlines do not touch tools', async () => {
    await reject(() => ensure('unknown'));
    await reject(() => ensure('deep-research', {deadline: Date.now() - 1}));
    busy = true;
    await reject(() => ensure());
    busy = false;
    editor.value = 'Keep me';
    await reject(() => ensure());
    assert(!opened && editor.value === 'Keep me');
  });
  await test('disabled or ambiguous options are never clicked', async () => {
    choice.setAttribute('aria-disabled', 'true');
    await reject(() => ensure());
    assert(!clicked);
    reset();
    menu.append(choice.cloneNode(true));
    await reject(() => ensure());
    assert(!clicked);
  });
  await test('an upgrade, research start action or foreign popup cannot impersonate a tool', async () => {
    choice.setAttribute('aria-label', 'Start research');
    await reject(() => ensure());
    assert(!clicked);
    reset();
    choice.innerHTML = '<span>Deep Research</span> Upgrade';
    await reject(() => ensure());
    assert(!clicked);
    reset();
    trigger.setAttribute('aria-controls', 'different');
    await reject(() => ensure());
    assert(!clicked);
  });
  await test('pre-open menus and dialogs prevent selection', async () => {
    menu.hidden = false;
    await reject(() => ensure());
    menu.hidden = true;
    fixture.insertAdjacentHTML('beforeend', '<div role="dialog">Confirm</div>');
    await reject(() => ensure());
    assert(!opened && !clicked);
  });
  await test('a mere suggestion or a selection click that produces no active chip is not sufficient', async () => {
    area.insertAdjacentHTML('beforeend', '<button>Create images</button>');
    choice.textContent = 'Create images';
    choice.onclick = () => { clicked++; menu.hidden = true; };
    await reject(() => ensure('image'));
    assert(opened === 1 && clicked === 1);
  });
  await test('an account or chat switch between menu and option prevents the second click', async () => {
    trigger.addEventListener('click', () => { changed = true; });
    await reject(() => ensure(), 'SESSION_CHANGED');
    assert(opened === 1 && !clicked);
  });
  await test('replaced composers and newly busy pages prevent selecting a stale option', async () => {
    trigger.addEventListener('click', () => {
      const next = editor.cloneNode(); editor.replaceWith(next); editor = next;
    });
    await reject(() => ensure());
    assert(!clicked);
    reset();
    trigger.addEventListener('click', () => { busy = true; });
    await reject(() => ensure());
    assert(!clicked);
  });
  await test('form submit triggers and links are not treated as tool controls', async () => {
    trigger.type = 'submit';
    await reject(() => ensure());
    assert(!opened);
    reset();
    choice.innerHTML = '<a href="#unwanted">Deep Research</a>';
    await reject(() => ensure());
    assert(!clicked && !location.hash);
  });
  await test('short selected image labels count only for active controls; blocking dialogs are rechecked before Send', async () => {
    area.insertAdjacentHTML('beforeend', '<button aria-pressed="true">Image</button>');
    assert((await ensure('image')).verified && !opened);
    await reject(() => ensure('chat'));
    fixture.insertAdjacentHTML('beforeend', '<dialog open>Confirm</dialog>');
    await reject(() => picker.assertSelected({composer, preference: 'image'}));
  });
  await test('unknown layouts with a visible research chip cannot authorize chat, search or research', async () => {
    const marker = chip();
    fixture.append(editor, marker);
    area.remove();
    for (const mode of ['chat', 'deep-search', 'deep-research']) await reject(() => ensure(mode));
    assert(!opened && !clicked);
  });
  await test('duplicate tool triggers, hidden triggers and false aria labels do not authorize a click', async () => {
    const clone = trigger.cloneNode(true);
    area.append(clone);
    await reject(() => ensure());
    assert(!opened);
    clone.remove();
    trigger.style.opacity = '0';
    await reject(() => ensure());
    assert(!opened);
    trigger.style.opacity = '';
    trigger.setAttribute('aria-label', 'Send');
    await reject(() => ensure());
    assert(!opened);
  });
  await test('attachment removal is never mistaken for active image generation', async () => {
    trigger.remove();
    area.insertAdjacentHTML('beforeend', '<button aria-label="Remove image">Image</button>');
    await reject(() => ensure('image'));
    assert((await ensure('chat')).verified && !opened);
  });
  await test('nested menu buttons require matching action labels, not an upgrade or confirmation', async () => {
    choice.innerHTML = '<button type="button" aria-label="Start research">Deep Research</button>';
    await reject(() => ensure());
    assert(!clicked);
    menu.hidden = true;
    choice.firstElementChild.removeAttribute('aria-label');
    assert((await ensure()).verified && clicked === 1);
  });
  document.querySelector('#test-results').textContent = JSON.stringify({results});
})();
