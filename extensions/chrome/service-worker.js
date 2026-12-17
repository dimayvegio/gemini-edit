'use strict';

importScripts('protocol.js','auth.js','mini-guard.js','page-client.js','background-bridge.js');
const bridge = GeminiEditBackground.createBackgroundBridge(chrome);
const ALARM = 'gemini-edit-background-poll';
let timer = null, running = false, requested = false;

async function ensureAlarm(paired) {
  if (!paired) { await chrome.alarms.clear(ALARM); return; }
  const existing = await chrome.alarms.get(ALARM);
  if (existing && existing.periodInMinutes <= 0.5) return;
  try { await chrome.alarms.create(ALARM, { periodInMinutes: 0.5 }); }
  catch { if (!existing) await chrome.alarms.create(ALARM, { periodInMinutes: 1 }); }
}
function wake() {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  if (running) { requested = true; return; }
  running = true;
  void (async()=>{
    let result = {paired:false};
    try {result=await bridge.tick();await ensureAlarm(result.paired);}
    catch(error){console.warn('Gemini Edit background poll:',error.message);result={paired:true,connected:false};}
    finally {
      running=false;
      if(requested){requested=false;wake();}
      else if(result.paired)timer=setTimeout(wake,result.connected?(result.active?800:1500):5000);
    }
  })();
}
function setup(){
  void chrome.sidePanel.setPanelBehavior({openPanelOnActionClick:true}).catch(console.error);
  void chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'}).catch(console.error).finally(wake);
}
chrome.runtime.onInstalled.addListener(setup);
chrome.runtime.onStartup.addListener(setup);
chrome.alarms.onAlarm.addListener(alarm=>{if(alarm.name===ALARM)wake();});
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area==='local'&&['connection','quietMode','geminiTabId','modelPreference','geminiAccountRoute','geminiAccountEmail'].some(key=>key in changes)){bridge.settingsChanged(changes);wake();}
});
chrome.tabs.onUpdated.addListener((id,change)=>{
  if(change.status==='loading'||change.url)bridge.invalidate(id);
  if(change.frozen===true||change.discarded===true||change.autoDiscardable===true||change.status==='complete'){
    bridge.tabHealthChanged(id);
    wake();
  }else if(change.url)wake();
});
chrome.tabs.onRemoved.addListener(id=>{bridge.invalidate(id);wake();});
chrome.runtime.onMessage.addListener((message,sender,respond)=>{
  if(sender.id===chrome.runtime.id&&sender.tab&&sender.frameId===0&&
     sender.url?.startsWith('https://gemini.google.com/')&&message?.source==='gemini-edit-answer'&&message.type==='changed'){
    wake();return;
  }
  // Only this extension's side panel may invoke manual actions. A website or
  // even our content script cannot supply credentials, commands or arbitrary URLs.
  if(sender.id!==chrome.runtime.id||sender.url!==chrome.runtime.getURL('sidepanel.html')||message?.source!=='gemini-edit-panel')return;
  if(message.type==='wake'){wake();respond({ok:true});return;}
  if(!['insert','send','refresh'].includes(message.type)||message.type!=='refresh'&&!/^[0-9a-f-]{36}$/.test(message.id||'')){respond({ok:false,error:'Invalid background action.'});return;}
  void bridge.execute(message.type,message.id,message.intent || {}).then(result=>respond(result),error=>respond({ok:false,error:error.message})).finally(wake);
  return true;
});
// Re-establish scheduling whenever Chrome starts or revives the worker.
// One signed long poll independent of serialized page work, including ZIP uploads.
async function listenForClose() {
  let delay = 3000;
  try {
    if (await bridge.waitForClose()) delay = 100;
  } catch { /* Pairing changes and service restarts are transient. */ }
  setTimeout(listenForClose, delay);
}
setup();
void listenForClose();
