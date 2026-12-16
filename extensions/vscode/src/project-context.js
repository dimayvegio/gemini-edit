'use strict';
const {MAX_CONTEXT}=require('./model');
const fs = require('node:fs/promises');
const { secretFindings, isSensitivePath } = require('./security');

function normalize(value) {
  return String(value || '').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replaceAll('đ','d');
}
const projectScope = /\b(?:du an|project|repo(?:sitory)?|workspace|code\s?base|toan bo (?:ma nguon|code))\b/;
const manyFiles = /\b(?:(?:tat ca|toan bo|cac|ca \d+|all|every|remaining) (?:cac )?(?:file[s]?|tep)|(?:file|tep) con lai)\b/;

function wantsProject(message, attached, workspace, previous) {
  if (message.kind !== 'agent' || attached || message.type === 'previewEditor' ||
      message.quickItems?.length || message.forceOpenFile || message.includeOpenFileIfEmpty || message.autoGitDiff ||
      !workspace?.isTrusted || workspace.workspaceFolders?.length !== 1 ||
      workspace.workspaceFolders[0].uri.scheme !== 'file') return false;
  const text = normalize(message.instruction).trim().replace(/\s+/g,' ');
  if (/\b(?:khong|dung)\s+(?:can\s+)?(?:doc|quet|phan tich)|\b(?:do not|don't|never)\b|@\S/.test(text)) return false;
  const action = /\b(?:doc|quet|dem|tong hop|thong ke|bao nhieu|phan tich|tim hieu|lam gi|hoat dong|mo ta|giai thich|tong quan|kien truc|cau truc|danh gia|ra soat|kiem tra|count|what does|how does|review|analy[sz]e|explain|overview|architecture|structure|summari[sz]e|read|audit|walk through)\b/.test(text);
  const explicit = action && (projectScope.test(text) || manyFiles.test(text));
  const readAll = /\bdoc (?:noi (?:dung|duy) )?(?:tat ca|toan bo)(?: di| giup minh| nhe)?[.!?]*$|\bread (?:them all|all of them|everything)[.!?]*$/.test(text);
  const prior = normalize(previous?.instruction);
  const projectTurn = projectScope.test(prior) || manyFiles.test(prior) ||
    previous?.contextLabels?.some(label=>label.startsWith('Project ·')) ||
    new Set((previous?.reply || '').match(/[\w-]+\.[a-z0-9]+\b/gi)?.filter(name=>source.test(name))).size >= 2;
  const followUp = projectTurn && /^(?:doc |tong hop |phan tich )?(?:tat ca|het|ca \d+|nhung file con lai|all of them)(?: di| nhe)?[.!?]*$/.test(text);
  return !!(explicit || readAll || followUp) && workspace.getConfiguration('geminiEdit').get('autoProjectContext',true);
}

const exclude = '**/{node_modules,vendor,dist,build,coverage,target,out,__pycache__,generated,bin,obj}/**';
const source = /\.(?:[cm]?[jt]sx?|vue|svelte|py|go|rs|java|kt|cpp|cc|c|h|hpp|cs|rb|php|swift|dart|svh?|vh?|sva|vhdl?|tcl|sql|sh|css|html|lua|scala|exs?)$/i;
const manifest = /^(?:readme(?:\.md|\.rst)?|package.json|pyproject.toml|cargo.toml|go.mod|pom.xml|makefile|cmakelists.txt|requirements.txt|build.gradle|tsconfig.json)$/i;

async function projectContext(workspace, security, instruction, scope = null, index = null, smart = true, options = {}) {
  const budget=options.budget??MAX_CONTEXT;
  const found = await workspace.findFiles(scope?.pattern || '**/*',exclude,scope ? 10000 : 2000);
  const terms = new Set(instruction.toLowerCase().match(/[a-z][a-z0-9_]{2,}/g) || []);
  const candidates = [];
  for (const uri of found) {
    if(options.exclude?.has(uri.toString()))continue;
    const path = workspace.asRelativePath(uri,workspace.workspaceFolders.length>1).replaceAll('\\','/');
    if (scope && !path.startsWith(scope.prefix)) continue;
    if (options.ignored?.has(path)) continue;
    if (path.length > 200 || /(^|\/)\.|[\x00-\x1f]|\.min\.|(?:secret|credential|private[-_]?key)/i.test(path) ||
        isSensitivePath(path) || secretFindings(path).length) continue;
    const parts = path.split('/');
    const name = parts.at(-1);
    if (!source.test(name) && !manifest.test(name) && !(scope && /\.(?:md|txt|json|ya?ml|toml|xml|ini|cfg|f|sdc|xdc|do|vhf|vhd|svi|svt|hxx|hpp|cc|bash|ps1|bat|pl|r|sql|proto|gradle|scss|jsx|tsx)$/i.test(name))) continue;
    let score = manifest.test(name) ? (parts.length===1 ? 90 : 10) :
      /^(?:main|index|app|server|extension|top|tb_top|__init__)\./i.test(name) || /_top\.sv$/i.test(name) ? 60 : 20;
    if (path.toLowerCase().split(/[^a-z0-9]+/).some(word=>terms.has(word))) score+=50;
    if (/(^|\/)(test[s]?|fixtures|examples)\/|\.(spec|test)\./i.test(path)) score-=15;
    candidates.push({uri,path,score:score-parts.length});
  }
  candidates.sort((a,b)=>b.score-a.score || a.path.localeCompare(b.path));
  const ranked=index ? await index.rank(candidates,instruction,smart,options.seeds) : candidates;
  if(options.browse)return ranked;
  if(options.related && !ranked.some(row=>row.related))return null;
  const files = [], paths = [];
  let remaining = budget;
  const complete = [];
  let completeBytes = 0;
  let partial = false;
  for (const {uri,path,related} of ranked.slice(0,100)) {
    try {
      const file = security.assertFile(uri);
      if ((options.related && !related) || files.length >= (options.related ? 4 : scope ? 64 : 16) || remaining < 512) { paths.push(path); continue; }
      const doc = workspace.textDocuments?.find(d=>d.uri.toString()===uri.toString());
      if (!doc && (await fs.stat(file)).size > MAX_CONTEXT) continue;
      const text = index ? await index.read({uri,path}) : doc ? doc.getText() : await fs.readFile(file,'utf8');
      if (!text || security.assertFile(uri)!==file || !text.trim() || Buffer.byteLength(text)>MAX_CONTEXT ||
          /[\0\uFFFD]/.test(text) || secretFindings(text).length) continue;
      // Retain full snapshots when their combined JSON fits, even for uneven file sizes.
      if (completeBytes <= budget) {
        const full = JSON.stringify({path,partial:false,code:text});
        completeBytes += Buffer.byteLength(text);
        if (completeBytes <= budget) complete.push(full);
      }
      const limit = Math.min(remaining,scope ? 16000 : 64000);
      let end = Math.min(text.length,limit);
      let entry;
      while (end>0) {
        entry = JSON.stringify({path,partial:end<text.length,code:text.slice(0,end)});
        if (Buffer.byteLength(entry)<=limit) break;
        end=Math.floor(end*0.8);
      }
      if (!end) continue;
      partial ||= end < text.length;
      files.push(entry);
      remaining-=Buffer.byteLength(entry);
    } catch { /* Omit inaccessible or changed paths. */ }
  }
  if(!files.length && options.related)return null;
  if (!files.length) throw Error('Không tìm thấy mã nguồn phù hợp. Hãy đính kèm file cần phân tích bằng @.');
  if (completeBytes <= budget && complete.length === files.length) {
    files.splice(0,files.length,...complete);
    partial = false;
  }
  const tree=[];
  for(const path of paths){
    if(Buffer.byteLength(JSON.stringify([...tree,path]))>7000)break;
    tree.push(path);
  }
  const incomplete = partial || files.length < candidates.length || found.length >= (scope ? 10000 : 2000);
  const title = scope ? scope.label.slice(0,80) : options.related?'Related':'Project';
  const sourceBytes=files.reduce((n,entry)=>n+Buffer.byteLength(JSON.parse(entry).code),0);
  const coverage=files.map(entry=>{
    const {path,code,partial}=JSON.parse(entry);
    return {path,bytes:Buffer.byteLength(code),state:partial?'partial':'full'};
  });
  const catalog=index ? ranked.slice(0,200) : [];
  const included=new Set(coverage.map(f=>f.path));
  for(const row of catalog)if(!included.has(row.path))coverage.push({path:row.path,state:'indexed',bytes:0});
  return {coverage,catalog,discovered:candidates.length,sourceBytes,label:title+' · '+files.length+' files'+(incomplete?' (partial)':''),language:'json',
    content:'{"otherPaths":'+JSON.stringify(tree)+',"files":[\n'+files.join(',\n')+'\n]}'};
}
module.exports={wantsProject,projectContext};
