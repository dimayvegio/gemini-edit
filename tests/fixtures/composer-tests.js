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
    state('a',{preferTasks:true});
    check('Tasks defaults mode to Agent and offers Neon and Helium only',$('mode').value==='agent'&&!$('modelPreference').disabled&&$('modelPreference').value==='neon'&&[...$('modelPreference').options].filter(o=>!o.hidden).map(o=>o.value).join()==='neon,helium');
    choose('modelPreference','helium');
    state('a',{preferTasks:true});
    check('Tasks Helium model survives refresh',$('modelPreference').value==='helium');
    check('Tasks selected below new chat composer',!$('startMode').hidden&&$('startTasks').getAttribute('aria-pressed')==='true');
    $('startChat').click();
    check('chat preference posted',last().type==='setStartMode'&&last().tasks===false);
    state('a',{preferTasks:false});
    check('conversation restores Ask and Thinking',$('mode').value==='chat'&&!$('modelPreference').disabled&&$('modelPreference').value==='neon-high');
    check('Chat offers Helium High, Medium and Low',[...$('modelPreference').options].filter(o=>!o.hidden).map(o=>o.value).join()==='neon-high,neon-medium,neon-low,helium-high,helium-medium,helium-low,auto,current');
    choose('modelPreference','helium-medium');
    state('a',{preferTasks:false});
    check('Chat Helium Medium survives refresh',$('modelPreference').value==='helium-medium');
    const customCatalog={
      chatOptions:[{value:'argon-high',label:'Argon · High'},{value:'argon-medium',label:'Argon · Medium'},{value:'argon-low',label:'Argon · Low'},{value:'auto',label:'Auto'},{value:'current',label:'Current model'}],
      taskOptions:[{value:'argon',label:'Argon'}],
      labels:{argon:'Argon','argon-high':'Argon · High','argon-medium':'Argon · Medium','argon-low':'Argon · Low',auto:'Auto',current:'Current Gemini model'},
      defaultChatModel:'argon-high',defaultTaskModel:'argon'
    };
    state('a',{preferTasks:false,modelCatalog:customCatalog});
    state('a',{preferTasks:false,modelCatalog:customCatalog,draft:{kind:'chat',requestedModel:'argon-high',modelLabel:'Original · High',prompt:'demo'}});
    check('preview keeps original model after registry change',$('previewModel').textContent.includes('Original')&&$('modelPreference').selectedOptions[0].textContent.includes('Original'));
    state('a',{preferTasks:false,modelCatalog:customCatalog});
    check('custom modelCatalog rebuilds Chat options',[...$('modelPreference').options].filter(o=>!o.hidden).map(o=>o.value).join()==='argon-high,argon-medium,argon-low,auto,current'&&$('modelPreference').value==='argon-high');
    state('a',{preferTasks:true,modelCatalog:customCatalog});
    check('custom modelCatalog rebuilds Tasks options',[...$('modelPreference').options].filter(o=>!o.hidden).map(o=>o.value).join()==='argon'&&$('modelPreference').value==='argon');
    const defaultCatalog={
      chatOptions:[{value:'neon-high',label:'Neon · High'},{value:'neon-medium',label:'Neon · Medium'},{value:'neon-low',label:'Neon · Low'},{value:'helium-high',label:'Helium · High'},{value:'helium-medium',label:'Helium · Medium'},{value:'helium-low',label:'Helium · Low'},{value:'auto',label:'Auto'},{value:'current',label:'Current model'}],
      taskOptions:[{value:'neon',label:'Neon'},{value:'helium',label:'Helium'}],
      labels:{neon:'Neon','neon-high':'Neon · High','neon-medium':'Neon · Medium','neon-low':'Neon · Low',helium:'Helium','helium-high':'Helium · High','helium-medium':'Helium · Medium','helium-low':'Helium · Low',auto:'Auto',current:'Current Gemini model'},
      defaultChatModel:'neon-high',defaultTaskModel:'neon'
    };
    state('a',{preferTasks:false,modelCatalog:defaultCatalog});
    choose('modelPreference','neon-high');
    check('conversation selected',$('startChat').getAttribute('aria-pressed')==='true');
    state('a',{hasContext:true});
    check('existing conversations keep mode',$('startMode').hidden);
    state('a');
    for(const id of ['searchWorkspace','restoreCheckpoint','openTerminal','commitStaged']){
      $(id).click();
      check(id+' stays scoped to this chat',last().type===id&&last().activeChat==='a');
    }
    check('history and tool picker collapse by default',$('layout').classList.contains('sidebar-hidden')&&$('tools').hidden);
    $('more').click();
    check('tools menu sits inside the viewport',!$('tools').hidden&&$('tools').getBoundingClientRect().top>=0&&$('tools').getBoundingClientRect().bottom<=innerHeight);
    $('more').click();
    const pending={id:'progress',kind:'agent',requestedModel:'neon-high',status:'delivered',
      instruction:'Dọn dẹp file test.sva và kiểm tra các file còn lại nhé',contextLabels:['Project · 4 files'],
      geminiUrl:'https://gemini.google.com/u/1/app/abc',files:[],progress:{text:'Gemini is thinking…'},
      contextReport:{bytes:39377,discovered:4,rows:['ahb','apb','axi','test'].map(p=>({path:p+'.sva',bytes:9800,state:'full'}))}};
    state('a',{jobs:[pending]});
    const layout=$('layout');
    const rect=selector=>document.querySelector(selector).getBoundingClientRect();
    for(const width of [292,380,720,1145]){
      layout.style.width=width+'px';
      const author=rect('.assistant-head strong');
      const action=document.querySelector('.assistant > .actions button');
      const actionText=document.createRange();actionText.selectNodeContents(action);
      const aligned=[rect('.context-report summary').left,rect('.working').left,actionText.getBoundingClientRect().left].every(x=>Math.abs(x-author.left)<1);
      check('author, context, progress and actions align at '+width,aligned);
      check('chat stays inside the composer edges at '+width,Math.abs(rect('.user-bubble').right-rect('.composer').right)<1 &&
        Math.abs(rect('.assistant').left-rect('.composer').left)<1 && $('history').scrollWidth<=$('history').clientWidth);
      check('status stays with its model at '+width,rect('.status').left-rect('.model-label').right<16);
    }
    layout.style.width='';
    document.querySelector('.context-report').open=true;
    state('a',{jobs:[{...pending,id:'step2',turnId:pending.id,progress:{text:'Reading next file'}}]});
    check('expanded context stays open during agent steps',document.querySelector('.context-report').open);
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
      const controls=Array.from(toolbar.children).filter(c=>!c.hidden);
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
    const failedJob={id:'fail-1',kind:'agent',status:'failed',instruction:'Fix code',error:'Agent response is not valid JSON. Ask Gemini again for one complete JSON block.',files:[]};
    state('a',{jobs:[failedJob]});
    const retryBtn=[...document.querySelectorAll('#history .actions button')].find(b=>b.textContent==='Retry');
    check('failed job renders a Retry button',Boolean(retryBtn));
    retryBtn.click();
    check('clicking Retry posts retryFailed with job id',last().type==='retryFailed'&&last().id==='fail-1');
    state('a');
    const inputFile=$('message');
    inputFile.value='@apb';
    inputFile.setSelectionRange(4,4);
    inputFile.dispatchEvent(new Event('input'));
    window.dispatchEvent(new MessageEvent('message',{data:{type:'mentionResults',requestId:last().requestId,query:'apb',items:[{uri:'file:///workspace/apb.sva',label:'apb.sva'}]}}));
    const tab=new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true});
    inputFile.dispatchEvent(tab);
    const attached=last().type==='attachMention';
    state('a',{busy:true,attachingMention:true});
    check('attaching a mention keeps the input focused and editable',!inputFile.disabled && document.activeElement===inputFile);
    state('a',{files:['apb.sva']});
    check('Tab adds one space after @apb.sva and keeps caret ready after attachment',attached && tab.defaultPrevented && inputFile.value==='@apb.sva ' && inputFile.selectionStart===9 && inputFile.selectionEnd===9 && document.activeElement===inputFile);
    inputFile.setRangeText('review',inputFile.selectionStart,inputFile.selectionEnd,'end');
    check('typing after Tab continues the question',inputFile.value==='@apb.sva review');
    state('a');
    for(const key of ['Tab','Enter','NumpadEnter']){
      inputFile.focus();
      inputFile.value='@apb review';
      inputFile.setSelectionRange(4,4);
      inputFile.dispatchEvent(new Event('input'));
      const req=last();
      const accept=new KeyboardEvent('keydown',{key:key==='NumpadEnter'?'Enter':key,code:key,bubbles:true,cancelable:true});
      inputFile.dispatchEvent(accept);
      check(key+' waits for a pending file result without sending',accept.defaultPrevented && last()===req);
      window.dispatchEvent(new MessageEvent('message',{data:{type:'mentionResults',requestId:req.requestId,items:[{uri:'file:///workspace/apb.sva',label:'apb.sva'}]}}));
      check(key+' selects one file and reuses the existing space',last().type==='attachMention' && inputFile.value==='@apb.sva review' && inputFile.selectionStart===9);
    }
    $('message').value='check @bri';
    $('message').setSelectionRange(10,10);
    $('message').dispatchEvent(new Event('input'));
    const mentionReq=last();
    check('typing @bri requests mentionFiles',mentionReq.type==='mentionFiles'&&mentionReq.query==='bri');
    window.dispatchEvent(new MessageEvent('message',{data:{type:'mentionResults',requestId:mentionReq.requestId,query:'bri',items:[{uri:'file:///workspace/src/bridge.js',label:'src/bridge.js'}]}}));
    check('mentionResults opens mention menu',!$('mentionMenu').hidden&&$('mentionMenu').textContent.includes('bridge.js'));
    $('message').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
    check('Enter picks mention and attaches file instead of sending',last().type==='attachMention'&&last().uri==='file:///workspace/src/bridge.js'&&$('message').value==='check @src/bridge.js '&&$('mentionMenu').hidden);
    $('message').value='mail user@example.com';
    $('message').setSelectionRange(21,21);
    $('message').dispatchEvent(new Event('input'));
    check('email address does not trigger mention menu',last().type!=='mentionFiles'&&$('mentionMenu').hidden);
    choose('mode','agent');
    check('agent mode reveals auto-accept bar',!$('agentBar').hidden);
    $('autoAccept').checked=true;
    $('autoAccept').dispatchEvent(new Event('change'));
    check('toggling auto-accept posts setAutoAccept',last().type==='setAutoAccept'&&last().enabled===true);
    state('a',{activeFile:'rtl/test.sva',includeActiveFile:true,files:[]});
    check('activeFileToggle displays open file in Agent mode',!$('activeFileToggle').hidden&&$('activeFileLabel').textContent==='Edit open file: rtl/test.sva'&&$('includeActiveFile').checked===true);
    $('includeActiveFile').checked=false;
    $('includeActiveFile').dispatchEvent(new Event('change'));
    check('toggling includeActiveFile posts setIncludeActiveFile',last().type==='setIncludeActiveFile'&&last().enabled===false);
    const truncJob={id:'trunc-1',kind:'agent',status:'completed',instruction:'New checker',files:[{id:'prop-1',filename:'axi4_aw_checker.sv',newFile:true,status:'review',plus:269,minus:0,truncated:true,partial:false,rows:[]}]};
    state('a',{jobs:[truncJob]});
    const createBtn=[...document.querySelectorAll('.change-controls button')].find(b=>b.textContent==='Create file');
    check('truncated proposal still renders Create file button',Boolean(createBtn));
    $('message').value='check @rtl';
    $('message').setSelectionRange(10,10);
    $('message').dispatchEvent(new Event('input'));
    const folderReq=last();
    window.dispatchEvent(new MessageEvent('message',{data:{type:'mentionResults',requestId:folderReq.requestId,query:'rtl',items:[{kind:'folder',folder:'rtl',label:'rtl/',count:4}]}}));
    check('mentionResults displays folder entry with file count',!$('mentionMenu').hidden&&$('mentionMenu').textContent.includes('rtl/')&&$('mentionMenu').textContent.includes('4 files'));
    $('message').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
    check('Enter picks folder mention and posts attachMentionFolder',last().type==='attachMentionFolder'&&last().folder==='rtl'&&$('message').value==='check @rtl/ ');
    state('a',{activeFile:'bug.sv',includeActiveFile:true,activeDiagnosticsCount:3,hasProjectRules:true,files:[]});
    check('Fix errors pill shows active diagnostic count in Agent mode',!$('fixErrors').hidden&&$('fixErrors').textContent==='Fix errors (3)');
    $('fixErrors').click();
    check('clicking Fix errors posts fixActiveErrors',last().type==='fixActiveErrors');
    check('Rules pill indicates saved rules and posts openProjectRules',!$('rulesBtn').hidden&&$('rulesBtn').textContent==='Rules ✓');
    $('rulesBtn').click();
    check('clicking Rules posts openProjectRules',last().type==='openProjectRules');
    const batchJob={
      id:'batch-1',kind:'agent',status:'completed',instruction:'Multi',canUndo:true,reply:'Results',
      steps:['Initial context','Step 2 · src/a.sv'],
      contextReport:{bytes:512,discovered:2,rows:[{path:'src/a.sv',state:'read',bytes:512},{path:'lib/b.sv',state:'indexed',bytes:0}]},
      commands:[{command:'npm test',reason:'Verify checks'}],
      files:[
        {id:'p1',filename:'a.js',newFile:false,status:'review',plus:1,minus:1,rows:[]},
        {id:'p2',filename:'b.js',newFile:false,status:'review',plus:2,minus:0,rows:[]}
      ]
    };
    state('a',{jobs:[batchJob]});
    const details=document.querySelector('.context-report');
    check('context summary shows read coverage and step count',details?.textContent.includes('1 / 2') && details.textContent.includes('2 steps') && details.textContent.includes('lib/b.sv'));
    for(const id of ['projectMemory','manageContext','browseIndex','attachTerminal']){
      $(id).click();
      check('workspace tool posts '+id,last().type===id);
    }
    const remember=[...document.querySelectorAll('button')].find(b=>b.textContent==='Remember');
    remember?.click();
    check('Remember requests confirmation for the right reply',last().type==='projectMemory'&&last().id==='batch-1');
    const acceptAll=[...document.querySelectorAll('.changes .actions button')].find(b=>b.textContent==='Accept all');
    const rejectAll=[...document.querySelectorAll('.changes .actions button')].find(b=>b.textContent==='Reject all');
    const undoBtn=[...document.querySelectorAll('.changes .actions button')].find(b=>b.textContent==='Undo changes');
    const runBtn=[...document.querySelectorAll('.commands-box button')].find(b=>b.textContent==='Run');
    const copyCmdBtn=[...document.querySelectorAll('.commands-box button')].find(b=>b.textContent==='Copy');
    check('Agent turn renders Accept all, Reject all, Undo changes, and Suggested commands',Boolean(acceptAll&&rejectAll&&undoBtn&&runBtn&&copyCmdBtn));
    acceptAll.click();
    check('clicking Accept all posts acceptAllProposals',last().type==='acceptAllProposals'&&last().id==='batch-1');
    rejectAll.click();
    check('clicking Reject all posts rejectAllProposals',last().type==='rejectAllProposals'&&last().id==='batch-1');
    undoBtn.click();
    check('clicking Undo changes posts restoreTurnCheckpoint',last().type==='restoreTurnCheckpoint'&&last().id==='batch-1');
    runBtn.click();
    check('clicking Run posts runAgentCommand',last().type==='runAgentCommand'&&last().id==='batch-1'&&last().index===0);
    copyCmdBtn.click();
    check('clicking command Copy posts copyText',last().type==='copyText'&&last().text==='npm test');
    state('a',{jobs:[{id:'done-1',kind:'agent',status:'completed',instruction:'Prev prompt',files:[{id:'p-app',filename:'done.js',status:'applied'}]}]});
    const openApplied=[...document.querySelectorAll('.change-title button')].find(b=>b.textContent==='Open file');
    check('applied proposal renders Open file button',Boolean(openApplied));
    openApplied.click();
    check('clicking Open file posts openProposalFile',last().type==='openProposalFile'&&last().id==='p-app');
    $('message').value='/fi';
    $('message').setSelectionRange(3,3);
    $('message').dispatchEvent(new Event('input'));
    check('typing /fi opens slash command menu',!$('mentionMenu').hidden&&$('mentionMenu').textContent.includes('/fix'));
    $('message').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
    check('Enter picks /fix command and switches mode to agent',$('mode').value==='agent'&&$('message').value==='/fix '&&$('mentionMenu').hidden);
    $('message').value='/fix off by one';
    $('message').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
    check('submitting /fix expands instruction cleanly',last().type==='sendDirect'&&last().kind==='agent'&&/Fix the reported errors/.test(last().instruction)&&/off by one/.test(last().instruction));
    $('message').value='check @gi';
    $('message').setSelectionRange(9,9);
    $('message').dispatchEvent(new Event('input'));
    const virtReq=last();
    window.dispatchEvent(new MessageEvent('message',{data:{type:'mentionResults',requestId:virtReq.requestId,query:'gi',items:[{kind:'virtual',virtualId:'git',label:'git',description:'Current Git diff'}]}}));
    check('mentionResults renders virtual @git entry',!$('mentionMenu').hidden&&$('mentionMenu').textContent.includes('@git'));
    $('message').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
    check('Enter picks virtual @git and posts attachVirtual',last().type==='attachVirtual'&&last().virtualId==='git');
    state('a',{virtualFiles:[{id:'git',label:'@git · diff'}],files:[]});
    const virtChip=document.querySelector('.virtual-chip');
    check('state.virtualFiles renders removable virtual chip',Boolean(virtChip)&&virtChip.textContent.includes('@git · diff'));
    virtChip.click();
    check('clicking virtual chip posts removeVirtual',last().type==='removeVirtual'&&last().id==='git');
    $('message').value='';
    $('message').setSelectionRange(0,0);
    $('message').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true,cancelable:true}));
    check('ArrowUp recalls previous submitted prompt',$('message').value==='/fix off by one');
    state('a',{virtualFiles:[],files:[]});
    $('message').value='check @zi';
    $('message').setSelectionRange(9,9);
    $('message').dispatchEvent(new Event('input'));
    const zipReq=last();
    window.dispatchEvent(new MessageEvent('message',{data:{type:'mentionResults',requestId:zipReq.requestId,query:'zi',items:[{kind:'virtual',virtualId:'project-zip',label:'zip',description:'Project ZIP'}]}}));
    $('message').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
    check('Enter attaches ZIP without leaving a trigger in the prompt',last().type==='attachVirtual' && last().virtualId==='project-zip' && $('message').value.trim()==='check');
    state('a',{virtualFiles:[{id:'project-zip',label:'Project ZIP'}]});
    document.querySelector('.virtual-chip').click();
    check('Removing ZIP detaches it',last().type==='removeVirtual' && last().id==='project-zip');
    state('a',{virtualFiles:[]});
    $('message').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
    check('Enter after removal sends just the original prompt',last().type==='sendDirect' && last().instruction.trim()==='check');
    state('t1',{preferTasks:true,chats:[{id:'t1',title:'Task Item',started:true,tasks:true},{id:'c1',title:'Chat Item',started:true,tasks:false},{id:'n1',title:'Fresh Item',started:false,tasks:false}]});
    const badges=[...document.querySelectorAll('#chatList .chat-kind')].map(el=>el.textContent+':'+(el.classList.contains('chat-kind-tasks')?'T':'C'));
    check('chat sidebar labels Nhiệm vụ (NV) vs Cuộc trò chuyện (Chat)',badges.join()==='NV:T,Chat:C,NV:T'&&$('chatKind').textContent==='Nhiệm vụ');
    state('c1',{preferTasks:false,chats:[{id:'t1',title:'Task Item',started:true,tasks:true},{id:'c1',title:'Chat Item',started:true,tasks:false}]});
    check('header badge reflects active chat kind',$('chatKind').textContent==='Cuộc trò chuyện'&&$('chatKind').classList.contains('chat-kind-chat'));
    state('a',{workingSet:{parentId:'ws-1',mode:'review',totalPlus:5,totalMinus:2,files:[{id:'f1',filename:'a.sv',status:'review',plus:3,minus:1},{id:'f2',filename:'b.sv',status:'review',plus:2,minus:1,newFile:true}]}});
    check('workingSet bar renders Changed files (2)',!$('workingSet').hidden&&$('workingSet').textContent.includes('Changed files (2)'));
    document.querySelector('#workingSet .ws-file')?.click();
    check('clicking workingSet file opens inline review',last().type==='reviewInline'&&last().id==='f1');
    [...document.querySelectorAll('#workingSet .ws-actions button')].find(b=>b.textContent==='Multi-Diff')?.click();
    check('clicking workingSet Multi-Diff posts openMultiDiff',last().type==='openMultiDiff'&&last().id==='ws-1');
    [...document.querySelectorAll('#workingSet .ws-actions button')].find(b=>b.textContent==='Keep All')?.click();
    check('clicking workingSet Keep All posts acceptAllProposals',last().type==='acceptAllProposals'&&last().id==='ws-1');
    [...document.querySelectorAll('#workingSet .ws-actions button')].find(b=>b.textContent==='Undo All')?.click();
    check('clicking workingSet Undo All posts rejectAllProposals',last().type==='rejectAllProposals'&&last().id==='ws-1');
    state('a',{workingSet:{parentId:'ws-2',mode:'applied',totalPlus:4,totalMinus:2,files:[{id:'a1',filename:'apb.sva',status:'applied',plus:4,minus:2,canUndo:true}]}});
    document.querySelector('#workingSet .ws-file')?.click();
    check('clicking applied workingSet file opens Before/Applied diff',last().type==='viewAppliedDiff'&&last().id==='a1');
    [...document.querySelectorAll('#workingSet .ws-actions button')].find(b=>b.textContent==='Multi-Diff')?.click();
    check('applied workingSet exposes Multi-Diff',last().type==='openMultiDiff'&&last().id==='ws-2');
    document.querySelector('#workingSet .ws-collapse').click();
    check('compact changes keeps counts without file rows',!$('workingSet').hidden&&!document.querySelector('#workingSet .ws-file')&&$('workingSet').textContent.includes('+4'));
    document.querySelector('#workingSet .ws-collapse').click();
    document.querySelector('#workingSet .ws-close')?.click();
    check('clicking close button hides workingSet bar',$('workingSet').hidden);
    state('a',{workingSet:{parentId:'ws-3',mode:'applied',totalPlus:1,totalMinus:0,files:[{id:'a2',filename:'axi.sva',status:'applied',plus:1,minus:0,canUndo:true}]}});
    for(const width of [278,334,527,794]){
      composer.style.width=(width+26)+'px';
      check('visible Show changes fits beside model at '+width,toolbar.scrollWidth<=toolbar.clientWidth&&$('showChanges').offsetTop===$('modelPreference').offsetTop);
    }
    composer.style.width='';
    check('Show changes follows the model selector',$('modelPreference').nextElementSibling===$('showChanges'));
    check('hidden until explicitly reopened',$('workingSet').hidden&&!$('showChanges').hidden);
    state('a');
    check('Show changes hidden without diff',$('showChanges').hidden);
    state('a',{workingSet:{parentId:'ws-3',mode:'applied',files:[{id:'a2',filename:'axi.sva',status:'applied'}]}});
    $('showChanges').click();
    check('reopen shows current changes',!$('workingSet').hidden&&$('workingSet').textContent.includes('axi.sva'));
    state('a');
  }catch(error){results.push({name:'composer fixture',ok:false,error:error.message});}
  const renamedJob={id:'rename-test',kind:'chat',status:'completed',instruction:'Explain',reply:'Saved answer',files:[]};
  state('a',{jobs:[renamedJob]});
  state('a',{jobs:[{...renamedJob,renameError:'Could not open the conversation menu in Gemini.'}]});
  check('late rename failure shows the failing step alongside the answer',$('history').textContent.includes('Đã bấm nút ⋮') && $('history').textContent.includes('Saved answer'));
  const report=document.createElement('pre');report.id='test-results';report.hidden=true;
  report.textContent=JSON.stringify({results});document.body.append(report);
})();
