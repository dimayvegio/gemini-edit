'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {diffHunks,combine,computeLiveHunks}=require('../extensions/vscode/src/hunks');

test('independent partial replacements preserve line endings and adjacent code',()=>{
  const a='a\r\nanchor\r\nb',b='A\r\nanchor\r\nB\r\n';
  const h=diffHunks(a,b);
  assert.equal(h.length,2);
  assert.equal(combine(a,h,new Set([0])),'A\r\nanchor\r\nb');
  assert.equal(combine(a,h,new Set([1])),'a\r\nanchor\r\nB\r\n');
});
test('computeLiveHunks tracks offsets across kept and reverted hunks',()=>{
  const a='a\r\nanchor\r\nb',b='A\r\nanchor\r\nB\r\n';
  const h=diffHunks(a,b);
  const all=computeLiveHunks(a,h,['pending','pending'],5);
  assert.equal(all.text,'A\r\nanchor\r\nB\r\n');
  assert.equal(all.liveHunks.length,2);
  assert.equal(all.liveHunks[0].start,5);
  assert.equal(all.liveHunks[0].end,8);
  const kept0=computeLiveHunks(a,h,['kept','pending'],5);
  assert.equal(kept0.text,'A\r\nanchor\r\nB\r\n');
  assert.equal(kept0.liveHunks.length,1);
  assert.equal(kept0.liveHunks[0].index,1);
  assert.equal(kept0.liveHunks[0].start,16);
  const reverted1=computeLiveHunks(a,h,['kept','reverted'],5);
  assert.equal(reverted1.text,'A\r\nanchor\r\nb');
  assert.equal(reverted1.liveHunks.length,0);
});
test('insertion, removal, repeated lines, empty text and large rewrites round-trip',()=>{
  const samples=['','\n','\r\n','a','a\n','a\nb\n','b\na\nb\n','🍀\n\n','a\n'.repeat(2000),'b\n'.repeat(2000)];
  for(const a of samples)for(const b of samples){
    const h=diffHunks(a,b);
    assert.equal(combine(a,h,new Set()),a);
    assert.equal(combine(a,h,new Set(h.keys())),b);
  }
});


test('proposalView retains plus/minus line counts after proposal is applied',()=>{
  const {proposalView}=require('../extensions/vscode/src/proposal-view');
  const job={id:'pv-1',filename:'rtl.sv',status:'applied',fullText:'a\nb\nc\n',start:0,end:6,proposal:{text:'a\nB1\nB2\nc\n'}};
  const applied=proposalView(job);
  assert.equal(applied.plus,2);
  assert.equal(applied.minus,1);
  assert.equal(applied.rows,undefined);
  job.status='review';
  const review=proposalView(job);
  assert.equal(review.plus,2);
  assert.equal(review.minus,1);
  assert.ok(Array.isArray(review.rows)&&review.rows.length>0);
});