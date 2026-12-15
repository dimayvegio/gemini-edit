'use strict';
const fs = require('node:fs');
const path = require('node:path');

const BLOCKED_DIRS = new Set(['.git', '.ssh', '.aws', '.gnupg', '.kube', '.vscode']);
const BLOCKED_FILES = new Set(['.env', '.netrc', '.npmrc', '.pypirc', '.git-credentials', 'id_rsa', 'id_ed25519', 'credentials', 'credentials.json', 'secrets.json', 'service-account.json', 'pool_state.json', '.secret_key']);
function isSensitivePath(value) {
  const parts = String(value).replace(/\\/g, '/').toLowerCase().split('/').filter(Boolean);
  return parts.some(p => BLOCKED_DIRS.has(p) || BLOCKED_FILES.has(p) || /^\.env(?:\.|$)/.test(p) || /\.(?:pem|key|p12|pfx|kdbx|jks)$/.test(p));
}
function inside(root, target) {
  const rel = path.relative(root, target);
  return !!rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}
function assertWorkspacePath(root, candidate, { create = false, nested = false } = {}) {
  const lexicalRoot = path.resolve(root);
  const lexicalFile = path.resolve(candidate);
  if (!inside(lexicalRoot, lexicalFile) || isSensitivePath(path.relative(lexicalRoot, lexicalFile))) throw new Error('File is outside the workspace or has a sensitive path.');
  const canonicalRoot = fs.realpathSync(lexicalRoot);
  let canonicalFile;
  if (create && nested) {
    const parts=path.relative(lexicalRoot,lexicalFile).split(path.sep);
    let parent=canonicalRoot;
    for(const dir of parts.slice(0,-1)){
      parent=path.join(parent,dir);
      const stat=fs.lstatSync(parent,{throwIfNoEntry:false});
      if(stat && (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(parent)!==parent)){
        throw Error('New files require regular workspace directories. Check the folder name and casing.');
      }
    }
    canonicalFile=path.join(parent,parts.at(-1));
  } else if (create) {
    // Require an existing directory and exclusive creation by the caller.
    const parent = fs.realpathSync(path.dirname(lexicalFile));
    canonicalFile = path.join(parent, path.basename(lexicalFile));
    if (!fs.statSync(parent).isDirectory()) throw new Error('Choose an existing workspace directory.');
  } else {
    canonicalFile = fs.realpathSync(lexicalFile);
    if (!fs.statSync(canonicalFile).isFile()) throw new Error('Only regular files are supported.');
  }
  if (!inside(canonicalRoot, canonicalFile) || isSensitivePath(path.relative(canonicalRoot, canonicalFile))) throw new Error('Resolved path is outside the workspace or sensitive.');
  return canonicalFile;
}
const RULES = [
  ['PRIVATE_KEY', /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/i],
  ['AWS_ACCESS_KEY', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ['GOOGLE_API_KEY', /\bAIza[\w-]{35}\b/],
  ['OPENAI_API_KEY', /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}\b/],
  ['GITHUB_TOKEN', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/],
  ['SLACK_TOKEN', /\bxox[baprs]-[A-Za-z0-9-]{12,}\b/],
  ['JWT', /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/],
  ['AUTH_HEADER', /\b(?:Bearer|Basic)\s+[A-Za-z0-9_+\/=-]{16,}\b/i],
  ['CREDENTIAL_LITERAL', /\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret[_-]?key|password|passwd|secret|token)\b["']?\s*[:=]\s*["'][^"'\r\n]{8,}["']/i],
  ['URL_CREDENTIAL', /\b(?:https?|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^\s/:@]+:[^\s/@]+@/i],
  ['ENV_CREDENTIAL', /(?:^|\n)\s*(?:export\s+)?[A-Z0-9_]*(?:API_KEY|TOKEN|SECRET|PASSWORD|PASSWD|PRIVATE_KEY)\s*=\s*(?![$<"'])[A-Za-z0-9_+\/-]{8,}/]
];
function secretFindings(text) {
  if (typeof text !== 'string') throw new TypeError('Expected text');
  return RULES.filter(([, re]) => re.test(text)).map(([id]) => id);
}
function assertSafeText(text) {
  const findings = secretFindings(text);
  if (findings.length) throw new Error('Potential secret blocked before sending: ' + findings.join(', ') + '. Remove or redact it and capture again.');
}
function assertDistinctJobs(jobs) {
  if (!Array.isArray(jobs) || !jobs.length) throw new Error('Select at least one edit.');
  const seen = new Set();
  for (const job of jobs) {
    if (job.status !== 'review' || typeof job.uri !== 'string' || !job.proposal) throw new Error('An edit is no longer ready for review.');
    if (seen.has(job.uri)) throw new Error('Review one proposal per file in a batch.');
    seen.add(job.uri);
  }
}
module.exports = { isSensitivePath, inside, assertWorkspacePath, secretFindings, assertSafeText, assertDistinctJobs };
