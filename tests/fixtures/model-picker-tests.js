'use strict';
(async function(){
  const picker=globalThis.GeminiEditModelPicker, results=[];
  let root, trigger, model, level, locked, highMissing, ignoreHigh, modelClicks, levelClicks, menus;
  const assert=(v,m='Assertion failed')=>{if(!v)throw Error(m);};
  const close=()=>{for(const menu of menus)menu.remove();menus=[];};
  function menu(){const el=document.createElement('gem-menu');root.append(el);menus.push(el);return el;}
  function option(menu,text,action,checked=false){const el=document.createElement('gem-menu-item');el.setAttribute('role','menuitemradio');el.textContent=text;if(checked){const tick=document.createElement('mat-icon');tick.setAttribute('aria-hidden','true');tick.setAttribute('data-mat-icon-name','check');el.append(tick);}el.onclick=action;menu.append(el);return el;}
  function open(){if(menus.length){close();return;}const main=menu();const neon=option(main,'Neon',()=>{modelClicks++;model='Neon';trigger.textContent=model;close();},model==='Neon');neon.setAttribute('data-test-id','bard-mode-option-e6fa609c3fa255c0');if(locked)neon.setAttribute('aria-disabled','true');option(main,'Trợ giúp hàng ngày 4 Hydrogen',()=>{modelClicks++;model='Hydrogen';trigger.textContent=model;close();},model==='Hydrogen');option(main,'Tự động Thích ứng với nhu cầu của bạn',()=>{modelClicks++;model='Auto';trigger.textContent='Tự động';close();},model==='Auto');const thinking=option(main,'Cấp độ tư duy',()=>{if(menus.length>1)return;const sub=menu();option(sub,'Thấp Nhanh và hiệu quả',()=>{levelClicks++;level='Low';close();},level==='Low');option(sub,'Trung bình Độ sâu cân bằng',()=>{levelClicks++;level='Medium';close();},level==='Medium');if(!highMissing)option(sub,'Cao Cực kỳ kỹ lưỡng',()=>{levelClicks++;if(!ignoreHigh)level='High';close();},level==='High');});thinking.onpointerover=thinking.onclick;}
  function reset(){document.body.querySelector('#fixture')?.remove();root=document.createElement('div');root.id='fixture';document.body.append(root);model='Hydrogen';level='Low';locked=false;highMissing=false;ignoreHigh=false;modelClicks=0;levelClicks=0;menus=[];trigger=document.createElement('button');trigger.setAttribute('data-test-id','bard-mode-menu-button');trigger.textContent=model;trigger.onclick=open;root.append(trigger);}
  const ensure=()=>picker.ensure({composer:()=>trigger,generating:()=>false,deadline:Date.now()+6000});
  await test('compact picker expands its radio options inside the thinking menu row',async()=>{
    trigger.textContent='Gemini Neon';
    trigger.setAttribute('aria-label','Mở công cụ chọn chế độ, hiện tại là Gemini Neon');
    trigger.onclick=()=>{
      if(menus.length){close();return;}
      const row=option(menu(),'Cấp độ tư duy',()=>{
        option(row,'Thấp Nhanh và hiệu quả',()=>{},level==='Low');
        option(row,'Cao Cực kỳ kỹ lưỡng',()=>{level='High';close();},level==='High');
      });
    };
    assert((await ensure()).verified&&level==='High');
  });
  await test('compact Vietnamese picker verifies current model and level without activating its menu',async()=>{
    trigger.textContent='NeonCao';
    trigger.setAttribute('aria-label','Mở công cụ chọn chế độ, hiện tại là Neon Cao');
    trigger.onclick=()=>{throw Error('Unexpected menu');};
    assert((await ensure()).verified&&modelClicks===0&&levelClicks===0);
  });
  async function test(name,fn){reset();try{await fn();results.push({name,ok:true});}catch(e){results.push({name,ok:false,error:e.message});}finally{close();}}
  async function reject(fn){try{await fn();}catch(e){assert(e.code==='MODEL_NOT_READY',e.message);return;}throw Error('Expected blocked model selection');}
  await test('switch to Neon and verify High using tick even when trigger only says Neon',async()=>{const r=await ensure();assert(r.verified&&model==='Neon'&&level==='High'&&modelClicks===1&&levelClicks===1);assert(!menus.length);});
  await test('already selected Neon High leaves settings unchanged',async()=>{model='Neon';trigger.textContent=model;level='High';assert((await ensure()).verified);assert(modelClicks===0&&levelClicks===0&&!menus.length);});
  await test('disabled Neon is refused',async()=>{locked=true;await reject(ensure);assert(modelClicks===0&&levelClicks===0);});
  await test('missing High is refused without silently accepting Low',async()=>{highMissing=true;await reject(ensure);assert(level==='Low'&&levelClicks===0);});
  await test('click without actual High selection fails verification',async()=>{ignoreHigh=true;await reject(ensure);assert(level==='Low'&&levelClicks===1);});
  await test('busy Gemini is not touched',async()=>{await reject(()=>picker.ensure({composer:()=>trigger,generating:()=>true}));assert(modelClicks===0&&levelClicks===0);});
  await test('localized description before model name works without hardcoded option id',()=>{open();const row=menus[0].querySelector('gem-menu-item');row.removeAttribute('data-test-id');row.textContent='Phân tích sâu hơn 4 Neon';assert(picker.modeItem()===row);});
  await test('old test id does not override a different model name',()=>{open();const row=menus[0].querySelector('gem-menu-item');row.textContent='Carbon';assert(picker.modeItem()===null);});
  await test('unique localized model menu button in composer is a fallback',()=>{trigger.removeAttribute('data-test-id');trigger.setAttribute('aria-haspopup','menu');trigger.textContent='Hydrogen';const area=document.createElement('div');area.className='input-area';root.append(area);area.append(trigger);assert(picker.trigger()===trigger);});
  await test('ambiguous model rows are not guessed',()=>{open();const row=menus[0].querySelector('gem-menu-item');row.removeAttribute('data-test-id');option(menus[0],'4 Neon',()=>{});assert(picker.modeItem()===null);});
  await test('Neon Medium selection is verified independently',async()=>{const r=await picker.ensure({composer:()=>trigger,generating:()=>false,preference:'neon-medium'});assert(r.verified&&r.thinking==='Medium'&&level==='Medium'&&model==='Neon');});
  await test('Tasks switches Hydrogen to Neon without Thinking',async()=>{model='Hydrogen';trigger.textContent=model;const r=await picker.ensure({composer:()=>trigger,generating:()=>false,preference:'neon'});assert(r.model==='Neon'&&model==='Neon'&&r.thinking===null&&levelClicks===0);});
  await test('Neon Low selection does not require High',async()=>{model='Neon';trigger.textContent=model;level='High';const r=await picker.ensure({composer:()=>trigger,generating:()=>false,preference:'neon-low'});assert(r.thinking==='Low'&&level==='Low'&&levelClicks===1);});
  await test('Auto selects real localized option without changing thinking level and Hydrogen is rejected',async()=>{model='Neon';trigger.textContent=model;await reject(()=>picker.ensure({composer:()=>trigger,generating:()=>false,preference:'hydrogen'}));const r=await picker.ensure({composer:()=>trigger,generating:()=>false,preference:'auto'});assert(r.model==='Auto'&&model==='Auto'&&levelClicks===0);});
  await test('Vietnamese Heli with child spans and New badge selects Helium High, Medium and Low',async()=>{
    model='Neon';level='Low';trigger.textContent='Neon';
    trigger.onclick=()=>{
      if(menus.length){close();return;}
      const main=menu();
      const heli=option(main,'',()=>{modelClicks++;model='Heli';trigger.textContent='Heli';trigger.setAttribute('aria-label','Mở công cụ chọn chế độ, hiện tại là Heli');close();},model==='Heli');
      const d=document.createElement('span');d.textContent='Trợ giúp hằng ngày';
      const n=document.createElement('span');n.textContent='Heli';
      const b=document.createElement('span');b.textContent='Mới';
      heli.append(d,n,b);
      option(main,'Phân tích sâu hơn Neon',()=>{modelClicks++;model='Neon';trigger.textContent='Neon';close();},model==='Neon');
      const thinking=option(main,'Cấp độ tư duy',()=>{if(menus.length>1)return;const sub=menu();option(sub,'Thấp Nhanh và hiệu quả',()=>{levelClicks++;level='Low';close();},level==='Low');option(sub,'Trung bình Độ sâu cân bằng',()=>{levelClicks++;level='Medium';close();},level==='Medium');option(sub,'Cao Cực kỳ kỹ lưỡng',()=>{levelClicks++;level='High';close();},level==='High');});
      thinking.onpointerover=thinking.onclick;
    };
    let r=await picker.ensure({composer:()=>trigger,generating:()=>false,preference:'helium-high'});
    assert(r.verified&&r.model==='Helium'&&r.thinking==='High'&&model==='Heli'&&level==='High');
    r=await picker.ensure({composer:()=>trigger,generating:()=>false,preference:'helium-medium'});
    assert(r.verified&&r.model==='Helium'&&r.thinking==='Medium'&&level==='Medium');
    r=await picker.ensure({composer:()=>trigger,generating:()=>false,preference:'helium-low'});
    assert(r.verified&&r.model==='Helium'&&r.thinking==='Low'&&level==='Low');
  });
  await test('flattened Vietnamese Heli and Neon without 4 match modeItem',()=>{
    const main=menu();
    const heli=option(main,'Trợ giúp hằng ngày Heli Mới',()=>{});
    const neon=option(main,'Phân tích sâu hơn Neon',()=>{});
    assert(picker.modeItem(document,'Helium')===heli);
    assert(picker.modeItem(document,'Neon')===neon);
  });
  await test('compact Vietnamese HeliCao picker verifies without opening menu',async()=>{
    trigger.textContent='HeliCao';
    trigger.setAttribute('aria-label','Mở công cụ chọn chế độ, hiện tại là Heli Cao');
    trigger.onclick=()=>{throw Error('Unexpected menu');};
    const r=await picker.ensure({composer:()=>trigger,generating:()=>false,preference:'helium-high'});
    assert(r.verified&&r.model==='Helium'&&r.thinking==='High'&&modelClicks===0&&levelClicks===0);
  });
  await test('fallback trigger matches Heli and Helium near composer',()=>{
    for(const text of ['Heli','Helium']){
      reset();
      trigger.removeAttribute('data-test-id');
      trigger.setAttribute('aria-haspopup','menu');
      trigger.textContent=text;
      const area=document.createElement('div');
      area.className='input-area';
      root.append(area);
      area.append(trigger);
      assert(picker.trigger()===trigger,text);
    }
  });
  await test('Tasks switches Neon to Heli without touching thinking level',async()=>{
    model='Neon';trigger.textContent='Neon';
    trigger.onclick=()=>{
      if(menus.length){close();return;}
      const main=menu();
      option(main,'Trợ giúp hằng ngày Heli Mới',()=>{modelClicks++;model='Heli';trigger.textContent='Heli';close();},model==='Heli');
      option(main,'Phân tích sâu hơn Neon',()=>{modelClicks++;model='Neon';trigger.textContent='Neon';close();},model==='Neon');
    };
    const r=await picker.ensure({composer:()=>trigger,generating:()=>false,preference:'helium'});
    assert(r.verified&&r.model==='Helium'&&r.thinking===null&&model==='Heli'&&levelClicks===0);
  });
  await test('English Everyday help Helium New and 4 Helium match modeItem',()=>{
    const main=menu();
    const row=option(main,'Everyday help Helium New',()=>{});
    assert(picker.modeItem(document,'Helium')===row);
    row.textContent='4 Helium';
    assert(picker.modeItem(document,'Helium')===row);
  });
  await test('ambiguous Helium rows are refused',()=>{
    const main=menu();
    option(main,'Heli',()=>{});
    option(main,'4 Helium',()=>{});
    assert(picker.modeItem(document,'Helium')===null);
  });
  await test('dynamic modelSpec selects Argon/Ar with High thinking and without thinking',async()=>{
    const argonSpec={model:'Argon',aliases:['Argon','Ar'],descriptions:[],thinking:'High',otherAliases:['Neon','Helium']};
    model='Neon';level='Low';trigger.textContent='Neon';
    trigger.onclick=()=>{
      if(menus.length){close();return;}
      const main=menu();
      option(main,'Siêu tốc độ Ar Mới',()=>{modelClicks++;model='Ar';trigger.textContent='Ar';trigger.setAttribute('aria-label','Mở công cụ chọn chế độ, hiện tại là Ar');close();},model==='Ar');
      option(main,'Phân tích sâu hơn Neon',()=>{modelClicks++;model='Neon';trigger.textContent='Neon';close();},model==='Neon');
      const thinking=option(main,'Cấp độ tư duy',()=>{if(menus.length>1)return;const sub=menu();option(sub,'Thấp Nhanh và hiệu quả',()=>{levelClicks++;level='Low';close();},level==='Low');option(sub,'Cao Cực kỳ kỹ lưỡng',()=>{levelClicks++;level='High';close();},level==='High');});
      thinking.onpointerover=thinking.onclick;
    };
    let r=await picker.ensure({composer:()=>trigger,generating:()=>false,preference:'argon-high',modelSpec:argonSpec});
    assert(r.verified&&r.model==='Argon'&&r.thinking==='High'&&model==='Ar'&&level==='High');
    model='Neon';trigger.textContent='Neon';trigger.removeAttribute('aria-label');levelClicks=0;
    r=await picker.ensure({composer:()=>trigger,generating:()=>false,preference:'argon',modelSpec:{...argonSpec,thinking:null}});
    assert(r.verified&&r.model==='Argon'&&r.thinking===null&&model==='Ar'&&levelClicks===0);
  });
  await test('dynamic modelSpec escapes regex metacharacters and rejects invalid specs or conflicts',async()=>{
    const special={model:'Gemini 5 (Pro)',aliases:['Gemini 5 (Pro)'],descriptions:[],thinking:null,otherAliases:['Neon']};
    const main=menu();
    const row=option(main,'Special mode Gemini 5 (Pro) New',()=>{});
    assert(picker.modeItem(document,special)===row);
    trigger.textContent='Neon';
    trigger.setAttribute('aria-label','Open mode picker, currently Gemini 5 (Pro)');
    await reject(()=>picker.ensure({composer:()=>trigger,generating:()=>false,preference:'g5',modelSpec:special,deadline:Date.now()+400}));
    await reject(()=>picker.ensure({composer:()=>trigger,generating:()=>false,preference:'bad',modelSpec:{model:'',aliases:[]}}));
  });
  await test('Flash Lite is not Flash, including accessible labels',async()=>{
    trigger.textContent='Flash Lite';
    trigger.onclick=()=>{};
    const check=(name,other)=>picker.ensure({composer:()=>trigger,generating:()=>false,deadline:Date.now()+300,
      modelSpec:{model:name,aliases:[name],otherAliases:[other],thinking:null}});
    await reject(()=>check('Flash','Flash Lite'));
    trigger.setAttribute('aria-label','Open model picker, currently Flash Lite');
    assert((await check('Flash Lite','Flash')).verified);
  });
  document.getElementById('test-results').textContent=JSON.stringify({results});
})();
