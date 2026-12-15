'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {diffHunks,combine}=require('../extensions/vscode/src/hunks');

test('independent partial replacements preserve line endings and adjacent code',()=>{
  const a='a\r\nanchor\r\nb',b='A\r\nanchor\r\nB\r\n';
  const h=diffHunks(a,b);
  assert.equal(h.length,2);
  assert.equal(combine(a,h,new Set([0])),'A\r\nanchor\r\nb');
  assert.equal(combine(a,h,new Set([1])),'a\r\nanchor\r\nB\r\n');
});
test('insertion, removal, repeated lines, empty text and large rewrites round-trip',()=>{
  const samples=['','\n','\r\n','a','a\n','a\nb\n','b\na\nb\n','🍀\n\n','a\n'.repeat(2000),'b\n'.repeat(2000)];
  for(const a of samples)for(const b of samples){
    const h=diffHunks(a,b);
    assert.equal(combine(a,h,new Set()),a);
    assert.equal(combine(a,h,new Set(h.keys())),b);
  }
});
