'use strict';
(function(){
  const $=id=>document.getElementById(id);
  const results=[];
  function check(name,assertion){results.push({name,ok:Boolean(assertion)});}
  const chats=[{id:'a',title:'One'},{id:'b',title:'Two'}];
  const state=(activeChat,props={})=>window.dispatchEvent(new MessageEvent('message',{data:{
    type:'state',activeChat,chats,busy:false,jobs:[],files:[],...props
  }}));
  const choose=(id,value)=>{$(id).value=value;$(id).dispatchEvent(new Event('change'));};
  const last=()=>window.composerEvents.at(-1);
  try {
    check('webview handshake',last()?.type==='ready');
    state('a');
    for(const id of ['searchWorkspace','restoreCheckpoint','openTerminal','commitStaged']){
      $(id).click();
      check(id+' stays scoped to this chat',last().type===id&&last().activeChat==='a');
    }
    check('history and tool picker collapse by default',$('layout').classList.contains('sidebar-hidden')&&$('tools').hidden);
    $('more').click();
    check('tools menu sits inside the viewport',!$('tools').hidden&&$('tools').getBoundingClientRect().top>=0&&$('tools').getBoundingClientRect().bottom<=innerHeight);
    $('more').click();
    state('a',{focusRequest:'quick',files:['test.sva · L6–9']});
    check('quick edit focuses Agent with a removable line reference',document.activeElement===$('message')&&$('mode').value==='agent'&&$('fileList').textContent.includes('test.sva · L6–9'));
    const testTurn={id:'agent-test',kind:'agent',status:'completed',instruction:'Fix this',contextLabels:['test.sva · L6–9'],files:[{id:'change1',filename:'test.sva',status:'review',plus:1,minus:1,rows:[{sign:'-',line:'before'},{sign:'+',line:'after'}]}]};
    state('a',{jobs:[testTurn]});
    check('sent line reference stays with message',document.querySelector('.user-bubble .sent-context')?.textContent==='test.sva · L6–9');
    check('compact preview shows inserted and removed lines',document.querySelector('.added')?.textContent==='+ after'&&document.querySelector('.removed')?.textContent==='- before');
    document.querySelector('.accept').click();
    check('accept is bound to this exact proposal',last().type==='acceptProposal'&&last().id==='change1');
    state('a');
    const mode=$('mode'),model=$('modelPreference');
    const request='Find a reference';
    $('message').value=request;
    choose('modelPreference','neon-medium');
    choose('mode','deep-search');
    check('deep search warns it is prompt-only',!$('modeHint').hidden&&/Prompt only/.test($('modeHint').textContent));
    $('message').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
    check('Enter binds the chat ID, search mode and chosen model',last().type==='sendDirect'&&last().activeChat==='a'&&last().requestedTool==='deep-search'&&last().requestedModel==='neon-medium');
    $('message').value='A new draft';
    const job={id:'x',kind:'chat',instruction:request,status:'completed',requestedTool:'deep-search',files:[],
      reply:'| Day | Rain |\n| --- | --- |\n| Fri | 20% |',geminiUrl:'https://gemini.google.com/u/2/app/fixture'};
    state('a',{jobs:[job],lastQueuedId:job.id});
    check('late acknowledgement preserves newer text',$('message').value==='A new draft');
    check('table, mode and account slot remain visible',document.querySelector('tbody td')?.textContent==='Fri'&&document.querySelector('.model-label')?.textContent==='Deep search (prompt)'&&document.querySelector('.account-slot')?.textContent==='Account /u/2');
    document.querySelector('.open-gemini').click();
    check('original account link opens only on click',last().type==='openLink'&&last().url===job.geminiUrl);
    const source=$('openOriginal');
    check('no guessed original link before the host confirms a conversation',source.hidden);
    state('a',{sourceUrl:job.geminiUrl,jobs:[{...job,reply:'Line\n'.repeat(100)}]});
    $('scroll').scrollTop=0;
    source.click();
    check('header opens the active original without scrolling to the final turn',!source.hidden&&source.closest('header')&&last().type==='openOriginal'&&last().activeChat==='a'&&last().url===job.geminiUrl);
    state('a',{jobs:[job],sourceUrl:job.geminiUrl});
    $('displayToggle').click();
    $('exportMarkdown').click();
    check('Export requests only the active chat, without content from the webview',last().type==='exportMarkdown'&&last().activeChat==='a'&&Object.keys(last()).length===2);
    choose('answerFormat','raw');
    check('Display toggles literal Markdown',!$('displayControls').hidden&&document.querySelector('.raw-markdown')?.textContent===job.reply);
    $('displayToggle').click();
    choose('mode','image');
    check('native image mode does not force an editor model',model.disabled&&model.value==='current'&&$('message').placeholder.includes('image'));
    $('prepare').click();
    check('Preview requests the image tool without sending',last().type==='prepare'&&last().kind==='chat'&&last().requestedTool==='image'&&last().requestedModel==='current');
    const draft={...last(),id:'draft',prompt:'Generate an image'};
    state('a',{draft});
    check('preview locks the mode, model and direct send',mode.disabled&&model.disabled&&$('sendDirect').disabled&&$('previewModel').textContent.includes('Create image'));
    state('b');
    check('new chat removes the old original link',source.hidden&&source.disabled&&!source.title);
    check('nothing to export in a blank chat',$('exportMarkdown').disabled);
    check('new chat starts with a clean composer',mode.value==='chat'&&model.value==='neon-high'&&!model.disabled&&$('message').value==='');
    state('a',{draft});
    check('returning to a preview retains the native tool and draft',mode.value==='image'&&model.disabled&&$('message').value==='A new draft');
    state('a');
    choose('mode','deep-research');
    $('sendDirect').click();
    check('research leaves plan approval in Gemini',last().requestedTool==='deep-research'&&model.disabled&&/start the research/.test($('modeHint').textContent));
    for(const send of ['sent','uncertain']) {
      const progress={phase:'blocked',text:'Deep Research is blocked. Check Gemini, or cancel this request to free the queue.'};
      state('a',{sourceUrl:job.geminiUrl,jobs:[{...job,requestedTool:'deep-research',status:'delivered',send,progress,reply:''}]});
      const actions=[...document.querySelectorAll('#history .actions button')].map(button=>button.textContent);
      check('blocked research ('+send+') offers Open in Gemini and Cancel, not Retry unsent',
        actions.includes('Open in Gemini') && actions.includes('Cancel') && !actions.includes('Retry unsent') &&
        $('history').textContent.includes(progress.text));
    }
    state('a');
    choose('mode','agent');
    $('sendDirect').click();
    check('editor restores chat model and never combines tool with file edits',!model.disabled&&model.value==='neon-medium'&&last().kind==='agent'&&last().requestedTool==='chat');
    choose('mode','deep-search');
    const composer=document.querySelector('.composer'),toolbar=document.querySelector('.toolbar');
    for(const width of [278,334,527,794]){
      composer.style.width=(width+26)+'px';
      const controls=Array.from(toolbar.children);
      check('composer options align without overflow at '+width+'px',
        toolbar.clientWidth===width&&toolbar.scrollWidth<=toolbar.clientWidth&&controls.every(control=>control.clientHeight===controls[0].clientHeight));
    }
    composer.style.width='';
    choose('answerFormat','rendered');
    state('a',{jobs:[job]});
    const wide=[...document.querySelectorAll('.table-card button')].find(b=>b.textContent==='Wide table');
    wide.click();
    state('a',{jobs:[job,{...job,id:'next',reply:'',status:'pending'}]});
    check('queue updates preserve the wide layout of earlier tables',!!document.querySelector('.wide-table'));
    const view=[...document.querySelectorAll('#history button')].find(b=>b.textContent==='View Markdown');
    view.click();
    $('codeWrap').click();
    check('code wrapping preserves the individual Markdown view',document.querySelector('.raw-markdown')?.textContent===job.reply);
    $('message').value='line\n'.repeat(15);
    $('message').dispatchEvent(new Event('input'));
    const height=$('message').style.height;
    state('b');
    state('a',{jobs:[job]});
    check('switching back restores multiline draft height',height==='180px'&&$('message').style.height===height);
  }catch(error){results.push({name:'composer fixture',ok:false,error:error.message});}
  const report=document.createElement('pre');report.id='test-results';report.hidden=true;
  report.textContent=JSON.stringify({results});document.body.append(report);
})();
