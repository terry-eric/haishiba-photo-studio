import {samAvailable} from './models.mjs';
import {lightScene,colourRisk} from './light-scene.mjs';
import {lightLimits} from './light-plan.mjs';
import {semantic} from './quality-semantic.mjs';
import {mediaTest,evaluate} from './light-decision.mjs';
const prompts={
 jellyfish:['jellyfish','水母'],aquarium:['fish','水族生物'],torii:['torii gate','鳥居'],gate:['gate','門樓'],shrine:['shrine','神社'],
 person:['face','人臉'],sport:['person','運動員'],cat:['cat eyes','貓眼'],dog:['dog face','狗臉'],bird:['bird','鳥'],animal:['animal','動物'],
 statue:['figurine','雕像'],food:['food','餐點'],drink:['drink','飲品'],motorcycle:['motorcycle','機車'],bicycle:['bicycle','單車'],car:['car','汽車'],
 mountain:['mountain','山景'],sunset:['sun','日輪周圍'],flower:['flower','花朵'],boat:['boat','船隻'],airplane:['airplane','飛機'],building:['building','建築']
};
// Resolve separate instances before locating the light. A thin edge or a point
// selected in the quality panel must never pull the light away from its subject.
export function objects(mask){
 const {width:w,height:h,pixels}=mask,visited=new Uint8Array(w*h),groups=[];
 for(let i=0;i<w*h;i++){
  if(visited[i]||pixels[i]<128)continue;
  const queue=[i];visited[i]=1;
  let l=w,r=0,t=h,b=0,sx=0,sy=0;
  for(let k=0;k<queue.length;k++){
   const j=queue[k],x=j%w,y=j/w|0;
   sx+=x+.5;sy+=y+.5;l=Math.min(l,x);r=Math.max(r,x+1);t=Math.min(t,y);b=Math.max(b,y+1);
   for(const z of [j-w,j+w,x?j-1:-1,x<w-1?j+1:-1]){
    if(z>=0&&z<w*h&&!visited[z]&&pixels[z]>=128){visited[z]=1;queue.push(z)}
   }
  }
  const n=queue.length;
  if(n<Math.max(4,.000055*w*h))continue;
  const u=sx/n/w,v=sy/n/h;
  groups.push({u,v,l:l/w,r:r/w,t:t/h,b:b/h,area:n/(w*h),score:n/(1+3*((u-.5)**2+(v-.46)**2))});
 }
 return groups.sort((a,b)=>b.score-a.score);
}
export function locate(mask,kind,groups=objects(mask)){
 const a=groups[0],b=groups[1];
 if(!a)return null;
 let {u,v}=a,reason='依主要物件的面積和位置選擇受光中心',review=false;
 const height=a.b-a.t;
 if(kind==='torii'||kind==='gate'||kind==='shrine'){
  if(a.r-a.l<.18||height<.14||a.u<.12||a.u>.88)return null;
  // The centroid of a portal often lands in the opening. Prefer a continuous lintel.
  const {width:w,height:h,pixels}=mask;
  let best=0,point=null;
  const middle=(a.l+a.r)/2;
  for(let y=Math.floor(a.t*h);y<Math.min(h,(a.t+height*.55)*h);y++){
   let count=0,center=null;
   for(let x=Math.floor(a.l*w);x<a.r*w;x++){
    if(pixels[y*w+x]<128)continue;
    const c=(x+.5)/w;count++;
    if(center===null||Math.abs(c-middle)<Math.abs(center-middle))center=c;
   }
   if(center===null||Math.abs(center-middle)>.12*(a.r-a.l))continue;
   const row=(y+.5)/h,span=count/(w*(a.r-a.l));
   const score=span-.7*Math.abs((row-a.t)/height-.18);
   if(span>.45&&score>best){best=score;point=[center,row]}
  }
  if(!point)return null;
  [u,v]=point;reason='沿主體上方連續橫梁找中心，避開門洞與畫面邊緣';
 }else if(kind==='jellyfish'||kind==='aquarium'){
  const {width:w,height:h,pixels}=mask;
  let best=-Infinity;
  const step=Math.max(1,Math.round(Math.min(w,h)*.025));
  for(let y=step;y<h-step;y++)for(let x=step;x<w-step;x++){
   if(pixels[y*w+x]<128)continue;
   const i=(x+.5)/w,j=(y+.5)/h;
   if(i<a.l||i>a.r||j<a.t||j>a.b)continue;
   let body=0;
   for(const dy of [-step,0,step])for(const dx of [-step,0,step])body+=pixels[(y+dy)*w+x+dx]/255;
   const score=body/9-1.4*Math.hypot(i-a.u,j-a.v)-.45*Math.hypot(i-.5,j-.5);
   if(score>best){best=score;u=i;v=j}
  }
  if(!Number.isFinite(best))return null;
  review=groups.filter(g=>g.area>a.area*.18).length>1||a.area<.006;
  reason='依水中主體的連續輪廓選點，避免補在物件間的暗水域';
 }else if(kind==='building'&&(a.u<.12||a.u>.88||a.v>.91)){
  return null;
 }else if(kind==='sunset'){
  if(a.area>.05||a.b>.9)return null;
  reason='定位日輪，用亮度遮罩保護最亮的部分';
 }else if(kind==='cat'){
  if(b&&b.area>a.area*.25&&Math.abs(a.v-b.v)<.09&&Math.abs(a.u-b.u)<.55){
   u=(u+b.u)/2;v=(v+b.v)/2;reason='兩眼之間，柔光同時涵蓋雙眼';
  }else if(b&&b.area>a.area*.25&&Math.abs(a.u-b.u)>.04&&Math.abs(a.v-b.v)<.75*Math.abs(a.u-b.u)&&Math.hypot(a.u-b.u,a.v-b.v)<.50){
   u=(a.u+b.u)/2;v=(a.v+b.v)/2;reason='兩處眼部選區略有傾斜，採中點輕補並保留複查';review=true
  }else{reason='眼部選區中心，請確認是否涵蓋雙眼';review=true}
 }else if(kind==='statue'&&b&&b.area>a.area*.4&&Math.abs(a.v-b.v)<.2&&Math.abs(a.u-b.u)<.42){
  u=(a.u+b.u)/2;v=(a.t+b.t)*.5+height*.38;reason='兩個相鄰主體共用柔光，中心設在兩者之間';
 }else if(kind==='mountain'){
  v=a.t+.24*height;reason='以山稜下方的中景為中心，保留天空亮度';review=true;
 }else if(kind==='drink'||kind==='motorcycle'||kind==='statue'||kind==='sport'||kind==='body'){
  v=a.t+height*({drink:.26,motorcycle:.36,statue:.37,sport:.32,body:.16})[kind];
  reason='依物件上半部配置柔光，避開底座與地面';
 }else if(kind==='person'){
  if(a.area<.0015||a.b-a.t>.75)return null;
  reason='優先照亮可辨識的人臉，避開周圍高反差文字';
 }
 return {u,v,reason,review,count:groups.length,bounds:[a.l,a.t,a.r,a.b]};
}
export async function lightPosition(thumb,w,h,signal=new AbortController().signal,image,metrics,bank){
 const risk=await colourRisk(thumb);
 const result=await detect(thumb,w,h,signal,risk,bank);
 result.colourRisk=risk;
 if(typeof metrics==='function')metrics=await metrics(result);
 await evaluate(result,thumb,w,h,image,metrics);
 result.limits=lightLimits(result,metrics);
 return result;
}
async function detect(thumb,w,h,signal,risk,bank){
 signal.throwIfAborted();
 let scenes=[];
 try{scenes=await lightScene(thumb)}catch{signal.throwIfAborted()}
 const first=scenes[0],kind=first?.score>=19?first.name:'other';
 if(!samAvailable())return {mode:'auto',label:'未選裝語意分割',engine:scenes.length?'CLIP':'全圖',scene:kind,scenes,
  attempts:[],review:true,confidence:'低',position:null,missingModel:'SAM 3'};
 const attempts=[],tried=new Set();
 const cache=new Map();
 const query=text=>{
  if(bank)return bank.query({text});
  if(!cache.has(text))cache.set(text,semantic(thumb,{text},signal));
  return cache.get(text);
 };
 let filter;
 async function attempt(type,custom){
  const pair=custom||prompts[type];if(!pair||tried.has(pair[0]))return;
  const [text,label]=pair;tried.add(text);signal.throwIfAborted();
  const mask=await query(text);
  signal.throwIfAborted();
  let groups=mask.pixels?objects(mask):[],rejected=[];
  if(groups.length){
   filter??=await mediaTest(thumb,first?.score??0,signal,objects,query);
   ({groups,rejected}=await filter(groups,text==='face',risk.protect));
   if(text==='person'){
    const excluded=attempts.find(a=>a.text==='face')?.rejected||[];
    groups=groups.filter(g=>!excluded.some(({bounds:[l,t,r,b]})=>g.l<=(l+r)/2&&g.r>=(l+r)/2&&g.t<=(t+b)/2&&g.b>=(t+b)/2&&g.b<b+.8*(b-t)));
   }
  }
  const spot=groups.length?locate(mask,type,groups):null;
  attempts.push({text,found:!!spot,rejected,reason:spot?undefined:rejected[0]?.reason||mask.reason||'選區不可靠'});
  if(!spot)return;
  bank?.accept(mask,spot,label);
  const ambiguous=scenes.length<2||first.score-scenes[1].score<.85;
  return {mode:'auto',engine:'CLIP + SAM 3',label,scene:kind,scenes,attempts,prompt:text,...spot,
   confidence:spot.review?'低':ambiguous||type!==kind?'中':'高',review:spot.review||ambiguous,
   position:[Math.round(spot.u*(w-1)),Math.round(spot.v*(h-1))]};
 }
 // Scenic photographs can still have a prominent foreground portrait.
 let choice;
 if(['mountain','forest','building','sea','night','other'].includes(kind))choice=await attempt('person');
 choice??=await attempt(kind);
 if(!choice&&kind==='torii')choice=await attempt('shrine');
 if(!choice&&kind==='gate')choice=await attempt(kind,['arch','拱門']);
 if(!choice&&kind==='aquarium')choice=await attempt('jellyfish');
 if(!choice&&kind==='person')choice=await attempt('body',['person','人物上半身']);
 if(!choice&&['dog','cat'].includes(kind))choice=await attempt('head',['animal head','動物頭部']);
 if(!choice&&kind==='statue')choice=await attempt(kind,['statue','雕像']);
 if(choice)return choice;
 return {mode:'auto',label:'無可靠主體',engine:'CLIP + SAM 3',scene:kind,scenes,attempts,review:true,confidence:'低',position:null};
}
