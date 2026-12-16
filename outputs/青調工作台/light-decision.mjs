import {createRequire} from 'node:module';
import {sceneStyleScores} from './scene-style.mjs';
import {globalExposure} from './light-plan.mjs';
const sharp=createRequire(new URL('../../work/qingtone-ai/package.json',import.meta.url))('sharp');
const media=[['screen',4456,3750],['poster',3574],['photograph',13135,8853],['picture',1674,525,320,2569],['page',7978,2504]]
 .map(([k,...ids])=>[k,[49406,320,1125,539,320,...ids,49407]]);
const inside=(g,m)=>g.l>=m.l-.012&&g.t>=m.t-.012&&g.r<=m.r+.012&&g.b<=m.b+.012;
function overlap(g,mask){
 if(!mask?.pixels)return 0;
 const {width:w,height:h,pixels}=mask;
 let hits=0,n=0;
 for(let y=Math.floor(g.t*h);y<g.b*h;y++)for(let x=Math.floor(g.l*w);x<g.r*w;x++){
  n++;if(pixels[y*w+x]>=128)hits++;
 }
 return hits/Math.max(1,n);
}
// A person in front of a screen can overlap its box without belonging to its pixels.
export function depicted(g,{face,bodies=[],frames=[],mask,likely=false,colour=false}){
 const size=g.b-g.t;
 const body=face?bodies.find(p=>p.l<=g.u&&p.r>=g.u&&p.t<=g.v+.02&&p.b>=g.v):g;
 const extendsDown=!!body&&body.b>g.b+.8*size;
 const frame=frames.find(m=>m.area>g.area*1.35&&inside(g,m)&&(!body||inside(body,m))&&overlap(g,mask)>.62);
 if(frame)return '位於照片或螢幕選區內，沒有延伸到外面的身體';
 const edge=Math.min(g.u,g.v,1-g.u,1-g.v)<.14;
 if(likely&&face&&g.area<.02&&!extendsDown&&edge&&(colour||body?.area<.045))
  return '畫面有展示平面的特徵，邊緣小臉下方缺乏連續身形';
 return null;
}
export async function mediaTest(thumb,score,signal,objects,query){
 let scores={};
 try{scores=await sceneStyleScores(thumb,media)}catch{signal.throwIfAborted()}
 const [key,value]=Object.entries(scores).sort((a,b)=>b[1]-a[1])[0]||['',0];
 const likely=value>=23&&value>=score-.5;
 const load=async text=>{const mask=await query(text);return {mask,groups:mask.pixels?objects(mask):[]}};
 return async (groups,face,colour)=>{
  const suspect=face&&groups.some(g=>g.area<.025);
  if(!suspect&&!likely)return {groups,rejected:[]};
  const bodies=face?(await load('person')).groups:[];
  const plane=await load(likely?key:'photograph');
  signal.throwIfAborted();
  const rejected=[];
  const kept=groups.filter(g=>{
   const reason=depicted(g,{face,bodies,frames:plane.groups,mask:plane.mask,likely,colour});
   if(reason)rejected.push({reason,bounds:[g.l,g.t,g.r,g.b],cue:key,score:+value.toFixed(2)});
   return !reason;
  });
  return {groups:kept,rejected};
 };
}
export async function measure(image,s,w,h){
 const sample=await image.resize(450,450,{fit:'inside'}).greyscale().raw().toBuffer({resolveWithObject:true});
 const {width:sw,height:sh}=sample.info,frame=[],subject=[];
 const u=s.position?.[0]/(w-1),v=s.position?.[1]/(h-1);
 for(let k=0;k<sample.data.length;k++){
  frame.push(sample.data[k]);
  if(s.position&&Math.hypot(k%sw+.5-u*sw,Math.floor(k/sw)+.5-v*sh)<.19*Math.min(sw,sh))subject.push(sample.data[k]);
 }
 const stats=a=>{a.sort((x,y)=>x-y);return [.02,.1,.5,.9,.99].map(q=>a[Math.floor(q*(a.length-1))])};
 return {frame:stats(frame),subject:subject.length?stats(subject):null};
}
export function decide(s,light,metrics){
 const skip=(decision,reason,review=false)=>({apply:false,decision,reason,review,candidatePosition:s.position,position:null});
 if(s.missingModel)return skip('optional-model','未選裝 SAM 3，保留全圖調整。可在智慧布光中以灰柴主體或既有遮罩補光。',true);
 if(!s.position||!light.subject){
  const veto=s.attempts.flatMap(a=>a.rejected||[])[0];
  return veto?skip('depicted','疑似背景照片。'+veto.reason+'，未找到其他可靠主體',true):
   skip('unresolved','沒有可靠主體，保留全圖調整，避免把光補在畫面中央',true);
 }
 const mid=light.frame[2],focus=light.subject[2];
 const gain=2**(globalExposure(s,metrics,light.frame)/2.18);
 const predicted=Math.round(focus*gain),edge=Math.min(s.u,s.v,1-s.u,1-s.v)<.14;
 s.estimate={median:focus,frameMedian:mid,afterGlobal:predicted};
 if(s.prompt==='sun'||(focus>165&&light.subject[3]>=249))return skip('luminous','目標是光源或高亮區，保留亮部細節');
 if(s.colourRisk?.protect&&s.colourRisk.p99>=242)return skip('channel','主色通道已接近飽和，避免局部溢色');
 if(predicted>=135||(predicted>=115&&focus>=mid*1.12))return skip('sufficient','預估全圖調整後主體亮度已足夠');
 if(edge&&focus>=mid*1.25&&s.confidence!=='高')return skip('edge','邊緣候選區已比全圖亮，避免加強前景干擾',true);
 if(focus>=mid&&light.subject[3]*gain>=155&&light.subject[1]>=mid*.78)return skip('balanced','主體中間調沒有偏暗，亮部已有足夠反差');
 return {apply:true,decision:'fill'};
}
export async function evaluate(s,thumb,w,h,image,metrics){
 const light=await measure(image||sharp(thumb),s,w,h);
 return Object.assign(s,decide(s,light,metrics),{light});
}
