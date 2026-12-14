'use strict';
const fixtureBackground = GeminiEditBackground.createBackgroundBridge(chrome);
chrome.runtime = {sendMessage:async message=>{
  try{
    // In the UI fixture, legacy review is manual. Automatic collection is
    // exercised independently in tests/background.test.js.
    if(message.type==='refresh'||message.type==='wake')return {ok:true};
    const result=await fixtureBackground.execute(message.type,message.id,message.intent || {});
    return result;
  }catch(error){return {ok:false,error:error.message};}
}};
chrome.tabs.onUpdated.addListener((id,change)=>{if(change.status==='loading'||change.url)fixtureBackground.invalidate(id);});
chrome.tabs.onRemoved.addListener(id=>fixtureBackground.invalidate(id));
