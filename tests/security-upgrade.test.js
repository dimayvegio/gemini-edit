'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { assertWorkspacePath, isSensitivePath, assertSafeText, secretFindings, assertDistinctJobs } = require('../extensions/vscode/src/security');
const { RequestAuth, freshToken, freshNonce, requestAuthorization, responseProof } = require('../extensions/vscode/src/auth');
const client = require('../extensions/chrome/auth');

test('common credential file names are blocked regardless of case', () => {
  for (const file of ['.ENV.staging', 'foo/.git/config', 'a\\ID_RSA', '.ssh/config', 'x.pEm', '.vscode/settings.json', 'credentials.json']) assert.equal(isSensitivePath(file), true, file);
  assert.equal(isSensitivePath('rtl/top.sv'), false);
  assert.equal(isSensitivePath('.gitignore'), false);
});
test('workspace canonical path rejects traversal, sibling prefixes and sensitive files', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-security-')); t.after(() => fs.rmSync(tmp, {recursive: true, force: true}));
  const root = path.join(tmp, 'repo'); const other = path.join(tmp, 'repo2'); fs.mkdirSync(root); fs.mkdirSync(other);
  const file = path.join(root, 'top.sv'); const outside = path.join(other, 'secret.sv'); fs.writeFileSync(file, 'module top; endmodule'); fs.writeFileSync(outside, 'private');
  assert.equal(assertWorkspacePath(root, file), fs.realpathSync(file));
  assert.throws(() => assertWorkspacePath(root, outside), /outside/);
  assert.throws(() => assertWorkspacePath(root, path.join(root, '..', 'repo2', 'secret.sv')), /outside/);
  assert.throws(() => assertWorkspacePath(root, path.join(root, '.env.local'), {create: true}), /sensitive/);
  assert.equal(assertWorkspacePath(root, path.join(root, 'new.sv'), {create:true}), path.join(fs.realpathSync(root), 'new.sv'));
});
test('directory links cannot escape the workspace for reads or new files', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-link-')); t.after(() => fs.rmSync(tmp, {recursive:true,force:true}));
  const root = path.join(tmp, 'repo'); fs.mkdirSync(root);
  const outside = path.join(tmp, 'outside'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside,'a.sv'),'x');
  try { fs.symlinkSync(outside, path.join(root, 'link'), process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (['EPERM','EACCES'].includes(error.code)) return t.skip('Symlinks unavailable on this host'); throw error; }
  assert.throws(() => assertWorkspacePath(root,path.join(root,'link','a.sv')), /outside/);
  assert.throws(() => assertWorkspacePath(root,path.join(root,'link','new.sv'),{create:true}), /outside/);
});
test('directory links cannot disguise a sensitive file inside the workspace', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-internal-link-'));
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  const hidden = path.join(root, '.ssh');
  fs.mkdirSync(hidden);
  fs.writeFileSync(path.join(hidden, 'config'), 'example');
  fs.symlinkSync(hidden, path.join(root, 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => assertWorkspacePath(root,path.join(root,'alias','config')), /sensitive/);
});
test('file symlinks to sensitive paths are refused', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-file-link-'));
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  const secret=path.join(root,'.env');
  fs.writeFileSync(secret,'secret');
  try { fs.symlinkSync(secret,path.join(root,'alias.sv'),'file'); }
  catch(error){ if(['EPERM','EACCES'].includes(error.code))return t.skip('File symlinks unavailable on this host');throw error; }
  assert.throws(() => assertWorkspacePath(root,path.join(root,'alias.sv')), /sensitive/);
});
test('scanner flags synthetic credentials without echoing the credential', () => {
  const dummy = 'AIza' + 'A'.repeat(35);
  assert.deepEqual(secretFindings(dummy), ['GOOGLE_API_KEY']);
  assert.throws(() => assertSafeText(dummy), error => error.message.includes('GOOGLE_API_KEY') && !error.message.includes(dummy));
  assert.throws(() => assertSafeText('password = "dummy-secret-value"'), /CREDENTIAL_LITERAL/);
  assert.throws(() => assertSafeText('-----BEGIN RSA PRIVATE KEY-----'), /PRIVATE_KEY/);
  assert.throws(() => assertSafeText('OPENAI_API_KEY=dummyvalue12345'), /ENV_CREDENTIAL/);
  assert.doesNotThrow(() => assertSafeText('assert property (@(posedge clk) req |-> ##[1:3] ack);'));
});
test('batch requires distinct files and pending review proposals', () => {
  const a={uri:'file:///a.sv', status:'review', proposal:{text:'a'}};
  assert.doesNotThrow(()=>assertDistinctJobs([a,{...a,uri:'file:///b.sv'}]));
  assert.throws(()=>assertDistinctJobs([a,a]),/one proposal/);
  assert.throws(()=>assertDistinctJobs([{...a,status:'stale'}]),/no longer/);
});
test('signed requests are bound to route, method and body; no shared token on wire', () => {
  const token=freshToken(), auth=new RequestAuth(token), nonce=freshNonce();
  const header=requestAuthorization(token,'POST','/v1/import','{"a":1}',nonce);
  assert.ok(!header.includes(token));
  assert.equal(auth.verify(header,'GET','/v1/import','{"a":1}'),null);
  assert.equal(auth.verify(header,'POST','/v1/other','{"a":1}'),null);
  assert.equal(auth.verify(header,'POST','/v1/import','{"a":2}'),null);
  assert.ok(auth.verify(header,'POST','/v1/import','{"a":1}'));
  assert.equal(auth.verify(header,'POST','/v1/import','{"a":1}'),null);
});
test('expiry, future timestamp, old bearer and token revocation', () => {
  const now=Date.now(), token=freshToken(), auth=new RequestAuth(token,()=>now);
  for(const offset of [-60001,60001]) assert.equal(auth.verify(requestAuthorization(token,'GET','/v1/state','',freshNonce(now+offset)),'GET','/v1/state',''),null);
  assert.equal(auth.verify(`Bearer ${token}`,'GET','/v1/state',''),null);
  auth.rotate(); assert.notEqual(auth.token,token);
  assert.equal(auth.verify(requestAuthorization(token,'GET','/v1/state'),'GET','/v1/state',''),null);
});
test('Chrome WebCrypto request interoperability and response authentication', async () => {
  const token=freshToken(), auth=new RequestAuth(token);
  const req=await client.authorize(token,'GET','/v1/state?since=1','');
  assert.ok(auth.verify(req.header,'GET','/v1/state?since=1',''));
  const body=JSON.stringify({protocol:2,jobs:[]}), proof=responseProof(token,req.nonce,200,body);
  assert.deepEqual(await client.readSignedResponse(new Response(body,{headers:{'X-Gemini-Edit-Proof':proof}}),token,req.nonce),{protocol:2,jobs:[]});
  assert.equal(await client.verifyResponse(token,req.nonce,200,body+' ',proof),false);
  assert.equal(await client.verifyResponse(token,req.nonce,201,body,proof),false);
  assert.equal(await client.verifyResponse(token,freshNonce(),200,body,proof),false);
  await assert.rejects(client.readSignedResponse(new Response(body),token,req.nonce),/identity/);
});
