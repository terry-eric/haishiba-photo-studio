import {test} from 'node:test';
import assert from 'node:assert/strict';
import {objectDifference} from '../outputs/青調工作台/subject-objects.mjs';

const width=180,height=120;
const shape=fn=>Uint8Array.from({length:width*height},(_,i)=>fn(i%width,Math.floor(i/width))?255:0);
const object=shape((x,y)=>x>=40&&x<105&&y>=24&&y<105);
const obstacle=shape((x,y)=>x>=111&&x<145&&y>=35&&y<60);
const initial=object.map((v,i)=>v||obstacle[i]);

function pick(...masks){
  return async ([x,y])=>{
    assert.ok(x>0&&x<1&&y>0&&y<1);
    const i=Math.floor(y*height)*width+Math.floor(x*width);
    return masks.find(m=>m[i]);
  };
}

test('automatic prompts isolate the secondary object without eroding the primary',async()=>{
  const copy=initial.slice();
  const out=await objectDifference(initial,width,height,pick(object,obstacle));
  assert.ok(out);
  assert.deepEqual(initial,copy);
  assert.deepEqual(out.mask,object);
  assert.deepEqual(initial.map((a,i)=>Math.round(a*(1-out.cut[i]/255))),out.mask);
});
test('no independent object evidence keeps the original mask',async()=>{
  assert.equal(await objectDifference(initial,width,height,pick(object)),null);
  assert.equal(await objectDifference(initial,width,height,async()=>null),null);
  const tiny=shape((x,y)=>x<3&&y<3);
  assert.equal(await objectDifference(tiny,width,height,async()=>assert.fail()),null);
});
test('two equally plausible subjects must not suppress one another',async()=>{
  const a=shape((x,y)=>x>=23&&x<74&&y>=10&&y<100);
  const b=shape((x,y)=>x>=102&&x<153&&y>=10&&y<100);
  assert.equal(await objectDifference(a.map((v,i)=>v||b[i]),width,height,pick(a,b)),null);
});
test('a small nested part cannot remove an object',async()=>{
  const detail=shape((x,y)=>x>=72&&x<97&&y>=40&&y<59);
  assert.equal(await objectDifference(object,width,height,pick(detail,object)),null);
});
