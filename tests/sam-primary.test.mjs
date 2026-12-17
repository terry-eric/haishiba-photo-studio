import {test} from 'node:test';
import assert from 'node:assert/strict';
import {samSubject} from '../outputs/青調工作台/subject-objects.mjs';

const w=100,h=100;
const square=Uint8Array.from({length:w*h},(_,i)=>i%w>30&&i%w<70&&i>3000&&i<7000?255:0);
test('specific prompt selects the actual SAM contour directly',async()=>{
  const calls=[];
  const r=await samSubject(async word=>{calls.push(word);return square;},'motorcycle',null,w,h);
  assert.deepEqual(calls,['motorcycle']);
  assert.equal(r.scene,'vehicle');
  assert.equal(r.mask,square);
});
test('a missing mountain can select a road, without merging vehicles',async()=>{
  const calls=[];
  const r=await samSubject(async word=>{calls.push(word);return word==='road'?square:null;},'mountain',null,w,h);
  assert.deepEqual(calls,['mountain','road']);
  assert.equal(r.scene,'road');
});
test('manual class takes precedence and cannot silently change targets',async()=>{
  const calls=[];
  const r=await samSubject(async word=>{calls.push(word);return null;},'dog','architecture',w,h);
  assert.equal(r,null);
  assert.deepEqual(calls,['building']);
  await assert.rejects(samSubject(async()=>square,'car','constructor',w,h),/指定類別/);
});
test('unrecognized subject gives an empty selection',async()=>{
  assert.equal(await samSubject(async()=>null,undefined,null,w,h),null);
});
test('generic object removes isolated noise without filling holes',async()=>{
  const noisy=square.slice();noisy[5]=255;noisy[5050]=0;
  const r=await samSubject(async word=>word==='object'?noisy:null,undefined,null,w,h);
  assert.equal(r.mask[5],0);
  assert.equal(r.mask[5050],0);
  assert.equal(r.mask[5051],255);
});
