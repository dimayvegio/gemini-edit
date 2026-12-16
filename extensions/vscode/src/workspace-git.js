'use strict';
const {execFile}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {isSensitivePath,secretFindings,assertWorkspacePath}=require('./security');

function git(cwd,args,input){
  const env={...process.env,GIT_TERMINAL_PROMPT:'0',GIT_PAGER:'cat'};
  for(const key of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR','GIT_OBJECT_DIRECTORY','GIT_ALTERNATE_OBJECT_DIRECTORIES','GIT_PREFIX'])delete env[key];
  return new Promise((resolve,reject)=>{
    const proc=execFile('git',['--no-optional-locks',...(input===undefined?['--literal-pathspecs']:[]),'-c','core.fsmonitor=false',...args],
      {cwd,env,windowsHide:true,timeout:15000,maxBuffer:4*1024*1024},(err,out,stderr)=>{
        if(err && !(input!==undefined && err.code===1))reject(Object.assign(err,{stderr}));
        else resolve(out);
      });
    proc.stdin.on('error',()=>{}); // Early exit is reported by execFile.
    proc.stdin.end(input);
  });
}

// Check even tracked files. Let Git interpret nested rules, escapes, brackets,
// directory-only patterns, negation, and the repository's own exclude file.
async function ignoredFiles(root,names){
  if(!names.length)return new Set();
  const input=names.join('\0')+'\0';
  const check=prefix=>git(root,[...prefix,'check-ignore','--no-index','-z','--stdin'],input);
  let out;
  try { out=await check([]); }
  catch(err){
    if(err.code!==128 || !/not a git repository/i.test(err.stderr||''))throw Error('Cannot verify Git exclusions for the project ZIP. Check Git and the workspace.');
    // A plain folder can also contain .gitignore. Keep Git metadata outside it.
    const temp=await fs.promises.mkdtemp(path.join(os.tmpdir(),'gemini-ignore-'));
    try{
      await git(temp,['init','--bare','--quiet']);
      out=await check(['--git-dir='+temp,'--work-tree='+root]);
    }finally{await fs.promises.rm(temp,{recursive:true,force:true});}
  }
  return new Set(out.split('\0').filter(Boolean));
}

function eligible(root,name,ignored){
  if(!name || /[\x00-\x1f\\\uFFFD]|(^|\/)\.|(?:secret|credential|private[-_]?key)/i.test(name) ||
     path.isAbsolute(name) || isSensitivePath(name) || ignored.has(name) || secretFindings(name).length)return false;
  try{
    const file=path.resolve(root,name);
    const stat=fs.lstatSync(file,{throwIfNoEntry:false});
    if(stat && (!stat.isFile() || stat.isSymbolicLink()))return false;
    const canonical=assertWorkspacePath(root,file,stat?{}:{create:true,nested:true});
    return !path.relative(path.join(fs.realpathSync(root),name),canonical);
  }catch{return false;}
}

// Restrict every query to literal, individually approved paths. Never ask Git
// for an unrestricted diff, even when the workspace is below the repo root.
async function workspaceGit(cwd,action,requested='',ignored=new Set(),run=git){
  const list=async args=>(await run(cwd,[...args,'--','.'])).split('\0').filter(Boolean);
  const names=new Set(await list(['ls-files',...(action==='log'?['--cached']:['--others','--exclude-standard']),'-z']));
  if(action!=='log'){
    for(const flags of [[],['--cached']]){
      const changed=await list(['diff',...flags,'--relative','--name-only','--no-renames','--no-ext-diff','--no-textconv','-z']);
      for(const file of changed)names.add(file);
    }
  }
  const batches=[];
  let length=0;
  for(const file of names){
    if(requested && file!==requested && !file.startsWith(requested.replace(/\/$/,'')+'/'))continue;
    if(!eligible(cwd,file,ignored))continue;
    if(!batches.length || length+file.length>16000){batches.push([]);length=0;}
    batches.at(-1).push(file);
    length+=file.length+4;
  }
  if(!batches.length)return '';
  const query=async args=>{
    const chunks=[];
    let bytes=0;
    for(const paths of batches){
      const text=await run(cwd,[...args,'--',...paths]);
      if(text)chunks.push(text);
      bytes+=Buffer.byteLength(text);
      if(bytes>512*1024){chunks.push('... (truncated)');break;}
    }
    return chunks.join('\n').split('\n').map(line=>
      secretFindings(line).length || secretFindings(line.replace(/^[+-]/,'')).length
        ? '[redacted: possible secret]' : line).join('\n').trim();
  };
  if(action==='status')return query(['status','--short','--no-renames','--untracked-files=all']);
  if(action==='log'){
    const lines=await query(['log','-n','10','--format=%ct %h %s']);
    return [...new Set(lines.split('\n'))].sort((a,b)=>parseInt(b)-parseInt(a)).slice(0,10).map(line=>line.replace(/^\d+ /,'')).join('\n');
  }
  const flags=['--relative','--no-renames','--no-ext-diff','--no-textconv','--no-color'];
  const unstaged=await query(['diff',...flags]);
  const staged=await query(['diff','--cached',...flags]);
  if(action==='review')return [staged,unstaged].filter(Boolean).join('\n');
  const other=await query(['ls-files','--others','--exclude-standard']);
  return ['=== Unstaged ===\n'+(unstaged||'(none)'),'=== Staged ===\n'+(staged||'(none)'),'=== Untracked ===\n'+(other||'(none)')].join('\n\n');
}
module.exports={workspaceGit,ignoredFiles};
