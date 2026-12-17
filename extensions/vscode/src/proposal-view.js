'use strict';
const {diffHunks}=require('./hunks');
const {replacementDocument}=require('./model');
const cache=new WeakMap();

function proposalView(job){
  const item={id:job.id,newFile:!!job.newFile,filename:job.filename+(job.selectionOnly?' · L'+job.lines:''),
    status:job.restored?'restored':job.status,partial:job.partialReview===true};
  if(!job.proposal||typeof job.fullText!=='string')return item;
  if(!cache.has(job)){
    const start=Number.isInteger(job.start)?job.start:0;
    const end=Number.isInteger(job.end)?job.end:job.fullText.length;
    const before=job.fullText.slice(start,end);
    const full=job.appliedText??replacementDocument({...job,start,end},job.proposal.text);
    const after=full.slice(start,full.length-(job.fullText.length-end));
    const changes=diffHunks(before,after);
    const rows=[];
    let plus=0,minus=0,chars=0,truncated=false;
    for(const h of changes){
      for(const [sign,text] of [['-',h.removed],['+',h.added]]){
        if(!text)continue;
        const lines=text.replace(/\r?\n$/,'').split(/\r?\n/);
        if(sign==='+')plus+=lines.length;else minus+=lines.length;
        for(const line of lines){
          chars+=line.length;
          if(rows.length>=160||chars>16000){truncated=true;break;}
          rows.push({sign,line});
        }
      }
    }
    cache.set(job,{rows,plus,minus,truncated});
  }
  const cached=cache.get(job);
  if(job.status==='review')return {...item,...cached};
  return {...item,plus:cached.plus,minus:cached.minus};
}
module.exports={proposalView};
