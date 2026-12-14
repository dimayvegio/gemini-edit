'use strict';
(function() {
  const api=globalThis.GeminiEditReplyDOM, results=[];
  const id='5c971305-f2ac-4d24-8a8c-fe8d3d6cbd7f', marker='[Gemini Edit request: '+id+']';
  const area=document.getElementById('conversation');
  const assert=(v,m='Assertion failed')=>{if(!v)throw Error(m);};
  function test(name,fn){area.replaceChildren();try{fn();results.push({name,ok:true});}catch(e){results.push({name,ok:false,error:e.message});}}
  function fixture(html){area.innerHTML=html;}
  test('localized screen-reader heading before collapsed prompt does not break exact marker',()=>{
    fixture('<div class="conversation-container"><user-query><h2 class="cdk-visually-hidden">Bạn đã nói</h2><user-query-content><div class="query-text"><p>'+marker+'</p><p>Question</p></div><button>Show more</button></user-query-content></user-query><model-response><div class="presented-response-container"><message-content><div class="markdown-main-panel">Chào bạn!</div></message-content></div><button>Copy</button></model-response></div>');
    const [u]=api.users();assert(api.markerId(u)===id);assert(api.responseText(api.responseBody(api.responses()[0]))==='Chào bạn!');
  });
  test('nested wrapper and semantic fallback do not duplicate turns',()=>{
    fixture('<user-query><div class="user-query-container"><div class="query-text">'+marker+'</div></div></user-query><model-response><message-content><div class="markdown">Answer</div></message-content></model-response>');assert(api.users().length===1);assert(api.responses().length===1);assert(api.markerId(api.users()[0])===id);
  });
  test('marker quoted in unrelated question cannot match request',()=>{fixture('<user-query><div class="query-text">Explain this '+marker+'</div></user-query>');assert(api.markerId(api.users()[0])===null);});
  test('hidden duplicate prompt and hidden alternative response are ignored',()=>{
    fixture('<user-query hidden>'+marker+'</user-query><user-query>'+marker+'</user-query><model-response hidden>Old</model-response><model-response><message-content hidden>Alternative</message-content><message-content><div class="markdown-main-panel">Correct</div></message-content></model-response>');assert(api.users().length===1);assert(api.responses().length===1);assert(api.responseText(api.responseBody(api.responses()[0]))==='Correct');
  });
  test('fallback query and response semantic nodes work without custom elements',()=>{fixture('<div class="query-text">'+marker+'</div><div class="response-content">Answer</div>');assert(api.markerId(api.users()[0])===id);assert(api.responseText(api.responseBody(api.responses()[0]))==='Answer');});
  test('multiple visible alternative bodies are ambiguous',()=>{fixture('<model-response><message-content><div class="markdown-main-panel">A</div></message-content><message-content><div class="markdown-main-panel">B</div></message-content></model-response>');assert(api.responseBody(api.responses()[0])===null);});
  test('response code is taken from presented answer, not hidden draft',()=>{fixture('<model-response><div hidden><message-content><pre><code>bad</code></pre></message-content></div><div class="presented-response-container"><message-content><div class="markdown-main-panel"><pre><code>{"edits":[]}</code></pre></div></message-content></div></model-response>');assert(api.responseBody(api.responses()[0]).querySelector('code').textContent==='{"edits":[]}');});
  test('directional marks and nonbreaking spaces do not hide the marker',()=>{fixture('<user-query>\u200e\u00a0'+marker+'</user-query>');assert(api.markerId(api.users()[0])===id);});
  test('presented answer includes all sibling sections and the final paragraph',()=>{
    fixture('<model-response><div class="presented-response-container"><message-content><div class="markdown-main-panel"><h2>Intro</h2><p>First paragraph</p></div><div class="markdown-main-panel"><table><tr><th>Key</th><th>Value</th></tr><tr><td>A</td><td>B</td></tr></table></div><p>Final paragraph</p></message-content><response-footer><button aria-label="Copy response">Copy</button></response-footer></div></model-response>');
    const body=api.responseBody(api.responses()[0]);assert(body.classList.contains('presented-response-container'));const md=GeminiEditReplyFormat.toMarkdown(body);assert(md.includes('First paragraph')&&md.includes('| A | B |')&&md.includes('Final paragraph')&&!md.includes('Copy'));
  });
  test('a single message wrapper retains content after its markdown child',()=>{fixture('<model-response><message-content><div class="markdown">First paragraph</div><p>Last paragraph</p></message-content></model-response>');assert(api.responseText(api.responseBody(api.responses()[0])).includes('Last paragraph'));});
  test('wide tables fall back to readable rows without dropping data', () => {
    fixture('<model-response><message-content><table><tbody><tr>' + Array.from({length:31},(_,i)=>'<td>cell '+(i+1)+'</td>').join('') + '</tr><tr><td colspan="31">Last spanning cell</td><td>Tail</td></tr></tbody></table></message-content></model-response>');
    const md=GeminiEditReplyFormat.toMarkdown(api.responseBody(api.responses()[0]));
    assert(md.includes('cell 31') && md.includes('Last spanning cell') && md.includes('Tail'));
  });
  test('streaming marker takes precedence over response controls',()=>{fixture('<model-response><div data-is-streaming="true">First part</div><button aria-label="Good response">Good</button></model-response>');assert(api.completion(api.responses()[0])==='streaming');});
  test('finds complete raw Markdown in an unnamed sibling wrapper beside a weather card',()=>{
    fixture('<model-response><div class="presented-response-container"><weather-card style="display:block"><div>Hồ Chí Minh</div><button aria-pressed="false">°C</button><button aria-pressed="true">°F</button><div>CN</div><div>10%</div><div>77° / 92°</div><div>T2</div><div>15%</div><div>76° / 90°</div></weather-card></div><gemini-markup-shell><div class="custom-source"><div>&lt;!-- GEMINI_EDIT_MD_BEGIN --&gt;</div><div># Weekly recap</div><div>Final paragraph from Gemini.</div><div>&lt;!-- GEMINI_EDIT_MD_END --&gt;</div></div></gemini-markup-shell><div hidden><pre>&lt;!-- GEMINI_EDIT_MD_BEGIN --&gt;\nOld\n&lt;!-- GEMINI_EDIT_MD_END --&gt;</pre></div></model-response>');
    const parts=api.responseParts(api.responses()[0]);
    const md=parts.map(GeminiEditReplyFormat.toMarkdown).join('\n\n');
    assert(parts.length===2, 'expected the sibling Markdown in addition to the widget');
    assert(md.includes('| CN | 77°F | 92°F | 10% |')&&md.includes('| T2 | 76°F | 90°F | 15% |'));
    assert(md.includes('\n# Weekly recap\nFinal paragraph from Gemini.\n')&&!md.includes('Old'));
  });
  test('does not guess a temperature unit from the numbers when both controls lack selected state',()=>{
    fixture('<model-response><weather-card style="display:block"><button>°C</button><button>°F</button><div>CN</div><div>10%</div><div>77° / 92°</div><div>T2</div><div>15%</div><div>76° / 90°</div></weather-card></model-response>');
    const md=GeminiEditReplyFormat.toMarkdown(api.responseBody(api.responses()[0]));
    assert(md.includes('temperature unit not verified')&&md.includes('| CN | 77° | 92° | 10% |')&&!md.includes('92°F'));
  });
  test('recovers a separate Markdown body without importing hidden lines or alternative prose',()=>{
    fixture('<model-response><message-content><weather-card style="display:block"><p>Current conditions</p></weather-card></message-content><message-content><div class="custom-source"><div>&lt;!-- GEMINI_EDIT_MD_BEGIN --&gt;</div><div>Valid answer</div><div aria-hidden="true">Never disclose this line</div><div>&lt;!-- GEMINI_EDIT_MD_END --&gt;</div></div></message-content><response-footer><button>Copy</button></response-footer></model-response>');
    const md=api.responseParts(api.responses()[0]).map(GeminiEditReplyFormat.toMarkdown).join('\n\n');
    assert(md.includes('Valid answer')&&md.includes('Current conditions')&&!md.includes('Never disclose this line')&&!md.includes('Copy'));
  });
  test('response-local footer is completion evidence; code Copy alone is not',()=>{fixture('<model-response><message-content><code-block><button aria-label="Copy response">Copy</button><pre>code</pre></code-block></message-content></model-response>');const r=api.responses()[0];assert(api.completion(r)==='unknown');r.insertAdjacentHTML('beforeend','<button aria-label="Good response">Good</button>');assert(api.completion(r)==='finished');});
  const toWire=()=>api.responseParts(api.responses()[0]).map(GeminiEditReplyFormat.toMarkdown).join('\n\n');
  test('hidden first code and hidden lines cannot displace the displayed answer or review source',()=>{
    for(const hide of ['hidden','aria-hidden="true"','style="display:none"','inert']) {
      fixture('<model-response><message-content><pre><code '+hide+'>Old draft</code><code class="language-sv">logic a;<span hidden>Hidden</span>\nlogic b;</code></pre></message-content></model-response>');
      const source=GeminiEditReplyFormat.codeSource(area.querySelector('pre')), md=toWire();
      assert(source?.text==='logic a;\nlogic b;' && source.language==='sv');
      assert(md.includes('logic a;\nlogic b;')&&!md.includes('Old draft')&&!md.includes('Hidden'));
    }
    fixture('<model-response><pre><code hidden>Old</code></pre><pre><code>First</code><code>Second</code></pre></model-response>');
    for(const pre of area.querySelectorAll('pre'))assert(GeminiEditReplyFormat.codeSource(pre)===null);
    assert(!toWire().includes('Old'));
  });
  test('visible alternative wins with two transport envelopes in the same code container',()=>{
    const source=text=>'&lt;!-- GEMINI_EDIT_MD_BEGIN --&gt;\n'+text+'\n&lt;!-- GEMINI_EDIT_MD_END --&gt;';
    fixture('<model-response><message-content><pre><code hidden>'+source('Draft')+'</code><code>'+source('Presented')+'</code></pre></message-content></model-response>');
    const md=toWire();
    assert(api.markdownState(md)==='complete'&&md.includes('Presented')&&!md.includes('Draft'));
  });
  test('preserve both paragraphs in a shared layout with a raw source answer',()=>{
    fixture('<model-response><div class="presented-response-container"><p>Before</p><p>&lt;!-- GEMINI_EDIT_MD_BEGIN --&gt;</p><p>Answer</p><p>&lt;!-- GEMINI_EDIT_MD_END --&gt;</p><p>After</p><p hidden>Unrelated</p></div></model-response>');
    const md=toWire();
    assert(api.markdownState(md)==='complete'&&md.startsWith('Before')&&md.includes('Answer')&&md.endsWith('After')&&!md.includes('Unrelated'));
  });
  test('adjacent visible preface and closing note stay in order, without adjacent toolbars',()=>{
    fixture('<model-response><p class="thoughts-container">Internal</p><p>Preface</p><div class="presented-response-container"><pre>&lt;!-- GEMINI_EDIT_MD_BEGIN --&gt;\nAnswer\n&lt;!-- GEMINI_EDIT_MD_END --&gt;</pre></div><p>Closing</p><p class="response-footer">Actions</p></model-response>');
    const md=toWire();
    assert(md.startsWith('Preface')&&md.endsWith('Closing')&&md.includes('Answer')&&!md.includes('Internal')&&!md.includes('Actions'));
  });
  test('widget plus escaped separate markers with direction controls recovers the entire source',()=>{
    fixture('<model-response><div class="presented-response-container"><weather-card style="display:block"><p>Weather details</p></weather-card></div><gemini-shell><div></div></gemini-shell></model-response>');
    area.querySelector('gemini-shell div').textContent='\u200e\\<!-- GEMINI\u200b\\_EDIT\\_MD\\_BEGIN --\\>\n## Forecast\nLast paragraph.\n&lt;!-- GEMINI_EDIT_MD_END --&gt;\u200f';
    const md=toWire();
    assert(api.markdownState(md)==='complete'&&md.includes('Weather details')&&md.includes('## Forecast\nLast paragraph.'));
  });
  test('selected accessible Fahrenheit glyph and high-first strip keep correct units and low/high order',()=>{
    fixture('<model-response><weather-card style="display:block"><button aria-pressed="true" aria-label="Fahrenheit">°</button><button aria-pressed="false">°C</button><div>CN</div><div>50%</div><div>95° / 72°</div><div>T2</div><div>60%</div><div>-11,5° / -12°</div></weather-card></model-response>');
    const md=toWire();
    assert(md.includes('| CN | 72°F | 95°F | 50% |') && md.includes('| T2 | -12°F | -11,5°F | 60% |'));
    area.querySelector('button').textContent='°C';
    const conflict=toWire();
    assert(conflict.includes('temperature unit not verified')&&conflict.includes('95° / 72°')&&!conflict.includes('Low | High'));
  });
  test('widget-local Copy is not completion evidence; real feedback still counts',()=>{
    fixture('<model-response><weather-card style="display:block"><p>Weather</p><button aria-label="Copy response">Copy</button></weather-card></model-response>');
    const model=api.responses()[0];
    assert(api.completion(model)==='unknown'&&api.markdownState(toWire())==='widget-only');
    model.insertAdjacentHTML('beforeend','<p>Some prose.</p><response-footer><button aria-label="Good response">Like</button></response-footer>');
    assert(api.completion(model)==='finished'&&api.markdownState(toWire())==='plain');
  });
  test('Markdown readiness distinguishes partial or ambiguous frames from complete messages',()=>{
    const begin='<!-- GEMINI_EDIT_MD_BEGIN -->',end='<!-- GEMINI_EDIT_MD_END -->';
    const text=['~~~ markdown',begin,'Body',end,'~~~'].join('\n');
    assert(api.markdownState(text)==='complete');
    assert(api.markdownState('Ordinary answer')==='plain');
    for(const partial of [text.replace(end,''),text.replace(begin,''),text.replace('Body',''),text.replace(end,begin),text.slice(0,-2),text+'\n'+text]){
      assert(api.markdownState(partial)==='partial');
    }
  });
  test('a partial sibling source beside a finished widget stays pending until the entire source arrives',()=>{
    fixture('<model-response><div class="presented-response-container"><weather-card style="display:block"><p>Weather: 32°C</p></weather-card></div><gemini-shell><div class="code-view"><div>&lt;!-- GEMINI_EDIT_MD_BEGIN --&gt;</div><div>First detail</div></div></gemini-shell><response-footer><button aria-label="Good response">Like</button></response-footer></model-response>');
    assert(api.completion(api.responses()[0])==='finished');
    assert(api.markdownState(toWire())==='partial');
    area.querySelector('.code-view').insertAdjacentHTML('beforeend','<div>Last detail</div><div>&lt;!-- GEMINI_EDIT_MD_END --&gt;</div>');
    const md=toWire();
    assert(api.markdownState(md)==='complete' && md.includes('Weather: 32°C') && md.includes('First detail\nLast detail'));
  });
  test('a sibling shell contributes a nested weather card but not unrelated text',()=>{
    fixture('<model-response><gemini-side><p>Unrelated</p><weather-card style="display:block"><p>Weather: 32°C</p></weather-card></gemini-side><message-content><pre>&lt;!-- GEMINI_EDIT_MD_BEGIN --&gt;\nMain answer\n&lt;!-- GEMINI_EDIT_MD_END --&gt;</pre></message-content></model-response>');
    const md=toWire();
    assert(api.markdownState(md)==='complete' && md.includes('Weather: 32°C') && md.includes('Main answer') && !md.includes('Unrelated'));
    assert(md.split('Weather: 32°C').length===2);
  });
  test('a numerical weather meter is not generation progress; indeterminate, busy and tool meters still are',()=>{
    fixture('<model-response><message-content><weather-card style="display:block"><div role="progressbar" aria-valuenow="60">60%</div></weather-card></message-content><response-footer><button aria-label="Good response">Like</button></response-footer></model-response>');
    const model=api.responses()[0], bar=area.querySelector('[role="progressbar"]');
    assert(api.completion(model)==='finished');
    bar.setAttribute('aria-busy','true');
    assert(api.completion(model)==='streaming');
    bar.removeAttribute('aria-busy');
    bar.removeAttribute('aria-valuenow');
    assert(api.completion(model)==='streaming');
    bar.setAttribute('aria-valuenow','60');
    model.insertAdjacentHTML('beforeend','<research-report><div role="progressbar" aria-valuenow="25">25%</div></research-report>');
    assert(api.completion(model)==='streaming');
  });
  test('CSS block code lines stay separate while inline tokens and literal line breaks stay intact',()=>{
    fixture('<model-response><message-content><pre><code class="language-sv"><span style="display:block">// FIXME</span><span style="display:block">  <span>assign</span> <span>valid</span> = a;</span>\n<span style="display:block">endmodule</span></code></pre></message-content></model-response>');
    const expected='// FIXME\n  assign valid = a;\nendmodule';
    assert(GeminiEditReplyFormat.codeSource(area.querySelector('pre')).text===expected && toWire().includes(expected));
  });
  test('custom source using CSS block lines and a Copy action retains marker boundaries',()=>{
    fixture('<model-response><message-content><div class="custom-code"><button>Copy</button><span style="display:block">&lt;!-- GEMINI_EDIT_MD_BEGIN --&gt;</span><span style="display:block">Content</span><span style="display:block">&lt;!-- GEMINI_EDIT_MD_END --&gt;</span></div></message-content></model-response>');
    const md=toWire();
    assert(api.markdownState(md)==='complete' && md.includes('\nContent\n') && !md.includes('Copy'));
  });
  test('formatted paragraphs beside marker lines keep their original link destinations',()=>{
    fixture('<model-response><div class="presented-response-container"><p>From <a href="https://example.com/support?a=b">source link</a>.</p><p>&lt;!-- GEMINI_EDIT_MD_BEGIN --&gt;</p><p>Body</p><p>&lt;!-- GEMINI_EDIT_MD_END --&gt;</p><p>End.</p></div></model-response>');
    const md=toWire();
    assert(api.markdownState(md)==='complete' && md.startsWith('From [source link](<https://example.com/support?a=b>).') && md.endsWith('End.'));
  });
  test('a partial source inside an unfamiliar pre/code shell does not become inline prose',()=>{
    fixture('<model-response><message-content><weather-card style="display:block"><p>Weather: 32°C</p></weather-card></message-content><gemini-shell><pre><code>&lt;!-- GEMINI_EDIT_MD_BEGIN --&gt;\nFirst detail</code></pre></gemini-shell></model-response>');
    assert(api.markdownState(toWire())==='partial');
    area.querySelector('code').append('\nLate detail\n<!-- GEMINI_EDIT_MD_END -->');
    const md=toWire();
    assert(api.markdownState(md)==='complete' && md.includes('First detail\nLate detail'));
  });
  test('a hidden marker cannot promote an unrelated visible sibling to the answer',()=>{
    fixture('<model-response><message-content><weather-card style="display:block"><p>Weather: 32°C</p></weather-card></message-content><gemini-shell><div><p>Unrelated</p><code aria-hidden="true">&lt;!-- GEMINI_EDIT_MD_BEGIN --&gt;\nHidden</code></div></gemini-shell></model-response>');
    const md=toWire();
    assert(api.markdownState(md)==='widget-only' && !md.includes('Unrelated') && !md.includes('Hidden'));
  });
  document.getElementById('test-results').textContent=JSON.stringify({results});
})();
