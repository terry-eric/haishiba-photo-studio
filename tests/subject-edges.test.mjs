import {test} from 'node:test';
import assert from 'node:assert/strict';
import {refineSubjectEdges} from '../outputs/青調工作台/segmentation.mjs';
import {lightPlan} from '../outputs/青調工作台/light-plan.mjs';

function sample(w, h, pixel) {
  const alpha = new Float32Array(w*h), rgb = new Uint8Array(w*h*3);
  for (let i = 0; i < alpha.length; ++i) {
    const [p, colour] = pixel(i%w, Math.floor(i/w));
    alpha[i] = p;
    rgb.set(colour, 3*i);
  }
  const original = alpha.slice();
  const result = refineSubjectEdges(alpha, rgb, w, h);
  assert.deepEqual(alpha, original);
  assert.ok(result.every(a => a >= 0 && a <= 1));
  return (x, y) => result[y*w+x];
}

test('equal luminance colours: remove a two-pixel halo without eroding the subject', () => {
  const at = sample(96, 60, x => [x < 50 ? 1 : 0, x < 48 ? [180,65,45] : [50,90,180]]);
  assert.ok(at(47,30) > .9);
  assert.ok(at(48,30) < .26 && at(49,30) < .26);
});

test('a missed opening matching the background fades, a distinct badge stays opaque', () => {
  const sky = [55,138,210], metal = [39,39,42];
  const at = sample(120, 90, (x,y) => {
    if (x < 30 || x > 98) return [0,sky];
    if (x > 40 && x < 46 && y > 32 && y < 42) return [1,sky];
    if (x > 40 && x < 46 && y > 55 && y < 65) return [1,[192,120,10]];
    return [1,metal];
  });
  assert.ok(at(43,37) < .26);
  assert.ok(at(43,60) > .97 && at(39,37) > .97);
});

test('preserve thin strands, genuine holes, ambiguous colours and edge pixels', () => {
  const at = sample(90,60,(x,y) => {
    const strand = x < 40 && y === 28;
    const subject = strand || (x >= 40 && (x < 55 || x > 59));
    return [Number(subject),subject ? [240,235,230] : [33,72,61]];
  });
  assert.ok(at(23,28) > .9 && at(23,27) < .15);
  assert.ok(at(57,24) < .1 && at(89,59) > .98);
  const soft = sample(18,3, () => [.5,[80,125,174]]);
  assert.ok(Math.abs(soft(0,2)-.5) < .001);
  assert.equal(sample(1,1, () => [0,[23,93,41]])(0,0),0);
});

test('the automatic detail mask keeps the final subject boundary sharp', () => {
  const result = lightPlan('fixture.png',{apply:true, position:[250,150],prompt:'bike',confidence:'高'},
    {width:500,height:300}, {frame:[0,50,120,160,230]});
  const detail = result.layers.find(l => l.name === '主體層次').mask;
  assert.ok(detail.feather > 0);
  assert.equal(detail.combine.at(-1).op,'intersect');
  assert.equal(detail.combine.at(-1).source,'subject');
  assert.equal(detail.combine.at(-1).feather,0);
});
