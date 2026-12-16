'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {secretFindings,isSensitivePath}=require('./security');
const {MAX_CONTEXT}=require('./model');

function setting(ws,name,fallback=true){
  return ws?.getConfiguration?.('geminiEdit')?.get?.(name,fallback) ?? fallback;
}

function describe(text){
  const symbols=new Set(), dependencies=new Set();
  for(const match of text.matchAll(/^[ \t]*(?:(?:export|default|public|private|async|virtual|automatic|static)\s+)*(?:module|interface|package|class|property|sequence|program|typedef\s+class|function(?:\s+automatic)?(?:\s+(?:void|int|bit|logic|string))?|task|def|fn|struct|enum|const|let|type|func)\s+([a-zA-Z_$][\w$]*)/gm)){
    symbols.add(match[1].slice(0,100));
    if(symbols.size>=96)break;
  }
  for(const match of text.matchAll(/(?:[#\x60]include\s*["<]|\bfrom\s+["']?|\bimport\s+["']?|\brequire\s*\(\s*["']|\bextends\s+)([\w$./-]+)/g)){
    dependencies.add(match[1].slice(0,180));
    if(dependencies.size>=64)break;
  }
  return {symbols:[...symbols],dependencies:[...dependencies]};
}

// Cache names and references only. File contents always come from a fresh checked read.
function createIndex(ws,security){
  const cache=new Map();
  async function inspect(row,metadataOnly=false,maxBytes=MAX_CONTEXT){
    const {uri,path:label}=row;
    if(!ws.isTrusted || isSensitivePath(label) || /(^|\/)\.|(?:secret|credential|private[-_]?key)/i.test(label))return;
    const file=security.assertFile(uri);
    if(uri.fsPath && path.relative(path.resolve(uri.fsPath),file))return;
    const doc=ws.textDocuments?.find(d=>d.uri.toString()===uri.toString());
    const stat=doc?null:await fs.stat(file);
    if(stat && (!stat.isFile() || stat.size>maxBytes))return;
    const stamp=doc?doc.version:[stat.ino,stat.ctimeMs,stat.mtimeMs,stat.size].join(':');
    const prior=cache.get(file);
    if(metadataOnly && prior && !doc && prior.stamp===stamp)return prior.info;
    const text=doc?doc.getText():await fs.readFile(file,'utf8');
    if(!ws.isTrusted || file!==security.assertFile(uri) || !text.trim() || Buffer.byteLength(text)>maxBytes ||
       /[\0\uFFFD]/.test(text) || secretFindings(text).length)return;
    if(!metadataOnly)return text;
    const info=describe(text);
    if(!doc)cache.set(file,{stamp,info});
    if(cache.size>600)cache.delete(cache.keys().next().value);
    return info;
  }

  async function rank(rows,instruction,smart,seeds=[]){
    const words=new Set(instruction.toLowerCase().match(/[a-z_$][\w$]{2,}/g)||[]);
    const refsFromEditor=new Set();
    for(const text of seeds){
      for(const d of describe(text).dependencies)refsFromEditor.add(path.parse(d).name.toLowerCase());
      for(const name of (text.slice(0,64000).match(/[a-zA-Z_$][\w$]{3,}/g)||[]))refsFromEditor.add(name.toLowerCase());
    }
    const stop=new Set(['module','class','property','function','code','project','test','file','the','and','from','for','this','with','that','var','let','const','end','return','input','output','logic','wire']);
    const indexed=[];
    const meaningful=(word,set)=>!stop.has(word.toLowerCase()) && set.has(word.toLowerCase());
    for(let i=0;i<Math.min(400,rows.length);i+=8){
      const batch=rows.slice(i,i+8);
      const info=await Promise.all(batch.map(row=>inspect(row,true).catch(()=>null)));
      batch.forEach((row,j)=>{
        if(!info[j])return;
        const {symbols,dependencies}=info[j];
        const names=[path.parse(row.path).name,...symbols];
        const hit=names.some(n=>meaningful(n,words)) || instruction.toLowerCase().includes(path.basename(row.path).toLowerCase());
        const related=names.some(n=>meaningful(n,refsFromEditor));
        if(smart && hit)row.score+=150;
        if(smart && related)row.score+=100;
        indexed.push({...row,symbols,dependencies,related:hit||related});
      });
    }
    indexed.sort((a,b)=>b.score-a.score || a.path.localeCompare(b.path));
    if(smart){
      const refs=new Set(indexed.filter(row=>row.related).slice(0,5).flatMap(r=>r.dependencies.map(d=>path.parse(d).name.toLowerCase())));
      for(const row of indexed){
        if(refs.has(path.parse(row.path).name.toLowerCase()) || row.symbols.some(s=>refs.has(s.toLowerCase()))){row.score+=65;row.related=true;}
      }
      indexed.sort((a,b)=>b.score-a.score || a.path.localeCompare(b.path));
    }
    return indexed;
  }
  return {rank,read:row=>inspect(row),readForRange:row=>inspect(row,false,2*1024*1024),clear:()=>cache.clear(),size:()=>cache.size};
}
module.exports={setting,describe,createIndex};
