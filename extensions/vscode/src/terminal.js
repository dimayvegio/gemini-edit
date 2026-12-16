'use strict';
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {randomUUID}=require('node:crypto');
const run=promisify(execFile);

async function git(cwd,args,signal){
  const env={...process.env,GIT_TERMINAL_PROMPT:'0',GIT_PAGER:'cat'};
  // Use the selected working tree and its index even when Code was launched by Git.
  for(const key of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR','GIT_OBJECT_DIRECTORY','GIT_ALTERNATE_OBJECT_DIRECTORIES','GIT_PREFIX'])delete env[key];
  const {stdout}=await run('git',args,{cwd,windowsHide:true,shell:false,signal,
    timeout:args[0]==='commit'?120000:20000,maxBuffer:4*1024*1024,
    env});
  return stdout;
}

async function snapshot(cwd,signal){
  if((await git(cwd,['rev-parse','--show-prefix'],signal)).trim())throw Error('Open the Git repository root as a workspace folder to review the full index.');
  const status=await git(cwd,['status','--porcelain=v2','--branch','--untracked-files=no'],signal);
  const head=status.split('\n').filter(line=>/^# branch\.(oid|head) /.test(line)).join('\n');
  const diff=await git(cwd,['diff','--cached','--no-ext-diff','--no-textconv','--no-color','--full-index','--no-renames','--'],signal);
  if(!diff)throw Error('No staged changes. Stage the files you want in Source Control first.');
  return {head,diff};
}

async function commitReviewed(cwd,review,message,signal,checkWorkspace){
  if(!message.trim() || /[\0\r\n]/.test(message))throw Error('Enter a single-line commit message.');
  const current=await snapshot(cwd,signal);
  if(review.head!==current.head || review.diff!==current.diff)throw Error('Branch or staged changes changed. Review the staged diff again.');
  checkWorkspace();
  return git(cwd,['commit','-m',message.trim()],signal);
}

function createTerminalActions(vscode,context,promptViews,changes){
  let busy=false;
  async function folder(){
    const folders=vscode.workspace.workspaceFolders?.filter(f=>f.uri.scheme==='file');
    if(!vscode.workspace.isTrusted || !folders?.length)throw Error('Open a trusted local workspace first.');
    if(folders.length===1)return folders[0];
    return (await vscode.window.showQuickPick(folders.map(f=>({label:f.name,description:f.uri.fsPath,folder:f})),{title:'Choose a workspace folder'}))?.folder;
  }
  async function open(){
    const selected=await folder();
    if(selected)require('./agent-workspace').trackTerminal(vscode.window.createTerminal({name:'Gemini Edit',cwd:selected.uri})).show();
  }
  async function commit(){
    if(busy)throw Error('Finish the current Git review first.');
    busy=true;
    let uri;
    try{
      const selected=await folder();
      if(!selected)return;
      const cwd=selected.uri.fsPath;
      const review=await snapshot(cwd);
      uri=vscode.Uri.from({scheme:'gemini-edit',path:'/git/staged.diff',query:'id='+randomUUID()});
      promptViews.set(uri.toString(),review.diff);
      const doc=await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(doc,{preview:true});
      const next=await vscode.window.showInformationMessage('Review staged changes in '+selected.name+'. Unstaged work is excluded.','Enter commit message');
      if(!next || doc.isClosed)return;
      const message=(await vscode.window.showInputBox({title:'Git commit · '+selected.name,prompt:'Commit message for the reviewed staged changes',ignoreFocusOut:true}))?.trim();
      if(!message)return;
      const branch=review.head.split('# branch.head ')[1]||'unknown';
      const ok=await vscode.window.showWarningMessage('Commit staged changes locally?',{
        modal:true,detail:cwd+'\nBranch: '+branch+'\n\n'+message+'\n\nGit hooks may run. No push will be requested.'
      },'Commit staged');
      if(ok!=='Commit staged')return;
      const write=new vscode.EventEmitter(),exit=new vscode.EventEmitter();
      const controller=new AbortController();
      const print=text=>write.fire(String(text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g,'').replace(/\n/g,'\r\n'));
      await new Promise((resolve,reject)=>{
        let started=false;
        const pty={
          onDidWrite:write.event,onDidClose:exit.event,
          close(){controller.abort();if(!started)resolve();},
          async open(){
            if(started || controller.signal.aborted)return;
            started=true;
            print('Git commit · '+cwd+'\nChecking the reviewed index…\n');
            try{
              const output=await commitReviewed(cwd,review,message,controller.signal,()=>{
                if(!vscode.workspace.isTrusted || !vscode.workspace.workspaceFolders?.some(f=>f.uri.toString()===selected.uri.toString()))throw Error('The workspace changed. Review again.');
              });
              print(output+'\n');
              void vscode.window.showInformationMessage('Gemini Edit: Local commit created.');
              exit.fire(0);
              resolve();
            }catch(error){
              print((error.stderr||error.message)+'\n');
              exit.fire(1);
              reject(error);
            }
          }
        };
        const terminal=vscode.window.createTerminal({name:'Gemini Edit · Git commit',pty});
        context.subscriptions.push(terminal,write,exit);
        terminal.show();
      });
    }finally{
      busy=false;
      if(uri){promptViews.delete(uri.toString());changes.fire(uri);}
    }
  }
  return {open,commit};
}
module.exports={createTerminalActions,snapshot,commitReviewed};
