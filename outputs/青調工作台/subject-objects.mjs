import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {engineRoot} from './models.mjs';
import {finish} from './finish.mjs';
const requireRuntime=createRequire(new URL('../../work/qingtone-ai/package.json',import.meta.url));

// A point in a thick, confidently selected area is unlikely to hit the background.
function interior(mask,w,h,min=156) {
  const d=new Uint16Array(mask.length);
  for(let y=0,i=0;y<h;y++) for(let x=0;x<w;x++,i++) {
    if(mask[i]<min) continue;
    d[i]=1+Math.min(x?d[i-1]:0,y?d[i-w]:0);
  }
  let best=0,id=-1;
  for(let y=h-1,i=d.length-1;y>=0;y--) for(let x=w-1;x>=0;x--,i--) {
    if(!d[i]) continue;
    d[i]=Math.min(d[i],1+(x+1<w?d[i+1]:0),1+(y+1<h?d[i+w]:0));
    const score=d[i]*(1-.24*Math.hypot((x+.5)/w-.5,(y+.5)/h-.5));
    if(score>best){best=score;id=i}
  }
  if(id<0)return null;
  return {id,radius:d[id],point:[(id%w+.5)/w,(Math.floor(id/w)+.5)/h]};
}

function overlap(a,b,threshold=128) {
  let count=0;
  for(let i=0;i<a.length;i++) if(a[i]>=threshold && b[i]>=threshold) count++;
  return count;
}

function grow(mask,w,h,radius) {
  const out=new Uint8Array(mask.length);
  // Separable sliding occupancy test, independent of the radius in cost.
  const rows=new Uint8Array(mask.length);
  for(let y=0;y<h;y++) {
    let n=0;
    for(let x=-radius;x<w;x++) {
      if(x+radius<w && mask[y*w+x+radius]>=120)n++;
      if(x>radius && mask[y*w+x-radius-1]>=120)n--;
      if(x>=0 && n)rows[y*w+x]=1;
    }
  }
  for(let x=0;x<w;x++) {
    let n=0;
    for(let y=-radius;y<h;y++) {
      if(y+radius<h)n+=rows[(y+radius)*w+x];
      if(y>radius)n-=rows[(y-radius-1)*w+x];
      if(y>=0 && n)out[y*w+x]=1;
    }
  }
  return out;
}

function ramp(a,b,value) {
  const t=Math.min(1,Math.max(0,(value-a)/(b-a)));
  return t*t*(3-2*t);
}

