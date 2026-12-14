'use strict';
(async function(){
  const picker=globalThis.GeminiEditModelPicker, results=[];
  let root, trigger, model, level, locked, highMissing, ignoreHigh, modelClicks, levelClicks, menus;
  const assert=(v,m='Assertion failed')=>{if(!v)throw Error(m);};
  const close=()=>{for(const menu of menus)menu.remove();menus=[];};
  function menu(){const el=document.createElement('gem-menu');root.append(el);menus.push(el);return el;}
  function option(menu,text,action,checked=false){const el=document.createElement('gem-menu-item');el.setAttribute('role','menuitemradio');el.textContent=text;if(checked){const tick=document.createElement('mat-icon');tick.setAttribute('aria-hidden','true');tick.setAttribute('data-mat-icon-name','check');el.append(tick);}el.onclick=action;menu.append(el);return el;}
  function open(){if(menus.length){close();return;}const main=menu();const neon=option(main,'Neon',()=>{modelClicks++;model='Neon';trigger.textContent=model;close();},model==='Neon');neon.setAttribute('data-test-id','bard-mode-option-e6fa609c3fa255c0');if(locked)neon.setAttribute('aria-disabled','true');option(main,'Hydrogen',()=>{throw Error('Wrong model');});const thinking=option(main,'Cấp độ tư duy',()=>{if(menus.length>1)return;const sub=menu();option(sub,'Thấp',()=>{throw Error('Wrong level');},level==='Low');if(!highMissing)option(sub,'Cao Cực kỳ kỹ lưỡng',()=>{levelClicks++;if(!ignoreHigh)level='High';close();},level==='High');});thinking.onpointerover=thinking.onclick;}
  function reset(){document.body.querySelector('#fixture')?.remove();root=document.createElement('div');root.id='fixture';document.body.append(root);model='Hydrogen';level='Low';locked=false;highMissing=false;ignoreHigh=false;modelClicks=0;levelClicks=0;menus=[];trigger=document.createElement('button');trigger.setAttribute('data-test-id','bard-mode-menu-button');trigger.textContent=model;trigger.onclick=open;root.append(trigger);}
  const ensure=()=>picker.ensure({composer:()=>trigger,generating:()=>false,deadline:Date.now()+6000});
  async function test(name,fn){reset();try{await fn();results.push({name,ok:true});}catch(e){results.push({name,ok:false,error:e.message});}finally{close();}}
  async function reject(fn){try{await fn();}catch(e){assert(e.code==='MODEL_NOT_READY',e.message);return;}throw Error('Expected blocked model selection');}
  await test('switch to Neon and verify High using tick even when trigger only says Neon',async()=>{const r=await ensure();assert(r.verified&&model==='Neon'&&level==='High'&&modelClicks===1&&levelClicks===1);assert(!menus.length);});
  await test('already selected Neon High leaves settings unchanged',async()=>{model='Neon';trigger.textContent=model;level='High';assert((await ensure()).verified);assert(modelClicks===0&&levelClicks===0&&!menus.length);});
  await test('disabled Neon is refused',async()=>{locked=true;await reject(ensure);assert(modelClicks===0&&levelClicks===0);});
  await test('missing High is refused without silently accepting Low',async()=>{highMissing=true;await reject(ensure);assert(level==='Low'&&levelClicks===0);});
  await test('click without actual High selection fails verification',async()=>{ignoreHigh=true;await reject(ensure);assert(level==='Low'&&levelClicks===1);});
  await test('busy Gemini is not touched',async()=>{await reject(()=>picker.ensure({composer:()=>trigger,generating:()=>true}));assert(modelClicks===0&&levelClicks===0);});
  document.getElementById('test-results').textContent=JSON.stringify({results});
})();
