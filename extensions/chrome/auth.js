'use strict';
(function(root) {
  const webcrypto = typeof module !== 'undefined' ? require('node:crypto').webcrypto : root.crypto;
  const encoder = new TextEncoder();
  const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
  const unhex = value => Uint8Array.from(value.match(/../g), b => parseInt(b, 16));
  const key = token => webcrypto.subtle.importKey('raw', encoder.encode(token), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  const sign = async (token, message) => hex(await webcrypto.subtle.sign('HMAC', await key(token), encoder.encode(message)));
  const responseMessage = (nonce, status, body) => ['gemini-edit-v2-response', nonce, String(status), body].join('\n');
  async function authorize(token, method, route, body = '') {
    const nonce = `${Date.now()}.${hex(webcrypto.getRandomValues(new Uint8Array(16)))}`;
    const signature = await sign(token, ['gemini-edit-v2-request', method, route, nonce, body].join('\n'));
    return { nonce, header: `GeminiEdit ${nonce}.${signature}` };
  }
  async function verifyResponse(token, nonce, status, body, proof) {
    if (typeof proof !== 'string' || !/^[a-f0-9]{64}$/.test(proof)) return false;
    return webcrypto.subtle.verify('HMAC', await key(token), unhex(proof), encoder.encode(responseMessage(nonce, status, body)));
  }
  async function readSignedResponse(response, token, nonce) {
    const max = 8 * 1024 * 1024;
    if (Number(response.headers.get('content-length')) > max) throw new Error('Local bridge response is too large.');
    const reader = response.body?.getReader();
    let body = '';
    if (reader) {
      const decoder = new TextDecoder('utf-8', { fatal: true });
      let total = 0;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > max) { await reader.cancel(); throw new Error('Local bridge response is too large.'); }
          body += decoder.decode(value, { stream: true });
        }
        body += decoder.decode();
      } finally { reader.releaseLock(); }
    } else body = await response.text();
    if (encoder.encode(body).byteLength > max || !await verifyResponse(token, nonce, response.status, body, response.headers.get('X-Gemini-Edit-Proof'))) throw new Error('VS Code bridge identity could not be verified. Copy a new pairing code from the correct VS Code window.');
    return JSON.parse(body);
  }
  const api = { authorize, verifyResponse, readSignedResponse, sign, responseMessage };
  root.GeminiEditAuth = api;
  if (typeof module !== 'undefined') module.exports = api;
})(globalThis);
