import test from 'node:test';
import assert from 'node:assert/strict';
import {STAGES} from '../src/music-theory/content.js';
import {catalogFor,normalizeCollection,recordCollection,readCollection,saveCollection,clearCollection,COLLECTION_KEY} from '../src/music-theory/collection.js';
test('도감: 이름 38종과 학습 ID 40종, 옥타브 구분',()=>{
  const c=catalogFor(STAGES);
  assert.equal(c.length,40);
  assert.equal(new Set(c.map(x=>x.stageId+'|'+x.label)).size,38);
  assert(c.some(x=>x.tokenId==='n:C4')&&c.some(x=>x.tokenId==='n:C5'));
});
test('도감: 실제 획득과 학습 획득을 중복 없이 누적',()=>{
  let c=recordCollection(null,STAGES,'jazz-chord','n:B4',{learned:true});
  c=recordCollection(c,STAGES,'jazz-chord','n:B4',{physical:true});
  assert.equal(c.items.length,1);assert(c.items[0].physical&&c.items[0].learned);
  assert.equal(recordCollection(c,STAGES,'fake','fake',{physical:true}).items.length,1);
});
test('도감: 유효성, 재로딩 및 이 게임 전용 초기화',()=>{
  const m=new Map([['other','intact']]);const store={getItem:k=>m.get(k),setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)};
  const c=normalizeCollection({items:[{stageId:'guide-tone',tokenId:'n:F4',physical:true},{stageId:'guide-tone',tokenId:'garbage',learned:true}]},STAGES);
  saveCollection(store,c);assert.equal(readCollection(store,STAGES).items.length,1);
  assert.deepEqual(clearCollection(store),{version:1,items:[]});
  assert.equal(m.get('other'),'intact');assert(!m.has(COLLECTION_KEY));
});
