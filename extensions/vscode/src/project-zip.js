'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { zip } = require('./zip');
const { isSensitivePath, secretFindings } = require('./security');

const EXCLUDE = '**/{.git,.ssh,.aws,.gnupg,.kube,.vscode,node_modules,vendor,dist,build,coverage,target,out,__pycache__,.venv,.next,bin,obj,work,sim,simv.daidir,csrc,xcelium.d,INCA_libs,xsim.dir,.Xil,logs}/**';
const SKIP_EXT = /\.(?:log|vcd|wlf|fsdb|shm|trn|dsn|ucdb|vdb|dump|o|obj|a|so|dll|exe|bin|zip|tar|gz|7z|rar|pdf|png|jpe?g|gif|webp|ico|mp4|wav|lock)$/i;
const LOCK_FILES = /(?:^|\/)(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/i;
const MAX_ZIP_BYTES = 4 * 1024 * 1024;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_FILES = 200;

const {ignoredFiles}=require('./workspace-git');

async function excludedByGit(ws,found){
  if(ws.textDocuments?.some(d=>d.isDirty && /(?:^|[\\/])\.gitignore$/i.test(d.uri.fsPath||''))){
    throw Error('Save .gitignore changes before creating a project ZIP.');
  }
  const excluded=new Set();
  const roots=new Map();
  for(const uri of found){
    if(uri.scheme!=='file')continue;
    const root=ws.getWorkspaceFolder?.(uri) ?? (ws.workspaceFolders.length===1?ws.workspaceFolders[0]:null);
    if(!root?.uri.fsPath || !uri.fsPath){excluded.add(uri);continue;}
    const cwd=root.uri.fsPath;
    const rel=path.relative(cwd,uri.fsPath).replaceAll('\\','/');
    if(!rel || rel.startsWith('../') || path.isAbsolute(rel) || /(^|\/)\.|[\x00-\x1f]/.test(rel)){excluded.add(uri);continue;}
    if(!roots.has(cwd))roots.set(cwd,new Map());
    roots.get(cwd).set(rel,uri);
  }
  for(const [cwd,paths] of roots){
    const ignored=await ignoredFiles(cwd,[...paths.keys()]);
    for(const name of ignored)excluded.add(paths.get(name));
  }
  return excluded;
}

const rootKey=ws=>JSON.stringify(ws.workspaceFolders.map(f=>f.uri.toString()));
const relative=(ws,uri)=>ws.asRelativePath(uri,ws.workspaceFolders.length>1).replaceAll('\\','/');
async function chooseZipScope(ws,window,current){
  if(!ws.isTrusted || !ws.workspaceFolders?.length || ws.workspaceFolders.some(f=>f.uri.scheme!=='file'))
    throw Error('Choose a trusted local workspace first.');
  const roots=rootKey(ws);
  const found=await ws.findFiles('**/*',EXCLUDE,2000);
  const paths=found.map(uri=>relative(ws,uri)).sort();
  const folders=new Set();
  for(const name of paths){
    for(let i=name.indexOf('/');i>=0;i=name.indexOf('/',i+1))folders.add(name.slice(0,i+1));
  }
  const choices=[...[...folders].sort(),...paths].map(label=>({label,
    description:label.endsWith('/')?'Folder':'File',picked:current?.roots===roots && current.labels.includes(label)}));
  const picked=await window.showQuickPick(choices,{canPickMany:true,
    title:'ZIP · choose files and folders'+(found.length>=2000?' (first 2,000 files only)':''),
    placeHolder:'Select at least one item. ZIP safety filters still apply.'});
  if(!picked)return;
  if(!picked.length)throw Error('Select files or folders for the ZIP.');
  const labels=picked.map(x=>x.label);
  const files=paths.filter(name=>labels.some(s=>s.endsWith('/')?name.startsWith(s):s===name));
  return {roots,labels,files};
}

async function createProjectZip(ws, security, ignored = new Set(), options = {}) {
  if (!ws?.isTrusted || !ws.workspaceFolders?.length || ws.workspaceFolders[0].uri.scheme !== 'file') {
    throw Error('Open a trusted local workspace before creating a project ZIP.');
  }
  const maxFiles = options.maxFiles ?? MAX_FILES;
  const maxFileBytes = options.maxFileBytes ?? MAX_FILE_BYTES;
  const maxTotalBytes = options.maxTotalBytes ?? MAX_ZIP_BYTES;
  const candidates=await ws.findFiles('**/*',EXCLUDE,2000);
  const scope=options.scope;
  if(scope && (scope.roots!==rootKey(ws) || !scope.files.length))throw Error('Re-select ZIP files for this workspace.');
  const selected=scope && new Set(scope.files);
  const found=selected?candidates.filter(uri=>selected.has(relative(ws,uri))):candidates;
  const open = new Map((ws.textDocuments || []).map(doc => [doc.uri.toString(), doc]));
  const excluded=await excludedByGit(ws,found);
  const files=[];
  const prioritySet = new Set(Array.isArray(options.priorityPaths) ? options.priorityPaths : (options.priorityPaths || []));
  const entries = [];
  let totalRawBytes = 0;
  const omissions=[];
  if(selected){
    for(const uri of found)selected.delete(relative(ws,uri));
    for(const name of selected)omissions.push({path:secretFindings(name).length?'[redacted]':name,reason:'Missing or outside scan limit'});
  }

  const rankOf = (uri, rel) => {
    if (prioritySet.has(rel)) return 0;
    const doc = open.get(uri?.toString?.() ?? String(uri));
    if (doc?.isDirty) return 1;
    if (doc) return 2;
    return 3;
  };
  const sorted = [...found].sort((a, b) => {
    const ra = ws.asRelativePath(a, ws.workspaceFolders.length > 1).replaceAll('\\', '/');
    const rb = ws.asRelativePath(b, ws.workspaceFolders.length > 1).replaceAll('\\', '/');
    return (rankOf(a, ra) - rankOf(b, rb)) || ra.localeCompare(rb);
  });

  for (const uri of sorted) {
    const rel = ws.asRelativePath(uri, ws.workspaceFolders.length > 1).replaceAll('\\', '/');
    const skip=reason=>omissions.push({path:secretFindings(rel).length?'[redacted]':rel.slice(0,240),reason});
    const reason=uri.scheme && uri.scheme!=='file' ? 'Not local'
      : !rel || rel.length>200 || /[\x00-\x1f]/.test(rel) ? 'Invalid or long path'
      : /(^|\/)\./.test(rel) ? 'Hidden file or folder'
      : /\.min\./i.test(rel) || SKIP_EXT.test(rel) || LOCK_FILES.test(rel) ? 'Artifact, lock file or unsupported type'
      : ignored.has(rel) ? 'Excluded in Context Manager'
      : excluded.has(uri) ? 'Git ignored or outside workspace'
      : /secret|credential|private[-_]?key/i.test(rel) || isSensitivePath(rel) || secretFindings(rel).length ? 'Sensitive path'
      : entries.length>=maxFiles ? 'File count limit ('+maxFiles+')' : '';
    if(reason){skip(reason);continue;}
    try {
      const file = security.assertFile(uri);
      const doc = open.get(uri.toString());
      if (!doc && (await fs.stat(file)).size > maxFileBytes) { skip('File exceeds '+maxFileBytes+' bytes'); continue; }
      const text = doc ? doc.getText() : await fs.readFile(file, 'utf8');
      if(security.assertFile(uri)!==file){skip('File changed');continue;}
      if(!text){skip('Empty');continue;}
      if(Buffer.byteLength(text)>maxFileBytes){skip('File exceeds '+maxFileBytes+' bytes');continue;}
      if(/[\0\uFFFD]/.test(text)){skip('Binary or invalid UTF-8');continue;}
      if(secretFindings(text).length){skip('Possible secret');continue;}
      const bytes = Buffer.byteLength(text);
      if (totalRawBytes + bytes > maxTotalBytes) { skip('ZIP size limit'); continue; }
      totalRawBytes += bytes;
      entries.push([rel, Buffer.from(text, 'utf8')]);
      files.push({path:rel,bytes,state:doc?.isDirty?'zip (unsaved)':'zip'});
    } catch {
      skip('Unreadable or unsafe file');
    }
  }

  const report={omissions,excluded:EXCLUDE,truncated:candidates.length>=2000};
  if(!entries.length)await options.onEmpty?.(report);
  if (!entries.length) {
    throw Error('No eligible workspace source files found for project ZIP.');
  }
  const archive = zip(entries);
  if (archive.length > MAX_ZIP_BYTES) {
    throw Error('Compressed project ZIP exceeds 4 MiB limit. Exclude large folders in Context Manager.');
  }
  const rawName = ws.workspaceFolders[0].name || path.basename(ws.workspaceFolders[0].uri.fsPath || 'workspace') || 'workspace';
  const safeName = rawName.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'workspace';
  return {
    name: `${safeName}-project.zip`,
    mimeType: 'application/zip',
    base64: archive.toString('base64'),
    files, fileCount: entries.length,
    bytes: archive.length,
    skipped:omissions.length, report
  };
}

module.exports = { chooseZipScope, createProjectZip, MAX_ZIP_BYTES };
