'use strict';

// Serialize visible answer structure to a bounded Markdown subset. No HTML,
// scripts, remote image URLs or arbitrary attributes cross the bridge.
(function(root){
  function toMarkdown(body) {
    const hidden = el => el.matches('button,[role="button"],script,style,iframe,svg,mat-icon,.cdk-visually-hidden,.sr-only,.visually-hidden,[hidden],[aria-hidden="true"],.code-block-decoration') || getComputedStyle(el).display==='none' || getComputedStyle(el).visibility==='hidden';
    const escape = value => String(value).replace(/\\/g,'\\\\').replace(/([*_`|~\[\]<>#])/g,'\\$1');
    const fence = (value,min=3) => '`'.repeat(Math.max(min,...(value.match(/`+/g)||[]).map(s=>s.length+1)));
    const content = el => [...el.childNodes].map(walk).join('');
    const compact = value => value.replace(/\s+/g,' ').trim();
    function table(el) {
      const rows=[...el.rows].filter(r=>!hidden(r)).map(r=>[...r.cells].filter(c=>!hidden(c)).map(c=>compact(content(c))));
      if(!rows.length)return '';
      const n=Math.max(...rows.map(r=>r.length));
      if(n>30||rows.length>1000)return '\n\n'+escape(el.innerText||el.textContent||'')+'\n\n';
      const row=cells=>'| '+Array.from({length:n},(_,i)=>cells[i]||'').join(' | ')+' |';
      const header=el.tHead||el.rows[0]?.querySelector('th');
      const head=header?rows.shift():Array(n).fill('');
      return '\n\n'+[row(head),row(Array(n).fill('---')),...rows.map(row)].join('\n')+'\n\n';
    }
    function walk(node) {
      if(node.nodeType===3)return escape(node.data.replace(/\u00a0/g,' '));
      if(node.nodeType!==1||hidden(node))return '';
      const tag=node.tagName;
      if(tag==='PRE'){
        const code=node.querySelector('code')||node;
        const raw=code.textContent||'', ticks=fence(raw);
        const lang=/(?:language|lang)-([\w+#.-]{1,30})/.exec(String(code.className||''))?.[1]||'';
        return '\n\n'+ticks+lang+'\n'+raw+(raw.endsWith('\n')?'':'\n')+ticks+'\n\n';
      }
      if(tag==='CODE') {const raw=node.textContent||'',ticks=fence(raw,1);return ticks+raw+ticks;}
      if(tag==='TABLE')return table(node);
      if(tag==='BR')return '\n';
      if(tag==='IMG')return escape(node.getAttribute('alt')||'');
      if(tag==='HR')return '\n\n---\n\n';
      if(tag==='UL'||tag==='OL'){
        const items=[...node.children].filter(el=>el.tagName==='LI'&&!hidden(el));
        return '\n\n'+items.map((el,i)=>(tag==='OL'?`${i+1}. `:'- ')+content(el).trim().replace(/\n+/g,'\n  ')).join('\n')+'\n\n';
      }
      const text=content(node);
      if(!text.trim())return text;
      if(/^H[1-6]$/.test(tag))return '\n\n'+'#'.repeat(Number(tag[1]))+' '+text.trim()+'\n\n';
      if(tag==='STRONG'||tag==='B')return '**'+text+'**';
      if(tag==='EM'||tag==='I')return '*'+text+'*';
      if(tag==='BLOCKQUOTE')return '\n\n'+text.trim().split('\n').map(s=>'> '+s).join('\n')+'\n\n';
      if(['P','DIV','SECTION','ARTICLE','LI'].includes(tag))return '\n\n'+text.trim()+'\n\n';
      return text;
    }
    if(!body)return '';
    try{
      // Do not collapse blank lines inside fenced code: preserve RTL indentation.
      return content(body).trim()||escape(body.innerText||body.textContent||'').trim();
    }catch{return escape(body.innerText||body.textContent||'').trim();}
  }
  root.GeminiEditReplyFormat={toMarkdown};
})(globalThis);
