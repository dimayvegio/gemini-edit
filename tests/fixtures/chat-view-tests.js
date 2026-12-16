'use strict';
(function(){
 const results=[];const assert=(v,m='Assertion failed')=>{if(!v)throw Error(m);};
 const fixture=document.getElementById('fixture'),out=document.getElementById('rendered');
 function test(name,fn){fixture.replaceChildren();out.replaceChildren();try{fn();results.push({name,ok:true});}catch(e){results.push({name,ok:false,error:e.message});}}
 test('plain Agent SVA explanations get section titles and inline identifiers',()=>{
   renderMarkdown(out,'1. Định nghĩa p_ctrl_no_x (dòng 18–21):\n\n- !$isunknown({r, a}) và rst_n',null,null,{agent:true});
   assert(out.querySelector('h3 code')?.textContent==='p_ctrl_no_x');
   assert([...out.querySelectorAll('li code')].map(el=>el.textContent).join(',')==='$isunknown,rst_n');
 });
 function render(html){fixture.innerHTML=html;const md=GeminiEditReplyFormat.toMarkdown(fixture);renderMarkdown(out,md,text=>globalThis.copied=text);return md;}
 const forecast=['**Weather widget · °C**','Thứ Ba Dĩ An, Bình Dương','34','Có mây','Cao: 34 Thấp: 25 Lượng mưa: 15%','- 6 SA','10%','25°','- 12 CH','15%','32°','**Tóm tắt**'].join('\n\n');
 test('extra named series align by hour and never invent missing measurements',()=>{
   const md=forecast.replace('\n\n','\n\n| Time | Gió | UV |\n| --- | --- | --- |\n| 6 SA | Đ 6 km/h | 1 |\n| 12 CH | ĐB 5 km/h | 8 |\n\n');
   renderMarkdown(out,md);
   const buttons=[...out.querySelectorAll('.weather button')];
   buttons.find(b=>b.textContent==='Gió').click();
   assert(out.querySelector('.weather-hours').textContent.includes('ĐB 5 km/h'));
   buttons.find(b=>b.textContent==='UV').click();
   assert(out.querySelector('.weather-hours>div strong:last-child').textContent==='1');
   out.replaceChildren();renderMarkdown(out,md.replace('6 SA |','7 SA |'));
   assert(!out.querySelector('.weather')&&out.querySelector('table'));
 });
 test('any table can isolate a named metric while retaining its row labels',()=>{
   renderMarkdown(out,'| Board | Power | Speed |\n| --- | --- | --- |\n| A | 3 W | 1 GHz |\n| B | 4 W | 2 GHz |');
   const select=out.querySelector('select');
   select.value='2';select.dispatchEvent(new Event('change'));
   const cells=out.querySelectorAll('tr:first-child td');
   assert(!cells[0].hidden&&cells[1].hidden&&!cells[2].hidden);
 });
 test('hourly weather keeps the summary and groups Vietnamese times, rain and temperature',()=>{
   renderMarkdown(out,forecast);
   const slots=out.querySelectorAll('.weather-hours>div');
   assert(slots.length===2&&slots[0].textContent==='6 SA10%25°'&&slots[1].textContent==='12 CH15%32°');
   assert(out.querySelector('.weather').textContent.includes('34°C')&&out.lastChild.textContent==='Tóm tắt');
   const [c,f,temperature,rain]=out.querySelectorAll('.weather button');
   f.click();rain.click();
   assert(out.querySelector('.weather>small').textContent==='Cao: 93° Thấp: 77° Lượng mưa: 15%');
   assert(slots[0].textContent==='6 SA10%77°'&&out.querySelector('.weather-hours.rain'));
   c.click();temperature.click();
   assert(slots[0].textContent==='6 SA10%25°'&&!out.querySelector('.weather-hours.rain'));
 });
 test('incomplete hourly data and fenced samples remain ordinary Markdown',()=>{
   renderMarkdown(out,forecast.replace('32°','')+'\n~~~\n'+forecast+'\n~~~');
   assert(!out.querySelector('.weather')&&out.querySelector('li').textContent==='6 SA'&&out.querySelector('pre'));
 });
 test('table survives the complete DOM-to-Markdown-to-chat path',()=>{const md=render('<p>Weather forecast</p><table><thead><tr><th>Date</th><th>Temperature</th><th>Rain</th></tr></thead><tbody><tr><td>14/12</td><td>26–35°C</td><td>20%</td></tr><tr><td>15/12</td><td>24–34°C</td><td>0–10%</td></tr></tbody></table>');assert(md.includes('| Date | Temperature | Rain |'));assert(out.querySelectorAll('th').length===3);assert(out.querySelectorAll('tbody tr').length===2);assert(out.querySelector('tbody tr td').textContent==='14/12');});
 test('bold headings and lists retain structure',()=>{render('<h2>Summary</h2><p><strong>Important</strong> and <em>optional</em>.</p><ul><li>One</li><li>Two</li></ul>');assert(out.querySelector('h3').textContent==='Summary');assert(out.querySelector('strong').textContent==='Important');assert(out.querySelector('em').textContent==='optional');assert(out.querySelectorAll('li').length===2);});
 test('code retains raw indentation and pipe operators; Copy returns original code',()=>{const code='  assign ready = a | b;\n  // ``` in a comment\n  endmodule';fixture.innerHTML='<pre><code class="language-systemverilog"></code></pre>';fixture.querySelector('code').textContent=code;const md=GeminiEditReplyFormat.toMarkdown(fixture);renderMarkdown(out,md,text=>globalThis.copied=text);assert(out.querySelector('pre code').textContent===code);out.querySelector('.code-head button').click();assert(copied===code);});
 test('table pipe inside content is escaped without adding a column',()=>{render('<table><tr><th>Signal</th><th>Expression</th></tr><tr><td>Y</td><td>A | B</td></tr></table>');assert(out.querySelectorAll('td').length===2);assert(out.querySelectorAll('td')[1].textContent==='A | B');});
 test('untrusted HTML is displayed as text; remote images and links are not loaded',()=>{renderMarkdown(out,'<img src=x onerror=alert(1)>\n<script>alert(1)</script>\n[open](javascript:alert(1))',()=>{});assert(!out.querySelector('img,script,a,iframe'));assert(out.textContent.includes('<img src=x'));});
 test('visible answer ignores hidden toolbar and preserves paragraph breaks',()=>{render('<p>First <button>Copy</button></p><div hidden>secret hidden</div><p>Second</p>');assert(!out.textContent.includes('Copy'));assert(!out.textContent.includes('secret hidden'));assert(out.querySelectorAll('p').length===2);});
 document.getElementById('test-results').textContent=JSON.stringify({results});
})();
;(function(){
 const fixture=document.getElementById('fixture'),out=document.getElementById('rendered'),status=document.getElementById('test-results');const results=JSON.parse(status.textContent).results;
 const assert=(v,m='Assertion failed')=>{if(!v)throw Error(m);};
 function test(name,fn){fixture.replaceChildren();out.replaceChildren();try{fn();results.push({name,ok:true});}catch(e){results.push({name,ok:false,error:e.message});}}
 function render(html){fixture.innerHTML=html;const md=GeminiEditReplyFormat.toMarkdown(fixture);renderMarkdown(out,md,text=>globalThis.copied=text);return md;}
 test('Gemini ARIA grid and custom elements become an actual table',()=>{const md=render('<response-paragraph>Weather forecast</response-paragraph><table-block><div role="table"><div role="row"><span role="columnheader">Date</span><span role="columnheader">Rain</span></div><div role="row"><span role="cell">14/12</span><span role="cell">20%</span></div><div role="row"><span role="cell">15/12</span><span role="cell">10%</span></div></div></table-block><response-paragraph>Summary</response-paragraph>');assert(md.includes('| Date | Rain |'));assert(out.querySelectorAll('tbody tr').length===2);assert(out.querySelectorAll('p').length===2);Array.from(out.querySelectorAll('button')).find(b=>b.textContent==='Copy TSV').click();assert(copied==='Date\tRain\n14/12\t20%\n15/12\t10%');});
 test('CSS display:table and custom cell wrappers retain rows',()=>{render('<div style="display:table"><div style="display:table-row"><div style="display:table-cell">A</div><div style="display:table-cell">B</div></div><div style="display:table-row"><div style="display:table-cell">1</div><div style="display:table-cell">2</div></div></div>');assert(out.querySelectorAll('tbody tr').length===2);assert(out.querySelectorAll('tbody td').length===4);});
 test('custom code-block retains indentation, syntax highlighting and wrap toggle',()=>{const md=render('<code-block data-language="systemverilog"><div class="code-container"><code><div class="code-line">module top;</div><div class="code-line">  assign ready = req | ack;</div><div class="code-line">endmodule</div></code></div></code-block>');assert(md.includes('```systemverilog'));assert(out.querySelector('pre code').textContent==='module top;\n  assign ready = req | ack;\nendmodule');assert(out.querySelector('pre code span'));const wrap=Array.from(out.querySelectorAll('button')).find(b=>b.textContent==='Wrap');wrap.click();assert(out.querySelector('.wrap-code'));});
 test('root table or code block is serialized without losing its structural tag',()=>{fixture.innerHTML='<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>';const md=GeminiEditReplyFormat.toMarkdown(fixture.firstElementChild);assert(md.includes('| A | B |'));renderMarkdown(out,md,()=>{});assert(out.querySelector('table'));});
 test('TSV export neutralizes spreadsheet formulas',()=>{render('<table><tr><th>Cell</th></tr><tr><td>=1+1</td></tr><tr><td>-3</td></tr></table>');Array.from(out.querySelectorAll('button')).find(b=>b.textContent==='Copy TSV').click();assert(copied==="Cell\n'=1+1\n-3");});
 status.textContent=JSON.stringify({results});
})();

