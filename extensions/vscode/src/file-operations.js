'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {assertWorkspacePath, isSensitivePath} = require('./security');

function parseOperation(value) {
  const text = String(value || '').trim().normalize('NFC');
  if (/[\r\n]/.test(text)) return null;
  const match = /^(?:hãy |hay |please )?(xóa|xoá|xoa|delete|remove|đổi tên|doi ten|rename|di chuyển|di chuyen|move)\s+(?:(?:file|tệp|tep)\s+)?(.+?)(?:\s+(?:đi|di|nhé|nhe|please))?[.!]?$/iu.exec(text);
  if (!match) return null;
  const type = /^(x|delete|remove)/i.test(match[1]) ? 'delete' : /^(di |move)/i.test(match[1]) ? 'move' : 'rename';
  const parts = match[2].split(/\s+(?:thành|thanh|sang|tới|vào|to|->|→)\s+/iu);
  if (parts.length !== (type==='delete'?1:2)) return null;
  const names = parts.map(part=>{
    const name=part.trim().replace(/^@/,'');
    const quoted=/^["'`](.+)["'`]$/u.exec(name);
    if (!quoted && /\s/.test(name)) return null;
    return (quoted?.[1] || name).replaceAll('\\','/');
  });
  if (names.some(name=>!name)) return null;
  const [from,to]=names;
  const dest=type==='move' && to.endsWith('/') ? to+path.posix.basename(from) :
    type==='rename' && !to.includes('/') ? path.posix.join(path.posix.dirname(from),to) : to;
  return {type,from,dest};
}

function inspect(vscode, op) {
  const ws=vscode.workspace, roots=ws.workspaceFolders;
  if (!ws.isTrusted || roots?.length!==1 || roots[0].uri.scheme!=='file') throw Error('Mở một thư mục cục bộ đáng tin cậy trước.');
  const root=roots[0].uri.fsPath;
  function resolve(name,create) {
    if(isSensitivePath(name) || name.split('/').some(p=>!p || p==='.' || p==='..' ||
       /[<>:"|?*\x00-\x1f\u202a-\u202e\u2066-\u2069]|[. ]$|^ |^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p)))
      throw Error('Đường dẫn không hợp lệ hoặc nhạy cảm.');
    const file=path.resolve(root,name);
    const canonical=assertWorkspacePath(root,file,{create});
    if(path.relative(fs.realpathSync(root),canonical)!==path.normalize(name)) throw Error('Không thao tác qua liên kết hoặc đường dẫn khác tên thật.');
    if(create && fs.lstatSync(file,{throwIfNoEntry:false})) throw Error('File đích đã tồn tại.');
    const uri=vscode.Uri.file(file);
    const doc=ws.textDocuments.find(d=>d.uri.scheme==='file' && !path.relative(d.uri.fsPath,file));
    if(doc && (doc.isDirty || create)) throw Error('Hãy lưu file nguồn và đóng file đích trước.');
    return uri;
  }
  const src=resolve(op.from,false), dst=op.dest && resolve(op.dest,true);
  const stat=fs.lstatSync(src.fsPath,{bigint:true});
  if(!stat.isFile())throw Error('Chỉ hỗ trợ file thông thường.');
  return {src,dst,key:[src.fsPath,stat.dev,stat.ino,stat.size,stat.ctimeNs,stat.mtimeNs].join('|')};
}

function prepareOperation(vscode, message, session) {
  if(message.kind!=='agent' || !['prepare','sendDirect'].includes(message.type))return null;
  const op=parseOperation(message.instruction);
  if(!op)return null;
  const {key,src,dst}=inspect(vscode,op);
  const label={delete:'Chuyển vào thùng rác',rename:'Đổi tên',move:'Di chuyển'}[op.type];
  const prompt=label+'\n'+src.fsPath+(dst?'\n→ '+dst.fsPath:'');
  return {id:randomUUID(),kind:'agent',targets:[],sessionId:session.id,sessionUrl:session.url,
    instruction:message.instruction,contextLabels:[op.from],prompt,localOperation:{key,op,label}};
}

async function applyOperation(vscode, item, current) {
  const {key,op,label}=item.localOperation;
  const choice=await vscode.window.showWarningMessage(label+'?',{modal:true,detail:item.prompt},label);
  if(choice!==label)return false;
  const {src,dst,key:now}=inspect(vscode,op);
  if(!current() || key!==now)throw Error('File hoặc cuộc trò chuyện đã thay đổi. Hãy thử lại.');
  if(dst)await vscode.workspace.fs.rename(src,dst,{overwrite:false});
  else await vscode.workspace.fs.delete(src,{recursive:false,useTrash:true});
  return true;
}
module.exports={parseOperation,prepareOperation,applyOperation};
