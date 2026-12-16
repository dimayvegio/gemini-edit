'use strict';

// Retain line terminators so partial selections and final newlines round-trip.
function diffHunks(before,after) {
  if (before===after) return [];
  const lines=text=>text.match(/[^\n]*\n|[^\n]+$/g)||[];
  const a=lines(before), b=lines(after);
  let i=0,j=0,n=a.length,m=b.length,offset=0;
  while(i<n && j<m && a[i]===b[j]) { offset+=a[i++].length; j++; }
  while(n>i && m>j && a[n-1]===b[m-1]) { n--; m--; }
  const width=m-j+1, size=(n-i+1)*width;
  function block(start,x,y) {
    const removed=a.slice(x,i).join('');
    return {start,end:start+removed.length,removed,added:b.slice(y,j).join('')};
  }
  // Bound both memory and work on generated or completely rewritten files.
  if(size>2000000 || i===n || j===m) {
    const x=i,y=j;
    i=n;j=m;
    return [block(offset,x,y)];
  }
  const lengths=new Uint32Array(size),base=i*width+j;
  const at=(x,y)=>x*width+y-base;
  for(let x=n-1;x>=i;x--)for(let y=m-1;y>=j;y--){
    const p=at(x,y);
    lengths[p]=a[x]===b[y]?1+lengths[p+width+1]:Math.max(lengths[p+1],lengths[p+width]);
  }
  const hunks=[];
  while(i<n || j<m){
    if(i<n && j<m && a[i]===b[j]) {offset+=a[i++].length;j++;continue;}
    const x=i,y=j,start=offset;
    while((i<n || j<m) && !(i<n && j<m && a[i]===b[j])){
      if(j===m || (i<n && lengths[at(i+1,j)]>=lengths[at(i,j+1)]))offset+=a[i++].length;
      else j++;
    }
    hunks.push(block(start,x,y));
  }
  return hunks;
}

function combine(before,hunks,kept) {
  let cursor=0,result='';
  for(const [index,h] of hunks.entries()){
    if(!kept.has(index))continue;
    result+=before.slice(cursor,h.start)+h.added;
    cursor=h.end;
  }
  return result+before.slice(cursor);
}
function computeLiveHunks(before,hunks,states,baseOffset=0) {
  let cursor=0,out='';
  const liveHunks=[];
  for(let i=0;i<hunks.length;i++){
    const h=hunks[i];
    out+=before.slice(cursor,h.start);
    const state=states?.[i]||'pending';
    const piece=state==='reverted'?h.removed:h.added;
    const liveStart=out.length;
    out+=piece;
    const liveEnd=out.length;
    if(state==='pending'){
      liveHunks.push({index:i,start:baseOffset+liveStart,end:baseOffset+liveEnd,removed:h.removed,added:h.added});
    }
    cursor=h.end;
  }
  out+=before.slice(cursor);
  return {text:out,liveHunks};
}
module.exports={diffHunks,combine,computeLiveHunks};
