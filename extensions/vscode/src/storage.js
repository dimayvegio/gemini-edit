'use strict';
const {createHash,createCipheriv,createDecipheriv,randomBytes}=require('node:crypto');
const {route,isId}=require('./sessions');
const {isConversation}=require('./conversation');

const HISTORY='chatHistory.v1';
const MAX_TURNS=100;
function archiveTurn(job){
  const {id,sessionId,kind,instruction,requestedTool,requestedModel,createdAt,status,reply}=job;
  return {id,sessionId,kind,instruction,requestedTool,requestedModel,createdAt,status,reply,
    contextLabels:job.contextLabels,filename:job.filename,archived:true,hadDiff:!!job.childIds?.length||job.hadDiff===true,
    interrupted:job.interrupted===true,prompt:'',targets:[],childIds:[],delivery:null};
}
function snapshot(sessions,jobs,deletions=[]){
  const chats=sessions.snapshot();
  const byId=new Map(chats.items.map(item=>[item.id,item]));
  const turns=[];
  for(const job of jobs.values()){
    const chat=byId.get(job.sessionId);
    if(!chat||!isConversation(job))continue;
    const {id,sessionId,kind,instruction,requestedTool,requestedModel,createdAt}=job;
    const interrupted=['pending','delivered','tool-confirm'].includes(job.status);
    if(interrupted && job.delivery && !chat.url && job.send?.state!=='not-sent'){
      // Only /reconnect can set observedUrl, after matching the exact posted request.
      const observed=job.delivery.observedUrl;
      if(observed && route(observed)===observed && ['sent','attempted','uncertain'].includes(job.send?.state)
        && job.delivery.url?.replace(/\/$/,'')===observed.slice(0,observed.lastIndexOf('/'))
        && !chats.items.some(other=>other.url===observed)){
        chat.url=observed;
        chat.anchor=job.id;
        chat.uncertain=false;
      }else chat.uncertain=true;
    }
    turns.push({contextLabels:job.contextLabels,id,sessionId,kind,instruction,requestedTool,requestedModel,createdAt,
      status:interrupted?'cancelled':job.status,reply:job.reply||'',
      interrupted:interrupted||job.interrupted===true,
      hadDiff:!!job.childIds?.length||job.hadDiff===true});
  }
  return {chats,turns,deletions:deletions.map(item=>({...item}))};
}
function restore(data,sessions,bridge){
  if(!data)return;
  const {chats,turns}=data;
  if(!Array.isArray(chats?.items)||!chats.items.length||chats.items.length>30||
     !Array.isArray(turns)||turns.length>MAX_TURNS+20)throw Error('Invalid chat history.');
  const ids=new Set(),urls=new Set();
  for(const item of chats.items){
    if(!isId(item.id)||ids.has(item.id)||typeof item.title!=='string'||item.title.length>(item.titleSource==='gemini'?256:100)||
       (item.url!==null&&(!item.url||route(item.url)!==item.url||urls.has(item.url))))throw Error('Invalid chat route.');
    ids.add(item.id);
    if(item.url)urls.add(item.url);
  }
  if(!ids.has(chats.active))throw Error('Invalid active chat.');
  const jobs=new Map();
  for(const turn of turns){
    if(!isId(turn.id)||jobs.has(turn.id)||!ids.has(turn.sessionId)||!isConversation(turn)||
       !['completed','cancelled','failed','stale'].includes(turn.status)||
       typeof turn.instruction!=='string'||typeof turn.reply!=='string')throw Error('Invalid saved turn.');
    const {id,kind,instruction,sessionId,status,reply,requestedTool,requestedModel,createdAt,interrupted,hadDiff}=turn;
    const contextLabels=Array.isArray(turn.contextLabels)?turn.contextLabels.filter(label=>typeof label==="string"&&label.length<=4200).slice(0,5):[];
    jobs.set(id,{id,kind,contextLabels,instruction,sessionId,status,reply,requestedTool,requestedModel,createdAt,interrupted,hadDiff,
      archived:true,filename:kind==='chat'?'Chat':'Multi-file agent',prompt:'',targets:[],childIds:[],delivery:null,
      error:interrupted?'Interrupted by restart. Check Gemini before sending again.':hadDiff?'Previous diffs expired. Check your files before requesting new edits.':''});
  }
  const interrupted=[];
  if(Array.isArray(data.deletions)){
    for(const item of data.deletions.slice(0,30)){
      if(!item || !isId(item.id) || !isId(item.sessionId) || !item.url || route(item.url)!==item.url ||
        (item.anchor && !isId(item.anchor)) || !Number.isSafeInteger(item.createdAt) || ids.has(item.sessionId) ||
        urls.has(item.url) || bridge.remoteDeletions.some(x=>x.id===item.id||x.url===item.url))continue;
      // An interrupted confirmation is never replayed, even after a browser restart.
      if(item.claimed || Date.now()-item.createdAt>86400000 || item.createdAt>Date.now()){
        interrupted.push(item.url);
        continue;
      }
      bridge.remoteDeletions.push({...item});
    }
  }
  // Older snapshots lack titleSource. Keep custom names distinct from the first prompt.
  sessions.restore({...chats,items:chats.items.map(item=>{
    if(item.url && !item.anchor){
      const previous=turns.filter(turn=>turn.sessionId===item.id && turn.status==='completed').at(-1);
      if(previous)item={...item,anchor:previous.id};
    }
    if(item.titleSource || !item.url || item.title==='New chat')return item;
    const first=turns.find(turn=>turn.sessionId===item.id);
    if(first && item.title!==first.instruction.replace(/\s+/g,' ').trim().slice(0,54))
      return {...item,titleSource:'local'};
    return item;
  })});
  for(const item of chats.items)if(item.url)bridge.sessionRoutes.set(item.id,item.url);
  for(const [id,job] of jobs)bridge.jobs.set(id,job);
  return interrupted;
}

