import {createRequire} from 'node:module';
import {assess,measure} from './quality-metrics.mjs';
import {compare} from './quality-compare.mjs';
import {look,smoothing,improvement} from './looks.mjs';
const sharp=createRequire(new URL('../../work/qingtone-ai/package.json',import.meta.url))('sharp');
const round=x=>Math.round(x*100)/100,positive=v=>Math.max(0,v);
const median=a=>a.length?a.sort((x,y)=>x-y)[(a.length-1)>>1]:null;
const yAt=(buf,i)=>.2126*buf[i]+.7152*buf[i+1]+.0722*buf[i+2];
// Choose flat patches once on the original. Never preferentially drop patches that got noisier.
export function shadowProbe(ref,w,h){
 const grid=[],step=Math.max(64,Math.ceil(Math.max(w,h)/44));
 for(let y=step>>1;y<h-12;y+=step)for(let x=step>>1;x<w-12;x+=step){
  const k=3*(y*w+x),val=yAt(ref,k);
  if(val<=9||val>=94)continue;
  const m=measure(ref,w,h,x,y);
  if(m.flat>=.60&&m.rough<11&&m.luma!=null)grid.push([x,y,m]);
 }
 return buf=>{
  const from=[],to=[];
  for(const [x,y,m] of grid){
   const n=measure(buf,w,h,x,y);
   if(n.luma!=null){from.push(m);to.push(n)}
  }
  const valid=to.length>=6&&to.length>=grid.length*.85;
  const pair=k=>({from:valid?median(from.map(t=>t[k])):null,to:valid?median(to.map(t=>t[k])):null});
  return {available:grid.length,n:to.length,valid,chroma:pair('chroma'),luma:pair('luma')};
 };
}
function brightness(buf,w,h,center){
 const [cx,cy]=center,r=Math.max(8,Math.round(Math.min(w,h)*.075)),step=Math.max(1,Math.floor(r/60));
 let sum=0,n=0;
 for(let y=Math.max(0,cy-r);y<Math.min(h,cy+r);y+=step)for(let x=Math.max(0,cx-r);x<Math.min(w,cx+r);x+=step){
  if((x-cx)**2+(y-cy)**2>r*r)continue;
  sum+=yAt(buf,3*(y*w+x));n++;
 }
 return round(sum/n);
}
const clipping=['新增高光截斷','通道觸頂增加','粉紅高光增加'];
export function issues(q,f){
 const flags=[...q.alerts];
 const rising=p=>p.to>p.from*1.17&&p.to>p.from+.6;
 if(f.valid&&(rising(f.chroma)||rising(f.luma))&&!flags.includes('暗部噪點增加'))flags.push('暗部噪點增加');
 return {noise:flags.includes('暗部噪點增加'),clip:flags.some(a=>clipping.includes(a)),black:flags.includes('暗部損失'),flags};
}
export function alternative(plan,first,level){
 const copy=structuredClone(plan),g=copy.global,{noise,clip,black}=first.risk;
 if(noise||clip){
  const gain=noise&&first.noise==='明顯'?[.56,.32]:[.6,.25];
  g.exposure=round(g.exposure*gain[level]);
  if(noise)g.shadows=Math.round(g.shadows*(level?.58:.8));
  if(clip){
   g.highlights=Math.max(-90,g.highlights-(level?34:18));
   g.saturation=Math.min(g.saturation,level?-3:0);
   for(const l of copy.layers)if(l.adjustments.exposure>0)l.adjustments.exposure=round(l.adjustments.exposure*(level?.55:.82));
  }
 }
 if(black){
  g.shadows=Math.min(65,g.shadows+(level?18:9));
  for(const l of copy.layers)if(l.name==='外圍收光')l.adjustments.exposure=round(l.adjustments.exposure*(level?.2:.6));
 }
 return copy;
}
export function penalty(a,initial){
 const {risk:r,review:q,fixed:f}=a;
 const delta=p=>p.from==null?0:positive(p.to-p.from);
 const grain=f.valid?Math.max(delta(f.chroma)/.65,delta(f.luma)/.55):Math.max(delta(q.chroma)/.65,delta(q.luma)/.55);
 const floor=Math.min(85,initial.before+.6*positive(initial.brightness-initial.before));
 const lost=positive(initial.brightness-a.brightness);
 const darkness=positive(floor-a.brightness);
 const softness=q.edge.from==null?0:positive(.9*q.edge.from-q.edge.to);
 const e=q.final,b=q.original;
 return round((r.clip?14:0)+(r.black?10:0)+(r.noise?2:0)+grain+
  12*positive(e.white-b.white)+3*positive(e.channel-b.channel)+6*positive(e.black-b.black)+
  (a.noise==='明顯'&&r.noise?2:0)+.045*lost+.32*darkness+50*softness+
  (initial.fixed.valid&&!f.valid?15:0));
}
export function selectAttempt(rows){
 const first=rows[0];
 let winner=0;
 for(const [i,a] of rows.entries()){
  a.penalty=penalty(a,first);
  const newRisk=['clip','black','noise'].some(k=>a.risk[k]&&!first.risk[k]);
  const lostSubject=a.brightness+3<Math.min(72,first.before+.43*positive(first.brightness-first.before));
  const lostEdge=a.review.edge.from!=null&&a.review.edge.to<.84*a.review.edge.from&&!first.risk.flags.includes('邊緣變柔');
  a.eligible=i===0||!(newRisk||lostSubject||lostEdge);
  if(a.eligible&&a.penalty+.12<rows[winner].penalty)winner=i;
 }
 return winner;
}
export async function postcheck(reference,targets,original,render,options={}){
 const {width:w,height:h}=targets.metrics;
 const point=targets.selection.position.map((v,i)=>v/((i?h:w)-1));
 const center=targets.lighting.position||targets.selection.position;
 const decode=async input=>{
  const {data,info}=await sharp(input,{limitInputPixels:55000000}).removeAlpha().toColourspace('srgb').raw().toBuffer({resolveWithObject:true});
  if(info.width!==w||info.height!==h||info.channels!==3)throw Error('修後複查尺寸或色彩空間不符');
  return data;
 };
 const base=await decode(reference),probe=shadowProbe(base,w,h),before=brightness(base,w,h,center);
 const rows=[],versions=[];
 async function trial(recipe){
  const version=await render(recipe,rows.length);
  const raw=await decode(version.path);
  const review=compare(base,raw,w,h,null,point),fixed=probe(raw),risk=issues(review,fixed);
  const metrics=assess(raw,w,h,null,point);
  rows.push({global:recipe.global,noise:metrics.noise,focus:metrics.focus,brightness:brightness(raw,w,h,center),before,review,fixed,risk});
  versions.push({...version,recipe});
 }
 await trial(original);
 const first=rows[0],r=first.risk;
 if(r.noise||r.clip||r.black){
  for(let level=0;level<2;level++){
   const next=alternative(original,first,level);
   if(versions.some(v=>JSON.stringify(v.recipe)===JSON.stringify(next)))continue;
   await trial(next);
   const last=rows.at(-1);
   if(!last.risk.flags.length&&selectAttempt(rows)===rows.length-1)break;
  }
 }
 const baseIndex=selectAttempt(rows),layer=smoothing(rows[baseIndex],targets);
 let winner=baseIndex;
 const denoise={before:baseIndex,accepted:false,strength:layer?.adjustments.denoise||0};
 if(layer){
  const next=structuredClone(versions[winner].recipe);
  next.layers.push(layer);
  await trial(next);
  denoise.trial=rows.length-1;
  denoise.accepted=improvement(rows[winner],rows.at(-1));
  if(denoise.accepted)winner=denoise.trial;
 }
 const looks=[{id:'balanced',index:winner}];
 if(options.variants){
  for(const id of ['soft','focus']){
   await trial(look(versions[looks[0].index].recipe,id,targets));
   looks.push({id,index:rows.length-1});
  }
  const choices=looks.map(x=>rows[x.index]);
  const best=selectAttempt(choices);
  const pick=options.choose?looks.find(x=>x.id===options.choose):looks[best];
  if(!pick)throw Error('版本不存在');
  winner=pick.index;
 }
 const selected=looks.find(l=>l.index===winner).id;
 const final=rows[winner],remaining=final.risk.flags.slice();
 if(!final.fixed.valid||final.noise==='樣本不足')remaining.push('暗部噪點樣本不足');
 if(final.noise==='明顯')remaining.push('修後噪點明顯');
 if(final.brightness<35&&targets.lighting.apply)remaining.push('主體仍暗');
 const reason=[baseIndex?'明暗回調':'保留初始曝光',denoise.accepted?'採用分區降噪':layer?'降噪未通過複查':'未啟用降噪',options.choose?'指定 '+selected:'依技術指標選用 '+selected].join('，');
 return {chosen:versions[winner],restore:winner!==rows.length-1,variants:looks.map(l=>({...l,...versions[l.index]})),
  report:{version:2,center,attempts:rows,winner,reason,remaining,review:remaining.length>0,looks,selected,denoise}};
}
