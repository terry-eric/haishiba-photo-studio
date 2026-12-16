import {exposure,measure} from './quality-metrics.mjs';
const clip=(n,a,b)=>Math.max(a,Math.min(n,b));
const quant=(v,p=.5)=>v.length?+v.sort((a,b)=>a-b)[Math.floor((v.length-1)*p)].toFixed(2):null;
const yAt=(rgb,i)=>.2126*rgb[i]+.7152*rgb[i+1]+.0722*rgb[i+2];
const priorities=[/眼睛|眼鼻|臉部|人臉|面部|安全帽|helmet|eyes?|face/i,/人物|行人|人像|車身|機身|燈室|花心|動物|主體|主角|騎士|油箱|subject|person/i,/塔身|花瓣|車輛|山坳|堤防|焦點|輪廓|細節|建築|山峰|衣料|引擎/i];
export function projectMasks(project,w,h){
 if(!project||project.rotation)return [];
 const [x,y,X,Y]=project.crop??[0,0,1,1];
 if(![x,y,X,Y].every(v=>Number.isFinite(v)&&v>=0&&v<=1)||X<=x||Y<=y)throw Error('無效的專案裁切');
 const layers=[];
 for(const m of (project.masks||[]).slice(0,16)){
  if(!m.ai||m.enabled===false||m.opacity===0||(m.aiGrade&&project.aiStyleEnabled===false))continue;
  const {width:a,height:b,data}=m.ai;
  if(!Number.isInteger(a)||!Number.isInteger(b)||a<1||b<1||a*b>5000000||typeof data!=='string')continue;
  const bytes=Buffer.from(data,'base64');
  if(bytes.length!==a*b)continue;
  const name=String(m.name||'局部圖層').slice(0,64);
  const at=(i,j)=>{
   const k=clip(Math.floor((x+(i+.5)/w*(X-x))*a),0,a-1)+a*clip(Math.floor((y+(j+.5)/h*(Y-y))*b),0,b-1);
   return m.invert?255-bytes[k]:bytes[k];
  };
  const priority=m.invert||/背景|反選|周圍|外圍|附近|前方/.test(name)?-1:priorities.findIndex(p=>p.test(name));
  layers.push({name,at,priority});
 }
 return layers;
}
export function subjectMask(layers,w,h){
 for(const layer of layers.filter(l=>l.priority>=0).sort((a,b)=>a.priority-b.priority)){
  const width=Math.min(w,320),height=Math.min(h,320),pixels=Buffer.alloc(width*height);
  let max=0,sum=0,sx=0,sy=0;
  for(let j=0;j<height;j++)for(let i=0;i<width;i++){
   const v=layer.at((i+.5)*w/width,(j+.5)*h/height);
   pixels[j*width+i]=v;max=Math.max(max,v);sum+=v;sx+=v*(i+.5);sy+=v*(j+.5);
  }
  if(max<20||sum/max<12||sum/max>width*height*.5)continue;
  let best=-1,center;
  for(let k=0;k<pixels.length;k++){
   const u=k%width+.5,v=Math.floor(k/width)+.5;
   pixels[k]=Math.round(pixels[k]*255/max);
   const score=pixels[k]/255-Math.hypot((u-sx/sum)/width,(v-sy/sum)/height)*3;
   if(score>best){best=score;center=[u/width,v/height]}
  }
  return {name:layer.name,width,height,pixels,center};
 }
}
// Compare deviations from the local end points across actual raster mask transitions.
// Repeated new overshoot is a prompt to inspect the boundary, never a classification.
export function boundary(before,after,w,h,layers){
 const stride=Math.max(3,Math.ceil(Math.max(w,h)/440)),d=Math.max(6,Math.round(stride*1.2));
 let samples=0,hits=0,strongest=0,position=null;
 for(const {name,at} of layers){
  for(let y=2*d;y<h-2*d;y+=stride)for(let x=2*d;x<w-2*d;x+=stride){
   const dx=Math.abs(at(x+d,y)-at(x-d,y)),dy=Math.abs(at(x,y+d)-at(x,y-d));
   if(Math.max(dx,dy)<50)continue;
   const i=(y*w+x)*3,s=(dx>dy?1:w)*3;
   function line(buf,offset){
    let a=i+offset*s;
    return (yAt(buf,a-s)+yAt(buf,a)+yAt(buf,a+s))/3;
   }
   const offsets=[-2*d+1,-Math.round(d/2),0,Math.round(d/2),2*d-1];
   const a=offsets.map(k=>line(before,k)),b=offsets.map(k=>line(after,k));
   // Require a single transition and a newly formed ridge, not just a change in contrast.
   const span=Math.abs(a[4]-a[0]);
   if(span<12||Math.abs(a[1]-a[0])+Math.abs(a[2]-a[1])+Math.abs(a[3]-a[2])+Math.abs(a[4]-a[3])>span+10)continue;
   const ridge=v=>Math.max(Math.max(Math.min(v[1],v[2]),Math.min(v[2],v[3]))-Math.max(v[0],v[4]),Math.min(v[0],v[4])-Math.min(Math.max(v[1],v[2]),Math.max(v[2],v[3])),0);
   const over=Math.min(ridge(b)-ridge(a),ridge(b.map((x,i)=>x-a[i])));
   samples++;
   if(over>=10)hits++;
   if(over>strongest){strongest=over;position={x,y,name}}
  }
 }
 return {samples,hits,position,peak:+strongest.toFixed(1),suspect:hits>=5&&hits/samples>.012};
}
export function compare(a,b,w,h,mask,point,layers=[],anchor=null){
 const step=Math.max(32,Math.ceil(Math.max(w,h)/44));
 const before=[],after=[],edges=[],next=[],shade=[],lift=[],color=[],color2=[],lights=[],lights2=[];
 let sx=0,sy=0,sxy=0,sxx=0,syy=0,n=0;
 for(let y=Math.min(h>>1,Math.floor(step/2));y<h-12;y+=step)for(let x=Math.min(w>>1,Math.floor(step/2));x<w-12;x+=step){
  const subject=point?Math.hypot(x-w*point[0],y-h*point[1])<Math.max(100,Math.min(w,h)*.1):mask?mask.pixels[Math.floor(y/h*mask.height)*mask.width+Math.floor(x/w*mask.width)]>=116:Math.hypot(x/w-.5,y/h-.5)<.32;
  let u=0,v=0,ref=0;
  for(let j=-12;j<=12;j+=4)for(let i=-12;i<=12;i+=4){
   const k=3*((y+j)*w+x+i);u+=yAt(a,k);v+=yAt(b,k);if(anchor)ref+=yAt(anchor,k);
  }
  u/=49;v/=49;
  sx+=u;sy+=v;sxy+=u*v;sxx+=u*u;syy+=v*v;n++;
  if(subject){before.push(u);after.push(v)}
  const originalLight=anchor?ref/49:u;
  if(!subject&&(originalLight>=94||originalLight<=9))continue;
  const p=measure(a,w,h,x,y),q=measure(b,w,h,x,y);
  if(subject&&p.count>=5&&q.count>=5){edges.push(p.edge);next.push(q.edge)}
  if(originalLight<94&&originalLight>9&&p.flat>=.6&&q.flat>=.6&&p.rough<11&&q.rough<11){
   shade.push(u);lift.push(v);color.push(p.chroma);color2.push(q.chroma);lights.push(p.luma);lights2.push(q.luma);
  }
 }
 const corr=(n*sxy-sx*sy)/Math.sqrt((n*sxx-sx*sx)*(n*syy-sy*sy));
 if(Number.isFinite(corr)&&corr<.58)throw Error('兩圖內容或構圖不相符，請確認裁切與方向。');
 const pair=(a,b,min=3)=>({n:a.length,from:a.length>=min?quant(a):null,to:a.length>=min?quant(b):null});
 const subject=pair(before,after,1),edge=pair(edges,next),shadow=pair(shade,lift,6),chroma=pair(color,color2,6),luma=pair(lights,lights2,6);
 const bounds=boundary(a,b,w,h,layers),original=exposure(a),final=exposure(b),alerts=[];
 if(shadow.from!=null&&shadow.to>shadow.from+3&&((chroma.to>chroma.from*1.17&&chroma.to>chroma.from+.65)||(luma.to>luma.from*1.17&&luma.to>luma.from+.55)))alerts.push('暗部噪點增加');
 if(edge.from!=null&&edge.to<edge.from*.87)alerts.push('邊緣變柔');
 if(final.white>original.white+.12)alerts.push('新增高光截斷');
 if(final.channel>original.channel+.5)alerts.push('通道觸頂增加');
 if(final.black>original.black+.25)alerts.push('暗部損失');
 if(final.pink>original.pink+.04)alerts.push('粉紅高光增加');
 if(bounds.suspect)alerts.push('遮罩邊緣待查');
 return {subject,edge,shadow,chroma,luma,bounds,original,final,alerts,correlation:Number.isFinite(corr)?+corr.toFixed(3):null};
}
