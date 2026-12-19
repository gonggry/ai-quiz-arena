import test from 'node:test';
import assert from 'node:assert/strict';
import demo from '../demo.cjs';
test('The demo can fill a full relay, buzzer and AI round',()=>{
  const items=demo.createItems();
  assert.equal(new Set(items.map(q=>q.stem)).size,90);
  for(const type of ['single','multi','judge'])assert.equal(items.filter(q=>q.type===type).length,30);
  for(const q of items)assert.ok(q.answer.length&&q.answer.every(a=>q.options.some(v=>v.key===a)));
});
