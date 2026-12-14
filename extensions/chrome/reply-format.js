'use strict';

// Convert visible answer structure, including Gemini custom/ARIA wrappers.
// Never return HTML, execute markup, or fetch remote assets.
(function(root){
  function toMarkdown(body) {
    if(!body)return '';
    const style=el=>{try{return el.ownerDocument.defaultView.getComputedStyle(el);}catch{return null;}};
    const hidden=el=>el.matches('button,[role="button"],script,style,iframe,svg,mat-icon,.cdk-visually-hidden,.sr-only,.visually-hidden,[hidden],[aria-hidden="true"],.code-block-decoration,model-thoughts,thinking-panel,response-actions,response-footer,.response-actions,.response-footer,.thoughts-container')||style(el)?.display==='none'||style(el)?.visibility==='hidden';
    const tag=el=>String(el.localName||el.tagName||'').toLowerCase();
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
    function rawCode(el){
      const walkCode=node=>{if(node.nodeType===3)return node.data;if(node.nodeType!==1||hidden(node))return '';if(tag(node)==='br')return '\n';const value=Array.from(node.childNodes,walkCode).join('');return ['div','p','code-line'].includes(tag(node))||node.classList.contains('code-line')?value+(value.endsWith('\n')?'':'\n'):value;};
      return Array.from(el.childNodes,walkCode).join('');
    }
    function codeBlock(el){
      const code=el.querySelector('pre code, code')||el.querySelector('pre, .code-container, [data-code]')||el;
      const raw=rawCode(code),ticks=fence(raw);
      const classes=String(code.getAttribute('class')||'')+' '+String(el.getAttribute('class')||'');
      const lang=code.getAttribute('data-language')||el.getAttribute('data-language')||el.getAttribute('language')||/(?:language|lang)-([\w+#.-]{1,30})/.exec(classes)?.[1]||'';
      return '\n\n'+ticks+(/^[\w+#.-]{1,30}$/.test(lang)?lang:'')+'\n'+raw+(raw.endsWith('\n')?'':'\n')+ticks+'\n\n';
    }
    function walk(node){
      if(node.nodeType===3)return esc(node.data.replace(/\u00a0/g,' '));
      if(node.nodeType!==1||hidden(node))return '';
      const t=tag(node),r=role(node);
      const widgetSelector=root.GeminiEditReplyDOM?.widgetSelector;
      if(widgetSelector&&node.matches(widgetSelector)&&!node.parentElement?.closest(widgetSelector)){
        const rendered=content(node).trim();
        return rendered ? block('<!-- GEMINI_EDIT_EXTRA_BEGIN -->\n'+rendered+'\n<!-- GEMINI_EDIT_EXTRA_END -->') : '';
      }

      if(t==='pre'||t==='code-block'||(node.classList.contains('code-block')&&node.querySelector('pre,code,[data-code]')))return codeBlock(node);
      if(t==='code'){const raw=rawCode(node),ticks=fence(raw,1);return ticks+raw+ticks;}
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
  root.GeminiEditReplyFormat={toMarkdown};
})(globalThis);