export async function objectDifference(base,w,h,query) {
  const total=overlap(base,base);
  if(total<Math.max(100,base.length*.002) || total>base.length*.78)return null;
  let top=h,bottom=0;
  for(let i=0;i<base.length;i++)if(base[i]>180){
    const y=Math.floor(i/w);
    top=Math.min(top,y); bottom=Math.max(bottom,y);
  }
  if(bottom<=top)return null;
  const samples=[],seen=new Set();
  async function ask(seed) {
    if(!seed || seed.radius<3 || seen.has(seed.id))return null;
    seen.add(seed.id);
    const pixels=await query(seed.point);
    if(!pixels || pixels.length!==base.length || pixels[seed.id]<70)return null;
    const area=overlap(pixels,pixels);
    if(area<24 || area>.82*base.length)return null;
    const hit=overlap(pixels,base);
    const item={pixels,area,hit,iou:hit/(total+area-hit)};
    samples.push(item);
    return item;
  }
  // Look at several parts of the object so that an accessory, pedestal,
  // or a single highlight cannot decide which object to keep.
  await ask(interior(base,w,h));
  for(const f of [.27,.40,.80,.60]) {
    const y=Math.round(top+f*(bottom-top));
    const band=base.map((v,i)=>Math.abs(Math.floor(i/w)-y)<.07*h?v:0);
    await ask(interior(band,w,h));
  }
  let primary=null,best=0;
  for(const a of samples) {
    if(a.iou<.31 || a.hit<a.area*.68)continue;
    let votes=0;
    for(const b of samples)if(b!==a && overlap(a.pixels,b.pixels)>.77*Math.max(a.area,b.area))votes++;
    if(!votes && a.iou<.78)continue;
    const score=a.iou+.55*Math.min(votes,2);
    if(score>best){best=score;primary=a}
  }
  if(!primary)return null;
  const keep=primary.pixels;
  const residual=base.map((v,i)=>keep[i]>24?0:v);
  for(let j=0;j<8;j++) {
    const seed=interior(residual,w,h,95);
    if(!seed || seed.radius<Math.max(3,.005*Math.min(w,h)))break;
    const part=await ask(seed);
    for(let i=0;i<residual.length;i++) {
      if((part && part.pixels[i]>85) || (Math.abs(i%w-seed.id%w)<w*.035 &&
          Math.abs(Math.floor(i/w)-Math.floor(seed.id/w))<h*.035))residual[i]=0;
    }
  }
  const other=new Uint8Array(base.length);
  let objects=0;
  for(const part of samples) {
    if(part===primary || part.hit<Math.max(25,total*.003) ||
       overlap(keep,part.pixels)>.13*Math.min(part.area,primary.area))continue;
    // Two similarly sized, equally plausible subjects are ambiguous.
    if(part.hit>.57*primary.hit && part.hit<1.22*primary.hit && part.hit/part.area>.68)return null;
    let added=0;
    for(let i=0;i<base.length;i++){
      if(part.pixels[i]>=128 && other[i]<128 && base[i]>=128)added++;
      other[i]=Math.max(other[i],part.pixels[i]);
    }
    if(added>total*.002)objects++;
  }
  if(!objects)return null;
  const scale=Math.max(w,h)/960;
  const reach=grow(other,w,h,Math.max(1,Math.round(20*scale)));
  const guard=grow(keep,w,h,Math.max(1,Math.round(3*scale)));
  const cut=new Uint8Array(base.length),mask=new Uint8Array(base.length);
  for(let i=0;i<base.length;i++) {
    cut[i]=reach[i]&&!guard[i]?255:Math.round(255*ramp(30,217,other[i])*(1-ramp(76,230,keep[i])));
    mask[i]=Math.round(base[i]*(1-cut[i]/255));
  }
  const fraction=overlap(mask,base)/total;
  if(fraction<.30 || fraction>.999 || overlap(keep,mask)<primary.hit*.96)return null;
  return {mask,cut,objects};
}

// Scene classification supplies words only. All outlines come from SAM 3.
const targets={person:'person',animal:'animal',vehicle:'vehicle',water:'water',architecture:'building',trees:'tree',mountain:'mountain'};
const words={
  person:['person'],sport:['person'],cat:['cat','animal'],dog:['dog','animal'],bird:['bird','animal'],
  animal:['animal'],statue:['statue','figurine','object'],food:['food'],drink:['drink','bottle'],
  motorcycle:['motorcycle','vehicle'],bicycle:['bicycle','vehicle'],car:['car','vehicle'],
  mountain:['mountain','road','tree'],forest:['road','tree'],sunset:['sun','water'],sea:['sea','water'],
  night:['person','building'],flower:['flower'],building:['building'],boat:['boat'],airplane:['airplane'],
  jellyfish:['jellyfish'],aquarium:['fish'],gate:['gate','building'],torii:['torii gate','gate'],shrine:['shrine','building']
};
const groups={cat:'animal',dog:'animal',bird:'animal',fish:'animal',jellyfish:'animal',
  motorcycle:'vehicle',car:'vehicle',bicycle:'vehicle',boat:'vehicle',airplane:'vehicle',
  sea:'water',gate:'architecture',shrine:'architecture','torii gate':'architecture',road:'road',
  ...Object.fromEntries(Object.entries(targets).map(([k,v])=>[v,k]))};

