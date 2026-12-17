'use strict';

// Watch the managed Mini popup only. No page clicks, prompts or media.
(function(root){
  // Runs in the page world, without extension data, prompt text or a bridge.
  // Only the managed, still-hidden conversation receives this short rendering pulse.
  function pulse(expected, expires) {
    if (location.origin !== 'https://gemini.google.com' || location.href !== expected ||
        Date.now() >= expires || !document.hidden || window !== window.top ||
        Object.hasOwn(document,'hidden') || Object.hasOwn(document,'visibilityState')) return false;
    const until = Math.min(expires,Date.now()+1800);
    const active = () => !ended && location.href===expected && Date.now()<until;
    const visible = () => !active();
    const state = () => active() ? 'visible' : 'hidden';
    let ended = false;
    const restore = () => {
      if (ended) return;
      ended = true;
      document.removeEventListener('visibilitychange',onChange,true);
      window.removeEventListener('pagehide',restore);
      clearTimeout(timer);
      for (const [key,get] of [['hidden',visible],['visibilityState',state]]) {
        if (Object.getOwnPropertyDescriptor(document,key)?.get === get) delete document[key];
      }
      if (document.hidden && location.href === expected)
        document.dispatchEvent(new Event('visibilitychange'));
    };
    function onChange(event) { if (event.isTrusted) restore(); }
    const timer = setTimeout(restore,Math.max(0,until-Date.now()));
    try {
      Object.defineProperty(document,'hidden',{configurable:true,get:visible});
      Object.defineProperty(document,'visibilityState',{configurable:true,get:state});
      document.addEventListener('visibilitychange',onChange,true);
      window.addEventListener('pagehide',restore,{once:true});
      document.dispatchEvent(new Event('visibilitychange'));
      return true;
    } catch { restore(); return false; }
  }

  function createMiniGuard({browser,storage,getTab,chatRoute,now,sleep,guard}) {
    let due=0, lastId=null, retryAt=0;
    function changed(id){
      if(lastId===null || lastId===id)due=0;
    }
    async function check(c,busy){
      if(c.mode!=='mini' || !browser.windows?.get || now()<due)return;
      due=now()+(busy?2500:30000);
      const {managedGeminiTabId:id}=await storage.get(['managedGeminiTabId']);
      if(!Number.isInteger(id)){due=0;return;}
      if(id!==lastId){lastId=id;retryAt=0;}
      const tab=await getTab(id);
      if(!tab || tab.pendingUrl || !Number.isInteger(tab.windowId))return;
      const route=chatRoute(tab.url);
      if(!route || (c.account && route.fresh!=='https://gemini.google.com'+(c.account==='/app'?'':c.account)+'/app'))return;
      const win=await browser.windows.get(tab.windowId);
      if(win?.type!=='popup')return;
      if(tab.autoDiscardable===true)await browser.tabs.update(id,{autoDiscardable:false}).catch(()=>{});
      if(win.state!=='minimized'||now()<retryAt||(!tab.frozen&&!tab.discarded))return;
      await guard(c);
      if((await storage.get(['managedGeminiTabId'])).managedGeminiTabId!==id)return;
      const current=await getTab(id);
      if(current?.windowId!==tab.windowId||current.pendingUrl||current.url!==tab.url)return;
      if(current.discarded){
        // Active deliveries have their own route and identity checks before reload.
        if(!busy){retryAt=now()+60000;await browser.tabs.reload(id);}
        return;
      }
      if(!current.frozen || !browser.windows.update)return;
      retryAt=now()+60000;
      await browser.windows.update(tab.windowId,{state:'normal',focused:false});
      try {
        for(let i=0;i<8;i++){
          await sleep(200);
          const restored=await getTab(id);
          if(!restored?.frozen || restored.windowId!==tab.windowId)break;
        }
      } finally {
        const after=await browser.windows.get(tab.windowId);
        if(after?.state==='normal' && !after.focused && (await getTab(id))?.windowId===tab.windowId)
          await browser.windows.update(tab.windowId,{state:'minimized'});
      }
    }
    let nextPulse=0;
    async function keepAlive(c,tabId,url){
      if(now()<nextPulse || !chatRoute(url) || !browser.scripting?.executeScript)return false;
      nextPulse=now()+5000;
      const saved=await storage.get(['managedGeminiTabId']);
      if(saved.managedGeminiTabId!==tabId)return false;
      const tab=await getTab(tabId);
      if(!tab || tab.url!==url || tab.pendingUrl || tab.discarded || tab.frozen || tab.status!=='complete')return false;
      const win=await browser.windows.get(tab.windowId);
      if(win.type!=='popup' || win.focused!==false)return false;
      await guard(c);
      if((await storage.get(['managedGeminiTabId'])).managedGeminiTabId!==tabId)return false;
      const current=await getTab(tabId);
      if(current?.windowId!==tab.windowId || current.url!==url || current.pendingUrl || current.frozen || current.discarded)return false;
      return renderHidden(tabId,url);
    }
    async function renderHidden(tabId,url){
      if(!chatRoute(url) || !browser.scripting?.executeScript)return false;
      const expires=now()+2500;
      let timer;
      try {
        const results=await Promise.race([
          browser.scripting.executeScript({target:{tabId,frameIds:[0]},world:'MAIN',func:pulse,args:[url,expires]}),
          new Promise(resolve=>{timer=setTimeout(()=>resolve([]),1200);})
        ]);
        return results?.[0]?.result===true;
      } finally {clearTimeout(timer);}
    }
    return {check,changed,keepAlive};
  }
  root.GeminiEditMiniGuard={createMiniGuard};
  if(typeof module!=='undefined')module.exports={createMiniGuard};
})(globalThis);
