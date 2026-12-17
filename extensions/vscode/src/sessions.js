'use strict';
const {randomUUID}=require('node:crypto');
const MAX_SESSIONS=30;
const isId=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
function route(value){try{const u=new URL(value);return u.origin==='https://gemini.google.com'&&!u.username&&!u.password&&u.searchParams.getAll('authuser').every(id=>id===/^\/u\/(\d+)\//.exec(u.pathname)?.[1])&&/^\/(?:u\/\d+\/)?app\/[A-Za-z0-9_-]{1,128}\/?$/.test(u.pathname)?u.origin+u.pathname.replace(/\/$/,''):null;}catch{return null;}}
function createSessions(){
  const items=new Map();let active=null;
  function create(){if(items.size>=MAX_SESSIONS)throw Error('Delete a chat first (maximum 30 local chats).');const id=randomUUID();items.set(id,{id,title:'New chat',url:null,uncertain:false});active=id;return items.get(id);}
  function get(id=active){const item=items.get(id);if(!item)throw Error('Chat no longer exists.');return item;}
  function select(id){get(id);active=id;}
  function rename(id,title,manual=true){const text=String(title||'').replace(/\s+/g,' ').trim().slice(0,100);if(!text)throw Error('Enter a chat name.');get(id).title=text;if(manual)get(id).titleSource="local";}
  function sync(jobs){for(const job of jobs.values()){const item=items.get(job.sessionId);if(!item||!['chat','agent'].includes(job.kind))continue;const url=route(job.conversationUrl);if(url){if(!item.url||item.url===url){item.url=url;item.uncertain=false;if(job.status==='completed'&&!job.local)item.anchor=job.id;}else item.uncertain=true;}else if(['cancelled','failed','stale'].includes(job.status)&&job.delivery&&!['not-sent'].includes(job.send?.state)){// The website may have accepted a manual or uncertain send.
      if(!item.url)item.uncertain=true;
    }}}
  function titleFrom(id,instruction){const item=get(id);if(item.title==='New chat')rename(id,String(instruction).replace(/\s+/g,' ').trim().slice(0,54)||'Chat',false);}
  function titleRequests(){
    return [...items.values()].filter(item=>item.url && !item.uncertain && !item.titleSource)
      .map(({id,url})=>({id,url}));
  }
  function applyGeminiTitle(id,url,title){
    const item=items.get(id);
    if(!item || item.titleSource || item.uncertain || !url || item.url!==url || route(url)!==url)return false;
    if(typeof title!=='string' || !title.trim() || title.length>256 || /[\x00-\x1f\x7f]/.test(title))return false;
    item.title=title.trim();
    item.titleSource='gemini';
    return true;
  }
  function remove(id){get(id);items.delete(id);if(active===id){active=[...items.keys()].at(-1)||null;if(!active)create();}}
  function reset(id=active){const previous=get(id),replacement={id:randomUUID(),title:previous.title,url:null,uncertain:false};items.delete(id);items.set(replacement.id,replacement);if(active===id)active=replacement.id;return replacement;}
  function list(jobs){return [...items.values()].reverse().map(item=>{let active=false,hasJobs=false;for(const j of jobs.values()){if(j.sessionId!==item.id)continue;if(['chat','agent'].includes(j.kind))hasJobs=true;if(['pending','delivered','tool-confirm'].includes(j.status))active=true;}return {id:item.id,title:item.title,uncertain:item.uncertain,tasks:item.tasks===true,started:Boolean(item.url||item.uncertain||hasJobs),active};});}
  function snapshot(){return {active,items:[...items.values()].map(item=>({...item}))};}
  function restore(saved){
    items.clear();
    for(const {id,title,url,uncertain,titleSource,tasks,anchor} of saved.items)
      items.set(id,{id,title,url,...(isId(anchor)?{anchor}:{}),...(typeof tasks==='boolean'?{tasks}:{}),uncertain:!!uncertain,...(['local','gemini'].includes(titleSource)?{titleSource}:{})});
    select(saved.active);
  }
  create();return {titleRequests,applyGeminiTitle,snapshot,restore,create,get,select,rename,sync,titleFrom,remove,reset,list,get active(){return active;}};
}
module.exports={createSessions,route,isId};