// Filter tiny disconnected islands only on ambiguous single-object prompts.
// Keep soft boundary pixels and never fill gaps inside the subject.
function cleanObject(mask,w,h){
  const labels=new Uint32Array(mask.length),queue=new Uint32Array(mask.length),sizes=[0];
  let largest=0;
  for(let i=0;i<mask.length;i++){
    if(mask[i]<50||labels[i])continue;
    const label=sizes.length;
    labels[i]=label;queue[0]=i;
    let n=1;
    for(let j=0;j<n;j++){
      const p=queue[j],x=p%w,y=Math.floor(p/w);
      for(let r=Math.max(0,y-1);r<=Math.min(h-1,y+1);r++)
        for(let c=Math.max(0,x-1);c<=Math.min(w-1,x+1);c++){
          const k=r*w+c;
          if(mask[k]>=50&&!labels[k]){labels[k]=label;queue[n++]=k;}
        }
    }
    sizes.push(n);largest=Math.max(largest,n);
  }
  return mask.map((v,i)=>sizes[labels[i]]>=Math.max(3,largest*.008)?v:0);
}

export async function samSubject(ask,label,target,w,h){
  if(target!=null&&!Object.hasOwn(targets,target))throw Error('無法選取指定類別。');
  const prompts=target?[targets[target]]:[...new Set([...(words[label]??[]),'object','foreground object'])];
  for(const prompt of prompts){
    let mask=await ask(prompt);
    if(!mask)continue;
    const generic=prompt==='object'||prompt==='foreground object';
    if(generic)mask=cleanObject(mask,w,h);
    const area=overlap(mask,mask);
    if(!area||(!target&&(area<w*h*.001||area>w*h*.90)))continue;
    const check=generic?await objectDifference(mask,w,h,ask):null;
    return {mask,check,prompt,scene:target||groups[prompt]||'subject'};
  }
  return null;
}

let last;
export async function samMasks(photo,guide,{kind='subject',target=null,snow=false}={}){
  if(target!=null&&!Object.hasOwn(targets,target))throw Error('無法選取指定類別。');
  const {width:w,height:h}=guide.info;
  const key=createHash('sha256').update(photo).digest('hex')+'-'+w+'x'+h;
  const cache=last?.key===key?last:{key,subjects:new Map()};
  const needSubject=kind!=='sky'&&!cache.subjects.has(target);
  const needSky=!target&&cache.sky===undefined;
  const needSnow=snow&&cache.snow===undefined;
  if(needSubject||needSky||needSnow){
    const sharp=requireRuntime('sharp');
    const png=await sharp(photo,{limitInputPixels:90000000}).autoOrient().flatten({background:'#e9e9e9'})
      .toColourspace('srgb').resize(1440,1440,{fit:'inside',withoutEnlargement:true}).png().toBuffer();
    const labels=needSubject&&!target?await import('./light-scene.mjs').then(m=>m.lightScene(png)).catch(()=>[]):[];
    await finish(png,join(engineRoot,'lightcraft-cli.exe'),AbortSignal.timeout(28000),'objects',async select=>{
      const ask=async query=>{
        try{
          const {width,height,pixels}=await select(query);
          return await sharp(pixels,{raw:{width,height,channels:1}}).resize(w,h,{fit:'fill',kernel:'linear'}).greyscale().raw().toBuffer();
        }catch(error){
          if(/沒有找到這個物件|nothing matching|no (?:mask|object|match).*found/i.test(error.message))return null;
          throw error;
        }
      };
      if(needSubject)cache.subjects.set(target,await samSubject(ask,labels[0]?.name,target,w,h));
      if(needSky)cache.sky=await ask('sky');
      if(needSnow)cache.snow=await ask('snow');
    });
    last=cache;
  }
  return {subject:cache.subjects.get(target),sky:cache.sky,snow:cache.snow};
}
