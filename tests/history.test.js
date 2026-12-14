'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {historyParents,historyEntries,removeHistory}=require('../extensions/vscode/src/history');
const {Bridge}=require('../extensions/vscode/src/bridge');
const {makeConversation}=require('../extensions/vscode/src/conversation');
const {html}=require('../extensions/vscode/src/chat-panel');
function setup(){const bridge={jobs:new Map(),revision:0,changed(){this.revision++}};const add=job=>(bridge.jobs.set(job.id,job),job);return {bridge,add};}
test('clear only selected conversation and its children, not unrelated edits',()=>{
  const {bridge,add}=setup();const a=add({id:'a',kind:'agent',status:'completed'}),b=add({id:'b',kind:'chat',status:'pending'}),c=add({id:'c',agentParentId:'a',status:'review'}),d=add({id:'d',status:'review'});let removed;
  assert.equal(removeHistory(bridge,['a'],ids=>removed=ids),2);assert.deepEqual([...removed],['a','c']);assert.equal(c.status,'rejected');assert.deepEqual([...bridge.jobs.keys()],['b','d']);assert.equal(bridge.revision,1);
});
test('clear all includes orphaned agent proposals, cancels outstanding jobs, preserves ordinary edits',()=>{
  const {bridge,add}=setup();const pending=add({id:'a',kind:'chat',status:'delivered'}),orphan=add({id:'c',agentParentId:'missing',status:'review'});add({id:'plain',status:'review'});assert.deepEqual(historyParents(bridge.jobs),['a','missing']);assert.equal(removeHistory(bridge,historyParents(bridge.jobs)),2);assert.equal(pending.status,'cancelled');assert.equal(orphan.status,'rejected');assert.deepEqual([...bridge.jobs.keys()],['plain']);
});
test('applying proposal blocks entire deletion without modifying any record',()=>{
  const {bridge,add}=setup();add({id:'a',kind:'agent',status:'completed'});const b=add({id:'b',agentParentId:'a',status:'review'});add({id:'c',agentParentId:'a',status:'applying'});assert.throws(()=>removeHistory(bridge,['a']),/finish/);assert.equal(b.status,'review');assert.equal(bridge.jobs.size,3);assert.equal(bridge.revision,0);
});
test('history UI exposes clear and individual delete actions',()=>{const page=html('nonce');assert.match(page,/id="clearHistory"/);assert.match(page,/button\('Delete','deleteHistory'/);assert.match(page,/!state.historyCount/);});
