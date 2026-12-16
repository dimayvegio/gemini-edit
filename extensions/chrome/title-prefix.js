'use strict';

// Only work on the row resolved by the bridge's Gemini conversation ID.
(function(root) {
  const prefix = '[Gemini-Edit] : ';
  function prefixed(value, fallback = '') {
    let name = String(value || '').replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!name) throw Error('Gemini chưa có tên cuộc trò chuyện.');
    if (/^\[Gemini-Edit(?:\]|-[\w-]+\])/i.test(name)) return name;
    const alt = String(fallback || '').replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
    if (/^\[Gemini Edit request:/i.test(name) && alt) name = alt;
    if (name.length > 60) name = name.slice(0, 57).trimEnd() + '…';
    return prefix + name;
  }

  function prepare(item, button, doc) {
    const actions = 'button,[role="menuitem"],[role="button"],[data-test-id="rename-button"],[tabindex="0"]';
    const displayed = el => el.getClientRects().length && !el.closest('[inert],[hidden],[disabled],[aria-disabled="true"]') &&
      el.checkVisibility({visibilityProperty:true,opacityProperty:true});
    const normalize = text => (text || '').normalize('NFC').trim().replace(/\s+/g,' ').toLowerCase();
    function candidates() {
      const roots = [doc], result=[];
      for (const scope of roots) {
        for (const el of scope.querySelectorAll('*')) {
          if (el.shadowRoot) roots.push(el.shadowRoot);
          if (!el.matches(actions) || !displayed(el) || el.closest('nav,article,model-response,user-query,pre')) continue;
          const labels=[el.getAttribute('aria-label'),el.innerText,...Array.from(el.children,child=>child.innerText)];
          if (labels.some(t=>/^(?:rename|đổi tên)$/.test(normalize(t)))) result.push(el);
        }
      }
      return result;
    }
    const prior = new Set(candidates());
    const locate = () => {
      const found=candidates().filter(el=>!prior.has(el));
      const targets=found.filter(el=>!found.some(other=>other!==el && el.contains(other)));
      return targets.length===1 ? targets[0] : null;
    };
    async function retry() {
      if (!item.row.isConnected || !item.row.contains(button) || button.getAttribute('aria-expanded')==='true') return;
      button.scrollIntoView({block:'nearest',inline:'nearest'});
      button.focus({preventScroll:true});
      const icon=button.querySelector('mat-icon,svg,[data-mat-icon-name="more_vert"]');
      if(icon){
        icon.dispatchEvent(new MouseEvent('click',{bubbles:true,composed:true,cancelable:true,view:doc.defaultView}));
        await new Promise(resolve=>setTimeout(resolve,300));
        if(locate() || !button.isConnected || button.getAttribute('aria-expanded')==='true')return;
      }
      for(const type of ['keydown','keyup'])button.dispatchEvent(new KeyboardEvent(type,{
        key:'Enter',code:'Enter',keyCode:13,which:13,bubbles:true,cancelable:true,composed:true
      }));
    }
    return {locate,retry};
  }
  root.GeminiEditTitlePrefix={prepare,prefixed};
})(globalThis);
