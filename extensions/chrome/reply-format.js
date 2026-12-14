'use strict';

// Convert visible answer structure, including Gemini custom/ARIA wrappers.
// Never return HTML, execute markup, or fetch remote assets.
(function(root){
  const windTables=new WeakMap();
  // Only visit the local forecast tabs. Other controls can navigate or submit.
  function readWind(card){
    if(windTables.has(card))return;
    const shown=el=>el.getClientRects().length&&!el.closest('[hidden],[inert],[aria-hidden="true"]')&&style(el)?.visibility==='visible';
    const tabs=[...card.querySelectorAll('[role="tab"]')].filter(shown);
    const label=el=>el.innerText.trim()||el.getAttribute('aria-label')||'';
    const wind=tabs.find(el=>/^(Gió|Wind)$/i.test(label(el)));
    const original=tabs.find(el=>el.getAttribute('aria-selected')==='true');
    if(!wind||!original||! /^(Nhiệt độ|Temperature)$/i.test(label(original))||
       wind.closest('[role="tablist"]')!==original.closest('[role="tablist"]')||
       [wind,original].some(el=>el.closest('a,form,[contenteditable="true"]')||el.matches(':disabled,[aria-disabled="true"]')))return;
    const rows=()=>[...card.querySelectorAll('li,[role="listitem"]')].filter(shown).map(el=>el.innerText.replace(/\s+/g,' ').trim());
    const time=/^(\d{1,2}(?::\d{2})?\s*(?:SA|CH|AM|PM))\s+/i;
    const keys=rows().map(row=>time.exec(row)?.[1]);
    if(keys.length<2||keys.length>48||keys.some(key=>!key)||new Set(keys).size!==keys.length)return;
    windTables.set(card,'');
    let done=false;
    const observer=new MutationObserver(check);
    function finish(){
      if(done)return;
      done=true;
      observer.disconnect();
      if(original.isConnected&&wind.getAttribute('aria-selected')==='true')original.click();
    }
    function check(){
      if(done||wind.getAttribute('aria-selected')!=='true')return;
      const values=rows();
      if(values.length!==keys.length)return;
      const data=values.map((row,i)=>time.exec(row)?.[1]===keys[i]?row.replace(time,''):'');
      if(!data.every(v=>/^(?:[\p{L}↖-↙↑→↓←]{1,6}\s+)?\d+(?:[.,]\d+)?\s*(?:km\/h|m\/s|mph|kn|kph)$/iu.test(v)))return;
      windTables.set(card,['| Time | '+label(wind)+' |','| --- | --- |',...keys.map((key,i)=>'| '+key+' | '+data[i]+' |')].join('\n'));
      finish();
    }
    observer.observe(card,{subtree:true,childList:true,attributes:true,characterData:true});
    setTimeout(finish,650);
    wind.click();
    check();
  }
  const style=el=>{try{return el.ownerDocument.defaultView.getComputedStyle(el);}catch{return null;}};
  const hidden=el=>el.matches('button,[role="button"],script,style,iframe,svg,[inert],nav,[role="dialog"],[role="menu"],mat-icon,.cdk-visually-hidden,.sr-only,.visually-hidden,[hidden],[aria-hidden="true"],.code-block-decoration,model-thoughts,thinking-panel,response-actions,response-footer,.response-actions,.response-footer,.thoughts-container')||style(el)?.display==='none'||style(el)?.visibility==='hidden';
  const tag=el=>String(el.localName||el.tagName||'').toLowerCase();
  function rawCode(el){
    // Preserve logical rows, including CSS block spans used by code viewers.
    // Inline syntax-colouring spans and visual soft wraps are not new lines.
    const parts=[];
    let previousRow=false;
    for (const node of el.childNodes) {
      let value, row=false;
      if (node.nodeType===3) value=node.data;
      else if (node.nodeType===1 && !hidden(node)) {
        value=tag(node)==='br' ? '\n' : rawCode(node);
        row=tag(node)==='code-line' || node.classList.contains('code-line') ||
          ['block','flex','grid','list-item','flow-root','table-row'].includes(style(node)?.display);
      } else continue;
      if (!value && !row) continue;
      if (parts.length && (row || previousRow) && !parts.at(-1).endsWith('\n') && !value.startsWith('\n')) parts.push('\n');
      parts.push(value);
      previousRow=row;
    }
    return parts.join('');
  }

  // The same, single visible code source is used for the Markdown display
  // and the reviewable file proposal. A hidden first draft is not a fallback.
  function excluded(el) {
    for(let node=el;node;node=node.parentElement) if(hidden(node))return true;
    return false;
  }
  function visibleSource(el) {
    return el && !excluded(el) ? rawCode(el) : '';
  }
  function codeSource(el) {
    if(!el || excluded(el))return null;
    const candidates=selector=>{
      const found=[...el.querySelectorAll(selector)].filter(node=>!excluded(node));
      return found.filter(node=>!found.some(other=>other!==node && other.contains(node)));
    };
    let roots=candidates('code');
    if(!roots.length){
      if(el.querySelector('code'))return null;
      roots=candidates('pre, .code-container, [data-code]');
    }
    if(roots.length>1)return null;
    const code=roots[0]||el, text=rawCode(code);
    if(!text.trim())return null;
    const classes=String(code.getAttribute('class')||'')+' '+String(el.getAttribute('class')||'');
    const label=code.getAttribute('data-language')||el.getAttribute('data-language')||el.getAttribute('language')||/(?:language|lang)-([\w+#.-]{1,30})/.exec(classes)?.[1]||'';
    return {text,language:/^[\w+#.-]{1,30}$/.test(label)?label:''};
  }
  function toMarkdown(body) {
    if(!body)return '';
    const role=el=>el.getAttribute('role')||'';
    const esc=s=>String(s).replace(/\\/g,'\\\\').replace(/([*_`|~\[\]<>#])/g,'\\$1');
    const compact=s=>s.replace(/\s+/g,' ').trim();
    const block=s=>s.trim()?'\n\n'+s.trim()+'\n\n':s;
    const fence=(s,min=3)=>{let n=min;for(const m of s.matchAll(/`+/g))n=Math.max(n,m[0].length+1);return '`'.repeat(n);};
    const content=el=>Array.from(el.childNodes||[],safeWalk).join('');
    const isTable=el=>['table','mat-table','cdk-table','data-table'].includes(tag(el))||['table','grid','treegrid'].includes(role(el))||style(el)?.display==='table';
    const isRow=el=>['tr','mat-row','mat-header-row','cdk-row','cdk-header-row','table-row'].includes(tag(el))||role(el)==='row'||style(el)?.display==='table-row';
    const isHeader=el=>['th','mat-header-cell','cdk-header-cell','table-header-cell'].includes(tag(el))||['columnheader','rowheader'].includes(role(el));
    const isCell=el=>isHeader(el)||['td','mat-cell','cdk-cell','table-cell'].includes(tag(el))||['cell','gridcell'].includes(role(el))||style(el)?.display==='table-cell';
    function descendants(el,predicate,stop){const out=[];function scan(parent){for(const child of parent.children||[]){if(hidden(child))continue;if(predicate(child)){out.push(child);continue;}if(!stop(child))scan(child);}}scan(el);return out;}
    function table(el){
      const rows=descendants(el,isRow,isTable).map(row=>({row,cells:descendants(row,isCell,x=>isRow(x)||isTable(x))})).filter(r=>r.cells.length);
      if(!rows.length)return block(content(el));
      const asList=()=>block(rows.map(r=>'- '+r.cells.map(c=>compact(content(c))).join(' · ')).join('\n'));
      if(rows.length>1000)return asList();
      const grid=[],spans=[];let width=0;
      for(const {cells} of rows){
        const values=[];let col=0;
        const consume=()=>{while(spans[col]?.left>0){values[col]=spans[col].value;spans[col].left--;col++;}};
        for(const cell of cells){consume();const value=compact(content(cell));const across=Math.max(1,Math.trunc(Number(cell.getAttribute('colspan')||cell.getAttribute('aria-colspan'))||1));const down=Math.max(1,Math.min(1000,Math.trunc(Number(cell.getAttribute('rowspan')||cell.getAttribute('aria-rowspan'))||1)));if(col+across>30)return asList();for(let j=0;j<across;j++,col++){values[col]=j?'':value;if(down>1)spans[col]={left:down-1,value:values[col]};}}consume();width=Math.max(width,values.length);grid.push(values);
      }
      if(!width)return '';
      const line=cells=>'| '+Array.from({length:width},(_,i)=>cells[i]||'').join(' | ')+' |';
      const hasHeader=rows[0].cells.some(isHeader)||!!rows[0].row.closest('thead');
      return block([line(hasHeader?grid.shift():Array.from({length:width},(_,i)=>'Column '+(i+1))),line(Array(width).fill('---')),...grid.map(line)].join('\n'));
    }
    function weatherCard(node, rendered) {
      // A visible degree glyph may have its full unit only in the accessible
      // name. Collect all explicit hints so conflicts still fail closed.
      const unitText = el => [el.innerText,el.getAttribute('aria-label'),el.getAttribute('title')].filter(Boolean).join(' ');
      const controls = [...node.querySelectorAll('button,[role="tab"],[role="radio"],[role="button"]')]
        .filter(el => !el.closest('[hidden], [aria-hidden="true"]') && el.getClientRects().length && style(el)?.visibility !== 'hidden');
      const chosen = controls.filter(el => ['aria-pressed','aria-selected','aria-checked','data-selected','data-active'].some(key => el.getAttribute(key)==='true') ||
        el.matches('.selected,.active,[aria-current="true"]'));
      const units = new Set(chosen.flatMap(el=>[...unitText(el).matchAll(/°\s*([CF])\b|\b(Celsius|Fahrenheit)\b/gi)].map(match=>'°'+(match[1]||match[2][0]).toUpperCase())));
      const valueUnits = new Set([...rendered.matchAll(/\d\s*°\s*([CF])\b/gi)].map(match=>'°'+match[1].toUpperCase()));
      // If the temperature values themselves carry one consistent explicit
      // suffix, use that. Never infer units from numerical magnitudes.
      const observed=new Set([...units,...valueUnits]);
      const unit = observed.size===1 ? [...observed][0] : null;
      // Visual day strips often expose day, rain, and temperatures as three
      // adjacent block elements. Compact only a contiguous lossless match.
      const lines=rendered.split('\n').map(s=>s.trim()).filter(Boolean);
      const day=/^(?:- )?(?:CN|T[2-7]|(?:Thứ [2-7]|Chủ Nhật)|Sun(?:day)?|Mon(?:day)?|Tue(?:sday)?|Wed(?:nesday)?|Thu(?:rsday)?|Fri(?:day)?|Sat(?:urday)?)$/iu;
      const temperatures=/^([+-]?\d+(?:[.,]\d+)?\s*°(?:[CF])?)\s*\/\s*([+-]?\d+(?:[.,]\d+)?\s*°(?:[CF])?)$/i;
      let start=-1,end=-1;
      const rows=[];
      for(let i=0;i+2<lines.length;i++){
        const temp=temperatures.exec(lines[i+2]);
        if(day.test(lines[i]) && /^\d{1,3}%$/.test(lines[i+1]) && temp){
          if(start<0)start=i;
          else if(i!==end)break;
          const format = t => unit && /°$/.test(t) ? t+unit.at(-1) : t;
          // Cards may present high/low or low/high. Never relabel values
          // when units conflict. Preserve the original precision and sign.
          const numeric=t=>Number.parseFloat(t.replace(',','.'));
          const [low,high]=numeric(temp[1])<=numeric(temp[2]) ? [temp[1],temp[2]] : [temp[2],temp[1]];
          rows.push([lines[i].replace(/^- /,''),format(low),format(high),lines[i+1]]);
          end=i+3;i+=2;
        } else if(start>=0)break;
      }
      const status = unit ? 'Weather widget · '+unit : 'Weather widget · temperature unit not verified';
      if(rows.length<2 || observed.size>1)return ['**'+status+'**',windTables.get(node),rendered].filter(Boolean).join('\n\n');
      const md = ['| Day | Low | High | Rain |','| --- | --- | --- | --- |',...rows.map(cols=>'| '+cols.join(' | ')+' |')].join('\n');
      return ['**'+status+'**',lines.slice(0,start).join('\n\n'),md,lines.slice(end).join('\n\n')].filter(Boolean).join('\n\n');
    }
    function transport(el){
      if(!root.GeminiEditReplyDOM?.transportSelector || !el.matches(root.GeminiEditReplyDOM.transportSelector))return '';
      const {hasTransport,transportMarker,widgetSelector,transportSelector}=root.GeminiEditReplyDOM;
      if(!hasTransport(el.textContent))return '';
      // Prefer the narrow source node to a surrounding layout container.
      if((widgetSelector && el.querySelector(widgetSelector)) || [...el.querySelectorAll(transportSelector)].some(child=>
        hasTransport(child.textContent) && !excluded(child)))return '';
      const clean=s=>String(s||'').replace(/\r\n?/g,'\n').split('\n');
      // Do not fall back to textContent: it can contain hidden drafts and
      // alternate lines. innerText is only safe here if no descendants were
      // excluded from the Markdown walk by accessibility/style rules.
      const canUseRendered = ![...el.querySelectorAll('*')].some(hidden);
      for(const value of [rawCode(el),canUseRendered && el.innerText]){
        const rows=clean(value), starts=rows.flatMap((s,i)=>transportMarker(s)==='MD_BEGIN'?[i]:[]), stops=rows.flatMap((s,i)=>transportMarker(s)==='MD_END'?[i]:[]);
        if(starts.length!==1 || stops.length!==1 || starts[0]>=stops[0]-1)continue;
        const raw=rows.slice(starts[0],stops[0]+1).join('\n');
        const ticks=fence(raw);
        // A layout wrapper may contain real paragraphs bracketing the
        // transport, not just its source. Never drop those paragraphs.
        let first=starts[0],last=stops[0];
        const open=/^(`{3,}|~{3,})[ \t]*(?:markdown|md|text|plaintext|txt)?$/i.exec((rows[first-1]||'').trim());
        const close=(rows[last+1]||'').trim();
        if(open && close.length>=open[1].length && [...close].every(c=>c===open[1][0])){first--;last++;}
        let before=esc(rows.slice(0,first).join('\n').trim()), after=esc(rows.slice(last+1).join('\n').trim());
        // If these markers occupy their own children, the adjacent paragraphs
        // can retain links, lists and other formatting via the normal walk.
        if(first===starts[0] && last===stops[0] && (before || after)){
          const children=[...el.childNodes];
          const boundary=tag=>children.findIndex(node=>node.nodeType===1 && !excluded(node) && transportMarker(node.textContent)===tag);
          const left=boundary('MD_BEGIN'),right=boundary('MD_END');
          if(left>=0 && right>left){
            before=children.slice(0,left).map(safeWalk).join('').trim();
            after=children.slice(right+1).map(safeWalk).join('').trim();
          }
        }
        return block([before,ticks+'markdown\n'+raw+'\n'+ticks,after].filter(Boolean).join('\n\n'));
      }
      return '';
    }
    function codeBlock(el){
      const source=codeSource(el);
      if(!source)return content(el);
      const {text:raw,language}=source,ticks=fence(raw);
      const lang=root.GeminiEditReplyDOM?.hasTransport(raw)?'markdown':language;
      return '\n\n'+ticks+lang+'\n'+raw+(raw.endsWith('\n')?'':'\n')+ticks+'\n\n';
    }
    function walk(node){
      if(node.nodeType===3)return esc(node.data.replace(/\u00a0/g,' '));
      if(node.nodeType!==1||hidden(node))return '';
      const t=tag(node),r=role(node);
      const widgetSelector=root.GeminiEditReplyDOM?.widgetSelector;
      if(widgetSelector&&node.matches(widgetSelector)&&!node.parentElement?.closest(widgetSelector)){
        const rendered=content(node).trim();
        return rendered ? block('<!-- GEMINI_EDIT_EXTRA_BEGIN -->\n'+weatherCard(node,rendered)+'\n<!-- GEMINI_EDIT_EXTRA_END -->') : '';
      }

      const recovered=transport(node);
      if(recovered)return recovered;
      if(t==='pre'||t==='code-block'||(node.classList.contains('code-block')&&node.querySelector('pre,code,[data-code]')))return codeBlock(node);
      if(t==='code'){
        const raw=rawCode(node);
        // A separately collected source may be the inner <code> of a
        // <pre>. Inline backticks would hide a lone marker from readiness.
        if ((node===body || /[\r\n]/.test(raw)) && root.GeminiEditReplyDOM &&
            raw.split(/\r\n?|\n/).some(line=>['MD_BEGIN','MD_END'].includes(root.GeminiEditReplyDOM.transportMarker(line)))) return codeBlock(node);
        const ticks=fence(raw,1);
        return ticks+raw+ticks;
      }
      if(isTable(node))return table(node);
      if(t==='br')return '\n';
      if(widgetSelector && node.closest(widgetSelector) && /^(?:weather-forecast-hour|forecast-hour)$/.test(t)){
        const parts=Array.from(node.childNodes,safeWalk).map(value=>value.trim()).filter(Boolean);
        return block('- '+parts.join(' · '));
      }

      if(t==='img')return esc(node.getAttribute('alt')||'');
      if(t==='hr')return '\n\n---\n\n';
      if(t==='math'||node.classList.contains('katex')||node.hasAttribute('data-latex')){
        const tex=node.getAttribute('data-latex')||node.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
        if(tex)return esc(tex);
      }
      if(t==='ul'||t==='ol'||r==='list'){
        const children=Array.from(node.children).filter(el=>(tag(el)==='li'||role(el)==='listitem')&&!hidden(el));
        if(children.length)return block(children.map((el,i)=>(t==='ol'?`${i+1}. `:'- ')+content(el).trim().replace(/\n+/g,'\n  ')).join('\n'));
      }
      const text=content(node);
      if(!text.trim())return text;
      if(/^h[1-6]$/.test(t)||r==='heading'){const n=Math.min(6,Math.max(1,Number(t[1])||Number(node.getAttribute('aria-level'))||2));return block('#'.repeat(n)+' '+text.trim());}
      if(t==='strong'||t==='b')return '**'+text.trim()+'**';
      if(t==='em'||t==='i')return '*'+text.trim()+'*';
      if(t==='a'){
        const href=node.getAttribute('href')||'';let safe='';try{const u=new URL(href);if(/^https?:\/\//i.test(href)&&['https:','http:'].includes(u.protocol)&&u.hostname&&!u.username&&!u.password&&!/[\u0000-\u0020\u007f<>\\]/.test(href))safe=href;}catch{}
        // Angle-wrapped Markdown destinations preserve parentheses; escape pipes for tables.
        return safe?'['+text.trim()+'](<'+safe.replace(/\|/g,'\\|')+'>)':text;
      }
      if(t==='blockquote')return block(text.trim().split('\n').map(s=>'> '+s).join('\n'));
      if(['p','div','section','article','li','paragraph','response-paragraph','weather-forecast','weather-forecast-hour','forecast-hour'].includes(t)||r==='paragraph'||['block','flow-root','flex','grid','list-item'].includes(style(node)?.display))return block(text);
      return text;
    }
    // Isolate failures to a node, never replace a whole structured answer with textContent.
    const safeWalk=node=>{try{return walk(node);}catch{return node.nodeType===1?Array.from(node.childNodes||[],safeWalk).join(' '):esc(node.data||'');}};
    return safeWalk(body).trim();
  }
  root.GeminiEditReplyFormat={toMarkdown,codeSource,visibleSource,readWind};
})(globalThis);
