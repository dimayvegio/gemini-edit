'use strict';
const fs=require('node:fs');
const {secretFindings}=require('./security');
const {MAX_FILE}=require('./conversation');

const LIMIT=2000;
const EXCLUDE='**/{.git,.ssh,.aws,.gnupg,.kube,.vscode,node_modules,vendor,dist,build,.venv,.next,coverage,target,out}/**';

async function searchWorkspace(vscode,security,query,token,report){
  const needle=query.trim().toLowerCase();
  if(!needle)return [];
  if(!vscode.workspace.isTrusted)throw Error('Open a trusted local workspace to search.');
  const files=await vscode.workspace.findFiles('**/*',EXCLUDE,LIMIT,token);
  const open=new Map(vscode.workspace.textDocuments.map(doc=>[doc.uri.toString(),doc]));
  const matches=[];
  async function scan(uri){
    if(token.isCancellationRequested || uri.scheme!=='file')return;
    let text;
    try{
      const file=security.assertFile(uri);
      const doc=open.get(uri.toString());
      if(doc)text=doc.getText();
      else {
        if(fs.statSync(file).size>MAX_FILE)return;
        text=await fs.promises.readFile(file,'utf8');
        if(security.assertFile(uri)!==file)return;
      }
    }catch{return;}
    if(Buffer.byteLength(text)>MAX_FILE || /[\0\uFFFD]/.test(text))return;
    const label=vscode.workspace.asRelativePath(uri);
    const byName=label.toLowerCase().includes(needle);
    const lines=text.split(/\r?\n/);
    const index=lines.findIndex(line=>line.toLowerCase().includes(needle));
    if((!byName && index<0)||secretFindings(text).length)return;
    let detail='Path match';
    if(index>=0){
      const line=lines[index],start=Math.max(0,line.toLowerCase().indexOf(needle)-48);
      detail='L'+(index+1)+'  '+line.slice(start,start+170).trim();
    }
    matches.push({label,uri,detail,score:(byName?2:0)+(index>=0?1:0)});
  }
  for(let i=0;i<files.length;i+=12){
    if(token.isCancellationRequested)return [];
    await Promise.all(files.slice(i,i+12).map(scan));
    report({message:Math.min(files.length,i+12)+' / '+files.length});
  }
  return matches.sort((a,b)=>b.score-a.score||a.label.localeCompare(b.label));
}

async function pickSearchResults(vscode,security,selected,max){
  if(selected.length>=max)throw Error('Remove a file before attaching more context.');
  const value=await vscode.window.showInputBox({title:'Search workspace locally',prompt:'Find text or a path in up to 2,000 files (64 KiB each). Only selected files will be attached.',placeHolder:'Symbol, file name or literal text'});
  if(!value?.trim())return;
  const found=await vscode.window.withProgress({location:vscode.ProgressLocation.Notification,title:'Searching workspace',cancellable:true},async (progress,token)=>{
    const results=await searchWorkspace(vscode,security,value,token,update=>progress.report(update));
    if(!token.isCancellationRequested)return results;
  });
  if(!found)return;
  const taken=new Set(selected.map(item=>item.uri.toString()));
  const choices=found.filter(item=>!taken.has(item.uri.toString()));
  if(!choices.length)throw Error('No additional eligible files matched. Try a shorter query or select code in the editor.');
  const result=await vscode.window.showQuickPick(choices,{canPickMany:true,matchOnDetail:true,
    title:'Attach up to '+(max-selected.length)+' whole files to this chat',placeHolder:'Filter by filename or matching line'});
  if(!result?.length)return;
  if(result.length+selected.length>max)throw Error('Choose at most '+max+' files in total.');
  return result.map(({uri,label})=>({uri,label,fromSearch:true}));
}
module.exports={searchWorkspace,pickSearchResults};
