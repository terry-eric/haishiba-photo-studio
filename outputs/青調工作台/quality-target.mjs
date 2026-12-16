import {measure} from './quality-metrics.mjs';
import {concept,semantic} from './quality-semantic.mjs';

const clamp=(x,lo=0,hi=1)=>Math.min(hi,Math.max(lo,x));
const round=n=>Math.round(n*1000)/1000;
const read=(m,u,v)=>m?m.pixels[clamp(Math.floor(v*m.height),0,m.height-1)*m.width+clamp(Math.floor(u*m.width),0,m.width-1)]/255:0;
const bell=(x,s)=>Math.exp(-.5*(x/s)**2);
function geometry(mask){
 if(!mask)return {bounds:[0,0,1,1],center:[.5,.5]};
 let l=1,t=1,r=0,b=0,x=0,y=0,n=0;
 for(let i=0;i<mask.pixels.length;i++){
  if(mask.pixels[i]<112)continue;
  const u=(i%mask.width+.5)/mask.width,v=(Math.floor(i/mask.width)+.5)/mask.height;
  l=Math.min(l,u);r=Math.max(r,u);t=Math.min(t,v);b=Math.max(b,v);
  x+=u;y+=v;n++;
 }
 return {bounds:n?[l,t,r,b]:[0,0,1,1],center:mask.center||(n?[x/n,y/n]:[.5,.5])};
}
function agree(a,b){
 let aa=0,bb=0,both=0;
 for(let j=0;j<144;j++)for(let i=0;i<144;i++){
  const u=(i+.5)/144,v=(j+.5)/144;
  const m=read(a,u,v)>.35,n=read(b,u,v)>.35;
  if(m)aa++;if(n)bb++;if(m&&n)both++;
 }
 return both/Math.max(1,Math.min(aa,bb));
}
function probe(rgb,w,h,x,y){
 // Evaluate contrast on a coarser scale first so isolated noisy pixels do not win.
 let sum=0,ss=0,clipped=0,structure=0,n=0;
 const dx=Math.max(1,Math.floor(Math.min(w,168)/16)),dy=Math.max(1,Math.floor(Math.min(h,120)/12));
 const luma=(i,j)=>{const k=(j*w+i)*3;return rgb[k]*.2126+rgb[k+1]*.7152+rgb[k+2]*.0722};
 for(let j=Math.max(0,y-dy*6);j<Math.min(h,y+dy*6);j+=dy)
 for(let i=Math.max(0,x-dx*8);i<Math.min(w,x+dx*8);i+=dx){
  const z=luma(i,j);
  sum+=z;ss+=z*z;n++;
  if(z<=6||z>=249)clipped++;
  if(i>=dx&&j>=dy)structure+=clamp((Math.max(Math.abs(z-luma(i-dx,j)),Math.abs(z-luma(i,j-dy)))-10)/35);
 }
 const mean=sum/n,dev=Math.sqrt(Math.max(0,ss/n-mean*mean));
 const light=clamp((mean-7)/34)*clamp((249-mean)/34)*(1-clipped/n);
 return {light,mean,dev,clipped:clipped/n,texture:clamp(structure/n*3.6)};
}
function seeds(rgb,w,h,guide,sam,kind){
 const source=sam||guide,{center,bounds}=geometry(source);
 const [l,t,r,b]=bounds,bw=Math.max(.015,r-l),bh=Math.max(.015,b-t);
 const focus=geometry(guide).center,step=Math.max(6,Math.ceil(Math.max(w,h)/118));
 const all=[];
 for(let y=Math.min(h>>1,Math.floor(step/2));y<h;y+=step)for(let x=Math.min(w>>1,Math.floor(step/2));x<w;x+=step){
  const u=x/w,v=y/h,m=read(guide,u,v),s=read(sam,u,v);
  if(source&&read(source,u,v)<.32)continue;
  const nx=(u-l)/bw,ny=(v-t)/bh;
  const nearby=bell((u-focus[0]),.21)*bell(v-focus[1],.21);
  const centerWeight=bell((u-center[0])/bw,.36)*bell((v-center[1])/bh,.36);
  let prior=.55*centerWeight+.45*nearby;
  if(kind==='portrait')prior=bell(ny-.205,.16)*bell(nx-.5,.32);
  if(kind==='tower')prior=bell(ny-.23,.22)*bell(nx-.5,.35);
  if(kind==='pet')prior=.45*bell(ny-.55,.29)+.55*nearby;
  if(kind==='vehicle')prior=.45*nearby+.30*bell(ny-.36,.27)+.25*centerWeight;
  if(kind==='ridge'){
   const above=read(source,u,v-Math.max(.02,step*1.6/h));
   const below=read(source,u,v+Math.max(.012,step/h));
   // A continuous skyline with relatively uniform sky above it is more
   // informative than a foreground twig or a dense patch of forest.
   const sky=probe(rgb,w,h,x,Math.max(0,y-Math.max(65,Math.round(h*.04))));
   const smooth=clamp(1-sky.dev/32);
   prior=.58*clamp(below-above)+.38*bell(nx-.5,.28)+.14*bell(ny,.35)+.65*smooth;
  }
  const z=probe(rgb,w,h,x,y);
  if(kind==='flower')prior=.48*prior+.32*clamp(z.mean/170)+.45*z.texture;
  const structure=.44*clamp(z.dev/37)+.3*z.texture+.26*z.light;
  const anchor=kind==='ridge' ? .04 : kind==='portrait' ? .09 : .18;
  const relevance=(sam ? .15*s : 0)+(guide?anchor*m:0)+.36*prior;
  const score=relevance+.31*structure-.4*z.clipped;
  all.push({x,y,prior,relevance,m,s,z,score});
 }
 return all.sort((a,b)=>b.score-a.score);
}
function diverse(all,w,h){
 const chosen=[];
 const gap=Math.min(175,Math.min(w,h)*.075);
 for(const scale of [1,.62,.34,.15]){
  for(const item of all){
   if(chosen.every(t=>Math.hypot(item.x-t.x,(item.y-t.y)*1.28)>gap*scale))chosen.push(item);
   if(chosen.length>=8)return chosen;
  }
  if(chosen.length>=5)break;
 }
 return chosen;
}
export function choosePosition(rgb,w,h,guide,semanticMask,term,reason){
 let sam=semanticMask,overlap=null;
 if(sam&&guide){
  overlap=agree(sam,guide);
  if(overlap<.065){sam=null;reason='模型與原選區不一致'}
 }
 let all=seeds(rgb,w,h,guide,sam,term.kind);
 if(!all.length){reason='主體範圍沒有可用樣本';sam=null;guide=null;all=seeds(rgb,w,h,null,null,'object')}
 const candidates=diverse(all,w,h).map(({x,y,z,m,s,prior,relevance})=>{
  const tile=measure(rgb,w,h,x,y,Math.min(112,w-16,h-16));
  const edge=tile.count>=5?tile.edge:null;
  const usable=z.mean>=15&&z.mean<=240&&z.clipped<.36&&z.dev>=7;
  const detail=.26*clamp(z.dev/43)+.21*z.texture+.23*clamp(tile.count/52)+.30*clamp((edge||0)/.27);
  const score=relevance+.36*detail+.10*z.light-.4*z.clipped-(usable?0:.45);
  return {x,y,score:round(score),brightness:round(z.mean),contrast:round(z.dev),clipped:round(z.clipped),
   edge,edges:tile.count,luma:tile.luma,chroma:tile.chroma,semantic:round(s),guide:round(m),prior:round(prior),usable};
 }).sort((a,b)=>b.score-a.score);
 const winner=candidates[0],solid=candidates.filter(c=>c.usable&&c.edges>=5);
 const support=!!(sam&&winner.semantic>=.5&&(!guide||overlap>.20));
 const confidence=!winner.usable||winner.edges<5||solid.length<2||(!guide&&!sam)?'低':
    support&&solid.length>=3&&winner.edges>=15&&winner.clipped<.18?'高':'中';
 const why=!winner.usable?'主體過暗、過亮或反差不足':winner.edges<5||solid.length<2?'可辨識的輪廓不足':reason||(!support?'缺少一致的語意選區':confidence==='高'?'選區與多處清晰輪廓相符':'局部輪廓證據有限');
 return {mode:'auto',label:term.label,guide:guide?.name||(guide?'顯著主體':null),engine:sam?'SAM 3':guide?.name?'圖層':guide?'顯著主體':'全圖',
  prompt:term.text||null,overlap:overlap==null?null:round(overlap),reason:why,confidence,review:confidence==='低'||!!reason,
  candidates,position:[winner.x,winner.y]};
}
export async function autoPosition(rgb,w,h,guide,layers,thumb,signal,bank,light){
 const primary=bank?.use('primary','quality');
 if(primary){
  const role=({face:'portrait',person:'portrait',motorcycle:'vehicle',airplane:'vehicle',mountain:'ridge',flower:'flower'})[light.prompt]||'object';
  const selected=choosePosition(rgb,w,h,primary,primary,{label:light.label,text:light.prompt,kind:role});
  selected.objectId='primary';
  // A single mask is not independent confirmation from two models.
  if(!guide||agree(guide,primary)<.20){
   if(selected.confidence==='高')selected.confidence='中';
   selected.review=true;selected.reason='共用主體輪廓，與顯著區重疊有限';
  }
  selected.overlap=guide?round(agree(guide,primary)):null;
  return selected;
 }
 const term=concept(guide,layers);
 const center=geometry(guide).center;
 if(!guide&&!term.text)return choosePosition(rgb,w,h,null,null,term,'沒有可靠的主體遮罩，改用全圖比較');
 const q=term.text?{text:term.text}:{point:center};
 const result=await (bank?bank.query(q):semantic(thumb,q,signal));
 return choosePosition(rgb,w,h,guide,result.pixels?result:null,term,result.reason);
}