;(function(){
 const out=document.getElementById('rendered'),fixture=document.getElementById('fixture'),status=document.getElementById('test-results'),results=JSON.parse(status.textContent).results;
 const assert=(v,m='Assertion failed')=>{if(!v)throw Error(m);};
 function test(name,fn){out.replaceChildren();fixture.replaceChildren();try{fn();results.push({name,ok:true});}catch(e){results.push({name,ok:false,error:e.message});}}
 test('plain and Markdown HTTP links have separate copy and open controls',()=>{let opened,copied;renderMarkdown(out,'See https://example.com/a?q=1. [docs](<https://example.com/file(a)>)',t=>copied=t,u=>opened=u);const links=out.querySelectorAll('.md-link'),copies=out.querySelectorAll('.link-copy');assert(links.length===2&&copies.length===2);copies[0].click();assert(copied==='https://example.com/a?q=1');links[1].click();assert(opened==='https://example.com/file(a)');});
 test('HTML hyperlink with parentheses survives formatting and Copy',()=>{fixture.innerHTML='<p><a href="https://example.com/wiki/A_(B)">Docs</a></p>';let copied;renderMarkdown(out,GeminiEditReplyFormat.toMarkdown(fixture),t=>copied=t);out.querySelector('.link-copy').click();assert(copied==='https://example.com/wiki/A_(B)');});
 test('unsafe links cannot be opened',()=>{renderMarkdown(out,'[x](command:evil) [x](file:///a) https://user:pass@example.com/x <https://example.com\\evil>',()=>{},()=>{throw Error('unexpected open');});assert(!out.querySelector('.md-link'));});
 test('default fit table and display preferences initialize the right controls',()=>{const md='| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```python\nprint(1)\n```';renderMarkdown(out,md,()=>{},null,{wideTables:false,wrapCode:true});assert(!out.querySelector('.wide-table')&&out.querySelector('.wrap-code'));Array.from(out.querySelectorAll('button')).find(b=>b.textContent==='Wide table').click();assert(out.querySelector('.wide-table'));out.replaceChildren();renderMarkdown(out,md,()=>{},null,{wideTables:true,wrapCode:false});assert(out.querySelector('.wide-table')&&!out.querySelector('.wrap-code'));});
 status.textContent=JSON.stringify({results});
})();