async function openStorage(context,report){
  if(!context.storageUri)return null;
  const scope=createHash('sha256').update(context.storageUri.toString()).digest('hex');
  const {secrets,workspaceState}=context;
  const pairing='pair.v2.'+scope,keyName='history.v1.'+scope;
  const pair=JSON.parse(await secrets.get(pairing)||'null');
  const owner=token=>token?createHash('sha256').update(token).digest('hex'):null;
  let deletionOwner=owner(pair?.token);
  let data=null,key,disabled=false;
  try{
    const saved=workspaceState.get(HISTORY);
    const secret=await secrets.get(keyName);
    if(saved&&!secret)throw Error('Missing history key.');
    key=secret?Buffer.from(secret,'base64'):randomBytes(32);
    if(!secret)await secrets.store(keyName,key.toString('base64'));
    if(saved){
      const bytes=Buffer.from(saved,'base64');
      const cipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
      cipher.setAuthTag(bytes.subarray(12,28));
      data=JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString());
      // Legacy histories have no owner tag. Never resume a deletion after unpairing.
      if(data?.deletions?.length && (!deletionOwner ||
        (data.deletionOwner!==undefined && data.deletionOwner!==deletionOwner)))data.deletions=[];
    }
  }catch{
    disabled=true;
    report(Error('Cannot unlock chat history. Saved data is unchanged. New chats are temporary.'));
  }
  let pending=Promise.resolve(),last,revision,metadata;
  return {
    pair,data,available:!disabled,
    async remember(token,port,preferred){
      await secrets.store(pairing,JSON.stringify({token,port,preferred}));
      deletionOwner=owner(token);
    },
    async forget(){
      deletionOwner=null;
      await secrets.delete(pairing);
    },
    async revoke(sessions,jobs,version){
      try{
        this.save(sessions,jobs,version,[],true);
        await this.flush();
      }finally{
        await this.forget();
      }
    },
    save(sessions,jobs,version,deletions=[],force=false){
      if(disabled)return;
      const current=JSON.stringify(sessions.snapshot());
      if(!force&&version!==undefined&&revision===version&&metadata===current)return;
      revision=version;
      metadata=current;
      const state=snapshot(sessions,jobs,deletions);
      if(deletions.length)state.deletionOwner=deletionOwner;
      const json=JSON.stringify(state);
      if(!force&&json===last)return;
      last=json;
      pending=pending.then(async()=>{
        const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
        const body=Buffer.concat([cipher.update(json,'utf8'),cipher.final()]);
        await workspaceState.update(HISTORY,Buffer.concat([iv,cipher.getAuthTag(),body]).toString('base64'));
        return true;
      }).catch(error=>{last=revision=undefined;report(error);});
    },
    flush:()=>disabled?Promise.resolve(false):pending
  };
}
module.exports={openStorage,snapshot,restore,archiveTurn,MAX_TURNS};
