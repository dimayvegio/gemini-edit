'use strict';
const { randomBytes, createHmac, timingSafeEqual } = require('node:crypto');
const WINDOW_MS = 60000;
const MAX_NONCES = 4096;
const freshToken = () => randomBytes(32).toString('base64url');
const freshNonce = (now = Date.now()) => `${now}.${randomBytes(16).toString('hex')}`;
const digest = (token, message) => createHmac('sha256', token).update(message, 'utf8').digest('hex');
const requestMessage = (method, route, nonce, body) => ['gemini-edit-v2-request', method, route, nonce, body].join('\n');
const responseMessage = (nonce, status, body) => ['gemini-edit-v2-response', nonce, String(status), body].join('\n');
const requestAuthorization = (token, method, route, body = '', nonce = freshNonce()) => `GeminiEdit ${nonce}.${digest(token, requestMessage(method, route, nonce, body))}`;
const responseProof = (token, nonce, status, body) => digest(token, responseMessage(nonce, status, body));
function safeEqual(a, b) {
  return typeof a === 'string' && /^[a-f0-9]{64}$/.test(a) && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}
class RequestAuth {
  constructor(token = freshToken(), now = Date.now) { this.token = token; this.now = now; this.seen = new Map(); }
  rotate() { this.token = freshToken(); this.seen.clear(); }
  verify(header, method, route, body) {
    const match = /^GeminiEdit (\d{13}\.[a-f0-9]{32})\.([a-f0-9]{64})$/.exec(header || '');
    if (!match) return null;
    const [, nonce, signature] = match;
    const timestamp = Number(nonce.split('.')[0]);
    const now = this.now();
    if (timestamp < this.notBefore || Math.abs(now - timestamp) > WINDOW_MS || !safeEqual(signature, digest(this.token, requestMessage(method, route, nonce, body)))) return null;
    for (const [key, expires] of this.seen) if (expires < now) this.seen.delete(key);
    if (this.seen.has(nonce) || this.seen.size >= MAX_NONCES) return null;
    this.seen.set(nonce, timestamp + WINDOW_MS);
    return { token: this.token, nonce };
  }
}
module.exports = { RequestAuth, freshToken, freshNonce, requestAuthorization, responseProof, responseMessage };
