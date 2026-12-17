import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refineDepthGaps } from '../outputs/青調工作台/segmentation.mjs';

function fixture(pixel,w=130,h=90) {
  const mask=new Uint8Array(w*h), depth=new Float32Array(w*h), rgb=new Uint8Array(3*w*h);
  for (let i=0;i<mask.length;i++) {
    const [a,z,c]=pixel(i%w,Math.floor(i/w));
    mask[i]=a;depth[i]=z;rgb.set(c,3*i);
  }
  const saved=mask.slice();
  const result=refineDepthGaps(mask,rgb,depth,w,h);
  assert.deepEqual(mask,saved);
  assert.ok(result.every((v,i)=>v<=mask[i]));
  return (x,y)=>result[x+y*w];
}

const green=[90,147,65], black=[42,36,31], white=[241,240,235];

test('only a matching background with independent depth evidence can cut a gap',()=>{
  const make=(z,c)=>fixture((x,y)=>{
    if(x<43) return [0,65,green];
    if(x>=52 && x<61 && y>39 && y<49) return [255,z,c];
    return [255,156,black];
  });
  const gap=make(67,green);
  assert.ok(gap(56,45)<35);
  assert.equal(gap(50,45),255);
  assert.equal(make(155,green)(56,45),255);
  assert.equal(make(67,white)(56,45),255);
});

test('a closer surface must continue beyond the selection to be suppressed',()=>{
  const make=continuous=>fixture((x,y)=>{
    if(y>36 && y<55 && x>66 && (continuous || x<99)) return [x<99?255:0,193,white];
    return x<99?[255,136,black]:[0,50,green];
  });
  assert.ok(make(true)(93,44)<30);
  assert.equal(make(false)(93,44),255);
  assert.equal(make(true)(53,44),255);
});

test('thin foreground, missing depth and tiny frames survive',()=>{
  const fine=fixture((x,y)=> x>60||y===44 ? [255,168,white] : [0,58,green]);
  assert.equal(fine(36,44),255);
  assert.equal(fine(36,43),0);
  const original=new Uint8Array([0,127,255]);
  assert.deepEqual(refineDepthGaps(original,new Uint8Array(9),null,3,1),original);
  assert.deepEqual(refineDepthGaps(original,new Uint8Array(9),new Float32Array(3),3,1),original);
});
