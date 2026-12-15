'use strict';

// Deliberately limited Markdown renderer. All untrusted content is inserted
// as text nodes; no HTML parsing, remote assets, or executable links.
function renderMarkdown(parent, source, copy, openLink, options={}) {
  const doc=parent.ownerDocument;
  const make=(tag,text,into=parent)=>{const el=doc.createElement(tag);if(text!==null)el.textContent=text;into.append(el);return el;};
  const lines=String(source||'').replace(/\r\n?/g,'\n').split('\n');
  const textNode=(into,text)=>into.append(doc.createTextNode(text));
  const action=(into,title,fn)=>{const b=make('button',title,into);b.type='button';b.className='icon-button';b.addEventListener('click',fn);return b;};
  const unescapeMd=s=>s.replace(/\\([\\*_`|~\[\]<>#()])/g,'$1');
  function safeLink(value){
    if(typeof value!=='string'||value.length>16384||/[\u0000-\u0020\u007f<>\\]/.test(value)||!/^https?:\/\//i.test(value))return null;
    try{const u=new URL(value);return ['https:','http:'].includes(u.protocol)&&u.hostname&&!u.username&&!u.password?value:null;}catch{return null;}
  }
  function addLink(into,label,value){
    const url=safeLink(value);if(!url)return false;
    const link=make(openLink?'button':'span',unescapeMd(label),into);link.className='md-link';link.title=url;
    if(openLink){link.type='button';link.addEventListener('click',()=>openLink(url));}
    const b=action(into,'Copy link',()=>copy(url));b.classList.add('link-copy');b.title='Copy '+url;
    return true;
  }
  function inline(into,text,depth=0){
    if(depth>8||text.length>16384){textNode(into,text);return;}
    const token=/(`+)([^\n]+?)\1|(<br\s*\/?>)|(\\{1,2}(?:vert|mid)(?:\{\}|(?=->)|(?![A-Za-z0-9_./\\-])))|\\([\\*_`|~\[\]<>#])|\[((?:\\.|[^\]\\\n])+?)\]\((?:<(https?:\/\/[^\s<>]+)>|(https?:\/\/(?:[^\s()<>\\]|\\.|\([^\s()<>]*\))+))\)|<(https?:\/\/[^\s<>]+)>|(https?:\/\/[^\s<>"']+)|\*\*([^*\n]+)\*\*|(?<![\p{L}\p{N}_])__([^_\n]+)__(?![\p{L}\p{N}_])|~~([^~\n]+)~~|\*([^*\n]+)\*|(?<![\p{L}\p{N}_])_([^_\n]+)_(?![\p{L}\p{N}_])/giu;
    let start=0,m;
    while((m=token.exec(text))){
      if(m.index>start)textNode(into,text.slice(start,m.index));
      if(m[1])make('code',m[2].replace(/\\\|/g,'|'),into);
      else if(m[3])make('br',null,into);
      else if(m[4])textNode(into,'|');
      else if(m[5])textNode(into,m[5]);
      else if(m[6]){if(!addLink(into,m[6],unescapeMd(m[7]||m[8])))textNode(into,m[0]);}
      else if(m[9]){if(!addLink(into,m[9],unescapeMd(m[9])))textNode(into,m[0]);}
      else if(m[10]){
        let value=unescapeMd(m[10]),tail='';
        while(/[.,!?;:]$/.test(value)){tail=value.slice(-1)+tail;value=value.slice(0,-1);}
        while(/[)\]]$/.test(value)){const close=value.at(-1),open=close===')'?'(': '[';if(value.split(close).length<=value.split(open).length)break;tail=close+tail;value=value.slice(0,-1);}
        if(addLink(into,value,value))textNode(into,tail);else textNode(into,m[0]);
      }
      else if(m[11]||m[12])inline(make('strong',null,into),m[11]||m[12],depth+1);
      else if(m[13])inline(make('s',null,into),m[13],depth+1);
      else inline(make('em',null,into),m[14]||m[15],depth+1);
      start=token.lastIndex;
    }
    if(start<text.length)textNode(into,text.slice(start));
  }
  function cells(line){
    const text=line.trim();const out=[];let value='',ticks=0;
    for(let i=text.startsWith('|')?1:0;i<text.length;i++){
      const ch=text[i];if(ch==='\\'&&i+1<text.length){value+=ch+text[++i];continue;}
      if(ch==='`'){let j=i;while(text[j+1]==='`')j++;const count=j-i+1;if(!ticks)ticks=count;else if(ticks===count)ticks=0;value+=text.slice(i,j+1);i=j;continue;}
      if(ch==='|'&&!ticks){out.push(value.trim());value='';if(i===text.length-1)return out;}else value+=ch;
    }out.push(value.trim());return out;
  }
  const divider=s=>/^:?-{3,}:?$/.test(s);
  const isTable=i=>i+1<lines.length&&lines[i].includes('|')&&lines[i+1].includes('|')&&cells(lines[i]).length===cells(lines[i+1]).length&&cells(lines[i+1]).every(divider);
  const list=/^(\s*)([-+*]|\d+[.)])\s+(.+)$/;
  function openingFence(line) {
    const match=/^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if(!match || (match[1][0]==='`' && match[2].includes('`')))return null;
    // Only the first info-string token controls highlighting. Attributes
    // such as title="top.sv" are not executable or part of the code.
    const language=/^([\w+#.-]{1,64})(?:[ \t]|$)/.exec(match[2].trim())?.[1]||'';
    return {ticks:match[1],language};
  }
  const special=i=>openingFence(lines[i])||/^\s*(?:#{1,6}\s|>\s?|---\s*$)/.test(lines[i])||list.test(lines[i])||isTable(i);
  function highlight(el,body,language){
    const lang=language.toLowerCase();
    const sv=/^(sv|svh|sva|verilog|systemverilog|v)$/.test(lang);
    const py=/^(py|python|sh|bash|shell|zsh|yaml|yml|tcl)$/.test(lang);
    const common=/^(js|javascript|ts|typescript|jsx|tsx|c|cpp|c\+\+|h|hpp|csharp|cs|java|json|rust|go)$/.test(lang);
    if((!sv&&!py&&!common)||body.length>120000){el.textContent=body;return;}
    const kw=sv
      ? 'module endmodule interface endinterface package endpackage class endclass function endfunction task endtask property endproperty sequence endsequence assert assume cover expect disable iff posedge negedge edge always always_ff always_comb always_latch assign begin end if else case casex casez unique priority default endcase for foreach while do repeat forever fork join join_any join_none initial final import export return new inside throughout until s_until strong weak eventually s_eventually nexttime s_nexttime implies intersect first_match within and or not clocking endclocking covergroup endgroup coverpoint cross bins illegal_bins ignore_bins bind generate endgenerate rand randc constraint virtual extends implements super this automatic static extern pure forkjoin wait'
      : py
        ? 'def class import from as if elif else for while return with lambda try except finally raise pass break continue yield in is not and or async await match case del global nonlocal assert'
        : 'function class interface type import export from return if else for while do switch case default break continue new async await try catch finally throw sizeof typedef namespace using template typename public private protected static virtual override final abstract extends implements super this in of as is match fn impl pub mod use crate go defer select chan range';
    const ty=sv
      ? 'logic bit reg wire tri int integer byte shortint longint real shortreal realtime time string void input output inout ref parameter localparam typedef struct union enum packed signed unsigned chandle event genvar uvm_object uvm_component uvm_test uvm_env uvm_agent uvm_driver uvm_monitor uvm_sequencer uvm_sequence uvm_sequence_item uvm_scoreboard uvm_analysis_port'
      : py
        ? 'True False None int str float bool list dict set tuple bytes object self cls'
        : 'const let var struct enum union int void bool boolean char short long float double unsigned signed size_t uint8_t uint16_t uint32_t uint64_t int8_t int16_t int32_t int64_t string number any unknown never true false null undefined nil nullptr auto';
    const keywords=new Set(kw.split(' ')),types=new Set(ty.split(' '));
    const parts=[
      py?'#[^\\n]*':'//[^\\n]*|/\\*[\\s\\S]*?\\*/',
      '"(?:\\\\.|[^"\\\\\\n])*"',
      sv?"\\d*'[sS]?[bBoOdDhH][0-9a-fA-F_xXzZ?]+|'[01xXzZ]|`[A-Za-z_]\\w*|\\$[A-Za-z_]\\w*|\\|->|\\|=>|##"
        :(py?'@[A-Za-z_]\\w*':'#[A-Za-z_]\\w*|@[A-Za-z_]\\w*')+"|'(?:\\\\.|[^'\\\\\\n])*'",
      '\\b0[xXbBoO][0-9a-fA-F_]+\\b|\\b\\d+(?:\\.\\d+)?\\b',
      '[A-Za-z_$][\\w$]*'
    ];
    const pattern=new RegExp(parts.join('|'),'g');
    let at=0,m;
    while((m=pattern.exec(body))){
      if(m.index>at)textNode(el,body.slice(at,m.index));
      const v=m[0];
      const kind=/^(?:\/\/|\/\*)/.test(v)||(py&&v[0]==='#')?'comment'
        :/^"/.test(v)||(!sv&&v[0]==="'")?'string'
        :(sv?v[0]==='`':v[0]==='@'||(!py&&v[0]==='#'))?'macro'
        :sv&&v[0]==='$'?'builtin'
        :sv&&/^(?:\|->|\|=>|##)$/.test(v)?'operator'
        :/^(?:\d|')/.test(v)?'number'
        :keywords.has(v)?'keyword'
        :types.has(v)?'type'
        :body[pattern.lastIndex]==='('?'builtin':'';
      if(kind)make('span',v,el).className='tok-'+kind;else textNode(el,v);
      at=pattern.lastIndex;
    }
    if(at<body.length)textNode(el,body.slice(at));
  }
  function codeFrame(body,lang){if(!/^(?:tex|latex|math)$/i.test(lang||''))body=body.replace(/\\{1,2}vert\{\}/g,'|');const frame=make('div',null);frame.className='code-frame';const head=make('div',null,frame);head.className='code-head';make('span',lang||'Code',head);const tools=make('div',null,head);tools.className='format-actions';action(tools,'Copy',()=>copy(body));const wrap=action(tools,'Wrap',()=>{const yes=frame.classList.toggle('wrap-code');wrap.setAttribute('aria-pressed',String(yes));wrap.textContent=yes?'No wrap':'Wrap';});wrap.setAttribute('aria-pressed','false');if(options.wrapCode)wrap.click();const pre=make('pre',null,frame);highlight(make('code',null,pre),body,lang);}
  function tableFrame(rows,alignment){const card=make('div',null);card.className='table-card';const head=make('div',null,card);head.className='table-head';make('span',(rows.length-1)+' rows · '+rows[0].length+' columns',head);const tools=make('div',null,head);tools.className='format-actions';const wrap=make('div',null,card);wrap.className='table-wrap';wrap.tabIndex=0;wrap.setAttribute('aria-label','Table fitted to chat width');const table=make('table',null,wrap),cols=make('colgroup',null,table),thead=make('thead',null,table),tbody=make('tbody',null,table);const rendered=[];
    // Allocate a little more width to columns with longer content, without letting
    // a single URL or code identifier force the entire table off screen.
    const weights=rows[0].map((_,j)=>{const lengths=rows.map(row=>Math.min(240,(row[j]||'').replace(/\[[^\]]*\]\([^)]*\)/g,'link').replace(/<br\s*\/?>/gi,' ').length));const typical=lengths.reduce((a,b)=>a+b,0)/lengths.length;return Math.max(0.55,Math.min(4.8,Math.sqrt(Math.max(5,typical)/10)));});
    const total=weights.reduce((a,b)=>a+b,0);for(const w of weights)make('col',null,cols).style.width=(100*w/total)+'%';
    const layout=action(tools,'Wide table',()=>{const wide=card.classList.toggle('wide-table');layout.textContent=wide?'Fit width':'Wide table';layout.setAttribute('aria-pressed',String(wide));wrap.setAttribute('aria-label',wide?'Scrollable wide table':'Table fitted to chat width');if(!wide)wrap.scrollLeft=0;});layout.setAttribute('aria-pressed','false');layout.title='Switch between fitting the chat width and a wide scrollable table';if(options.wideTables)layout.click();
    for(let i=0;i<rows.length;i++){const tr=make('tr',null,i?tbody:thead);const values=[];for(let j=0;j<rows[0].length;j++){const cell=make(i?'td':'th',null,tr);if(!i)cell.scope='col';if(alignment[j]?.endsWith(':'))cell.className=alignment[j].startsWith(':')?'align-center':'align-right';inline(cell,rows[i][j]||'');values.push(cell);}rendered.push(values);}
    action(tools,'Copy TSV',()=>copy(rendered.map(row=>row.map(cell=>{const clone=cell.cloneNode(true);for(const b of clone.querySelectorAll('.link-copy'))b.remove();for(const br of clone.querySelectorAll('br'))br.replaceWith(' ');let s=clone.textContent.replace(/[\t\r\n]+/g,' ');if(/^\s*[=+\-@]/.test(s)&&!/^\s*[+-]?\d+(?:[.,]\d+)?%?\s*$/.test(s))s="'"+s;return s;}).join('\t')).join('\n')));
    if(rows[0].length>2&&rows.length>2){
      // Keep row labels and the chosen column. Copy still includes the full table.
      const select=make('select',null,tools);
      select.setAttribute('aria-label','Compare one column');
      select.className='metric-select';
      make('option','All columns',select).value='0';
      rows[0].forEach((name,i)=>{if(i)make('option',name||'Column '+(i+1),select).value=String(i);});
      select.onchange=()=>{
        const column=Number(select.value);
        for(const row of rendered)row.forEach((cell,i)=>cell.hidden=!!column&&i!==0&&i!==column);
        for(const [i,col] of Array.from(cols.children).entries()){
          col.hidden=!!column&&i!==0&&i!==column;
          col.style.width=column?'50%':(100*weights[i]/total)+'%';
        }
      };
    }
    action(tools,'Copy MD',()=>copy([rows[0],alignment,...rows.slice(1)].map(row=>'| '+row.join(' | ')+' |').join('\n')));
  }
  function hourlyWeather(start,unit){
    // Accept only complete runs. Leave unknown layouts to the Markdown renderer.
    let cursor=start+1;
    const next=()=>{while(cursor<lines.length&&!lines[cursor].trim())cursor++;return lines[cursor++]?.trim()||'';};
    let location=next();
    const extra=[];
    if(isTable(cursor-1)){
      const header=cells(location);
      if(header[0]!=='Time'||header.length<2)return start;
      cursor++;
      while(cursor<lines.length&&lines[cursor].trim().startsWith('|')){
        const row=cells(lines[cursor++]);
        if(row.length!==header.length)return start;
        extra.push(row);
      }
      if(!extra.length)return start;
      extra.unshift(header);
      location=next();
    }
    const current=next(),condition=next(),details=next();
    if(!location||!condition||!/^[-−]?\d{1,3}(?:[.,]\d+)?$/.test(current)||
       !/^(?:Cao|High)\s*:.+(?:Thấp|Low)\s*:.+%$/i.test(details))return start;
    const hours=[];
    let end=cursor;
    while(cursor<lines.length){
      const time=/^[-*+] +(\d{1,2}(?::\d{2})?\s*(?:SA|CH|AM|PM)?)$/i.exec(next());
      if(!time)break;
      const rain=next(),temp=next();
      if(!/^\d{1,3}%$/.test(rain)||!/^[-−]?\d{1,3}(?:[.,]\d+)?°$/.test(temp))return start;
      hours.push([time[1],rain,temp]);
      end=cursor;
    }
    if(hours.length<2)return start;
    if(extra.length&&(extra.length!==hours.length+1||hours.some(([time],i)=>extra[i+1][0]!==time)))return start;
    const card=make('section',null);
    card.className='weather';
    make('strong',location,card);
    const now=make('div',null,card);
    const icon=/^(Có mây|Nhiều mây|Cloudy)$/i.test(condition)?'☁':/^(Sunny|Trời nắng)$/i.test(condition)?'☀':'';
    if(icon)make('span',icon,now).setAttribute('aria-hidden','true');
    const reading=make('span',null,now);
    const units=['°C','°F'].map(u=>action(now,u,()=>displayUnit(u)));
    make('strong',condition,card);
    const summary=make('small',null,card);
    const modes=make('div',null,card);
    const vietnamese=/^Cao/i.test(details);
    const labels=vietnamese?['Nhiệt độ','Lượng mưa']:['Temperature','Rain'];
    if(extra.length)labels.push(...extra[0].slice(1));
    const tabs=labels.map((label,index)=>action(modes,label,()=>{
      strip.classList.toggle('rain',index===1);
      for(const [i,item] of Array.from(strip.children).entries()){
        item.children[1].hidden=item.children[2].hidden=index>1;
        if(item.children[3]){
          item.children[3].hidden=index<2;
          item.children[3].textContent=index>1?extra[i+1][index-1]:'';
        }
      }
      tabs.forEach((button,i)=>button.setAttribute('aria-pressed',String(i===index)));
    }));
    const strip=make('div',null,card);
    strip.className='weather-hours';
    strip.tabIndex=0;
    strip.setAttribute('role','group');
    strip.setAttribute('aria-label',location);
    const temperatures=[];
    for(const [time,rain,temp] of hours){
      const item=make('div',null,strip);
      make('small',time,item);
      const chance=make('small',rain,item);
      chance.title=labels[1];
      temperatures.push(make('strong',temp,item));
      if(extra.length)make('strong','',item).hidden=true;
    }
    function displayUnit(target){
      function convert(value){
        if(target===unit)return value;
        const n=Number(value.replace('−','-').replace(',','.'));
        return String(Math.round(unit==='°C'?n*9/5+32:(n-32)*5/9));
      }
      reading.textContent=convert(current);
      summary.textContent=details.replace(/((?:Cao|Thấp|High|Low)\s*:\s*)([-−]?\d+(?:[.,]\d+)?)°?/gi,(_,label,n)=>label+convert(n)+'°');
      temperatures.forEach((el,i)=>el.textContent=convert(hours[i][2].slice(0,-1))+'°');
      units.forEach(el=>el.setAttribute('aria-pressed',String(el.textContent===target)));
    }
    displayUnit(unit);
    tabs[0].click();
    return end;
  }
  for(let i=0;i<lines.length;){const line=lines[i];if(!line.trim()){i++;continue;}
    const weather=/^\*\*Weather widget · (°[CF])\*\*$/.exec(line.trim());
    if(weather){const end=hourlyWeather(i,weather[1]);if(end>i){i=end;continue;}}
    const fence=openingFence(line);if(fence){const raw=[];i++;while(i<lines.length){const close=lines[i].trim();if(close.length>=fence.ticks.length&&close.split('').every(c=>c===fence.ticks[0]))break;raw.push(lines[i++]);}if(i<lines.length)i++;codeFrame(raw.join('\n'),fence.language);continue;}
    if(isTable(i)){const header=cells(line),alignment=cells(lines[i+1]),rows=[header];i+=2;while(i<lines.length&&lines[i].trim()&&lines[i].includes('|')&&cells(lines[i]).length===header.length)rows.push(cells(lines[i++]));tableFrame(rows,alignment);continue;}
    const heading=/^\s*(#{1,6})\s+(.+)$/.exec(line);if(heading){inline(make('h'+Math.min(6,heading[1].length+1),null),heading[2]);i++;continue;}
    if(/^\s*---\s*$/.test(line)){make('hr',null);i++;continue;}
    if(/^\s*>/.test(line)){const q=make('blockquote',null);while(i<lines.length&&/^\s*>/.test(lines[i])){if(q.childNodes.length)make('br',null,q);inline(q,lines[i++].replace(/^\s*>\s?/,''));}continue;}
    if(list.test(line)){const first=list.exec(line),stack=[];while(i<lines.length&&list.test(lines[i])){const m=list.exec(lines[i++]),depth=m[1].replace(/\t/g,'  ').length,ordered=/^\d/.test(m[2]);while(stack.length&&stack.at(-1).depth>depth)stack.pop();if(stack.at(-1)?.depth===depth&&stack.at(-1).ordered!==ordered)stack.pop();if(!stack.length||stack.at(-1).depth<depth){const host=stack.length?(stack.at(-1).last||parent):parent;const node=make(ordered?'ol':'ul',null,host);if(ordered)node.start=Number.parseInt(m[2]);stack.push({node,depth,ordered,last:null});}const entry=stack.at(-1);entry.last=make('li',null,entry.node);inline(entry.last,m[3]);}continue;}
    const p=make('p',null);inline(p,line);i++;while(i<lines.length&&lines[i].trim()&&!special(i)){make('br',null,p);inline(p,lines[i++]);}
  }
}
function client(renderMarkdown){
  const vscode=acquireVsCodeApi(),$=id=>document.getElementById(id);let state={},lastHistory='',lastChats='',rawReplies=new Map(),actionTimer;const inputs=new Map();
  const models={'neon-high':'Neon · High','neon-medium':'Neon · Medium','neon-low':'Neon · Low',hydrogen:'Hydrogen',auto:'Auto',current:'Current Gemini model'};
  // Mode is a single choice: a native Gemini tool can never be combined with
  // the multi-file editor, which requires a strict JSON response.
  const modes=Object.fromEntries([...$('mode').options].map(o=>[o.value,o.text]));
  const modeFor=job=>job.kind==='agent'?'agent':job.requestedTool||'chat';
  const nativeMode=mode=>mode==='image'||mode==='deep-research';
  let chatModel='neon-high';
  $('modelPreference').addEventListener('change',()=>{if(!nativeMode($('mode').value))chatModel=$('modelPreference').value;});
  const modeHints={
    'deep-search':'Prompt only: asks Gemini to search and cite sources. Web access is not guaranteed.',
    'deep-research':'Review the plan in Gemini Web. Only you can start the research.',
    image:'View and save the generated image in Gemini Web.',
    agent:''
  };
  function updateMode(){
    const mode=$('mode').value;
    const model=$('modelPreference');
    model.disabled=nativeMode(mode)||!!state.busy||!!state.draft;
    model.value=nativeMode(mode)?'current':chatModel;
    model.title=nativeMode(mode)?'Gemini selects the model for this tool':'Model for this request';
    const hints=$('modeHint');
    const hint=modeHints[mode]||'';
    if(hints.textContent!==hint)hints.textContent=hint;
    hints.hidden=!hint;
    $('message').placeholder=mode==='image'?'Describe an image…':mode==='deep-research'?'What should Gemini research?':mode==='deep-search'?'What should Gemini search for?':mode==='agent'?'Describe the changes…':'Ask Gemini…';
  }
  $('mode').addEventListener('change',()=>{const pos=position();updateMode();restoreScroll(pos);});
  $('displayToggle').addEventListener('click',()=>{
    const pos=position(),controls=$('displayControls');
    controls.hidden=!controls.hidden;
    $('displayToggle').setAttribute('aria-expanded',String(!controls.hidden));
    restoreScroll(pos);
  });
  const savedPrefs=vscode.getState?.()?.display||{};
  let display={raw:savedPrefs.raw===true,wideTables:savedPrefs.wideTables===true,wrapCode:savedPrefs.wrapCode===true};
  const raw=id=>rawReplies.has(id)?rawReplies.get(id):display.raw;
  $('answerFormat').value=display.raw?'raw':'rendered';$('tableLayout').value=display.wideTables?'wide':'fit';$('codeWrap').checked=display.wrapCode;
  let answers=new Map();
  for(const id of ['answerFormat','tableLayout','codeWrap'])$(id).addEventListener('change',()=>{
    const pos=position();
    display={raw:$('answerFormat').value==='raw',wideTables:$('tableLayout').value==='wide',wrapCode:$('codeWrap').checked};
    if(id==='answerFormat')rawReplies.clear();
    answers.clear();
    vscode.setState?.({display});lastHistory='';showHistory(pos);
  });
  const post=(type,extra={})=>vscode.postMessage({type,activeChat:state.activeChat,...extra});
  const copyText=text=>post('copyText',{text});
  const openLink=url=>post('openLink',{url});
  $('openOriginal').addEventListener('click',()=>{if(state.sourceUrl)post('openOriginal',{url:state.sourceUrl});});
  const position=()=>{const scroll=$('scroll');return {top:scroll.scrollTop,pinned:scroll.scrollHeight-scroll.scrollTop-scroll.clientHeight<100};};
  const updateJump=()=>{$('jumpLatest').hidden=position().pinned;};
  const restoreScroll=(pos,force=false)=>{const scroll=$('scroll');scroll.scrollTop=force||pos.pinned?scroll.scrollHeight:pos.top;updateJump();};
  $('scroll').addEventListener('scroll',updateJump,{passive:true});
  $('jumpLatest').addEventListener('click',()=>restoreScroll(position(),true));
  for(const type of ['pair','files','searchWorkspace','restoreCheckpoint','openTerminal','commitStaged','clear','clearHistory','newChat','exportMarkdown'])$(type).addEventListener('click',()=>post(type));
  if(window.innerWidth<421){$('layout').classList.add('sidebar-hidden');$('toggleChats').setAttribute('aria-expanded','false');}
  let focusRequest;
  function menu(open){
    $('tools').hidden=!open;
    $('more').setAttribute('aria-expanded',String(open));
    if(open){
      const anchor=$('more').getBoundingClientRect();
      $('tools').style.left=Math.max(6,Math.min(anchor.left,innerWidth-326))+'px';
      $('tools').style.bottom=Math.max(8,Math.min(innerHeight-120,innerHeight-anchor.top+6))+'px';
      $('tools').style.maxHeight=Math.max(100,anchor.top-16)+'px';
    }
  }
  $('sendDirect').title='Send (Enter)';
  $('more').onclick=()=>menu($('tools').hidden);
  document.addEventListener('click',event=>{
    const trigger=event.target.closest('[data-tool]');
    if(trigger&&!state.busy&&!state.draft){
      $('mode').value=trigger.dataset.tool;updateMode();$('message').focus();
    }
    if(!event.target.closest('#more'))menu(false);
    if(event.target.closest('#chatList .chat-name')||event.target.closest('#newChat')){
      $('layout').classList.add('sidebar-hidden');$('toggleChats').setAttribute('aria-expanded','false');
    }
  });
  window.addEventListener('resize',()=>menu(false));
  document.addEventListener('keydown',e=>{if(e.key==='Escape'){menu(false);$('layout').classList.add('sidebar-hidden');$('toggleChats').setAttribute('aria-expanded','false');}});
  $('toggleChats').addEventListener('click',()=>{const closed=$('layout').classList.toggle('sidebar-hidden');$('toggleChats').setAttribute('aria-expanded',String(!closed));});
  $('chatSearch').addEventListener('input',()=>{lastChats='';showChats();});
  const submit=type=>{
    const mode=$('mode').value;
    if((type!=='previewEditor'&&!$('message').value.trim())||$('sendDirect').disabled||!Object.hasOwn(modes,mode))return;
    post(type,{kind:mode==='agent'?'agent':'chat',requestedTool:mode==='agent'?'chat':mode,instruction:$('message').value,requestedModel:nativeMode(mode)?'current':$('modelPreference').value});
  };
  $('previewEditor').addEventListener('click',()=>submit('previewEditor'));
  $('prepare').addEventListener('click',()=>submit('prepare'));$('sendDirect').addEventListener('click',()=>submit('sendDirect'));
  $('message').addEventListener('keydown',event=>{if(!event.isComposing&&!event.repeat&&event.key==='Enter'&&(event.ctrlKey||event.metaKey||!event.shiftKey)&&!$('sendDirect').disabled){event.preventDefault();submit('sendDirect');}});
  function resizeMessage(){
    const field=$('message');
    field.style.height='auto';
    if(field.value)field.style.height=Math.min(180,field.scrollHeight)+'px';
  }
  $('message').addEventListener('input',()=>{const pos=position();resizeMessage();restoreScroll(pos);});
  $('send').addEventListener('click',()=>post('send',{id:state.draft?.id}));$('discard').addEventListener('click',()=>post('discard',{id:state.draft?.id}));
  function el(tag,text,parent){const node=document.createElement(tag);node.textContent=text;parent.append(node);return node;}
  function button(label,type,id,parent){const node=el('button',label,parent);node.disabled=state.busy;node.className='icon-button';node.addEventListener('click',()=>post(type,{id}));return node;}
  function showChats(){
    const query=$('chatSearch').value.toLocaleLowerCase().trim();const chats=state.chats||[];
    const signature=JSON.stringify([chats,state.activeChat,state.busy,!!state.draft,query]);if(signature===lastChats)return;lastChats=signature;
    const list=$('chatList');list.replaceChildren();
    for(const chat of chats.filter(chat=>chat.title.toLocaleLowerCase().includes(query))){
      const row=el('div','',list);row.className='chat-row'+(chat.id===state.activeChat?' selected':'');
      const select=button(chat.title,'switchChat',chat.id,row);select.className='chat-name';select.title=chat.title;select.disabled=state.busy;select.setAttribute('aria-current',chat.id===state.activeChat?'true':'false');
      if(chat.active)el('span','●',row).className='chat-active';
      const rename=button('✎','renameChat',chat.id,row);rename.title='Rename chat';rename.setAttribute('aria-label','Rename '+chat.title);rename.className='chat-icon';
      const del=button('×','deleteChat',chat.id,row);del.title='Delete chat';del.setAttribute('aria-label','Delete '+chat.title);del.className='chat-icon';
    }
    if(!list.childElementCount)el('p','No matching chats.',list).className='muted';
  }
  function showHistory(pos=position(),force=false){
    const history=$('history');const signature=JSON.stringify([state.activeChat,state.jobs,state.busy,display,[...rawReplies]]);if(signature===lastHistory){restoreScroll(pos,force);return;}lastHistory=signature;
    // Keep local controls on unchanged answers while other turns progress.
    const previousAnswers=answers;
    answers=new Map();
    history.replaceChildren();
    if(!state.jobs.length){const welcome=el('section','',history);welcome.className='welcome';el('div','✦',welcome).className='spark';el('h2','How can I help?',welcome);el('p','Ask a question or attach workspace files to work on your code.',welcome);}
    for(const job of state.jobs){
      const turn=el('article','',history);turn.className='turn';const user=el('div',job.instruction,turn);user.className='user-bubble';
      if(job.contextLabels?.length){
        const refs=el('div','',user);refs.className='sent-context';
        for(const label of job.contextLabels)el('span',label,refs);
      }
      const response=el('section','',turn);response.className='assistant';const header=el('div','',response);header.className='assistant-head';el('span','✦',header).className='spark';el('strong',job.kind==='agent'?'Gemini · Agent':'Gemini',header);if(job.kind==='chat'&&job.requestedTool&&job.requestedTool!=='chat'&&Object.hasOwn(modes,job.requestedTool))el('span',modes[job.requestedTool],header).className='model-label';
      if(job.requestedModel&&models[job.requestedModel])el('span',models[job.requestedModel],header).className='model-label';
      const status=job.status==='completed'?(job.files.some(f=>f.status==='review')?'Reviewing':'Completed'):job.status==='pending'?'Queued':job.status==='delivered'?'Working…':job.status==='failed'?'Failed':job.status;
      if(status)el('span',status,header).className='status';
      if(job.reply){
        const cached=previousAnswers.get(job.id),literal=raw(job.id);
        if(cached&&cached.reply===job.reply&&cached.literal===literal){
          response.append(cached.body);
          answers.set(job.id,cached);
        }else{
          const body=el('div','',response);body.className='answer';
          if(literal)el('pre',job.reply,body).className='raw-markdown';
          else renderMarkdown(body,job.reply,copyText,openLink,display);
          answers.set(job.id,{body,reply:job.reply,literal});
        }
      }
      if(['pending','delivered'].includes(job.status)){el('p',job.progress?.text||'Waiting for the Gemini background connection…',response).className='muted working';}
      if(job.error)el('p',job.error,response).className='error';
      if(job.files.length){
        const box=el('section','',response);box.className='changes';
        for(const file of job.files){
          const card=el('div','',box);card.className='change-card';
          const head=el('div','',card);head.className='change-title';
          el('strong',(file.newFile?'New · ':'')+file.filename,head);
          if(file.status!=='review'){el('span',file.status,head);continue;}
          el('span','+'+(file.plus||0),head).className='plus';
          el('span','−'+(file.minus||0),head).className='minus';
          if(file.rows?.length){
            const diff=el('pre','',card);diff.className='change-lines';
            for(const row of file.rows)el('div',row.sign+' '+row.line,diff).className=row.sign==='+'?'added':'removed';
          }
          if(file.truncated)el('small','Preview shortened. Open Full diff to inspect all lines.',card);
          const controls=el('div','',card);controls.className='change-controls';
          if(!file.newFile)button('Inline','reviewInline',file.id,controls);
          button('Full diff','review',file.id,controls);
          button('Reject','rejectProposal',file.id,controls).classList.add('reject');
          if(!file.partial&&!file.truncated)button(file.newFile?'Create file':'Accept','acceptProposal',file.id,controls).className='accept';
          if(file.partial)el('small','Apply your selection in the editor.',card);
        }
        if(job.files.length>1&&job.files.some(f=>f.status==='review')){
          const row=el('div','',box);row.className='actions';
          button('Review group','reviewGroup',job.id,row);button('Apply reviewed batch','applyBatch',job.id,row);
        }
      }
      const actions=el('div','',response);actions.className='actions';
      if(job.geminiUrl){
        const open=el('button','Open in Gemini',actions);open.className='icon-button open-gemini';
        open.title=job.geminiUrl;open.onclick=()=>openLink(job.geminiUrl);
        const slot=job.geminiUrl.match(/\/u\/\d+(?=\/app\/)/)?.[0];
        if(slot)el('span','Account '+slot,actions).className='account-slot muted';
      }
      if(job.reply){const b=el('button','Copy answer',actions);b.className='icon-button';b.onclick=()=>copyText(job.reply);const view=el('button',raw(job.id)?'Rendered view':'View Markdown',actions);view.className='icon-button';view.onclick=()=>{rawReplies.set(job.id,!raw(job.id));showHistory();};}button('Delete','deleteHistory',job.id,actions);if(['pending','delivered'].includes(job.status)){if(job.progress?.phase==='blocked'&&(!job.send||job.send==='not-sent'))button('Retry unsent','retry',job.id,actions);button('Cancel','cancel',job.id,actions);}
    }
    restoreScroll(pos,force);
  }
  window.addEventListener('message',event=>{
    if(event.data?.type==='actionResult'){clearTimeout(actionTimer);$('actionStatus').textContent=event.data.message||'';$('actionStatus').hidden=!event.data.message;actionTimer=setTimeout(()=>{$('actionStatus').hidden=true;},3000);return;}
    if(event.data?.type!=='state')return;const pos=position(),previous=state.draft,previousQueued=state.lastQueuedId,previousChat=state.activeChat;state=event.data;
    const switching=previousChat!==state.activeChat;if(switching){if(previousChat)inputs.set(previousChat,{text:$('message').value,mode:$('mode').value,model:chatModel,scroll:pos});const saved=inputs.get(state.activeChat);$('message').value=saved?.text||'';$('mode').value=saved?.mode||'chat';chatModel=Object.hasOwn(models,saved?.model)?saved.model:'neon-high';$('message').style.height='auto';}for(const key of inputs.keys())if(!state.chats?.some(chat=>chat.id===key))inputs.delete(key);
    if(switching){answers.clear();resizeMessage();}
    $('chatTitle').textContent=state.chatTitle||'New chat';$('newChat').disabled=state.busy;
    $('searchWorkspace').disabled=state.busy||!!state.draft;
    $('openTerminal').disabled=$('commitStaged').disabled=$('restoreCheckpoint').disabled=state.busy;showChats();
    const source=$('openOriginal');
    source.hidden=!state.sourceUrl;source.disabled=state.busy||!state.sourceUrl;
    source.title=state.sourceUrl||'';
    $('exportMarkdown').disabled=state.busy||!state.jobs.length;
    const bg=Number.isFinite(state.backgroundAge)&&state.backgroundAge<=75;$('connection').textContent=bg?'Background active · '+state.backgroundAge+'s ago':state.connected?'Side panel connected · waiting for worker':'Pair Chrome / waiting for worker';$('connection').classList.toggle('online',bg);
    $('connection').title=$('connection').textContent;
    $('connection').setAttribute('aria-label',$('connection').title);
    $('connection').textContent='';
    $('fileList').replaceChildren();
    state.files.forEach((label,index)=>{
      const chip=el('button',label+' ×',$('fileList'));
      chip.className='chip';chip.title='Remove '+label;chip.disabled=state.busy||!!state.draft;
      chip.onclick=()=>post('removeFile',{index,label});
    });$('context').hidden=!state.files.length;
    $('notice').textContent=state.notice||'';$('notice').hidden=!state.notice;$('draft').hidden=!state.draft;$('preview').textContent=state.draft?.prompt||'';
    if(state.draft){
      const mode=modeFor(state.draft),model=state.draft.requestedModel;
      if(Object.hasOwn(modes,mode))$('mode').value=mode;
      if(!nativeMode(mode)&&Object.hasOwn(models,model))chatModel=model;
      $('previewModel').textContent=[modes[mode],models[model]].filter(Boolean).join(' · ');
    }
    updateMode();
    const queued=!switching&&((state.lastQueuedId&&state.lastQueuedId!==previousQueued&&state.jobs.some(job=>job.id===state.lastQueuedId))||(previous&&!state.draft&&state.jobs.some(job=>job.id===previous.id)));
    if(queued&&state.jobs.find(job=>job.id===state.lastQueuedId)?.instruction===$('message').value){$('message').value='';$('message').style.height='auto';}
    for(const id of ['pair','files','clear','previewEditor','prepare','sendDirect','send','discard','mode','message'])$(id).disabled=state.busy||(['files','clear','previewEditor','prepare','sendDirect','mode','message'].includes(id)&&!!state.draft);
    if(state.focusRequest && focusRequest!==state.focusRequest&&!state.busy&&!state.draft){
      focusRequest=state.focusRequest;$('mode').value='agent';updateMode();menu(false);
      $('layout').classList.add('sidebar-hidden');$('toggleChats').setAttribute('aria-expanded','false');
      $('message').focus();
    }
    $('clear').hidden=state.files.length<2;$('clearHistory').disabled=state.busy||(!state.historyCount&&!state.hasContext&&!state.draft);showHistory(switching?(inputs.get(state.activeChat)?.scroll||{top:0,pinned:true}):pos,queued);
  });post('ready');
}
function html(nonce){return `<!doctype html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';"><style nonce="${nonce}">
:root{color-scheme:light dark;--bg:var(--vscode-editor-background,#1e1f20);--fg:var(--vscode-foreground,#e3e3e3);--muted:var(--vscode-descriptionForeground,#a5a9ad);--line:var(--vscode-panel-border,#414347);--panel:var(--vscode-input-background,#2b2d30);--blue:var(--vscode-textLink-foreground,#8ab4f8)}*{box-sizing:border-box}html,body{height:100%;margin:0;overflow:hidden}body{display:flex;flex-direction:column;font-family:var(--vscode-font-family,system-ui,sans-serif);font-size:14px;line-height:1.65;color:var(--fg);background:var(--bg)}button,textarea,select{font:inherit;color:inherit}button{cursor:pointer;border:0;border-radius:20px;background:transparent;padding:7px 12px;line-height:1.3}button:hover{background:var(--vscode-toolbar-hoverBackground,#414347)}button:disabled{opacity:.45;cursor:default}button:focus-visible,textarea:focus-visible,select:focus-visible{outline:1px solid var(--vscode-focusBorder,#8ab4f8)}#layout{flex:1;min-height:0;display:flex;overflow:hidden}.sidebar{width:215px;flex:0 0 215px;background:var(--vscode-sideBar-background,var(--panel));border-right:1px solid var(--line);display:flex;flex-direction:column;padding:12px 8px;gap:8px;min-height:0}.sidebar-hidden .sidebar{display:none}.sidebar-top{display:flex;align-items:center;justify-content:space-between;padding:2px 5px;font-size:12px;color:var(--muted);font-weight:600}#chatSearch{font:inherit;color:inherit;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:7px 9px;width:100%;font-size:12px}#chatList{overflow-y:auto;overflow-x:hidden;min-height:0}.chat-row{display:flex;align-items:center;border-radius:9px;gap:1px;margin:3px 0;min-width:0}.chat-row.selected{background:var(--vscode-list-activeSelectionBackground,var(--line));color:var(--vscode-list-activeSelectionForeground,var(--fg))}.chat-name{flex:1;min-width:0;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;padding:8px}.chat-icon{padding:5px;font-size:14px;color:var(--muted);flex-shrink:0}.chat-active{font-size:8px;color:var(--blue)}.conversation{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column}.raw-markdown{white-space:pre-wrap;overflow-wrap:anywhere;border:1px solid var(--line);border-radius:10px;background:var(--panel);padding:12px}.header{display:flex;align-items:center;gap:8px;padding:12px 16px;border-bottom:1px solid var(--line);flex-wrap:wrap}.title{font-weight:650;font-size:16px;flex:1;min-width:100px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.connection{font-size:11px;color:var(--muted)}.connection.online{color:var(--vscode-testing-iconPassed,#81c995)}.header button{font-size:12px;color:var(--muted);border:1px solid var(--line)}#scroll{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;scrollbar-gutter:stable}#history{max-width:820px;margin:auto;padding:20px 18px 30px}.welcome{padding:clamp(24px,12vh,130px) 4px;text-align:left;color:var(--muted)}.welcome h2{font-size:clamp(23px,4vw,34px);color:var(--fg);font-weight:500;margin:8px 0}.spark{font-size:24px;color:var(--blue);line-height:1;display:inline-block}.turn{margin:10px 0 35px}.user-bubble{width:fit-content;max-width:88%;margin:0 0 24px auto;padding:11px 17px;background:var(--panel);border-radius:22px 22px 4px 22px;white-space:pre-wrap;overflow-wrap:anywhere}.assistant{padding:0 1px}.assistant-head{display:flex;align-items:center;gap:9px;margin-bottom:12px}.assistant-head strong{font-size:13px;font-weight:600}.status{font-size:11px;color:var(--muted);margin-left:auto;text-transform:capitalize}.answer{overflow-wrap:anywhere;font-size:14px;line-height:1.75}.answer p{margin:0 0 14px}.answer h2,.answer h3,.answer h4,.answer h5{margin:20px 0 8px;line-height:1.4}.answer h2{font-size:19px}.answer h3{font-size:17px}.answer ul,.answer ol{padding-left:24px;margin:8px 0 15px}.answer li{margin:4px 0}.answer blockquote{margin:12px 0;padding:3px 13px;border-left:3px solid var(--line);color:var(--muted)}.answer hr{border:0;border-top:1px solid var(--line)}.answer code,pre{font-family:var(--vscode-editor-font-family,monospace);font-size:var(--vscode-editor-font-size,12px)}.answer p code,.answer li code,.answer td code{padding:2px 5px;border-radius:4px;background:var(--panel)}.code-frame{border:1px solid var(--line);border-radius:12px;overflow:hidden;margin:13px 0;background:var(--panel)}.code-head{display:flex;align-items:center;justify-content:space-between;padding:6px 12px;border-bottom:1px solid var(--line);font-size:12px;color:var(--muted)}.code-frame pre{padding:13px;margin:0;overflow:auto;white-space:pre;line-height:1.55;background:var(--bg)}.table-wrap{max-width:100%;overflow-x:auto;margin:14px 0;border:1px solid var(--line);border-radius:10px}table{width:100%;border-collapse:collapse;text-align:left;font-size:13px;line-height:1.55}th,td{padding:11px 12px;min-width:74px;border-bottom:1px solid var(--line);vertical-align:top}th{background:var(--panel);font-weight:650}tr:last-child td{border-bottom:0}.actions,.file-row{display:flex;align-items:center;gap:4px;flex-wrap:wrap;margin:8px 0}.icon-button{color:var(--muted);font-size:12px;padding:6px 9px}.proposal-box{border:1px solid var(--line);border-radius:12px;padding:12px;margin:12px 0}.file-row span{flex:1;min-width:0;overflow-wrap:anywhere}.working,.muted{color:var(--muted);font-size:12px}.error{color:var(--vscode-errorForeground,#f28b82);font-size:13px;overflow-wrap:anywhere}.composer-area{flex-shrink:0;max-height:60vh;overflow-y:auto;background:var(--bg);padding:10px 16px 8px}.composer{max-width:820px;margin:auto;border:1px solid var(--line);border-radius:22px;padding:12px;background:var(--panel)}textarea{display:block;width:100%;border:none;outline:none!important;background:transparent;resize:none;min-height:45px;max-height:180px;padding:3px 4px;line-height:1.5}textarea::placeholder{color:var(--muted)}.send{background:var(--vscode-button-background,#8ab4f8);color:var(--vscode-button-foreground,#132641);font-weight:600;padding:8px 15px}.send:hover{background:var(--vscode-button-hoverBackground,#a8c7fa)}#context{display:flex;gap:5px;flex-wrap:wrap;margin-bottom:8px}.chip{max-width:100%;overflow-wrap:anywhere;border:1px solid var(--line);font-size:11px;border-radius:12px;padding:3px 8px}.hint{font-size:10px;color:var(--muted);text-align:center;margin:6px 0 0;line-height:1.4}#notice{color:var(--muted);font-size:12px;max-width:820px;margin:5px auto;overflow-wrap:anywhere}#draft{max-width:820px;margin:0 auto 8px;border:1px solid var(--line);border-radius:12px;padding:10px}#preview{max-height:145px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;margin:5px 0}[hidden]{display:none!important}@media(max-width:620px){.sidebar{width:155px;flex-basis:155px;padding:8px 5px}.chat-icon{padding:4px}.header{gap:4px}.header button{font-size:11px}.chat-name{font-size:11px}.answer{font-size:13px}}@media(max-width:420px){.sidebar{position:absolute;z-index:5;left:0;top:52px;bottom:0;width:210px;box-shadow:4px 0 15px #0004}.sidebar-hidden .sidebar{display:none}}@media(max-width:350px){#history{padding:15px 10px}.header{padding:9px 10px}.composer-area{padding:6px 8px}.user-bubble{max-width:96%}.connection{order:3;width:100%}}

/* v0.4.1 rich answers */
.answer{min-width:0;overflow-wrap:break-word}.answer h2,.answer h3,.answer h4,.answer h5,.answer h6{line-height:1.45;margin:20px 0 10px}.answer p{margin-bottom:15px}.answer ul ul,.answer ol ul,.answer ol ol,.answer ul ol{margin:3px 0}.table-card{border:1px solid var(--line);border-radius:12px;overflow:hidden;margin:18px 0}.table-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 12px;background:var(--panel);color:var(--muted);font-size:11px;border-bottom:1px solid var(--line)}.format-actions{display:flex;gap:3px;flex-wrap:wrap;justify-content:flex-end}.table-card .table-wrap{border:0;border-radius:0;margin:0;max-width:100%;overflow:auto}.table-card table{width:100%;min-width:max-content}.table-card th,.table-card td{padding:10px 14px;min-width:88px;max-width:300px;overflow-wrap:break-word}.table-card td{line-height:1.65}.table-card th{background:var(--panel);font-size:12px}.table-card tbody tr:nth-child(even){background:var(--vscode-list-hoverBackground,rgba(128,128,128,.07))}.table-card tbody tr:hover{background:var(--vscode-list-hoverBackground,rgba(128,128,128,.13))}.align-right{text-align:right}.align-center{text-align:center}.code-frame pre code{color:var(--vscode-editor-foreground,var(--fg));background:transparent;padding:0}.code-head{gap:8px}.code-frame pre{tab-size:4;overflow-wrap:normal}.code-frame.wrap-code pre{white-space:pre-wrap;overflow-wrap:anywhere}.tok-keyword{color:#c586c0}.tok-type{color:#4ec9b0}.tok-builtin{color:#dcdcaa}.tok-macro{color:#569cd6}.tok-operator{color:#569cd6}.tok-string{color:#ce9178}.tok-comment{color:#6a9955;font-style:italic}.tok-number{color:#b5cea8}.md-link{color:var(--blue);text-decoration:underline;overflow-wrap:anywhere}.link-copy{font-size:10px;padding:2px 5px;vertical-align:baseline}.vscode-light .tok-keyword{color:#af00db}.vscode-light .tok-type{color:#267f99}.vscode-light .tok-builtin{color:#795e26}.vscode-light .tok-macro,.vscode-light .tok-operator{color:#0000ff}.vscode-light .tok-string{color:#a31515}.vscode-light .tok-comment{color:#008000}.vscode-light .tok-number{color:#098658}@media(max-width:620px){.table-card th,.table-card td{padding:9px 11px;min-width:75px;max-width:230px}.answer{font-size:14px}.table-head{padding:6px 9px}}
.md-link{display:inline;padding:0;border:0;border-radius:2px;background:transparent;font:inherit;line-height:inherit;color:var(--blue);text-decoration:underline;text-align:left;overflow-wrap:anywhere;white-space:normal}.md-link:hover{background:transparent;text-decoration:underline;color:var(--vscode-textLink-activeForeground,var(--blue))}.link-copy{white-space:nowrap;user-select:none}.jump-latest{align-self:center;flex-shrink:0;background:var(--panel);border:1px solid var(--line);color:var(--fg);margin:4px 0;font-size:12px}.action-status{position:fixed;top:56px;right:12px;z-index:10;max-width:80%;padding:8px 12px;border-radius:8px;background:var(--panel);border:1px solid var(--line);font-size:12px;color:var(--fg);pointer-events:none;overflow-wrap:anywhere}.answer button.md-link{user-select:text}
.metric-select{max-width:140px;min-width:0;color:var(--fg);background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:3px 5px}
.weather{border:1px solid var(--line);border-radius:16px;padding:14px;margin-bottom:16px;background:var(--panel);overflow-wrap:anywhere}
.weather>div:first-of-type{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.weather>div>span{font-size:2.5rem;font-weight:400}
.weather>small{color:var(--muted);display:block;margin-bottom:8px}
.weather button[aria-pressed=true]{background:var(--bg);color:var(--fg);font-weight:600}
.weather-hours{display:flex;overflow-x:auto;gap:6px;margin-top:12px;padding-bottom:6px}
.weather-hours>div{flex:1 0 62px;text-align:center;display:grid;background:var(--bg);border-radius:10px;padding:6px 3px}
.weather-hours strong{font-size:16px}
.weather-hours small:nth-child(2){color:var(--blue);margin:6px 0}
.weather-hours.rain small:nth-child(2){font-size:16px;font-weight:600}
.weather-hours.rain strong{font-size:12px;color:var(--muted)}
/* Fit tables to the available chat width, not the maximum content width. */
.table-card{max-width:100%;min-width:0;container-type:inline-size}.table-head{flex-wrap:wrap;gap:4px 8px}.table-head>span{flex:1 1 100px}.table-head .format-actions{flex:0 1 auto;max-width:100%}.table-card .table-wrap{width:100%;min-width:0;overflow-x:auto}.table-card table{table-layout:fixed;width:100%;min-width:0;max-width:100%}.table-card th,.table-card td{min-width:0;max-width:none;padding:8px 10px;overflow-wrap:anywhere;word-break:normal;white-space:normal}.table-card td code,.table-card th code{white-space:pre-wrap;overflow-wrap:anywhere;word-break:normal;box-decoration-break:clone;-webkit-box-decoration-break:clone}.table-card .md-link{display:inline;max-width:100%;overflow-wrap:anywhere;word-break:normal}.table-card .link-copy{white-space:normal;overflow-wrap:anywhere;max-width:100%;padding:2px 3px}.table-card.wide-table table{table-layout:auto;min-width:max-content;max-width:none}.table-card.wide-table col{width:auto!important}.table-card.wide-table th,.table-card.wide-table td{min-width:88px;max-width:300px;padding:10px 14px}@container(max-width:500px){.table-card:not(.wide-table) th,.table-card:not(.wide-table) td{padding:7px 5px;font-size:12px}.table-card:not(.wide-table) th{font-size:11px}.table-card:not(.wide-table) td code,.table-card:not(.wide-table) th code{font-size:inherit;padding:1px 2px}}@container(max-width:280px){.table-card:not(.wide-table) th,.table-card:not(.wide-table) td{padding:5px 3px}}
.model-label{font-size:11px;color:var(--muted);border:1px solid var(--line);border-radius:10px;padding:1px 6px}
/* Measure the conversation rather than the window: the chat sidebar may be
   docked or hidden. The composer keeps one tab order at every width. */
.assistant-head{flex-wrap:wrap;gap:5px 8px}
.open-gemini,#openOriginal{color:var(--blue)}
.composer{container:composer / inline-size;border-radius:16px}
.composer:focus-within{border-color:var(--vscode-focusBorder,var(--blue))}
.composer textarea{color:var(--vscode-input-foreground,var(--fg))}
#fileList{display:contents}
#clear{padding:3px 6px;font-size:11px;color:var(--blue)}
#modeHint{font-size:12px;color:var(--muted);margin:0 3px 8px;overflow-wrap:anywhere}
.toolbar{display:grid;grid-template-columns:minmax(155px,1fr) minmax(146px,1fr) auto auto auto auto;align-items:center;gap:6px;border-top:1px solid var(--line);padding-top:9px;margin-top:6px}
.toolbar>*,.display-controls select{min-width:0;max-width:100%;height:32px;font-size:12px;line-height:1.2;padding:0 10px;border:1px solid var(--line);border-radius:8px;cursor:pointer}
.toolbar select,.display-controls select{padding:0 6px;background:var(--vscode-dropdown-background,var(--bg));color:var(--vscode-dropdown-foreground,var(--fg))}
.toolbar button:not(.send){background:var(--bg);color:var(--fg)}
.toolbar button:not(.send):not(:disabled):hover,#displayToggle[aria-expanded="true"]{background:var(--vscode-toolbar-hoverBackground,var(--line))}
.toolbar button:disabled,.toolbar select:disabled{opacity:.55;cursor:default}
.toolbar .send{border-color:transparent;padding:0 15px}
#displayToggle::after{content:' ▾'}
#displayToggle[aria-expanded="true"]::after{content:' ▴'}
.display-controls{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;padding-top:9px}
.display-controls label{display:flex;align-items:center;gap:4px;font-size:12px}
.display-controls select{height:28px}
.display-controls input{margin:0;accent-color:var(--vscode-checkbox-selectBackground,var(--blue))}
@container composer (max-width:655px){
  .toolbar{grid-template-columns:1fr 1fr 1.5fr 1fr}
  .toolbar select{grid-column:span 2}
  .toolbar button,.toolbar .send{padding:0 5px}
}
@container composer (max-width:380px){
  .toolbar{grid-template-columns:repeat(2,minmax(0,1fr))}
  .toolbar select{grid-column:span 1}
}
@container composer (max-width:312px){
  .toolbar select{grid-column:span 2}
}
@container composer (max-width:220px){
  .toolbar{grid-template-columns:minmax(0,1fr)}
  .toolbar select{grid-column:span 1}
}
${require('node:fs').readFileSync(require('node:path').join(__dirname,'chat-layout.css'),'utf8')}
</style></head><body><header class="header">
  <button id="toggleChats" aria-label="Chat history" title="Chat history" aria-expanded="false"><svg viewBox="0 0 20 20" aria-hidden="true"><rect x="2" y="3" width="16" height="14" rx="3"/><path d="M8 3v14"/></svg></button>
  <span class="title" id="chatTitle">Gemini Edit</span>
  <span id="connection" class="connection"></span>
  <button id="openOriginal" aria-label="Open original chat in Gemini" hidden>↗</button>
  <button id="newChat" title="New chat" aria-label="New chat"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5M9 11l1-3 6-6 2 2-6 6z"/></svg></button>
</header><div id="layout" class="sidebar-hidden"><aside class="sidebar" aria-label="Chats"><div class="sidebar-top">Recent chats</div><input id="chatSearch" placeholder="Search chats" aria-label="Search chats"><nav id="chatList"></nav></aside><section class="conversation"><main id="scroll" aria-label="Conversation and proposals"><div id="history"></div></main><button id="jumpLatest" title="Latest message" aria-label="Latest message" class="jump-latest" hidden aria-label="Jump to latest message">↓</button><div id="actionStatus" class="action-status" role="status" aria-live="polite" hidden></div><footer class="composer-area"><section id="draft" hidden><strong>Review outgoing prompt</strong><div id="previewModel" class="muted"></div><pre id="preview"></pre><div class="actions"><button id="send" class="send">Send reviewed prompt</button><button id="discard">Discard</button></div></section><p id="notice" role="status" hidden></p><section class="composer">
  <div id="context" hidden><div id="fileList"></div><button id="clear" hidden>Clear files</button></div>
  <textarea id="message" rows="1" placeholder="Ask Gemini…" aria-label="Message" aria-describedby="modeHint"></textarea>
  <p id="modeHint" role="status" hidden></p>
  <div class="toolbar" role="group" aria-label="Message options and actions">
    <button id="more" title="Tools and attachments" aria-label="Tools and attachments" aria-expanded="false" aria-controls="tools">＋</button>
    <select id="mode" aria-label="Mode" aria-describedby="modeHint" title="Choose a chat, tool or edit mode">
      <option value="chat">Ask</option>
      <option hidden value="deep-search">Deep search (prompt)</option>
      <option hidden value="deep-research">Deep Research</option>
      <option hidden value="image">Create image</option>
      <option value="agent">Agent</option>
    </select>
    <select id="modelPreference" aria-label="Gemini model and thinking level" title="Model for this request">
      <option value="neon-high">Neon · High</option><option value="neon-medium">Neon · Medium</option><option value="neon-low">Neon · Low</option><option value="hydrogen">Hydrogen</option><option value="auto">Auto</option><option value="current">Current model</option>
    </select>
    <button class="send" id="sendDirect">Send</button>
  </div>
  <div id="tools" hidden role="group" aria-label="Tools and attachments">
    <div class="tool-section">Context</div>
    <button id="files">Attach files</button><button id="searchWorkspace">Search workspace</button>
    <button id="previewEditor" title="Leave the message empty to propose fixes">Editor + issues</button>
    <button id="prepare" class="secondary">Preview prompt</button>
    <div class="tool-section">Workspace</div>
    <button id="restoreCheckpoint">Restore checkpoint</button><button id="openTerminal">Terminal</button>
    <button id="commitStaged">Commit staged</button><button id="displayToggle" aria-expanded="false" aria-controls="displayControls">Display</button>
    <div class="tool-section">Gemini</div>
    <button data-tool="deep-search">Deep search</button><button data-tool="deep-research">Deep Research</button>
    <button data-tool="image">Create image</button><button id="pair">Pair browser</button>
    <button id="clearHistory">Clear messages</button>
  </div>
  <div id="displayControls" class="display-controls" role="group" aria-label="Answer display" hidden>
    <label>Answer <select id="answerFormat"><option value="rendered">Rendered</option><option value="raw">Markdown</option></select></label>
    <label>Tables <select id="tableLayout"><option value="fit">Fit width</option><option value="wide">Wide</option></select></label>
    <label><input id="codeWrap" type="checkbox"> Wrap code</label>
    <button id="exportMarkdown" class="icon-button" title="Save the local messages in this chat to a new workspace file" disabled>Export chat (.md)</button>
  </div>
</section></footer></section></div><script nonce="${nonce}">(${client.toString()})(${renderMarkdown.toString()});</script></body></html>`;}
module.exports={html,renderMarkdown};
