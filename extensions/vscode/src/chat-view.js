'use strict';

// Deliberately limited Markdown renderer. All untrusted content is inserted
// as text nodes; no HTML parsing, remote assets, or executable links.
function renderMarkdown(parent, source, copy, openLink, options={}) {
  const doc=parent.ownerDocument;
  const make=(tag,text,into=parent)=>{const el=doc.createElement(tag);if(text!==null)el.textContent=text;into.append(el);return el;};
  function openingFence(line) {
    const match=/^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if(!match || (match[1][0]==='`' && match[2].includes('`')))return null;
    // Only the first info-string token controls highlighting. Attributes
    // such as title="top.sv" are not executable or part of the code.
    const language=/^([\w+#.-]{1,64})(?:[ \t]|$)/.exec(match[2].trim())?.[1]||'';
    return {ticks:match[1],language};
  }
  function normalizeBlocks(raw) {
    const out=[];
    let fence=null;
    for(const orig of String(raw||'').split('\n')){
      if(fence){
        const close=orig.trim();
        if(close.length>=fence.ticks.length&&close.split('').every(c=>c===fence.ticks[0]))fence=null;
        out.push(orig);
        continue;
      }
      const open=openingFence(orig);
      if(open){fence=open;out.push(orig);continue;}
      const code=[];
      let line=orig.replace(/(`+)([^\n]+?)\1/g,m=>'\x00C'+(code.push(m)-1)+'\x00');
      line=line.replace(/([.)!?:])\s+(#{2,6}\s+)/g,'$1\n\n$2');
      line=line.replace(/([.)!?])\s+[*-]\s+(?=\*\*|\x00C\d+\x00)/g,'$1\n- ');
      const splitLines=[];
      for(let sub of line.split('\n')){
        const tableDiv=/\|\s*\|\s*:?-{3,}:?\s*\|/.test(sub);
        if(tableDiv){
          sub=sub.replace(/^([^|\n]+?)\s+(\|[^\n]+\|\s*\|\s*:?-{3,}:?)/,'$1\n\n$2');
          for(let part of sub.split('\n')){
            const divCells=(part.match(/\|\s*:?-{3,}:?(?=\s*\|)/g)||[]).length;
            if(/\|\s*:?-{3,}:?\s*\|/.test(part)){
              part=part.replace(/\|\s+\|/g,'|\n|');
              for(const rowPart of part.split('\n')){
                if(divCells>=2&&(rowPart.match(/\|/g)||[]).length>=divCells*2+2&&/\|[^|\n]*\|\|[^|\n]*\|/.test(rowPart)){
                  splitLines.push(...rowPart.replace(/\|\|/g,'|\n|').split('\n'));
                }else splitLines.push(rowPart);
              }
            }else splitLines.push(part);
          }
        }else splitLines.push(sub);
      }
      out.push(splitLines.join('\n').replace(/\x00C(\d+)\x00/g,(_,idx)=>code[Number(idx)]));
    }
    return out.join('\n');
  }
  const lines=normalizeBlocks(String(source||'').replace(/\r\n?/g,'\n')).split('\n');
  const plainAgent=options.agent && !source.includes(String.fromCharCode(96));
  function prose(into,text){
    if(!plainAgent){textNode(into,text);return;}
    const names=/(?<![\p{L}\p{N}_])(?:\$[A-Za-z_]\w*|[A-Za-z]\w*_[A-Za-z0-9_]\w*|[A-Za-z]\w*\[\w+\]|\d+'[bBhHdDoO][\da-fA-FxXzZ_]+)(?![\p{L}\p{N}_])/gu;
    let start=0;
    for(const m of text.matchAll(names)){
      if(m.index>start)textNode(into,text.slice(start,m.index));
      make('code',m[0],into);
      start=m.index+m[0].length;
    }
    if(start<text.length)textNode(into,text.slice(start));
  }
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
    const token=/(`+)([^\n]+?)\1|(<br\s*\/?>)|(\\{1,2}(?:vert|mid)(?:\{\}|(?=->)|(?![A-Za-z0-9_./\\-])))|\\([\\*_`|~\[\]<>#])|\[((?:\\.|[^\]\\\n])+?)\]\((?:<(https?:\/\/[^\s<>]+)>|(https?:\/\/(?:[^\s()<>\\]|\\.|\([^\s()<>]*\))+))\)|<(https?:\/\/[^\s<>]+)>|(https?:\/\/[^\s<>"']+)|\*\*((?:`[^`\n]+`|[^*\n])+?)\*\*|(?<![\p{L}\p{N}_])__([^_\n]+)__(?![\p{L}\p{N}_])|~~([^~\n]+)~~|\*([^*\n]+)\*|(?<![\p{L}\p{N}_])_([^_\n]+)_(?![\p{L}\p{N}_])/giu;
    let start=0,m;
    while((m=token.exec(text))){
      if(m.index>start)prose(into,text.slice(start,m.index));
      if(m[1])make('code',m[2].replace(/\\\|/g,'|').replace(/\\{1,2}(?:vert|mid)(?:\{\}|(?=->|=>))/g,'|'),into);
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
    if(start<text.length)prose(into,text.slice(start));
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
    if(isTable(i)){
      const header=cells(line),alignment=cells(lines[i+1]),rows=[header];
      i+=2;
      while(i<lines.length&&lines[i].trim()&&!openingFence(lines[i])&&!/^\s*(?:#{1,6}\s|>\s?|---\s*$)/.test(lines[i])&&!list.test(lines[i])&&lines[i].includes('|')){
        const row=cells(lines[i]);
        if(row.length<2&&header.length>1)break;
        while(row.length<header.length)row.push('');
        rows.push(row.slice(0,header.length));
        i++;
      }
      tableFrame(rows,alignment);continue;
    }
    const heading=/^\s*(#{1,6})\s+(.+)$/.exec(line);if(heading){inline(make('h'+Math.min(6,heading[1].length+1),null),heading[2]);i++;continue;}
    if(/^\s*---\s*$/.test(line)){make('hr',null);i++;continue;}
    if(/^\s*>/.test(line)){const q=make('blockquote',null);while(i<lines.length&&/^\s*>/.test(lines[i])){if(q.childNodes.length)make('br',null,q);inline(q,lines[i++].replace(/^\s*>\s?/,''));}continue;}
    if(plainAgent && /^\s*\d+[.)]\s+.{2,100}:\s*$/.test(line) && /^\s*[-+*]\s/.test(lines[i+1]?.trim()?lines[i+1]:lines[i+2]||'')){
      inline(make('h3',null),line);i++;continue;
    }
    if(list.test(line)){const first=list.exec(line),stack=[];while(i<lines.length&&list.test(lines[i])){const m=list.exec(lines[i++]),depth=m[1].replace(/\t/g,'  ').length,ordered=/^\d/.test(m[2]);while(stack.length&&stack.at(-1).depth>depth)stack.pop();if(stack.at(-1)?.depth===depth&&stack.at(-1).ordered!==ordered)stack.pop();if(!stack.length||stack.at(-1).depth<depth){const host=stack.length?(stack.at(-1).last||parent):parent;const node=make(ordered?'ol':'ul',null,host);if(ordered)node.start=Number.parseInt(m[2]);stack.push({node,depth,ordered,last:null});}const entry=stack.at(-1);entry.last=make('li',null,entry.node);inline(entry.last,m[3]);}continue;}
    const p=make('p',null);inline(p,line);i++;while(i<lines.length&&lines[i].trim()&&!special(i)){make('br',null,p);inline(p,lines[i++]);}
  }
}
function client(renderMarkdown){
  const vscode=acquireVsCodeApi(),$=id=>document.getElementById(id);let state={},lastHistory='',lastChats='',rawReplies=new Map(),streamOpen=new Map(),actionTimer;const inputs=new Map();
  let models={neon:'Neon','neon-high':'Neon · High','neon-medium':'Neon · Medium','neon-low':'Neon · Low',helium:'Helium','helium-high':'Helium · High','helium-medium':'Helium · Medium','helium-low':'Helium · Low',auto:'Auto',current:'Current Gemini model'};
  let taskSet=new Set(['neon','helium']);
  let chatSet=new Set(['neon-high','neon-medium','neon-low','helium-high','helium-medium','helium-low','auto','current']);
  let taskLabels=['Neon','Helium'];
  let defaultChatModel='neon-high',defaultTaskModel='neon',lastModelCatalog='';
  // Mode is a single choice: a native Gemini tool can never be combined with
  // the multi-file editor, which requires a strict JSON response.
  const modes=Object.fromEntries([...$('mode').options].map(o=>[o.value,o.text]));
  const modeFor=job=>job.kind==='agent'?'agent':job.requestedTool||'chat';
  const nativeMode=mode=>mode==='image'||mode==='deep-research';
  let chatModel=defaultChatModel,taskModel=defaultTaskModel,modeTouched=false;
  function syncModelCatalog(catalog){
    if(!catalog||!Array.isArray(catalog.chatOptions)||!Array.isArray(catalog.taskOptions)||!catalog.chatOptions.length||!catalog.taskOptions.length)return;
    const signature=JSON.stringify(catalog);
    if(signature===lastModelCatalog)return;
    lastModelCatalog=signature;
    models=catalog.labels&&typeof catalog.labels==='object'?{...catalog.labels}:{};
    chatSet=new Set(catalog.chatOptions.map(o=>o.value));
    taskSet=new Set(catalog.taskOptions.map(o=>o.value));
    taskLabels=catalog.taskOptions.map(o=>o.label);
    defaultChatModel=chatSet.has(catalog.defaultChatModel)?catalog.defaultChatModel:catalog.chatOptions[0].value;
    defaultTaskModel=taskSet.has(catalog.defaultTaskModel)?catalog.defaultTaskModel:catalog.taskOptions[0].value;
    const select=$('modelPreference');
    select.replaceChildren();
    const added=new Set();
    for(const opt of catalog.taskOptions){
      if(chatSet.has(opt.value))continue;
      const option=document.createElement('option');
      option.value=opt.value;option.textContent=opt.label;option.hidden=true;
      select.append(option);added.add(opt.value);
    }
    for(const opt of catalog.chatOptions){
      if(added.has(opt.value))continue;
      const option=document.createElement('option');
      option.value=opt.value;option.textContent=opt.label;
      select.append(option);added.add(opt.value);
    }
    if(!taskSet.has(taskModel))taskModel=defaultTaskModel;
    if(!chatSet.has(chatModel))chatModel=defaultChatModel;
  }
  $('modelPreference').addEventListener('change',()=>{const model=$('modelPreference');if(model.dataset.tasks==='true')taskModel=model.value;else if(!nativeMode($('mode').value))chatModel=model.value;});
  const modeHints={
    'deep-search':'Prompt only: asks Gemini to search and cite sources. Web access is not guaranteed.',
    'deep-research':'Review the plan in Gemini Web. Only you can start the research.',
    image:'View and save the generated image in Gemini Web.',
    agent:''
  };
  for(const id of ['startChat','startTasks']){
    $(id).onclick=()=>post('setStartMode',{tasks:id==='startTasks'});
  }
  function updateMode(){
    const mode=$('mode').value;
    const taskMode=state.preferTasks===true&&(mode==='chat'||mode==='agent');
    $('startMode').hidden=!!state.hasContext||!!state.jobs?.length||nativeMode(mode);
    for(const id of ['startChat','startTasks']){
      $(id).disabled=!!state.busy||!!state.draft;
      $(id).setAttribute('aria-pressed',String((id==='startTasks')===(state.preferTasks!==false)));
    }
    const model=$('modelPreference');
    model.dataset.tasks=String(taskMode);
    for(const option of model.options){
      option.hidden=taskMode?!taskSet.has(option.value):!chatSet.has(option.value);
      option.disabled=option.hidden;
    }
    model.disabled=nativeMode(mode)||!!state.busy||!!state.draft;
    model.value=taskMode?taskModel:nativeMode(mode)?'current':chatModel;
    model.title=taskMode?'Chọn '+taskLabels.join(', ')+' cho Nhiệm vụ':nativeMode(mode)?'Gemini selects the model for this tool':'Model for this request';
    const hints=$('modeHint');
    const hint=modeHints[mode]||'';
    if(hints.textContent!==hint)hints.textContent=hint;
    hints.hidden=!hint;
    const bar=$('agentBar');
    if(bar){
      bar.hidden=mode!=='agent'&&!state.autoAccept;
      bar.classList.toggle('active',Boolean(state.autoAccept));
      $('autoAccept').checked=Boolean(state.autoAccept);
      $('autoAccept').disabled=!!state.busy;
      const activeToggle=$('activeFileToggle');
      if(activeToggle){
        const showActive=mode==='agent'&&Boolean(state.activeFile)&&!(state.files&&state.files.length);
        activeToggle.hidden=!showActive;
        $('includeActiveFile').checked=state.includeActiveFile!==false;
        $('includeActiveFile').disabled=!!state.busy||!!state.draft;
        $('activeFileLabel').textContent=state.activeFile?'Edit open file: '+state.activeFile:'Edit open file';
      }
      const fixBtn=$('fixErrors');
      if(fixBtn){
        const diagCount=Number(state.activeDiagnosticsCount)||0;
        fixBtn.hidden=mode!=='agent'||!state.activeFile||diagCount<=0;
        fixBtn.textContent='Fix errors ('+diagCount+')';
        fixBtn.disabled=!!state.busy||!!state.draft;
      }
      const rulesBtn=$('rulesBtn');
      if(rulesBtn){
        rulesBtn.hidden=mode!=='agent';
        rulesBtn.textContent=state.hasProjectRules?'Rules ✓':'Rules';
        rulesBtn.disabled=!!state.busy;
      }
    }
    $('message').placeholder=mode==='image'?'Describe an image…':mode==='deep-research'?'What should Gemini research?':mode==='deep-search'?'What should Gemini search for?':mode==='agent'?'Describe the changes… (@ context, / commands)':'Ask Gemini… (@ context, / commands)';
  }
  $('mode').addEventListener('change',()=>{modeTouched=true;const pos=position();updateMode();restoreScroll(pos);});
  $('autoAccept')?.addEventListener('change',()=>post('setAutoAccept',{enabled:$('autoAccept').checked}));
  $('includeActiveFile')?.addEventListener('change',()=>post('setIncludeActiveFile',{enabled:$('includeActiveFile').checked}));
  $('fixErrors')?.addEventListener('click',()=>post('fixActiveErrors',{requestedModel:$('modelPreference').value}));
  $('rulesBtn')?.addEventListener('click',()=>post('openProjectRules'));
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
  $('closePopups').onclick=()=>{
    $('closePopups').disabled=true;
    post('closePopups');
  };
  $('openOriginal').addEventListener('click',()=>{if(state.sourceUrl)post('openOriginal',{url:state.sourceUrl});});
  const position=()=>{const scroll=$('scroll');return {top:scroll.scrollTop,pinned:scroll.scrollHeight-scroll.scrollTop-scroll.clientHeight<100};};
  const updateJump=()=>{$('jumpLatest').hidden=position().pinned;};
  const restoreScroll=(pos,force=false)=>{const scroll=$('scroll');scroll.scrollTop=force||pos.pinned?scroll.scrollHeight:pos.top;updateJump();};
  $('scroll').addEventListener('scroll',updateJump,{passive:true});
  $('jumpLatest').addEventListener('click',()=>restoreScroll(position(),true));
  for(const type of ['pair','files','searchWorkspace','browseIndex','manageContext','projectMemory','attachTerminal','restoreCheckpoint','openTerminal','commitStaged','openProjectRules','clear','clearHistory','newChat','exportMarkdown'])$(type).addEventListener('click',()=>post(type));
  $('attachProjectZip')?.addEventListener('click',()=>{menu(false);post('attachVirtual',{virtualId:'project-zip'});});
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
    if(!event.target.closest('.composer'))closeMention();
    if(!event.target.closest('#more'))menu(false);
    if(event.target.closest('#chatList .chat-name')||event.target.closest('#newChat')){
      $('layout').classList.add('sidebar-hidden');$('toggleChats').setAttribute('aria-expanded','false');
    }
  });
  window.addEventListener('resize',()=>menu(false));
  document.addEventListener('keydown',e=>{if(e.key==='Escape'){closeMention();menu(false);$('layout').classList.add('sidebar-hidden');$('toggleChats').setAttribute('aria-expanded','false');}});
  $('toggleChats').addEventListener('click',()=>{const closed=$('layout').classList.toggle('sidebar-hidden');$('toggleChats').setAttribute('aria-expanded',String(!closed));});
  $('chatSearch').addEventListener('input',()=>{lastChats='';showChats();});
  const SLASH_COMMANDS=[
    {kind:'slash',name:'fix',mode:'agent',modeLabel:'Agent',desc:'Fix bugs or editor diagnostics',prompt:'Fix the reported errors, warnings, or bugs in the workspace context with minimal changes. Preserve unrelated behavior.'},
    {kind:'slash',name:'explain',mode:'chat',modeLabel:'Ask',desc:'Explain the open file or selection',prompt:'Explain this code clearly: purpose, inputs/outputs, control flow, and subtle edge cases.'},
    {kind:'slash',name:'refactor',mode:'agent',modeLabel:'Agent',desc:'Refactor cleanly preserving behavior',prompt:'Refactor the attached code for clarity and maintainability while strictly preserving existing behavior.'},
    {kind:'slash',name:'tests',mode:'agent',modeLabel:'Agent',desc:'Generate unit tests & edge cases',prompt:'Write focused unit tests covering normal behavior and key edge cases for the attached code.'},
    {kind:'slash',name:'review',mode:'chat',modeLabel:'Ask',desc:'Code review & Git diff analysis',prompt:'Review the changes or attached code for bugs, regressions, edge cases, and maintainability improvements.'},
    {kind:'slash',name:'doc',mode:'agent',modeLabel:'Agent',desc:'Add or update docstrings & comments',prompt:'Add concise, accurate docstrings and clarifying comments without altering code behavior.'},
    {kind:'slash',name:'diff',mode:'chat',modeLabel:'Ask',desc:'Attach Git diff and summarize changes',prompt:'Review the attached Git diff and summarize key changes, risks, and suggested improvements.'},
    {kind:'slash',name:'rules',mode:'action',modeLabel:'Workspace',desc:'Edit .gemini-edit-rules.md'}
  ];
  const slashByName=new Map(SLASH_COMMANDS.map(c=>[c.name,c]));
  const promptHistory=[];
  let historyCursor=-1,historyDraft='',lastSentRaw=null;
  function allHistory(){
    const seen=new Set(),out=[];
    for(const t of promptHistory){if(t&&!seen.has(t)){seen.add(t);out.push(t);}}
    for(const j of [...(state.jobs||[])].reverse()){if(j?.instruction&&!seen.has(j.instruction)){seen.add(j.instruction);out.push(j.instruction);}}
    return out;
  }
  const submit=type=>{
    let mode=$('mode').value;
    if((type!=='previewEditor'&&!$('message').value.trim())||$('sendDirect').disabled||!Object.hasOwn(modes,mode))return;
    const rawText=$('message').value;
    let instruction=rawText,includeOpenFileIfEmpty=false,autoGitDiff=false;
    if(type!=='previewEditor'){
      const m=/^\/(fix|explain|refactor|tests|review|doc)(?:\s+([\s\S]*))?$/i.exec(rawText.trim());
      if(m){
        const cmd=slashByName.get(m[1].toLowerCase());
        if(cmd){
          mode=cmd.mode;$('mode').value=mode;updateMode();
          const extra=(m[2]||'').trim();
          instruction=extra?cmd.prompt+'\n\nDetails:\n'+extra:cmd.prompt;
          includeOpenFileIfEmpty=cmd.name==='explain';
          autoGitDiff=cmd.name==='review';
        }
      }
      lastSentRaw=rawText;
      if(rawText.trim()){
        const prevIdx=promptHistory.indexOf(rawText);
        if(prevIdx>=0)promptHistory.splice(prevIdx,1);
        promptHistory.unshift(rawText);
        if(promptHistory.length>30)promptHistory.length=30;
      }
      historyCursor=-1;historyDraft='';
    }
    post(type,{kind:mode==='agent'?'agent':'chat',requestedTool:mode==='agent'?'chat':mode,instruction,includeOpenFileIfEmpty,autoGitDiff,requestedModel:nativeMode(mode)?'current':$('modelPreference').value});
  };
  $('previewEditor').addEventListener('click',()=>submit('previewEditor'));
  $('prepare').addEventListener('click',()=>submit('prepare'));$('sendDirect').addEventListener('click',()=>submit('sendDirect'));
  let mention=null,mentionItems=[],mentionIndex=0,mentionSeq=0;
  function closeMention(){mention=null;mentionItems=[];mentionIndex=0;$('mentionMenu').hidden=true;$('mentionMenu').replaceChildren();}
  function detectMention(field){
    const pos=field.selectionStart??field.value.length,before=field.value.slice(0,pos),match=/(^|\s)@([^\s@]*)$/.exec(before);
    return match?{start:match.index+match[1].length,end:pos,query:match[2]}:null;
  }
  function detectSlash(field){
    const pos=field.selectionStart??field.value.length,before=field.value.slice(0,pos),match=/^\/([a-z-]*)$/i.exec(before);
    return match?{start:0,end:pos,query:match[1].toLowerCase(),slash:true}:null;
  }
  function renderMentionMenu(){
    const menu=$('mentionMenu');menu.replaceChildren();
    if(!mentionItems.length){const empty=el('div',mention?.slash?'No matching commands':'No matching files or folders',menu);empty.className='mention-empty';return;}
    mentionItems.forEach((item,i)=>{
      const row=document.createElement('button');row.type='button';row.role='option';
      row.className='mention-item'+(i===mentionIndex?' active':'');
      row.setAttribute('aria-selected',String(i===mentionIndex));
      if(item.kind==='slash'){
        el('span','/'+item.name,row).className='mention-name slash-badge';
        el('span',item.modeLabel+' · '+item.desc,row).className='mention-dir';
      }else if(item.kind==='virtual'){
        el('span','⚡ @'+item.label,row).className='mention-name';
        el('span',item.description,row).className='mention-dir';
      }else if(item.kind==='folder'){
        el('span','📁 '+item.label,row).className='mention-name';
        el('span',item.count===1?'1 file':item.count+' files',row).className='mention-dir';
      }else{
        const idx=item.label.lastIndexOf('/');
        const name=idx>=0?item.label.slice(idx+1):item.label;
        const dir=idx>=0?item.label.slice(0,idx):'';
        el('span',name,row).className='mention-name';
        if(dir)el('span',dir,row).className='mention-dir';
      }
      row.addEventListener('mousedown',e=>e.preventDefault());
      row.addEventListener('click',()=>pickMention(item));
      menu.append(row);
    });
  }
  function pickMention(item){
    const field=$('message');if(!mention)return;
    if(item.kind==='slash'){
      closeMention();
      if(item.name==='rules'){field.value='';resizeMessage();post('openProjectRules');field.focus();return;}
      if(item.name==='diff'){
        $('mode').value='chat';updateMode();
        field.value=item.prompt;resizeMessage();
        post('attachVirtual',{virtualId:'git'});field.focus();return;
      }
      $('mode').value=item.mode;updateMode();
      field.value='/'+item.name+' ';
      const c=field.value.length;field.setSelectionRange?.(c,c);
      resizeMessage();field.focus();return;
    }
    const inserted=item.virtualId==='project-zip'?'':'@'+item.label+' ';
    const before=field.value.slice(0,mention.start),after=field.value.slice(mention.end);
    field.value=before+inserted+after.replace(/^ +/,'');
    const cursor=before.length+inserted.length;
    field.setSelectionRange?.(cursor,cursor);
    resizeMessage();closeMention();
    if(item.kind==='virtual')post('attachVirtual',{virtualId:item.virtualId});
    else if(item.kind==='folder')post('attachMentionFolder',{folder:item.folder,label:item.label});
    else post('attachMention',{uri:item.uri,label:item.label});
    field.focus();
  }
  function checkMention(){
    if(state.busy||state.draft){closeMention();return;}
    const slashFound=detectSlash($('message'));
    if(slashFound){
      mention=slashFound;
      mentionItems=SLASH_COMMANDS.filter(c=>!slashFound.query||c.name.startsWith(slashFound.query)||c.desc.toLowerCase().includes(slashFound.query));
      mentionIndex=0;renderMentionMenu();$('mentionMenu').hidden=false;return;
    }
    const found=detectMention($('message'));
    if(!found){closeMention();return;}
    closeMention();
    mention={...found,pending:true};mentionSeq++;post('mentionFiles',{query:found.query,requestId:mentionSeq});
  }
  $('message').addEventListener('keydown',event=>{
    const acceptKey=['Enter','Tab'].includes(event.key)||['Tab','Enter','NumpadEnter'].includes(event.code);
    if(acceptKey && mention && (mention.pending || mentionItems.length) &&
       !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey){
      if(event.isComposing)return;
      event.preventDefault();event.stopPropagation();
      if(event.repeat)return;
      if(mention.pending)mention.accept=true;
      else pickMention(mentionItems[mentionIndex]);
      return;
    }
    if(!$('mentionMenu').hidden){
      if(event.key==='ArrowDown'){event.preventDefault();if(mentionItems.length){mentionIndex=(mentionIndex+1)%mentionItems.length;renderMentionMenu();}return;}
      if(event.key==='ArrowUp'){event.preventDefault();if(mentionItems.length){mentionIndex=(mentionIndex-1+mentionItems.length)%mentionItems.length;renderMentionMenu();}return;}
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeMention();return;}
      if(acceptKey && mentionItems.length)return;
    }else{
      const field=$('message');
      if(event.key==='ArrowUp'&&!event.shiftKey&&!event.altKey&&!event.ctrlKey&&!event.metaKey&&(field.selectionStart??0)===0&&(field.selectionEnd??0)===0){
        const items=allHistory();
        if(items.length&&historyCursor+1<items.length){
          event.preventDefault();
          if(historyCursor<0)historyDraft=field.value;
          historyCursor++;field.value=items[historyCursor];
          field.setSelectionRange?.(0,0);resizeMessage();return;
        }
      }
      if(event.key==='ArrowDown'&&historyCursor>=0&&!event.shiftKey&&!event.altKey&&!event.ctrlKey&&!event.metaKey&&(field.selectionStart??field.value.length)===field.value.length){
        event.preventDefault();
        const items=allHistory();
        historyCursor--;
        field.value=historyCursor<0?historyDraft:(items[historyCursor]??'');
        const end=field.value.length;field.setSelectionRange?.(end,end);resizeMessage();return;
      }
    }
    if(!event.isComposing&&!event.repeat&&event.key==='Enter'&&(event.ctrlKey||event.metaKey||!event.shiftKey)&&!$('sendDirect').disabled){event.preventDefault();submit('sendDirect');}
  });
  function resizeMessage(){
    const field=$('message');
    field.style.height='auto';
    if(field.value)field.style.height=Math.min(180,field.scrollHeight)+'px';
  }
  $('message').addEventListener('input',()=>{const pos=position();resizeMessage();checkMention();restoreScroll(pos);});
  $('message').addEventListener('click',checkMention);
  $('send').addEventListener('click',()=>post('send',{id:state.draft?.id}));$('discard').addEventListener('click',()=>post('discard',{id:state.draft?.id}));
  function el(tag,text,parent){const node=document.createElement(tag);node.textContent=text;parent.append(node);return node;}
  function button(label,type,id,parent){const node=el('button',label,parent);node.disabled=state.busy;node.className='icon-button';node.addEventListener('click',()=>post(type,{id}));return node;}
  function renderContext(container,report,steps){
    if(!report?.rows?.length)return;
    const detail=el('details','',container);detail.className='context-report';
    if(container.id==='draftContext' && report.rows.some(row=>row.state?.startsWith('zip')))detail.open=true;
    detail.title='Full, partial, and indexed-only files. Use + → Context manager to exclude files.';
    const count=report.rows.filter(r=>r.bytes>0).length;
    const bytes=n=>n<1024?n+' B':(n/1024).toFixed(1)+' KiB';
    el('summary','Context · '+count+' / '+report.discovered+' · '+bytes(report.bytes)+(steps?.length?' · '+steps.length+' steps':''),detail);
    if(report.zip){
      const {omissions,excluded,truncated}=report.zip;
      const skipped=el('details','',detail);
      el('summary','ZIP · '+omissions.length+' skipped · show reasons',skipped);
      if(truncated)el('div','Scan limit reached (2,000 files). Additional files may be missing.',detail);
      el('small','Folders excluded before scan: '+excluded,skipped).style.overflowWrap='anywhere';
      const rows=el('div','',skipped);rows.className='context-rows';
      for(const item of omissions){
        const line=el('div','',rows);
        el('span',item.path,line).title=item.path;
        el('small',item.reason,line);
      }
    }
    for(const step of steps||[])el('div',step,detail).className='context-step';
    const list=el('div','',detail);list.className='context-rows';
    for(const row of report.rows){
      const line=el('div','',list);
      el('span',row.path,line).title=row.path;
      el('small',row.state+(row.bytes?' · '+bytes(row.bytes):''),line);
    }
    if(report.discovered>report.rows.length)el('small',(report.discovered-report.rows.length)+' other files omitted',detail);
  }
  function renderStreamBox(box,job,text){
    let details=box.querySelector('.stream-box');
    const size=text.length<1024?text.length+' chars':(text.length/1024).toFixed(1)+' KiB';
    const label=(job.kind==='agent'?'Thinking / generating edits…':'Streaming answer…')+' · '+size;
    if(!details){
      details=document.createElement('details');
      details.className='stream-box';
      details.dataset.streamJob=job.id;
      details.open=streamOpen.has(job.id)?streamOpen.get(job.id):job.kind==='chat';
      details.addEventListener('toggle',()=>{streamOpen.set(job.id,details.open);});
      const summary=document.createElement('summary');
      summary.className='stream-summary';
      const live=document.createElement('div');
      live.className='answer streaming-answer';
      details.append(summary,live);
      const working=box.querySelector('.working');
      if(working)box.insertBefore(details,working);
      else box.append(details);
    }
    details.querySelector('.stream-summary').textContent=label;
    const live=details.querySelector('.streaming-answer');
    live.replaceChildren();
    if(job.kind==='chat')renderMarkdown(live,text,copyText,openLink,{...display,agent:false});
    else el('pre',text,live).className='raw-markdown';
  }
  function showChats(){
    const query=$('chatSearch').value.toLocaleLowerCase().trim();const chats=state.chats||[];
    const signature=JSON.stringify([chats,state.activeChat,state.preferTasks,state.busy,!!state.draft,query]);if(signature===lastChats)return;lastChats=signature;
    const list=$('chatList');list.replaceChildren();
    for(const chat of chats){
      const isTasks=chat.started?chat.tasks===true:state.preferTasks===true;
      const kindLabel=isTasks?'Nhiệm vụ':'Cuộc trò chuyện';
      if(query && !(chat.title+' '+(isTasks?'nhiệm vụ nv tasks':'cuộc trò chuyện chat')).toLocaleLowerCase().includes(query))continue;
      const row=el('div','',list);row.className='chat-row'+(chat.id===state.activeChat?' selected':'');
      const select=button('','switchChat',chat.id,row);select.className='chat-name';select.title=kindLabel+' · '+chat.title;select.disabled=state.busy;select.setAttribute('aria-current',chat.id===state.activeChat?'true':'false');
      const kind=el('span',isTasks?'NV':'Chat',select);kind.className='chat-kind '+(isTasks?'chat-kind-tasks':'chat-kind-chat');kind.title=kindLabel;
      el('span',chat.title,select).className='chat-label';
      if(chat.active)el('span','●',row).className='chat-active';
      const rename=button('✎','renameChat',chat.id,row);rename.title='Rename chat';rename.setAttribute('aria-label','Rename '+chat.title);rename.className='chat-icon';
      const del=button('×','deleteChat',chat.id,row);del.title='Delete chat';del.setAttribute('aria-label','Delete '+chat.title);del.className='chat-icon';
    }
    if(!list.childElementCount)el('p','No matching chats.',list).className='muted';
  }
  function showHistory(pos=position(),force=false){
    const history=$('history');
    const openReports=new Set([...history.querySelectorAll('.turn .context-report[open]')].map(d=>d.closest('.turn').dataset.turn));
    const signature=JSON.stringify([state.activeChat,state.jobs,state.busy,display,[...rawReplies]]);if(signature===lastHistory){restoreScroll(pos,force);return;}lastHistory=signature;
    // Keep local controls on unchanged answers while other turns progress.
    const previousAnswers=answers;
    answers=new Map();
    history.replaceChildren();
    if(!state.jobs.length){
      const welcome=el('section','',history);welcome.className='welcome';
      el('div','✦',welcome).className='spark';el('h2','How can I help?',welcome);
      el('p','Ask a question or attach workspace context with @files, @folder/, @terminal, @git, @problems, or /commands.',welcome);
      const starters=el('div','',welcome);starters.className='welcome-actions';
      const addStarter=(label,fn)=>{const b=el('button',label,starters);b.type='button';b.className='starter-chip';b.disabled=state.busy||!!state.draft;b.onclick=fn;};
      addStarter('Explain open file',()=>{$('mode').value='chat';updateMode();$('message').value='/explain ';resizeMessage();$('message').focus();});
      addStarter('Fix errors',()=>{$('mode').value='agent';updateMode();if(Number(state.activeDiagnosticsCount)>0)post('fixActiveErrors',{requestedModel:$('modelPreference').value});else{$('message').value='/fix ';resizeMessage();$('message').focus();}});
      addStarter('Review Git diff',()=>{$('mode').value='chat';updateMode();$('message').value='Review the attached Git diff for bugs, edge cases, and improvements.';resizeMessage();post('attachVirtual',{virtualId:'git'});$('message').focus();});
      addStarter('Write tests',()=>{$('mode').value='agent';updateMode();$('message').value='/tests ';resizeMessage();$('message').focus();});
    }
    for(const job of state.jobs){
      const turn=el('article','',history);turn.className='turn';turn.dataset.turn=job.turnId||job.id;const user=el('div',job.instruction,turn);user.className='user-bubble';
      if(job.contextLabels?.length){
        const refs=el('div','',user);refs.className='sent-context';
        for(const label of job.contextLabels)el('span',label,refs);
      }
      const response=el('section','',turn);response.className='assistant';response.dataset.status=job.status;response.dataset.jobId=job.id;const header=el('div','',response);header.className='assistant-head';el('span','✦',header).className='spark';el('strong',job.local?'VS Code · Local':job.kind==='agent'?'Gemini · Agent':'Gemini',header);if(job.kind==='chat'&&job.requestedTool&&job.requestedTool!=='chat'&&Object.hasOwn(modes,job.requestedTool))el('span',modes[job.requestedTool],header).className='model-label';
      if(job.requestedModel&&models[job.requestedModel])el('span',models[job.requestedModel],header).className='model-label';
      const status=job.status==='completed'?(job.files.some(f=>f.status==='review')?'Reviewing':'Completed'):job.status==='pending'?'Queued':job.status==='delivered'?'Working…':job.status==='tool-confirm'?'Confirm tool':job.status==='failed'?'Failed':job.status;
      if(status)el('span',status,header).className='status';
      renderContext(response,job.contextReport,job.steps);
      if(openReports.has(turn.dataset.turn)){
        const report=response.querySelector('.context-report');
        if(report)report.open=true;
      }
      if(job.reply){
        const cached=previousAnswers.get(job.id),literal=raw(job.id);
        if(cached&&cached.reply===job.reply&&cached.literal===literal){
          response.append(cached.body);
          answers.set(job.id,cached);
        }else{
          const body=el('div','',response);body.className='answer';
          if(literal)el('pre',job.reply,body).className='raw-markdown';
          else renderMarkdown(body,job.reply,copyText,openLink,{...display,agent:job.kind==='agent'});
          answers.set(job.id,{body,reply:job.reply,literal});
        }
      }
      if(['pending','delivered'].includes(job.status)){
        if(job.streamText)renderStreamBox(response,job,job.streamText);
        el('p',job.progress?.text||'Waiting for the Gemini background connection…',response).className='muted working';
      }
      if(job.error)el('p',job.error,response).className='error';
      if(job.renameError){
        const reasons={
          "Could not open the conversation menu in Gemini.": "Đã bấm nút ⋮ nhưng không thấy menu cuộc trò chuyện.",
          "Could not find the conversation menu button in Gemini.": "Không tìm thấy nút ⋮ của cuộc trò chuyện.",
          "Gemini conversation not found in sidebar.": "Không tìm thấy cuộc trò chuyện trong thanh bên.",
          "Could not find Rename in the Gemini conversation menu.": "Menu không có mục Đổi tên.",
          "Gemini dialog did not open.": "Hộp thoại đổi tên không mở.",
          "Could not find the rename input in Gemini.": "Không tìm thấy ô nhập tên.",
          "Could not find the Rename confirmation button in Gemini.": "Không tìm thấy nút xác nhận đổi tên.",
          "Gemini dialog did not close.": "Hộp thoại vẫn mở sau khi bấm lưu.",
          "Gemini did not show the saved conversation title.": "Tên trên thanh bên chưa khớp với tên vừa lưu."
        };
        const reason=Object.hasOwn(reasons,job.renameError)?reasons[job.renameError]:job.renameError;
        el('p','Chưa xác nhận được tên mới trên Gemini. '+reason,response).className='error';
      }
      if(job.files.length){
        const box=el('section','',response);box.className='changes';
        for(const file of job.files){
          const card=el('div','',box);card.className='change-card';
          const head=el('div','',card);head.className='change-title';
          el('strong',(file.newFile?'New · ':'')+file.filename,head);
          if(file.status!=='review'){if(file.plus||file.minus){el('span','+'+(file.plus||0),head).className='plus';el('span','−'+(file.minus||0),head).className='minus';}el('span',file.status,head);if(file.status==='applied'||file.status==='restored')button('Diff','viewAppliedDiff',file.id,head);if(file.status==='applied'&&file.canUndo)button('Undo','restoreFileCheckpoint',file.id,head);if(file.status==='applied'||file.status==='restored')button('Open file','openProposalFile',file.id,head);continue;}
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
          if(!file.partial)button(file.newFile?'Create file':'Accept','acceptProposal',file.id,controls).className='accept';
          if(file.partial)el('small','Apply your selection in the editor.',card);
        }
        if(job.files.length>1&&job.files.some(f=>f.status==='review')){
          const row=el('div','',box);row.className='actions';
          if(job.files.some(f=>f.status==='review'&&!f.partial))button('Accept all','acceptAllProposals',job.id,row).classList.add('accept');
          button('Reject all','rejectAllProposals',job.id,row).classList.add('reject');
          button('Multi-Diff','openMultiDiff',job.id,row);
          button('Review group','reviewGroup',job.id,row);button('Apply reviewed batch','applyBatch',job.id,row);
        }
        if(job.files.length>1 && job.files.every(f=>['applied','restored'].includes(f.status))){
          button('Multi-Diff','openMultiDiff',job.id,box);
        }
        if(job.canUndo){
          const undoRow=el('div','',box);undoRow.className='actions';
          button('Undo changes','restoreTurnCheckpoint',job.id,undoRow);
        }
      }
      if(job.status==='tool-confirm'&&job.pendingTool){
        const tbox=el('section','',response);tbox.className='tool-confirm-card';
        el('strong','Agent requests terminal execution',tbox);
        el('code',job.pendingTool.command,tbox).className='command-code';
        if(job.pendingTool.reason)el('small',job.pendingTool.reason,tbox).className='muted';
        const tbtns=el('div','',tbox);tbtns.className='actions';
        const approve=el('button','Approve & Run',tbtns);approve.className='icon-button accept';approve.disabled=state.busy;
        approve.onclick=()=>post('approveAgentTool',{id:job.id});
        const deny=el('button','Deny',tbtns);deny.className='icon-button reject';deny.disabled=state.busy;
        deny.onclick=()=>post('denyAgentTool',{id:job.id});
      }
      if(job.postEditErrors?.length){
        const ebox=el('section','',response);ebox.className='post-edit-errors';
        el('strong','New errors detected after edit ('+job.postEditErrors.length+')',ebox);
        const list=el('div','',ebox);list.className='post-edit-list';
        for(const err of job.postEditErrors)el('div',err.filename+':'+err.line+' — '+err.message,list).className='muted';
        const ebtns=el('div','',ebox);ebtns.className='actions';
        const fix=el('button','Fix new errors',ebtns);fix.className='icon-button accept';fix.disabled=state.busy;
        fix.onclick=()=>post('fixPostEditErrors',{id:job.id});
      }
      if(job.commands?.length){
        const cbox=el('section','',response);cbox.className='commands-box';
        el('div','Suggested commands',cbox).className='commands-head';
        job.commands.forEach((cmd,index)=>{
          const crow=el('div','',cbox);crow.className='command-row';
          el('code',cmd.command,crow).className='command-code';
          if(cmd.reason)el('small',cmd.reason,crow).className='muted';
          const btns=el('div','',crow);btns.className='actions';
          const run=el('button','Run',btns);run.className='icon-button';run.disabled=state.busy;
          run.onclick=()=>post('runAgentCommand',{id:job.id,index});
          const cp=el('button','Copy',btns);cp.className='icon-button';
          cp.onclick=()=>copyText(cmd.command);
        });
      }
      const actions=el('div','',response);actions.className='actions';
      if(job.reply && !job.local){
        const remember=el('button','Remember',actions);remember.className='icon-button';
        remember.title='Review and save a project note';remember.disabled=state.busy;
        remember.onclick=()=>post('projectMemory',{id:job.id});
      }
      if(job.geminiUrl){
        const open=el('button','Open in Gemini',actions);open.className='icon-button open-gemini';
        open.title=job.geminiUrl;open.onclick=()=>openLink(job.geminiUrl);
        const slot=job.geminiUrl.match(/\/u\/\d+(?=\/app\/)/)?.[0];
        if(slot)el('span','Account '+slot,actions).className='account-slot muted';
      }
      if(job.reply){const b=el('button','Copy answer',actions);b.className='icon-button';b.onclick=()=>copyText(job.reply);const view=el('button',raw(job.id)?'Rendered view':'View Markdown',actions);view.className='icon-button';view.onclick=()=>{rawReplies.set(job.id,!raw(job.id));showHistory();};}button('Delete','deleteHistory',job.id,actions);if(['pending','delivered','tool-confirm'].includes(job.status)){if(job.progress?.phase==='blocked'&&(!job.send||job.send==='not-sent'))button('Retry unsent','retry',job.id,actions);button('Cancel','cancel',job.id,actions);}if(job.status==='failed')button('Retry','retryFailed',job.id,actions);
    }
    restoreScroll(pos,force);
  }
  let wsMode='last',wsLayout=vscode.getState?.()?.wsLayout||'expanded';
  function layoutChanges(value){
    wsLayout=value;
    vscode.setState?.({...vscode.getState?.(),wsLayout});
    renderWorkingSet();
  }
  $('showChanges').onclick=()=>layoutChanges('expanded');
  function renderWorkingSet(){
    const ws=(wsMode==='all'&&state.allChanges)||state.workingSet||state.allChanges;
    const combined=ws?.mode==='all';
    const box=$('workingSet');
    const compact=wsLayout==='compact';
    $('showChanges').hidden=!ws?.files?.length||wsLayout!=='hidden';
    box.replaceChildren();
    box.hidden=!ws?.files?.length||wsLayout==='hidden';
    if(box.hidden)return;
    box.classList.toggle('compact',compact);
    const head=el('div','',box);head.className='ws-head';
    if(!compact&&state.allChanges&&state.workingSet){
      const tabs=el('div','',head);tabs.className='ws-tabs';
      for(const [mode,label] of [['last',state.workingSet.mode==='review'?'Last turn (review)':'Last turn'],['all','All changes']]){
        const tab=el('button',label,tabs);
        tab.setAttribute('aria-pressed',String(mode===wsMode));
        tab.title=mode==='all'?'Applied changes in this chat across retained checkpoints':'Latest pending review or applied turn with Undo';
        tab.onclick=()=>{wsMode=mode;renderWorkingSet();};
      }
    }
    const unsafe=combined&&ws.files.some(f=>!f.canUndo);
    if(unsafe&&!compact)el('small','Diff includes intervening edits. Undo affected files by turn.',box);
    el('strong',(compact?(combined?'All changes (':'Last turn ('):'Changed files (')+ws.files.length+')',head);
    const stats=el('span','',head);stats.className='ws-stats';
    el('span','+'+(ws.totalPlus||0),stats).className='plus';
    el('span','−'+(ws.totalMinus||0),stats).className='minus';
    const actions=el('div','',head);actions.className='ws-actions';
    const controls=el('div','',head);controls.className='ws-controls';
    for(const [symbol,label,value] of [[compact?'＋':'−',compact?'Expand changes':'Collapse changes',compact?'expanded':'compact'],['×','Hide changed files','hidden']]){
      const b=el('button',symbol,controls);
      b.className='icon-button '+(value==='hidden'?'ws-close':'ws-collapse');
      b.title=label;b.setAttribute('aria-label',label);b.onclick=()=>layoutChanges(value);
    }
    if(compact)return;
    const md=button('Multi-Diff',combined?'viewAllChanges':'openMultiDiff',ws.parentId,actions);md.title='Inspect all changes in multi-file diff';
    if(ws.mode==='review'){
      if(ws.files.some(f=>!f.partial)){
        const ka=button('Keep All','acceptAllProposals',ws.parentId,actions);ka.classList.add('accept');
      }
      const ua=button('Undo All','rejectAllProposals',ws.parentId,actions);ua.classList.add('reject');
    }else{
      const ua=button('Undo All',combined?'restoreAllChanges':'restoreTurnCheckpoint',ws.parentId,actions);if(unsafe)ua.disabled=true;ua.classList.add('reject');
    }
    const list=el('div','',box);list.className='ws-list';
    for(const f of ws.files){
      const row=el('div','',list);row.className='ws-item';
      const action=combined?'viewAllChanges':f.status==='review'?(f.newFile?'review':'reviewInline'):f.status==='applied'?'viewAppliedDiff':'openProposalFile';
      const link=button((f.newFile?'+ ':'')+f.filename,action,f.id,row);
      link.className='ws-file';link.title=(f.status==='applied'?'View diff: ':'')+f.filename;
      const st=el('span','',row);st.className='ws-stats';
      el('span','+'+(f.plus||0),st).className='plus';
      el('span','−'+(f.minus||0),st).className='minus';
      const btns=el('div','',row);btns.className='ws-btns';
      if(f.status==='review'){
        if(!f.partial){const ok=button('✓','acceptProposal',f.id,btns);ok.className='ws-icon accept';ok.title='Keep '+f.filename;}
        const no=button('✕','rejectProposal',f.id,btns);no.className='ws-icon reject';no.title='Undo '+f.filename;
      }else if(f.canUndo){
        const u=button('Undo',combined?'restoreAllChanges':'restoreFileCheckpoint',f.id,btns);u.className='ws-icon';
      }
    }
  }
  window.addEventListener('message',event=>{
    if(event.data?.type==='stream'){
      const id=event.data.id, text=typeof event.data.text==='string'?event.data.text:'';
      if(!id || !text)return;
      const job=state.jobs?.find(j=>j.id===id);
      if(!job || !['pending','delivered'].includes(job.status))return;
      job.streamText=text;
      const pos=position();
      const box=[...document.querySelectorAll('.assistant')].find(node=>node.dataset.jobId===id);
      if(box){
        renderStreamBox(box,job,text);
        restoreScroll(pos,pos.pinned);
      }
      return;
    }
    if(event.data?.type==='actionResult'){clearTimeout(actionTimer);$('actionStatus').textContent=event.data.message||'';$('actionStatus').hidden=!event.data.message;actionTimer=setTimeout(()=>{$('actionStatus').hidden=true;},3000);return;}
    if(event.data?.type==='mentionResults'){
      if(event.data.requestId!==mentionSeq||!mention?.pending)return;
      const field=$('message'),current=detectMention(field);
      if(!current||current.start!==mention.start||current.end!==mention.end||current.query!==mention.query||
         field.selectionStart!==field.selectionEnd){closeMention();return;}
      mention.pending=false;
      mentionItems=Array.isArray(event.data.items)?event.data.items:[];
      mentionIndex=0;
      if(mention.accept && mentionItems.length && document.activeElement===field && !state.busy && !state.draft){
        pickMention(mentionItems[0]);return;
      }
      renderMentionMenu();$('mentionMenu').hidden=false;return;
    }
    if(event.data?.type!=='state')return;const pos=position(),previous=state.draft,previousQueued=state.lastQueuedId,previousChat=state.activeChat,previousTasks=state.preferTasks;state=event.data;
    syncModelCatalog(state.modelCatalog);
    const switching=previousChat!==state.activeChat;if(switching){if(previousChat)inputs.set(previousChat,{text:$('message').value,mode:$('mode').value,modeTouched,model:chatModel,taskModel,scroll:pos});const saved=inputs.get(state.activeChat);modeTouched=Boolean(saved?.modeTouched);$('message').value=saved?.text||'';$('mode').value=saved?.mode||(state.preferTasks===true?'agent':'chat');taskModel=taskSet.has(saved?.taskModel)?saved.taskModel:[...state.jobs].reverse().find(j=>taskSet.has(j.requestedModel))?.requestedModel||defaultTaskModel;chatModel=chatSet.has(saved?.model)?saved.model:defaultChatModel;$('message').style.height='auto';}else if(previousTasks!==state.preferTasks&&!modeTouched&&!state.draft&&['chat','agent'].includes($('mode').value)){$('mode').value=state.preferTasks===true?'agent':'chat';}for(const key of inputs.keys())if(!state.chats?.some(chat=>chat.id===key))inputs.delete(key);
    if(switching){answers.clear();closeMention();resizeMessage();}
    $('chatTitle').title=$('chatTitle').textContent=state.chatTitle||'New chat';$('newChat').disabled=state.busy;
    const kindEl=$('chatKind'),activeTasks=state.preferTasks===true;
    kindEl.textContent=activeTasks?'Nhiệm vụ':'Cuộc trò chuyện';
    kindEl.className='chat-kind '+(activeTasks?'chat-kind-tasks':'chat-kind-chat');
    kindEl.title=activeTasks?'Chế độ Nhiệm vụ trên Gemini Web':'Chế độ Cuộc trò chuyện trên Gemini Web';
    $('searchWorkspace').disabled=state.busy||!!state.draft;
    $('openTerminal').disabled=$('commitStaged').disabled=$('restoreCheckpoint').disabled=state.busy;showChats();
    $('closePopups').disabled=state.busy;
    const source=$('openOriginal');
    source.hidden=!state.sourceUrl;source.disabled=state.busy||!state.sourceUrl;
    source.title=state.sourceUrl||'';
    $('exportMarkdown').disabled=state.busy||!state.jobs.length;
    const bg=Number.isFinite(state.backgroundAge)&&state.backgroundAge<=75;$('connection').textContent=bg?'Background active · '+state.backgroundAge+'s ago':state.connected?'Side panel connected · waiting for worker':'Pair Chrome / waiting for worker';$('connection').classList.toggle('online',bg);
    $('connection').title=$('connection').textContent;
    $('connection').setAttribute('aria-label',$('connection').title);
    $('connection').textContent='';
    $('fileList').replaceChildren();
    const vfiles=Array.isArray(state.virtualFiles)?state.virtualFiles:[];
    vfiles.forEach(vf=>{
      const chip=el('button','⚡ '+vf.label+' ×',$('fileList'));
      chip.className='chip virtual-chip';chip.title='Remove '+vf.label;chip.disabled=state.busy||!!state.draft;
      if(vf.id==='project-zip'){
        const choose=el('button','Choose files / folders',$('fileList'));
        choose.className='chip';choose.disabled=chip.disabled;
        choose.onclick=()=>post('chooseZipScope');
      }
      chip.onclick=()=>post('removeVirtual',{id:vf.id});
    });
    state.files.forEach((label,index)=>{
      const chip=el('button',label+' ×',$('fileList'));
      chip.className='chip';chip.title='Remove '+label;chip.disabled=state.busy||!!state.draft;
      chip.onclick=()=>post('removeFile',{index,label});
    });$('context').hidden=!state.files.length&&!vfiles.length;
    $('notice').textContent=state.notice||'';$('notice').hidden=!state.notice;renderWorkingSet();$('draft').hidden=!state.draft;$('preview').textContent=state.draft?.prompt||'';
    $('draftContext').replaceChildren();renderContext($('draftContext'),state.draft?.contextReport);
    if(state.draft){
      const mode=modeFor(state.draft),model=state.draft.requestedModel;
      if(Object.hasOwn(modes,mode))$('mode').value=mode;
      if(state.preferTasks&&taskSet.has(model))taskModel=model;else if(!state.preferTasks&&!nativeMode(mode)&&chatSet.has(model))chatModel=model;
      $('previewModel').textContent=[modes[mode],state.draft.modelLabel||models[model]].filter(Boolean).join(' · ');
    }
    updateMode();
    if(state.draft?.modelLabel){
      const select=$('modelPreference');
      select.replaceChildren(new Option(state.draft.modelLabel,state.draft.requestedModel));
      lastModelCatalog='';
    }
    const queued=!switching&&((state.lastQueuedId&&state.lastQueuedId!==previousQueued&&state.jobs.some(job=>job.id===state.lastQueuedId))||(previous&&!state.draft&&state.jobs.some(job=>job.id===previous.id)));
    const qJob=queued&&state.jobs.find(job=>job.id===state.lastQueuedId);
    if(qJob&&(qJob.instruction===$('message').value||$('message').value===lastSentRaw)){$('message').value='';$('message').style.height='auto';lastSentRaw=null;}
    for(const id of ['pair','files','attachProjectZip','clear','previewEditor','prepare','sendDirect','send','discard','mode','message'])$(id).disabled=(state.busy && !(id==='message' && state.attachingMention))||(['files','attachProjectZip','clear','previewEditor','prepare','sendDirect','mode','message'].includes(id)&&!!state.draft);
    if(state.focusRequest && focusRequest!==state.focusRequest&&!state.busy&&!state.draft){
      focusRequest=state.focusRequest;$('mode').value='agent';updateMode();menu(false);
      $('layout').classList.add('sidebar-hidden');$('toggleChats').setAttribute('aria-expanded','false');
      $('message').focus();
    }
    $('clear').hidden=(state.files.length+vfiles.length)<2;$('clearHistory').disabled=state.busy||(!state.historyCount&&!state.hasContext&&!state.draft);showHistory(switching?(inputs.get(state.activeChat)?.scroll||{top:0,pinned:true}):pos,queued);
  });post('ready');
}
function html(nonce){return `<!doctype html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';"><style nonce="${nonce}">
:root{color-scheme:light dark;--bg:var(--vscode-editor-background,#1e1f20);--fg:var(--vscode-foreground,#e3e3e3);--muted:var(--vscode-descriptionForeground,#a5a9ad);--line:var(--vscode-panel-border,#414347);--panel:var(--vscode-input-background,#2b2d30);--blue:var(--vscode-textLink-foreground,#8ab4f8)}*{box-sizing:border-box}html,body{height:100%;margin:0;overflow:hidden}body{display:flex;flex-direction:column;font-family:var(--vscode-font-family,system-ui,sans-serif);font-size:14px;line-height:1.65;color:var(--fg);background:var(--bg)}button,textarea,select{font:inherit;color:inherit}button{cursor:pointer;border:0;border-radius:20px;background:transparent;padding:7px 12px;line-height:1.3}button:hover{background:var(--vscode-toolbar-hoverBackground,#414347)}button:disabled{opacity:.45;cursor:default}button:focus-visible,textarea:focus-visible,select:focus-visible{outline:1px solid var(--vscode-focusBorder,#8ab4f8)}#layout{flex:1;min-height:0;display:flex;overflow:hidden}.sidebar{width:215px;flex:0 0 215px;background:var(--vscode-sideBar-background,var(--panel));border-right:1px solid var(--line);display:flex;flex-direction:column;padding:12px 8px;gap:8px;min-height:0}.sidebar-hidden .sidebar{display:none}.sidebar-top{display:flex;align-items:center;justify-content:space-between;padding:2px 5px;font-size:12px;color:var(--muted);font-weight:600}#chatSearch{font:inherit;color:inherit;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:7px 9px;width:100%;font-size:12px}#chatList{overflow-y:auto;overflow-x:hidden;min-height:0}.chat-row{display:flex;align-items:center;border-radius:9px;gap:1px;margin:3px 0;min-width:0}.chat-row.selected{background:var(--vscode-list-activeSelectionBackground,var(--line));color:var(--vscode-list-activeSelectionForeground,var(--fg))}.chat-name{flex:1;min-width:0;display:flex;align-items:center;gap:6px;text-align:left;font-size:12px;padding:8px}.chat-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.chat-kind{flex-shrink:0;font-size:10px;line-height:1.2;font-weight:600;padding:1px 5px;border-radius:6px;border:1px solid var(--line);letter-spacing:.01em}.chat-kind-tasks{color:var(--blue);border-color:color-mix(in srgb,var(--blue) 45%,var(--line));background:color-mix(in srgb,var(--blue) 14%,transparent)}.chat-kind-chat{color:var(--muted);background:transparent}.chat-row.selected .chat-kind{color:inherit;border-color:currentColor;opacity:.92}.chat-icon{padding:5px;font-size:14px;color:var(--muted);flex-shrink:0}.chat-active{font-size:8px;color:var(--blue)}.conversation{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column}.raw-markdown{white-space:pre-wrap;overflow-wrap:anywhere;border:1px solid var(--line);border-radius:10px;background:var(--panel);padding:12px}.header{display:flex;align-items:center;gap:8px;padding:12px 16px;border-bottom:1px solid var(--line);flex-wrap:wrap}.title{font-weight:650;font-size:16px;flex:1;min-width:100px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.connection{font-size:11px;color:var(--muted)}.connection.online{color:var(--vscode-testing-iconPassed,#81c995)}.header button{font-size:12px;color:var(--muted);border:1px solid var(--line)}#scroll{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;scrollbar-gutter:stable}#history{max-width:820px;margin:auto;padding:20px 18px 30px}.welcome{padding:clamp(24px,12vh,130px) 4px;text-align:left;color:var(--muted)}.welcome h2{font-size:clamp(23px,4vw,34px);color:var(--fg);font-weight:500;margin:8px 0}.spark{font-size:24px;color:var(--blue);line-height:1;display:inline-block}.turn{margin:10px 0 35px}.user-bubble{width:fit-content;max-width:88%;margin:0 0 24px auto;padding:11px 17px;background:var(--panel);border-radius:22px 22px 4px 22px;white-space:pre-wrap;overflow-wrap:anywhere}.assistant{padding:0 1px}.assistant-head{display:flex;align-items:center;gap:9px;margin-bottom:12px}.assistant-head strong{font-size:13px;font-weight:600}.status{font-size:11px;color:var(--muted);margin-left:auto;text-transform:capitalize}.answer{overflow-wrap:anywhere;font-size:14px;line-height:1.75}.answer p{margin:0 0 14px}.answer h2,.answer h3,.answer h4,.answer h5{margin:20px 0 8px;line-height:1.4}.answer h2{font-size:19px}.answer h3{font-size:17px}.answer ul,.answer ol{padding-left:24px;margin:8px 0 15px}.answer li{margin:4px 0}.answer blockquote{margin:12px 0;padding:3px 13px;border-left:3px solid var(--line);color:var(--muted)}.answer hr{border:0;border-top:1px solid var(--line)}.answer code,pre{font-family:var(--vscode-editor-font-family,monospace);font-size:var(--vscode-editor-font-size,12px)}.answer p code,.answer li code,.answer td code{padding:2px 5px;border-radius:4px;background:var(--panel)}.code-frame{border:1px solid var(--line);border-radius:12px;overflow:hidden;margin:13px 0;background:var(--panel)}.code-head{display:flex;align-items:center;justify-content:space-between;padding:6px 12px;border-bottom:1px solid var(--line);font-size:12px;color:var(--muted)}.code-frame pre{padding:13px;margin:0;overflow:auto;white-space:pre;line-height:1.55;background:var(--bg)}.table-wrap{max-width:100%;overflow-x:auto;margin:14px 0;border:1px solid var(--line);border-radius:10px}table{width:100%;border-collapse:collapse;text-align:left;font-size:13px;line-height:1.55}th,td{padding:11px 12px;min-width:74px;border-bottom:1px solid var(--line);vertical-align:top}th{background:var(--panel);font-weight:650}tr:last-child td{border-bottom:0}.actions,.file-row{display:flex;align-items:center;gap:4px;flex-wrap:wrap;margin:8px 0}.icon-button{color:var(--muted);font-size:12px;padding:6px 9px}.proposal-box{border:1px solid var(--line);border-radius:12px;padding:12px;margin:12px 0}.file-row span{flex:1;min-width:0;overflow-wrap:anywhere}.working,.muted{color:var(--muted);font-size:12px}.error{color:var(--vscode-errorForeground,#f28b82);font-size:13px;overflow-wrap:anywhere}.composer-area{flex-shrink:0;max-height:60vh;overflow-y:auto;background:var(--bg);padding:10px 16px 8px}.composer{max-width:820px;margin:auto;border:1px solid var(--line);border-radius:22px;padding:12px;background:var(--panel)}textarea{display:block;width:100%;border:none;outline:none!important;background:transparent;resize:none;min-height:45px;max-height:180px;padding:3px 4px;line-height:1.5}textarea::placeholder{color:var(--muted)}.send{background:var(--vscode-button-background,#8ab4f8);color:var(--vscode-button-foreground,#132641);font-weight:600;padding:8px 15px}.send:hover{background:var(--vscode-button-hoverBackground,#a8c7fa)}#context{display:flex;gap:5px;flex-wrap:wrap;margin-bottom:8px}.chip{max-width:100%;overflow-wrap:anywhere;border:1px solid var(--line);font-size:11px;border-radius:12px;padding:3px 8px}.hint{font-size:10px;color:var(--muted);text-align:center;margin:6px 0 0;line-height:1.4}.working-set{max-width:820px;margin:0 auto 8px;border:1px solid var(--line);border-radius:12px;padding:8px 10px;background:var(--panel);font-size:12px}
.ws-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:5px}
.ws-controls{display:flex;gap:2px;margin-left:auto}.ws-controls button{padding:2px 6px}.working-set.compact{padding:4px 10px}.working-set.compact .ws-head,.ws-head .ws-tabs{margin-bottom:0}.ws-head .ws-actions{margin-left:auto}.ws-actions:not(:empty)+.ws-controls{margin-left:0}
.ws-head strong{font-size:12px}
.ws-stats{display:inline-flex;gap:5px;font-size:11px;font-weight:600}
.ws-stats .plus{color:var(--vscode-gitDecoration-addedResourceForeground,#81c995)}
.ws-stats .minus{color:var(--vscode-gitDecoration-deletedResourceForeground,#f28b82)}
.ws-actions{margin-left:auto;display:flex;gap:4px;flex-wrap:wrap}
.ws-actions .icon-button,.ws-icon{padding:3px 8px;border:1px solid var(--line);border-radius:7px;font-size:11px;background:var(--bg);color:var(--fg)}
.ws-actions .accept,.ws-icon.accept{color:var(--vscode-gitDecoration-addedResourceForeground,#81c995)}
.ws-actions .reject,.ws-icon.reject{color:var(--vscode-gitDecoration-deletedResourceForeground,#f28b82)}
.ws-tabs{display:flex;gap:4px;margin-bottom:6px}.ws-tabs button{background:transparent;color:var(--vscode-descriptionForeground);padding:3px 8px;border-radius:5px}.ws-tabs button[aria-pressed=true]{background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground)}.ws-list{max-height:130px;overflow-y:auto;display:flex;flex-direction:column;gap:2px}
.ws-item{display:flex;align-items:center;gap:6px;padding:2px 4px;border-radius:6px;min-width:0}
.ws-item:hover{background:var(--vscode-list-hoverBackground,rgba(128,128,128,.1))}
.ws-file{flex:1;min-width:0;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:2px 4px;font-size:12px;color:var(--fg)}
.ws-btns{display:inline-flex;gap:3px;flex-shrink:0}
#notice{color:var(--muted);font-size:12px;max-width:820px;margin:5px auto;overflow-wrap:anywhere}#draft{max-width:820px;margin:0 auto 8px;border:1px solid var(--line);border-radius:12px;padding:10px}#preview{max-height:145px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;margin:5px 0}[hidden]{display:none!important}@media(max-width:620px){.sidebar{width:155px;flex-basis:155px;padding:8px 5px}.chat-icon{padding:4px}.header{gap:4px}.header button{font-size:11px}.chat-name{font-size:11px}.answer{font-size:13px}}@media(max-width:420px){.sidebar{position:absolute;z-index:5;left:0;top:52px;bottom:0;width:210px;box-shadow:4px 0 15px #0004}.sidebar-hidden .sidebar{display:none}}@media(max-width:350px){#history{padding:15px 10px}.header{padding:9px 10px}.composer-area{padding:6px 8px}.user-bubble{max-width:96%}.connection{order:3;width:100%}}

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
#closePopups{color:var(--fg)}#closePopups:hover{color:var(--vscode-errorForeground,#f48771)}.open-gemini,#openOriginal{color:var(--blue)}
.composer{position:relative;container:composer / inline-size;border-radius:16px}
.mention-menu{max-height:210px;overflow-y:auto;margin-bottom:8px;border:1px solid var(--line);border-radius:10px;background:var(--bg);padding:4px;display:flex;flex-direction:column;gap:2px}
.mention-item{display:flex;align-items:baseline;justify-content:space-between;gap:8px;width:100%;text-align:left;border-radius:7px;padding:6px 9px;font-size:12px}
.mention-item:hover,.mention-item.active{background:var(--vscode-list-activeSelectionBackground,var(--line));color:var(--vscode-list-activeSelectionForeground,var(--fg))}
.mention-name{font-weight:500;white-space:nowrap}
.mention-dir{color:var(--muted);font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mention-empty{padding:6px 9px;font-size:12px;color:var(--muted)}
.composer:focus-within{border-color:var(--vscode-focusBorder,var(--blue))}
.composer textarea{color:var(--vscode-input-foreground,var(--fg))}
#fileList{display:contents}
#clear{padding:3px 6px;font-size:11px;color:var(--blue)}
#modeHint{font-size:12px;color:var(--muted);margin:0 3px 8px;overflow-wrap:anywhere}
.agent-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin:2px 3px 8px;padding:6px 10px;border:1px solid var(--line);border-radius:10px;font-size:12px;background:var(--bg)}
.agent-bar.active{border-color:var(--blue)}
.auto-accept-toggle{display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-weight:500}
.auto-accept-toggle input{margin:0;accent-color:var(--vscode-checkbox-selectBackground,var(--blue))}
.agent-pill{border:1px solid var(--line);border-radius:7px;padding:3px 8px;font-size:11px;background:var(--panel);color:var(--fg)}
.context-report{font-size:12px;color:var(--muted);padding:6px 0;overflow-wrap:anywhere}
.context-report summary{cursor:pointer}.context-report[open]{border-bottom:1px solid var(--line)}
.context-rows{max-height:185px;overflow:auto}.context-rows>div{display:flex;justify-content:space-between;gap:8px;padding:3px 0}
.context-rows span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--vscode-foreground)}
.context-rows small{white-space:nowrap;align-self:center}.context-step{padding:5px 0;color:var(--vscode-textLink-foreground)}
.commands-box{border:1px solid var(--line);border-radius:10px;padding:9px 10px;margin:10px 0;background:var(--panel)}
.commands-head{font-size:11px;font-weight:600;color:var(--muted);margin-bottom:6px}
.command-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px;padding:5px 0;border-top:1px solid var(--line)}
.command-row:first-of-type{border-top:0;padding-top:2px}
.command-code{font-family:var(--vscode-editor-font-family,monospace);font-size:12px;overflow-wrap:anywhere;background:var(--bg);padding:3px 6px;border-radius:5px;border:1px solid var(--line)}
.welcome-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}
.starter-chip{border:1px solid var(--line);border-radius:10px;padding:6px 12px;font-size:12px;background:var(--panel);color:var(--fg)}
.slash-badge{color:var(--blue);font-family:var(--vscode-editor-font-family,monospace)}
.virtual-chip{border-color:var(--blue);color:var(--blue)}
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
  <span id="chatKind" class="chat-kind"></span>
  <span id="connection" class="connection"></span>
  <button id="closePopups" title="Close all FlowRead Gemini windows and tabs, including active requests and unsent drafts" aria-label="Close all FlowRead Gemini windows and tabs, including active requests and unsent drafts"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 5h13v13H2zM5 2h13v13M6 9l5 5m0-5-5 5"/></svg></button>
  <button id="openOriginal" aria-label="Open original chat in Gemini" hidden>↗</button>
  <button id="newChat" title="New chat" aria-label="New chat"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5M9 11l1-3 6-6 2 2-6 6z"/></svg></button>
</header><div id="layout" class="sidebar-hidden"><aside class="sidebar" aria-label="Chats"><div class="sidebar-top">Recent chats</div><input id="chatSearch" placeholder="Search chats" aria-label="Search chats"><nav id="chatList"></nav></aside><section class="conversation"><main id="scroll" aria-label="Conversation and proposals"><div id="history"></div></main><button id="jumpLatest" title="Latest message" aria-label="Latest message" class="jump-latest" hidden aria-label="Jump to latest message">↓</button><div id="actionStatus" class="action-status" role="status" aria-live="polite" hidden></div><footer class="composer-area"><section id="workingSet" class="working-set" hidden></section><section id="draft" hidden><strong>Review outgoing prompt</strong><div id="previewModel" class="muted"></div><div id="draftContext"></div><pre id="preview"></pre><div class="actions"><button id="send" class="send">Send reviewed prompt</button><button id="discard">Discard</button></div></section><p id="notice" role="status" hidden></p><section class="composer">
  <div id="context" hidden><div id="fileList"></div><button id="clear" hidden>Clear files</button></div>
  <div id="mentionMenu" class="mention-menu" role="listbox" aria-label="Workspace files" hidden></div>
  <textarea id="message" rows="1" placeholder="Ask Gemini… (@ context, / commands)" aria-label="Message" aria-describedby="modeHint"></textarea>
  <p id="modeHint" role="status" hidden></p>
  <div id="agentBar" class="agent-bar" hidden><label class="auto-accept-toggle"><input id="autoAccept" type="checkbox"><span>Auto-accept edits</span></label><label id="activeFileToggle" class="auto-accept-toggle" hidden><input id="includeActiveFile" type="checkbox"><span id="activeFileLabel">Edit open file</span></label><button id="fixErrors" type="button" class="agent-pill" hidden>Fix errors</button><button id="rulesBtn" type="button" class="agent-pill" title="Edit .gemini-edit-rules.md">Rules</button><span class="muted">Applies agent edits &amp; new files automatically</span></div>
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
      <option value="neon" hidden>Neon</option><option value="neon-high">Neon · High</option><option value="neon-medium">Neon · Medium</option><option value="neon-low">Neon · Low</option><option value="helium" hidden>Helium</option><option value="helium-high">Helium · High</option><option value="helium-medium">Helium · Medium</option><option value="helium-low">Helium · Low</option><option value="auto">Auto</option><option value="current">Current model</option>
    </select>
    <button id="showChanges" title="Show changes" aria-label="Show changes" class="icon-button" hidden>Show changes</button>
    <button class="send" id="sendDirect">Send</button>
  </div>
  <div id="tools" hidden role="group" aria-label="Tools and attachments">
    <div class="tool-section">Context</div>
    <button id="files">Attach files</button><button id="searchWorkspace">Search workspace</button>
    <button id="attachProjectZip" title="Bundle filtered workspace files into a ZIP for Gemini Tasks/VM">Upload project ZIP</button>
    <button id="previewEditor" title="Leave the message empty to propose fixes">Editor + issues</button>
    <button id="prepare" class="secondary">Preview prompt</button>
    <div class="tool-section">Workspace</div>
    <button id="manageContext">Context manager</button><button id="browseIndex">Project index</button><button id="projectMemory">Project memory</button>
    <button id="attachTerminal">Attach last terminal output</button>
    <button id="restoreCheckpoint">Restore checkpoint</button><button id="openTerminal">Terminal</button>
    <button id="commitStaged">Commit staged</button><button id="openProjectRules">Project rules</button>
    <button id="displayToggle" aria-expanded="false" aria-controls="displayControls">Display</button>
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
</section>
<div id="startMode" role="group" aria-label="Chế độ bắt đầu trên Gemini Web" hidden>
<button id="startChat">Cuộc trò chuyện</button><button id="startTasks">Nhiệm vụ</button>
</div></footer></section></div><script nonce="${nonce}">(${client.toString()})(${renderMarkdown.toString()});</script></body></html>`;}
module.exports={html,renderMarkdown};
