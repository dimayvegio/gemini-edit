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
  document.getElementById('test-results').textContent=JSON.stringify({results});
})();
