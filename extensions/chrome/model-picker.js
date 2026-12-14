'use strict';

// Public DOM controls only. Do not change accounts, quotas or private API state.
(function(root) {
  if (root.GeminiEditModelPicker) return;
  const TRIGGER = 'button[data-test-id="bard-mode-menu-button"], button[data-testid="bard-mode-menu-button"], button[aria-label*="mode picker" i], button[aria-label*="model picker" i], button[aria-label*="chế độ" i], button[aria-label*="chọn mô hình" i]';
  const MENU = 'gem-menu, [role="menu"], [role="listbox"]';
  const ITEMS = 'gem-menu-item, [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"]';
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const norm = s => String(s || '').normalize('NFC').replace(/\s+/g,' ').trim();
  const label = el => norm(el?.innerText || el?.textContent || '');
  const visible = el => !!(el?.isConnected && el.getClientRects().length && !el.closest('[hidden], [aria-hidden="true"], [inert]') && getComputedStyle(el).visibility !== 'hidden');
  const enabled = el => visible(el) && !el.matches(':disabled, [disabled]') && !el.closest('[aria-disabled="true"], [data-disabled="true"]');
  const unique = list => list.length === 1 ? list[0] : null;
  const error = message => Object.assign(new Error(message), {code:'MODEL_NOT_READY'});
  const neon = value => /(?:^|\s)(?:gemini\s+)?(?:4\s+)?neon(?:\s|$|[(),])/i.test(norm(value));
  const high = value => /^(?:cao|high)(?:\s|$|[():,.-])|^cực kỳ kỹ lưỡng(?:\s|$)/i.test(norm(value));
  const low = value => /(?:^|\s)(?:low|medium|thấp|trung bình)(?:\s|$|[(),])/i.test(norm(value));
  const triggerLabel = el => norm([label(el),el?.getAttribute('aria-label'),el?.getAttribute('title')].filter(Boolean).join(' '));
  function trigger(doc = document) {
    const candidates = [...doc.querySelectorAll(TRIGGER)].filter(visible);
    const exact = candidates.filter(el => /bard-mode-menu-button/.test(el.getAttribute('data-test-id') || el.getAttribute('data-testid') || ''));
    if(exact.length||candidates.length)return unique(exact.length ? exact : candidates);
    // Gemini occasionally changes the test-id or localizes its accessible name.
    // Fall back only to a unique model-labelled menu button near the composer.
    const fallback=[...doc.querySelectorAll('button[aria-haspopup="menu"], button[aria-haspopup="listbox"]')].filter(el=>visible(el)&&el.closest('input-area-v2, input-area, .input-area-container, .input-area, [data-test-id="input-area"]')&&/^(?:auto|automatic|tự động|(?:gemini\s+)?(?:4\s+)?(?:neon|hydrogen|carbon))(?:\s+(?:high|medium|low|cao|trung bình|thấp))?$/i.test(label(el)));
    return unique(fallback);
  }
  function menus(doc = document) { return [...doc.querySelectorAll(MENU)].filter(visible); }
  function items(doc = document) {
    const nodes = [...doc.querySelectorAll(ITEMS)].filter(el => visible(el) && !!el.closest(MENU));
    return nodes.filter(el => !nodes.some(other => other !== el && other.contains(el)));
  }
  function checked(el) {
    if (!el) return false;
    if (['aria-checked','aria-selected','data-selected','data-checked'].some(key => el.getAttribute(key)==='true')) return true;
    // A tick in a visible menu item, not the radio's unchecked outline.
    return [...el.querySelectorAll('mat-icon, [data-mat-icon-name], [data-icon], [fonticon], .material-icons, .material-symbols-outlined')].some(icon => icon.getClientRects().length && getComputedStyle(icon).visibility !== 'hidden' && !icon.closest('[hidden], [inert]') && [icon.getAttribute('data-mat-icon-name'),icon.getAttribute('data-icon'),icon.getAttribute('fonticon'),icon.textContent].some(v => /^(?:check|check_circle|done|done_all|radio_button_checked|check_small)$/i.test(norm(v))));
  }
  function modeItem(doc = document) {
    const all = items(doc);
    const known = all.filter(el => el.getAttribute('data-test-id')==='bard-mode-option-e6fa609c3fa255c0' || el.getAttribute('data-testid')==='bard-mode-option-e6fa609c3fa255c0');
    const name=/^(?:gemini\s+)?(?:4\s+)?neon$/i;
    const matches=all.filter(el=>name.test(label(el))||/^(?:phân tích sâu hơn|deep(?:er)? analysis|deep(?:er)? thinking)\s*(?:gemini\s+)?4\s+neon$/i.test(label(el))||[...el.querySelectorAll('*')].some(child=>!child.children.length&&visible(child)&&name.test(label(child))));
    // Do not trust an old model id that now labels a different model.
    const preferred=known.filter(el=>matches.includes(el));
    return unique(preferred.length ? preferred : matches);
  }
  function thinkingItem(doc = document) { return unique(items(doc).filter(el => /^(?:thinking level|cấp độ tư duy|mức suy nghĩ|mức độ suy nghĩ|mức độ tư duy|mức tư duy)(?:\s|$|[:])/i.test(label(el)))); }
  function highItem(doc = document) { return unique(items(doc).filter(el => high(label(el)))); }
  async function ensure({composer, generating, deadline = Date.now()+9000, doc = document} = {}) {
    const guard = () => {
      if (Date.now() >= deadline) throw error('Timed out verifying Neon High. Prompt was not sent.');
      if (!composer() || generating()) throw error('Gemini is not ready to change its model. Wait until it finishes.');
    };
    const wait = async (fn, message, limit=3200) => {
      const until=Math.min(deadline, Date.now()+limit);
      do { guard(); const result=fn(); if(result)return result; await sleep(100); } while(Date.now()<until);
      throw error(message);
    };
    const click = el => { guard(); if(!enabled(el))throw error('The requested Gemini control is disabled. Prompt was not sent.'); el.click(); };
    const getTrigger = () => { const el=trigger(doc); if(!el)throw error('Cannot identify the Gemini model picker. Select Neon High manually or choose Use current Gemini model.'); return el; };
    const open = async () => {
      if (!menus(doc).length) click(getTrigger());
      await wait(()=>menus(doc).length, 'Cannot open the Gemini model menu. Prompt was not sent.');
    };
    let touched = false;
    try {
      guard(); let btn=await wait(()=>trigger(doc),'Cannot identify the Gemini model picker. Open Gemini and retry, or choose Use current Gemini model.');
      if (!neon(triggerLabel(btn))) {
        touched=true; await open();
        const model=await wait(()=>modeItem(doc),'Neon is not available in this account or menu. Prompt was not sent.');
        if(!checked(model))click(model);
        await wait(()=>neon(triggerLabel(trigger(doc))),'Could not verify Neon was selected. Prompt was not sent.');
      }
      // Some layouts show only "Neon" in the trigger even when High is selected.
      // Verify the submenu's actual radio/check indicator; do not infer High.
      btn=getTrigger(); const initial=triggerLabel(btn);
      if (!(neon(initial) && /(?:^|\s)(?:high|cao)(?:\s|$|[(),])/i.test(initial) && !low(initial))) {
        touched=true; await open();
        let option=highItem(doc);
        if(!option) {
          const row=await wait(()=>thinkingItem(doc),'Thinking level is unavailable. Select Neon High manually or use current model.');
          guard();
          const rect=row.getBoundingClientRect();
          for(const type of ['pointerover','mouseover','mouseenter','mousemove']) row.dispatchEvent(new (type.startsWith('pointer')?PointerEvent:MouseEvent)(type,{bubbles:true,clientX:rect.left+rect.width/2,clientY:rect.top+rect.height/2}));
          await sleep(300);
          if(!highItem(doc))click(row);
          option=await wait(()=>highItem(doc),'High / Cao option was not found. Prompt was not sent.');
        }
        if(!checked(option)) {
          click(option); await sleep(300);
          const current=triggerLabel(trigger(doc));
          if (!(neon(current)&&/(?:^|\s)(?:high|cao)(?:\s|$|[(),])/i.test(current)&&!low(current))) {
            await open();
            if(!highItem(doc)) {
              const row=await wait(()=>thinkingItem(doc),'Cannot reopen thinking level to verify High.');
              const rect=row.getBoundingClientRect();
              row.dispatchEvent(new PointerEvent('pointerover',{bubbles:true,clientX:rect.left+rect.width/2,clientY:rect.top+rect.height/2}));
              row.dispatchEvent(new MouseEvent('mouseover',{bubbles:true,clientX:rect.left+rect.width/2,clientY:rect.top+rect.height/2}));
              await sleep(300); if(!highItem(doc))click(row);
            }
            await wait(()=>checked(highItem(doc)), 'High / Cao could not be verified. Prompt was not sent.');
          }
        }
      }
      guard(); if(!neon(triggerLabel(getTrigger())))throw error('Neon selection changed. Prompt was not sent.');
      return {verified:true,model:'Neon',thinking:'High'};
    } finally {
      if(touched && Date.now()<deadline && menus(doc).length) { const btn=trigger(doc); if(enabled(btn))btn.click(); }
    }
  }
  root.GeminiEditModelPicker={ensure,trigger,checked,modeItem,thinkingItem,highItem};
})(globalThis);
