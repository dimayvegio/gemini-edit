'use strict';

// Public DOM controls only. Do not change accounts, quotas or private API state.
(function(root) {
  if (root.GeminiEditModelPicker) return;
  const TRIGGER = 'button[data-test-id="bard-mode-menu-button"], button[data-testid="bard-mode-menu-button"], button[aria-label*="mode picker" i], button[aria-label*="model picker" i], button[aria-label*="chế độ" i], button[aria-label*="chọn mô hình" i]';
  const MENU = 'gem-menu, [role="menu"], [role="listbox"]';
  const ITEMS = 'gem-menu-item, [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"]';
  const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
  const LEVELS = new Set(['High', 'Medium', 'Low']);
  const BUILTIN_ALIASES = ['Auto', 'Automatic', 'Tự động', 'Neon', 'Helium', 'Heli', 'Hydrogen', 'Carbon'];
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const norm = s => String(s || '').normalize('NFC').replace(/\s+/g,' ').trim();
  const escapeRegex = s => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const label = el => norm(el?.innerText || el?.textContent || '');
  const visible = el => !!(el?.isConnected && el.getClientRects().length && !el.closest('[hidden], [aria-hidden="true"], [inert]') && getComputedStyle(el).visibility !== 'hidden');
  const enabled = el => visible(el) && !el.matches(':disabled, [disabled]') && !el.closest('[aria-disabled="true"], [data-disabled="true"]');
  const unique = list => list.length === 1 ? list[0] : null;
  const error = message => Object.assign(new Error(message), {code:'MODEL_NOT_READY'});
  const choices={neon:['Neon',null],'neon-high':['Neon','High'],'neon-medium':['Neon','Medium'],'neon-low':['Neon','Low'],helium:['Helium',null],'helium-high':['Helium','High'],'helium-medium':['Helium','Medium'],'helium-low':['Helium','Low'],auto:['Auto',null]};
  const builtinSpecs={
    Auto:{model:'Auto',aliases:['Auto','Automatic','Tự động'],descriptions:['Thích ứng với nhu cầu của bạn','Adapts to your needs'],otherAliases:['Neon','Helium','Heli','Hydrogen','Carbon']},
    Neon:{model:'Neon',aliases:['Neon'],descriptions:['Phân tích sâu hơn','Deep analysis','Deeper analysis','Deep thinking','Deeper thinking'],otherAliases:['Auto','Automatic','Tự động','Helium','Heli','Hydrogen','Carbon']},
    Helium:{model:'Helium',aliases:['Helium','Heli'],descriptions:['Trợ giúp hằng ngày','Trợ giúp hàng ngày','Everyday help','Daily help','Faster answers','Faster','Fast','Nhanh hơn','Nhanh'],otherAliases:['Auto','Automatic','Tự động','Neon','Hydrogen','Carbon']},
    Hydrogen:{model:'Hydrogen',aliases:['Hydrogen'],descriptions:['Trợ giúp hằng ngày','Trợ giúp hàng ngày','Everyday help','Daily help'],otherAliases:['Auto','Automatic','Tự động','Neon','Helium','Heli','Carbon']}
  };
  function cleanString(value, maxLen) {
    if (typeof value !== 'string') return '';
    const text = norm(value);
    return !text || text.length > maxLen || CONTROL_CHARS.test(text) ? '' : text;
  }
  function cleanList(list, maxItems, maxLen) {
    if (!Array.isArray(list)) return [];
    const out = [];
    const seen = new Set();
    for (const entry of list) {
      const text = cleanString(entry, maxLen);
      if (!text) continue;
      const key = text.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(text);
      if (out.length >= maxItems) break;
    }
    return out;
  }
  function sanitizeSpec(spec) {
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
    const model = cleanString(spec.model, 40);
    if (!model) return null;
    const aliases = cleanList(spec.aliases, 8, 40);
    if (!aliases.length) return null;
    if (spec.descriptions !== undefined && !Array.isArray(spec.descriptions)) return null;
    const descriptions = cleanList(spec.descriptions || [], 9, 80);
    if (spec.otherAliases !== undefined && !Array.isArray(spec.otherAliases)) return null;
    const otherAliases = cleanList(spec.otherAliases || [], 32, 40);
    const thinking = spec.thinking == null ? null : (typeof spec.thinking === 'string' && LEVELS.has(spec.thinking) ? spec.thinking : undefined);
    if (thinking === undefined) return null;
    return { model, aliases, descriptions, thinking, otherAliases };
  }
  function tokenPattern(aliases) {
    const sorted = [...new Set(aliases.filter(Boolean))].sort((a, b) => b.length - a.length).map(escapeRegex);
    return sorted.length ? '(?:' + sorted.join('|') + ')' : null;
  }
  function isAutoSpec(spec) {
    return spec.model.toLowerCase() === 'auto' && spec.aliases.some(a => /^(?:auto|automatic|tự động)$/i.test(a));
  }
  function specFrom(modelOrSpec, thinking = null) {
    if (typeof modelOrSpec === 'string') {
      const base = builtinSpecs[modelOrSpec];
      if (base) return { ...base, aliases: [...base.aliases], descriptions: [...base.descriptions], otherAliases: [...base.otherAliases], thinking };
      const cleaned = cleanString(modelOrSpec, 40);
      if (!cleaned) return null;
      return { model: cleaned, aliases: [cleaned], descriptions: [], otherAliases: [], thinking };
    }
    return sanitizeSpec(modelOrSpec);
  }
  function modelName(value, spec) {
    const text = norm(value);
    const token = tokenPattern(spec.aliases);
    if (!token) return false;
    // A longer model name is not a thinking level (Flash vs Flash Lite).
    const prefix = isAutoSpec(spec) ? '' : '^(?:gemini\\s+)?(?:4\\s+)?';
    return new RegExp((prefix || '^') + token + '(?:[ ,(]+(?:high|medium|low|cao|trung bình|thấp)\\)?)?$', 'i').test(text);
  }
  const levelName=(value,level)=>({High:/^(?:cao|high)(?:\s|$|[():,.-])|^cực kỳ kỹ lưỡng(?:\s|$)/i,Medium:/^(?:medium|trung bình)(?:\s|$|[():,.-])|^độ sâu cân bằng(?:\s|$)/i,Low:/^(?:low|thấp)(?:\s|$|[():,.-])|^nhanh và hiệu quả(?:\s|$)/i}[level]||/$a/).test(norm(value));
  const exactLevel=(value,level)=>({High:/(?:^|\s)(?:high|cao)(?:\s|$|[(),])/i,Medium:/(?:^|\s)(?:medium|trung bình)(?:\s|$|[(),])/i,Low:/(?:^|\s)(?:low|thấp)(?:\s|$|[(),])/i}[level]||/$a/).test(norm(value));
  const triggerLabel = el => norm([label(el),el?.getAttribute('aria-label'),el?.getAttribute('title')].filter(Boolean).join(' '));
  function trigger(doc = document, extraAliases = []) {
    const candidates = [...doc.querySelectorAll(TRIGGER)].filter(visible);
    const exact = candidates.filter(el => /bard-mode-menu-button/.test(el.getAttribute('data-test-id') || el.getAttribute('data-testid') || ''));
    if(exact.length||candidates.length)return unique(exact.length ? exact : candidates);
    // Gemini occasionally changes the test-id or localizes its accessible name.
    // Fall back only to a unique model-labelled menu button near the composer.
    const allAliases = [...BUILTIN_ALIASES, ...cleanList(extraAliases, 32, 40)];
    const token = tokenPattern(allAliases);
    const fallbackRe = new RegExp('^(?:(?:gemini\\s+)?(?:4\\s+)?' + token + ')(?:\\s+(?:high|medium|low|cao|trung bình|thấp))?$', 'i');
    const fallback=[...doc.querySelectorAll('button[aria-haspopup="menu"], button[aria-haspopup="listbox"]')].filter(el=>visible(el)&&el.closest('input-area-v2, input-area, .input-area-container, .input-area, [data-test-id="input-area"]')&&fallbackRe.test(label(el)));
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
  function conflictAliases(spec) {
    const own = new Set(spec.aliases.map(a => a.toLowerCase()));
    const out = [];
    const seen = new Set();
    for (const alias of [...BUILTIN_ALIASES, ...(spec.otherAliases || [])]) {
      const key = alias.toLowerCase();
      if (own.has(key) || seen.has(key)) continue;
      seen.add(key);
      out.push(alias);
    }
    return out;
  }
  function modeItem(doc = document, modelOrSpec = 'Neon') {
    const spec = specFrom(modelOrSpec);
    if (!spec) return null;
    const all = items(doc);
    const token = tokenPattern(spec.aliases);
    if (!token) return null;
    const name = isAutoSpec(spec)
      ? new RegExp('^' + token + '$', 'i')
      : new RegExp('^(?:gemini\\s+)?(?:4\\s+)?' + token + '$', 'i');
    const descToken = tokenPattern(spec.descriptions);
    const descriptionRe = descToken
      ? (isAutoSpec(spec)
          ? new RegExp('^' + token + '\\s+' + descToken + '$', 'i')
          : new RegExp('^' + descToken + '\\s*(?:gemini\\s+)?(?:4\\s+)?' + token + '(?:\\s+(?:mới|new))?$', 'i'))
      : null;
    const others = conflictAliases(spec);
    const otherToken = tokenPattern(others);
    const genericRe = !descriptionRe && !isAutoSpec(spec)
      ? new RegExp((otherToken ? '^(?!.*(?:' + otherToken + '))' : '^') + '[^\\r\\n]{2,80}\\s+(?:gemini\\s+)?(?:4\\s+)?' + token + '(?:\\s+(?:mới|new))?$', 'i')
      : null;
    const matches = all.filter(el => {
      const text = label(el);
      return name.test(text) ||
        Boolean(descriptionRe && descriptionRe.test(text)) ||
        Boolean(genericRe && genericRe.test(text)) ||
        [...el.querySelectorAll('*')].some(child => !child.children.length && visible(child) && name.test(label(child)));
    });
    return unique(matches);
  }
  function thinkingItem(doc = document) { return unique(items(doc).filter(el => /^(?:thinking level|cấp độ tư duy|mức suy nghĩ|mức độ suy nghĩ|mức độ tư duy|mức tư duy)(?:\s|$|[:])/i.test(label(el)))); }
  function levelItem(doc=document,level='High'){return unique(items(doc).filter(el=>levelName(label(el).replace(/^(?:Đã chọn|Selected)\s+/i,''),level)));}
  function highItem(doc=document){return levelItem(doc,'High');}
  async function ensure({composer, generating, deadline = Date.now()+9000, doc = document, preference='neon-high', modelSpec=null} = {}) {
    let spec = null;
    if (modelSpec != null) {
      spec = sanitizeSpec(modelSpec);
      if (!spec) throw error('Unsupported Gemini model preference.');
    } else {
      const choice = Object.hasOwn(choices, preference) ? choices[preference] : null;
      if (!choice) throw error('Unsupported Gemini model preference.');
      spec = specFrom(choice[0], choice[1]);
      if (!spec) throw error('Unsupported Gemini model preference.');
    }
    const model = spec.model, level = spec.thinking, requested = [model, level].filter(Boolean).join(' ');
    const extraAliases = [...spec.aliases, ...spec.otherAliases];
    const others = conflictAliases(spec);
    const guard=()=>{if(Date.now()>=deadline)throw error('Timed out verifying '+requested+'. Prompt was not sent.');if(!composer()||generating())throw error('Gemini is not ready to change its model. Wait until it finishes.');};
    const wait=async(fn,message,limit=3200)=>{const until=Math.min(deadline,Date.now()+limit);do{guard();const result=fn();if(result)return result;await sleep(100);}while(Date.now()<until);throw error(message);};
    const click=el=>{guard();if(!enabled(el))throw error('The requested Gemini control is disabled. Prompt was not sent.');el.click();};
    const getTrigger=()=>{const el=trigger(doc, extraAliases);if(!el)throw error('Cannot identify the Gemini model picker. Open Gemini and retry.');return el;};
    const modelSelected=()=>{
      const button=trigger(doc, extraAliases);
      const current=norm(button?.getAttribute('aria-label')).match(/^(?:Mở công cụ chọn chế độ,\s*hiện tại là|Open (?:mode|model) picker,\s*currently(?: selected)?)\s+(.+)$/i);
      const visibleName=label(button);
      if(!current)return modelName(visibleName,spec);
      // Compact pickers can show only an icon, or join Neon and Cao.
      // A conflicting visible model still blocks delivery.
      return modelName(current[1],spec)&&!others.some(other=>modelName(visibleName,{model:other,aliases:[other]}));
    };
    const levelSelected=()=>{const value=triggerLabel(trigger(doc, extraAliases));return modelSelected()&&exactLevel(value,level)&&!['High','Medium','Low'].some(other=>other!==level&&exactLevel(value,other));};
    const open=async()=>{if(!menus(doc).length)click(getTrigger());await wait(()=>menus(doc).length,'Cannot open the Gemini model menu.');};
    const findLevel=async()=>{await open();let option=levelItem(doc,level);if(!option){const row=await wait(()=>thinkingItem(doc),'Thinking level is unavailable.');guard();row.scrollIntoView({block:'nearest'});const rect=row.getBoundingClientRect();for(const type of ['pointerover','mouseover','mouseenter','mousemove'])row.dispatchEvent(new (type.startsWith('pointer')?PointerEvent:MouseEvent)(type,{bubbles:true,clientX:rect.left+rect.width/2,clientY:rect.top+rect.height/2}));await sleep(300);if(!levelItem(doc,level))click(row);option=await wait(()=>levelItem(doc,level),level+' thinking option was not found.');}return option;};
    let touched=false;
    try{
      guard();await wait(()=>trigger(doc, extraAliases),'Cannot identify the Gemini model picker. Open Gemini and retry.');
      if(!modelSelected()){touched=true;await open();const option=await wait(()=>modeItem(doc,spec),model+' is not available in this account or menu.');if(!checked(option))click(option);await wait(modelSelected,'Could not verify '+model+' was selected.');}
      if(level&&!levelSelected()){
        touched=true;const option=await findLevel();if(!checked(option)){click(option);await sleep(300);if(!levelSelected()){await findLevel();await wait(()=>checked(levelItem(doc,level)),level+' thinking could not be verified.');}}
      }
      guard();if(!modelSelected())throw error(model+' selection changed. Prompt was not sent.');
      return {verified:true,model,thinking:level};
    }finally{if(touched&&Date.now()<deadline&&menus(doc).length){const btn=trigger(doc, extraAliases);if(enabled(btn))btn.click();}}
  }
  root.GeminiEditModelPicker={ensure,trigger,checked,modeItem,thinkingItem,highItem};
})(globalThis);
