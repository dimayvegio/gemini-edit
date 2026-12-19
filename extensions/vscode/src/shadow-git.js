'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {execFile}=require('node:child_process');
const {randomBytes,createHash,createCipheriv,createDecipheriv}=require('node:crypto');
const {isId}=require('./sessions');
const LIMIT=64*1024*1024;
const inside=(root,file)=>{
  const rel=path.relative(root,file);
  return !path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep);
};

function resolveGitBin(workspace){
  const raw=workspace?.getConfiguration?.('git')?.get?.('path');
  if(typeof raw==='string'&&raw.trim())return raw.trim();
  if(Array.isArray(raw)){
    const found=raw.find(item=>typeof item==='string'&&item.trim());
    if(found)return found.trim();
  }
  return 'git';
}
// Each ref names a single authenticated, encrypted Git blob. No worktree,
// index, remote, parent history, file filters or inherited Git environment.
async function openShadow(context,workspace){
  if(!workspace.isTrusted || context.storageUri?.scheme!=='file' || !context.secrets ||
     !workspace.workspaceFolders?.length || workspace.workspaceFolders.some(f=>f.uri.scheme!=='file'))return;
  const base=context.storageUri.fsPath;
  if(workspace.workspaceFolders.some(f=>inside(f.uri.fsPath,base)))throw Error('Checkpoint storage overlaps the workspace.');
  await fs.mkdir(base,{recursive:true});
  const home=await fs.realpath(base);
  for(const f of workspace.workspaceFolders){
    const root=await fs.realpath(f.uri.fsPath);
    if(inside(root,home))throw Error('Checkpoint storage overlaps the workspace.');
  }
  const dir=path.join(home,'gemini-shadow-v1.git');
  const scope=createHash('sha256').update(home).digest('hex');
  const keyName='shadow.v1.'+scope;
  const env={...process.env};
  for(const k of Object.keys(env))if(/^GIT_/i.test(k))delete env[k];
  Object.assign(env,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',
    GIT_TERMINAL_PROMPT:'0',GIT_NO_REPLACE_OBJECTS:'1',GIT_CEILING_DIRECTORIES:home});
  let gitBin=resolveGitBin(workspace);
  async function execGit(bin,args,input){
    return new Promise((resolve,reject)=>{
      const child=execFile(bin,['--no-replace-objects','--git-dir='+dir,'-c','core.hooksPath='+path.join(dir,'disabled-hooks'),
        '-c','core.logAllRefUpdates=false','-c','gc.auto=0',...args],
        {cwd:dir,env,encoding:'buffer',windowsHide:true,timeout:20000,maxBuffer:LIMIT},
        (err,out,stderr)=>{
          if(!err)return resolve(out);
          const msg=Buffer.isBuffer(stderr)?stderr.toString('utf8'):String(stderr||'');
          const detail=(msg.split(/\r?\n/).find(l=>l.trim())||err.code||err.message||'').replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,160);
          reject(Object.assign(Error('Git checkpoint operation failed'+(detail?': '+detail:'.')),{code:err.code}));
        });
      child.stdin.on('error',()=>{});
      child.stdin.end(input);
    });
  }
  async function git(args,input=''){
    if((await fs.realpath(dir))!==dir)throw Error('Unsafe checkpoint path.');
    for(const sub of ['objects','refs','config','HEAD','refs/checkpoints','objects/info/alternates']){
      const stat=await fs.lstat(path.join(dir,sub)).catch(e=>{if(e.code!=='ENOENT')throw e;});
      if(stat && (stat.isSymbolicLink()||sub.endsWith('alternates')))throw Error('Unsafe checkpoint storage.');
    }
    try{
      return await execGit(gitBin,args,input);
    }catch(error){
      if(error?.code==='ENOENT'&&gitBin==='git'&&process.platform==='win32'){
        const fallback='C:\\Program Files\\Git\\cmd\\git.exe';
        if(await fs.stat(fallback).catch(()=>null)){
          gitBin=fallback;
          return execGit(gitBin,args,input);
        }
      }
      throw error;
    }
  }
  let created=false;
  try{await fs.mkdir(dir,{mode:0o700});created=true;}catch(e){if(e.code!=='EEXIST')throw e;}
  const marker=path.join(dir,'gemini-edit-owner');
  if(!created){
    const hasMarker=await fs.lstat(marker).catch(()=>null);
    if(!hasMarker && (await fs.readdir(dir)).length===0)created=true;
  }
  if(created)await fs.writeFile(marker,scope,{flag:'wx'});
  if(await fs.readFile(marker,'utf8')!==scope)throw Error('Unrecognized checkpoint repository.');
  if(!await fs.stat(path.join(dir,'HEAD')).catch(()=>null))
    await git(['init','--bare','--template=',dir]);
  if((await git(['rev-parse','--is-bare-repository'])).toString().trim()!=='true')throw Error('Expected a bare repository.');
  const refs=new Map();
  const ref=id=>'refs/checkpoints/'+id;
  const lines=(await git(['for-each-ref','--format=%(objectname) %(refname)','refs/checkpoints/'])).toString().trim();
  for(const line of lines?lines.split('\n'):[]){
    const [hash,name]=line.trim().split(' ');
    const id=name?.split('/').pop();
    if(!isId(id)||name!==ref(id)||!/^[a-f0-9]{40}$/.test(hash)||refs.size>=120)throw Error('Invalid checkpoint ref.');
    refs.set(id,hash);
  }
  const secret=await context.secrets.get(keyName);
  if(!secret && refs.size)throw Error('Checkpoint key unavailable.');
  const key=secret?Buffer.from(secret,'base64'):randomBytes(32);
  if(!secret)await context.secrets.store(keyName,key.toString('base64'));
  const aad=id=>Buffer.from(scope+':'+id);
  async function load(){
    if(!refs.size)return [];
    const batch=await git(['cat-file','--batch'],[...refs.values()].join('\n')+'\n');
    const groups=[];
    let offset=0;
    for(const [id,hash] of refs){
      const end=batch.indexOf(10,offset);
      const [oid,type,size]=batch.toString('ascii',offset,end).split(' ');
      if(end<0||oid!==hash||type!=='blob'||!Number.isSafeInteger(+size)||+size<29)throw Error('Invalid snapshot.');
      const bytes=batch.subarray(end+1,end+1+Number(size));
      offset=end+2+Number(size);
      const cipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
      cipher.setAAD(aad(id));cipher.setAuthTag(bytes.subarray(12,28));
      const group=JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString());
      if(group.group!==id||!Array.isArray(group.entries))throw Error('Invalid checkpoint.');
      groups.push(group);
    }
    return groups;
  }
  async function save(group){
    const id=group.group;
    if(!isId(id))throw Error('Invalid checkpoint group.');
    const prev=refs.get(id);
    if(group.entries.length){
      const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
      cipher.setAAD(aad(id));
      const body=Buffer.concat([cipher.update(JSON.stringify(group),'utf8'),cipher.final()]);
      const hash=(await git(['hash-object','-w','--stdin'],Buffer.concat([iv,cipher.getAuthTag(),body]))).toString().trim();
      if(!/^[a-f0-9]{40}$/.test(hash))throw Error('Invalid Git object.');
      await git(['update-ref',ref(id),hash,prev||'0'.repeat(40)]);
      refs.set(id,hash);
    }else if(prev){
      await git(['update-ref','-d',ref(id),prev]);
      refs.delete(id);
    }
    // Only the previous loose object owned by this ref can be discarded.
    if(prev && ![...refs.values()].includes(prev)){
      const file=path.join(dir,'objects',prev.slice(0,2),prev.slice(2));
      if(await fs.realpath(file).catch(()=>null)===file)await fs.unlink(file);
    }
  }
  return {load,save};
}
module.exports={openShadow};
