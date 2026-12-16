'use strict';

// Watch the managed Mini popup only. No page clicks, prompts or media.
(function(root){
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
    return {check,changed};
  }
  root.GeminiEditMiniGuard={createMiniGuard};
  if(typeof module!=='undefined')module.exports={createMiniGuard};
})(globalThis);
