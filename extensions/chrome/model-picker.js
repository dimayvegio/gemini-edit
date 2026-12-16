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
  const choices={neon:['Neon',null],'neon-high':['Neon','High'],'neon-medium':['Neon','Medium'],'neon-low':['Neon','Low'],hydrogen:['Hydrogen',null],auto:['Auto',null]};
  const modelName=(value,model)=>{
    const text=norm(value);
    if(model==='Auto')return /^(?:auto|automatic|tự động)(?:\s|$)/i.test(text);
    return new RegExp('^(?:gemini\\s+)?(?:4\\s+)?'+model+'(?:\\s|$|[(),])','i').test(text);
  };
  const levelName=(value,level)=>({High:/^(?:cao|high)(?:\s|$|[():,.-])|^cực kỳ kỹ lưỡng(?:\s|$)/i,Medium:/^(?:medium|trung bình)(?:\s|$|[():,.-])|^độ sâu cân bằng(?:\s|$)/i,Low:/^(?:low|thấp)(?:\s|$|[():,.-])|^nhanh và hiệu quả(?:\s|$)/i}[level]||/$a/).test(norm(value));
  const exactLevel=(value,level)=>({High:/(?:^|\s)(?:high|cao)(?:\s|$|[(),])/i,Medium:/(?:^|\s)(?:medium|trung bình)(?:\s|$|[(),])/i,Low:/(?:^|\s)(?:low|thấp)(?:\s|$|[(),])/i}[level]||/$a/).test(norm(value));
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
    // Compact layouts expand thinking levels inside the parent menu item.
    // Keep those radio options, but deduplicate wrappers for the same option.
    return nodes.filter(el => !nodes.some(other => other !== el && other.contains(el) &&
      !/^(?:thinking level|cấp độ tư duy|mức suy nghĩ|mức độ suy nghĩ|mức độ tư duy|mức tư duy)(?:\s|$|:)/i.test(label(other))));
  }
  function checked(el) {
    if (!el) return false;
    if (['aria-checked','aria-selected','data-selected','data-checked'].some(key => el.getAttribute(key)==='true')) return true;
    // A tick in a visible menu item, not the radio's unchecked outline.
    return [...el.querySelectorAll('mat-icon, [data-mat-icon-name], [data-icon], [fonticon], .material-icons, .material-symbols-outlined')].some(icon => icon.getClientRects().length && getComputedStyle(icon).visibility !== 'hidden' && !icon.closest('[hidden], [inert]') && [icon.getAttribute('data-mat-icon-name'),icon.getAttribute('data-icon'),icon.getAttribute('fonticon'),icon.textContent].some(v => /^(?:check|check_circle|done|done_all|radio_button_checked|check_small)$/i.test(norm(v))));
  }
  function modeItem(doc = document, model='Neon') {
    const all=items(doc);
    const name=model==='Auto'?/^(?:auto|automatic|tự động)$/i:new RegExp('^(?:gemini\\s+)?(?:4\\s+)?'+model+'$','i');
    const descriptions={Neon:/^(?:phân tích sâu hơn|deep(?:er)? analysis|deep(?:er)? thinking)\s*(?:gemini\s+)?4\s+neon$/i,Hydrogen:/^(?:trợ giúp hàng ngày|everyday help|daily help)\s*(?:gemini\s+)?4\s+hydrogen$/i,Auto:/^(?:auto|automatic|tự động)\s+(?:thích ứng với nhu cầu của bạn|adapts to your needs)$/i};
    const matches=all.filter(el=>name.test(label(el))||descriptions[model]?.test(label(el))||[...el.querySelectorAll('*')].some(child=>!child.children.length&&visible(child)&&name.test(label(child))));
    return unique(matches);
  }
  function thinkingItem(doc = document) { return unique(items(doc).filter(el => /^(?:thinking level|cấp độ tư duy|mức suy nghĩ|mức độ suy nghĩ|mức độ tư duy|mức tư duy)(?:\s|$|[:])/i.test(label(el)))); }
  function levelItem(doc=document,level='High'){return unique(items(doc).filter(el=>levelName(label(el).replace(/^(?:Đã chọn|Selected)\s+/i,''),level)));}
  function highItem(doc=document){return levelItem(doc,'High');}
  async function ensure({composer, generating, deadline = Date.now()+9000, doc = document, preference='neon-high'} = {}) {
    const choice=Object.hasOwn(choices,preference)?choices[preference]:null;if(!choice)throw error('Unsupported Gemini model preference.');
    const [model,level]=choice, requested=choice.filter(Boolean).join(' ');
    const guard=()=>{if(Date.now()>=deadline)throw error('Timed out verifying '+requested+'. Prompt was not sent.');if(!composer()||generating())throw error('Gemini is not ready to change its model. Wait until it finishes.');};
    const wait=async(fn,message,limit=3200)=>{const until=Math.min(deadline,Date.now()+limit);do{guard();const result=fn();if(result)return result;await sleep(100);}while(Date.now()<until);throw error(message);};
    const click=el=>{guard();if(!enabled(el))throw error('The requested Gemini control is disabled. Prompt was not sent.');el.click();};
    const getTrigger=()=>{const el=trigger(doc);if(!el)throw error('Cannot identify the Gemini model picker. Open Gemini and retry.');return el;};
    const modelSelected=()=>{
      const button=trigger(doc);
      const current=norm(button?.getAttribute('aria-label')).match(/^(?:Mở công cụ chọn chế độ,\s*hiện tại là|Open (?:mode|model) picker,\s*currently(?: selected)?)\s+(.+)$/i);
      const visibleName=label(button);
      if(!current)return modelName(visibleName,model);
      // Compact pickers can show only an icon, or join Neon and Cao.
      // A conflicting visible model still blocks delivery.
      return modelName(current[1],model)&&!['Auto','Neon','Hydrogen','Carbon'].some(other=>other!==model&&modelName(visibleName,other));
    };
    const levelSelected=()=>{const value=triggerLabel(trigger(doc));return modelSelected()&&exactLevel(value,level)&&!['High','Medium','Low'].some(other=>other!==level&&exactLevel(value,other));};
    const open=async()=>{if(!menus(doc).length)click(getTrigger());await wait(()=>menus(doc).length,'Cannot open the Gemini model menu.');};
    const findLevel=async()=>{await open();let option=levelItem(doc,level);if(!option){const row=await wait(()=>thinkingItem(doc),'Thinking level is unavailable.');guard();row.scrollIntoView({block:'nearest'});const rect=row.getBoundingClientRect();for(const type of ['pointerover','mouseover','mouseenter','mousemove'])row.dispatchEvent(new (type.startsWith('pointer')?PointerEvent:MouseEvent)(type,{bubbles:true,clientX:rect.left+rect.width/2,clientY:rect.top+rect.height/2}));await sleep(300);if(!levelItem(doc,level))click(row);option=await wait(()=>levelItem(doc,level),level+' thinking option was not found.');}return option;};
    let touched=false;
    try{
      guard();await wait(()=>trigger(doc),'Cannot identify the Gemini model picker. Open Gemini and retry.');
      if(!modelSelected()){touched=true;await open();const option=await wait(()=>modeItem(doc,model),model+' is not available in this account or menu.');if(!checked(option))click(option);await wait(modelSelected,'Could not verify '+model+' was selected.');}
      if(level&&!levelSelected()){
        touched=true;const option=await findLevel();if(!checked(option)){click(option);await sleep(300);if(!levelSelected()){await findLevel();await wait(()=>checked(levelItem(doc,level)),level+' thinking could not be verified.');}}
      }
      guard();if(!modelSelected())throw error(model+' selection changed. Prompt was not sent.');
      return {verified:true,model,thinking:level};
    }finally{if(touched&&Date.now()<deadline&&menus(doc).length){const btn=trigger(doc);if(enabled(btn))btn.click();}}
  }
  root.GeminiEditModelPicker={ensure,trigger,checked,modeItem,thinkingItem,highItem};
})(globalThis);
