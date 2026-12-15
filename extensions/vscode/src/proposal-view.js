'use strict';
const {diffHunks}=require('./hunks');
const {replacementDocument}=require('./model');
const cache=new WeakMap();

function proposalView(job){
  const item={id:job.id,newFile:!!job.newFile,filename:job.filename+(job.selectionOnly?' · L'+job.lines:''),
    status:job.restored?'restored':job.status,partial:job.partialReview===true};
  if(job.status!=='review'||!job.proposal)return item;
  if(!cache.has(job)){
    const before=job.fullText.slice(job.start,job.end);
    const full=replacementDocument(job,job.proposal.text);
    const after=full.slice(job.start,full.length-(job.fullText.length-job.end));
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
  return {...item,...cache.get(job)};
}
module.exports={proposalView};