;(function(){
 const out=document.getElementById('rendered'),status=document.getElementById('test-results'),results=JSON.parse(status.textContent).results;
 function test(name,fn){out.replaceChildren();try{fn();results.push({name,ok:true});}catch(e){results.push({name,ok:false,error:e.message});}}
 test('signal names with underscores are literal while italic words are still formatted',()=>{
   renderMarkdown(out,'axi_aw_valid and uvm__test__top are _signals_.',()=>{});
   if(out.textContent!=='axi_aw_valid and uvm__test__top are signals.'||out.querySelectorAll('em').length!==1)throw Error(out.textContent);
 });
 test('a new same-level list type is not nested in the previous item',()=>{
   renderMarkdown(out,'- A\n1. B\n2. C\n- D',()=>{});
   if(out.children.length!==3||out.querySelectorAll('li').length!==4||out.querySelector('li li'))throw Error(out.textContent);
 });
 test('a spaced language label keeps code separate from the trailing answer',()=>{
   let copy;renderMarkdown(out,'~~~ sv\nassign a_b_c = 1;\n~~~\nTail',v=>copy=v);
   out.querySelector('.code-head button').click();
   if(copy!=='assign a_b_c = 1;'||out.querySelector('p').textContent!=='Tail')throw Error('Lost code or trailing text');
 });
 test('code fence metadata never swallows a trailing heading or link when copying code',()=>{
   for(const ticks of ['~~~',String.fromCharCode(96).repeat(3)]){
     out.replaceChildren();
     let copy;
     renderMarkdown(out,ticks+'systemverilog title="top.sv"\nlogic a;\n'+ticks+'\n\n# Last section\n\n[Docs](https://example.com/docs?q=demo)',v=>copy=v);
     out.querySelector('.code-head button').click();
     if(copy!=='logic a;' || out.querySelector('h2').textContent!=='Last section' || out.querySelector('.md-link').title!=='https://example.com/docs?q=demo')throw Error('Code, heading or link lost');
   }
 });
 test('SystemVerilog SVA highlighting classifies keywords, types, builtins, macros, operators, numbers and comments',()=>{
   const bt=String.fromCharCode(96);
   const sv=[
     'property p_check_1;',
     '  logic req, ack;',
     '  @(posedge clk) disable iff (!rst_n)',
     '  $rose(req) && !ack |-> strong(req throughout ##[1:3] $stable(ack));',
     '  '+bt+'uvm_info("TAG", "ok", UVM_LOW) // check comment',
     'endproperty'
   ].join('\n');
   renderMarkdown(out,bt.repeat(3)+'systemverilog\n'+sv+'\n'+bt.repeat(3),()=>{});
   const code=out.querySelector('pre code');
   if(code.textContent!==sv)throw Error('Code text modified');
   for(const [cls,expected] of [
     ['.tok-keyword','property'],
     ['.tok-type','logic'],
     ['.tok-builtin','$rose'],
     ['.tok-operator','|->'],
     ['.tok-operator','##'],
     ['.tok-macro',bt+'uvm_info'],
     ['.tok-string','"TAG"'],
     ['.tok-number','1'],
     ['.tok-comment','// check comment']
   ]){
     const spans=[...code.querySelectorAll(cls)].map(s=>s.textContent);
     if(!spans.includes(expected))throw Error('Missing '+cls+' '+expected+': '+JSON.stringify(spans));
   }
 });
 test('Windows path segments stay literal alongside pipe operators',()=>{
   renderMarkdown(out,'C:\\mid\\vert.txt and \\vert{}x and \\mid->',()=>{});
   if(out.textContent!=='C:\\mid\\vert.txt and |x and |->')throw Error(out.textContent);
 });
 test('tables render <br> breaks, clean \\vert{} pipes, preserve code literals and balance column widths',()=>{
   const bt=String.fromCharCode(96);
   const md=[
     '| Hạng mục | Điểm | Lý do chấm điểm |',
     '| :--- | :---: | :--- |',
     '| `p_check_1` | 4.0 | Điểm cộng: đúng.<br>Điểm trừ: dùng \\vert{}-> thay vì \\\\vert{}=>, không phải '+bt+'<br>'+bt+' |'
   ].join('\n');
   let tsv='';
   renderMarkdown(out,md,v=>tsv=v);
   const cells=out.querySelectorAll('tbody td');
   if(cells[2].querySelectorAll('br').length!==1)throw Error('Expected one <br> element in cell');
   if(cells[2].querySelector('code').textContent!=='<br>')throw Error('Expected literal <br> inside inline code');
   if(!cells[2].textContent.includes('|-> thay vì |=>'))throw Error('Expected \\vert{} cleaned to |: '+cells[2].textContent);
   if(cells[2].textContent.includes('vert'))throw Error('Leaked vert in text: '+cells[2].textContent);
   const cols=[...out.querySelectorAll('colgroup col')].map(c=>parseFloat(c.style.width));
   if(!(cols[2]>cols[0]&&cols[2]>cols[1]))throw Error('Expected wide explanation column: '+JSON.stringify(cols));
   Array.from(out.querySelectorAll('button')).find(b=>b.textContent==='Copy TSV').click();
   if(!tsv.includes('đúng. Điểm trừ:'))throw Error('Expected space for <br> in TSV: '+tsv);
 });
 test('non-LaTeX code blocks clean \\vert{} corruption on display and Copy while latex preserves it',()=>{
   const bt=String.fromCharCode(96).repeat(3);
   let copied='';
   renderMarkdown(out,bt+'systemverilog\n($rose(req) \\vert{}\\vert{}$past(ack)) |-> ack;\n'+bt,v=>copied=v);
   if(out.querySelector('pre code').textContent!=='($rose(req) ||$past(ack)) |-> ack;')throw Error('Unexpected SV code: '+out.querySelector('pre code').textContent);
   out.querySelector('.code-head button').click();
   if(copied!=='($rose(req) ||$past(ack)) |-> ack;')throw Error('Unexpected SV copy: '+copied);
   out.replaceChildren();
   renderMarkdown(out,bt+'latex\n\\vert{}x\\vert{}\n'+bt,()=>{});
   if(out.querySelector('pre code').textContent!=='\\vert{}x\\vert{}')throw Error('LaTeX should keep \\vert{}');
 });
 test('recovers collapsed headings, inline bullets, single-line tables, LaTeX pipes in inline code, and bold code with asterisks',()=>{
   const bt=String.fromCharCode(96);
   const md=[
     '- Đợi trong 1–3 chu kỳ. * '+bt+'\\vert{}->'+bt+': Toán tử hoặc '+bt+'\\vert{}=> ##[0:2]'+bt+'.',
     'Nếu thiếu điều kiện, sự kiện bị bỏ sót. * **Giao dịch nối tiếp**: tiếp tục.',
     '**Nhân '+bt+'a * b'+bt+' với '+bt+'2'+bt+'**',
     'Cửa sổ 1–3 chu kỳ. ## Ví dụ diễn biến theo chu kỳ | Chu kỳ | clk | ack || --- | --- | --- || T-1 | 1 | 0 || T | 1 | 1 |',
     '| T+1 | 1 |',
     '',
     bt.repeat(3)+'sv',
     '// . ## not a heading',
     '| a | | --- |',
     bt.repeat(3)
   ].join('\n');
   renderMarkdown(out,md,()=>{});
   const codes=[...out.querySelectorAll('li code')].map(c=>c.textContent);
   if(!codes.includes('|->')||!codes.includes('|=> ##[0:2]'))throw Error('Inline code pipes not cleaned: '+JSON.stringify(codes));
   if(out.querySelectorAll('li').length<3)throw Error('Expected recovered list items: '+out.innerHTML);
   const strong=out.querySelector('p strong');
   if(!strong||strong.querySelector('code')?.textContent!=='a * b')throw Error('Bold with inline code asterisk broke: '+out.innerHTML);
   const h3=out.querySelector('h3');
   if(!h3||h3.textContent!=='Ví dụ diễn biến theo chu kỳ')throw Error('Collapsed heading not recovered: '+out.innerHTML);
   if(out.querySelectorAll('table').length!==1||out.querySelectorAll('tbody tr').length!==3)throw Error('Expected 1 table with 3 body rows: '+out.innerHTML);
   const pre=out.querySelector('pre code')?.textContent||'';
   if(!pre.includes('// . ## not a heading')||!pre.includes('| a | | --- |'))throw Error('Fenced code altered: '+pre);
 });
 status.textContent=JSON.stringify({results});
})();
