import {createRequire} from 'node:module';
import {semantic} from './quality-semantic.mjs';
const sharp=createRequire(new URL('../../work/qingtone-ai/package.json',import.meta.url))('sharp');
// One cache per source, never keyed by filename or shared across photos.
export function objectBank(thumb,signal,segment=semantic){
 const queries=new Map(),items=new Map();let reads=0;
 function put(id,label,m,role){
  if(!m?.pixels)return;
  items.set(id,{id,label,mask:m,role,usedBy:new Set()});
 }
 function query(q){
  const key=JSON.stringify(q);signal.throwIfAborted();
  if(!queries.has(key)){
   const id='object-'+(queries.size+1);
   queries.set(key,Promise.resolve(segment(thumb,q,signal)).then(m=>{
    signal.throwIfAborted();put(id,q.text||'點選物件',m,'candidate');return m;
   }));
  }else reads++;
  return queries.get(key);
 }
 function use(id,task){
  const item=items.get(id);
  if(item){item.usedBy.add(task);return item.mask}
 }
 function accept(m,spot,label){
  const [l,t,r,b]=spot.bounds,{width:w,height:h}=m,pixels=Buffer.alloc(w*h);
  // Retain the chosen connected instance, not other faces on the same page.
  let start=-1,d=Infinity;
  for(let y=Math.round(t*h);y<Math.round(b*h);y++)for(let x=Math.round(l*w);x<Math.round(r*w);x++){
   const i=x+y*w;if(m.pixels[i]<128)continue;
   const dist=Math.hypot((x+.5)/w-spot.u,(y+.5)/h-spot.v);
   if(dist<d){d=dist;start=i}
  }
  if(start<0)return;
  const queue=[start];pixels[start]=255;
  for(let j=0;j<queue.length;j++){
   const i=queue[j],x=i%w;
   for(const k of [i-w,i+w,x?i-1:-1,x<w-1?i+1:-1])if(k>=0&&k<w*h&&m.pixels[k]>=128&&!pixels[k]){
    pixels[k]=255;queue.push(k);
   }
  }
  put('primary',label,{width:w,height:h,pixels,bounds:spot.bounds},'accepted');use('primary','lighting');
 }
 async function exportMasks(w,h){
  const masks=[],images=Object.create(null),scale=Math.min(1,960/Math.max(w,h));
  for(const item of items.values()){
   const {id,label,mask:m,usedBy,role}=item;
   const name=id+'.png';
   const img=await sharp(m.pixels,{raw:{width:m.width,height:m.height,channels:1}})
     .resize(Math.max(1,Math.round(w*scale)),Math.max(1,Math.round(h*scale)),{fit:'fill'}).greyscale().png().toBuffer();
   images[name]=img.toString('base64');
   let n=0,x0=m.width,x1=0,y0=m.height,y1=0;
   for(let i=0;i<m.pixels.length;i++)if(m.pixels[i]>=128){
    n++;let x=i%m.width,y=Math.floor(i/m.width);x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x+1);y1=Math.max(y1,y+1);
   }
   masks.push({id,label,role,file:name,usedBy:[...usedBy],coverage:n/m.pixels.length,bounds:n?[x0/m.width,y0/m.height,x1/m.width,y1/m.height]:null});
  }
  return {images,inventory:{width:w,height:h,queries:queries.size,cacheHits:reads,masks}};
 }
 return {query,accept,put,use,exportMasks};
}
