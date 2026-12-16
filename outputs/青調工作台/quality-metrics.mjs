// Input is oriented, full-resolution sRGB. Use the same measurements on JPEG and rendered RAW.
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const q=(x,p)=>x.length?x.slice().sort((a,b)=>a-b)[Math.floor(p*(x.length-1))]:null;
const round=x=>x==null?null:Math.round(x*100)/100;
export function exposure(rgb) {
  let black=0,white=0,channel=0,pink=0,neutral=0,sumR=0,sumB=0;
  const n=rgb.length/3;
  for(let i=0;i<rgb.length;i+=3){
    const r=rgb[i],g=rgb[i+1],b=rgb[i+2],hi=Math.max(r,g,b),lo=Math.min(r,g,b);
    if(hi<=2)black++;
    if(lo>=253)white++;
    if(hi>=254)channel++;
    if(r>=240&&b>=206&&g+42<Math.min(r,b))pink++;
    if(lo>62&&hi<237&&hi-lo<30){neutral++;sumR+=r-g;sumB+=b-g}
  }
  const pct=k=>Math.round(k/n*100000)/1000;
  const r=sumR/neutral,b=sumB/neutral;
  const cast=neutral<n*.03?'中性區不足':Math.max(Math.abs(r),Math.abs(b),Math.abs(r-b))<10?'未見明顯偏移':
    r-b>10?'暖偏候選':b-r>10?'冷偏候選':r+b>0?'洋紅偏移候選':'偏綠候選';
  return {black:pct(black),white:pct(white),channel:pct(channel),pink:pct(pink),cast,neutral:pct(neutral)};
}
// Robust deviations from a local, symmetric high pass. Reject slopes, texture and clipped pixels.
// Values are diagnostic residuals in display levels, not a calibrated sensor ISO estimate.
export function measure(rgb,w,h,cx,cy,size=64){
  const n=Math.min(size,w-16,h-16), x=clamp(Math.round(cx-n/2),8,w-8-n),y=clamp(Math.round(cy-n/2),8,h-8-n);
  const stride=n+16,Y=new Float32Array(stride*stride);
  for(let j=0;j<stride;j++){
    let k=((y+j-8)*w+x-8)*3;
    for(let i=0;i<stride;i++,k+=3)Y[j*stride+i]=.2126*rgb[k]+.7152*rgb[k+1]+.0722*rgb[k+2];
  }
  let flat=[],colors=[],edges=[],vertical=[],horizontal=[],rough=0;
  const S=stride;
  for(let v=8;v<n+8;v+=2)for(let u=8;u<n+8;u+=2){
    const i=v*S+u,t=Y[i],k=((y+v-8)*w+x+u-8)*3;
    const gx=Math.abs(Y[i+2]+Y[i+3]+Y[i+S+2]-Y[i-2]-Y[i-3]-Y[i+S-2])/3;
    const gy=Math.abs(Y[i+2*S]+Y[i+3*S]+Y[i+1+2*S]-Y[i-2*S]-Y[i-3*S]-Y[i+1-2*S])/3;
    rough+=Math.min(gx+gy,60);
    if(t>9&&t<246&&gx+gy<10&&Math.abs(t-.25*(Y[i-5]+Y[i+5]+Y[i-5*S]+Y[i+5*S]))<13){
      const r=rgb[k]-.25*(rgb[k-6]+rgb[k+6]+rgb[k-6*w]+rgb[k+6*w]);
      const g=rgb[k+1]-.25*(rgb[k-5]+rgb[k+7]+rgb[k+1-6*w]+rgb[k+1+6*w]);
      const b=rgb[k+2]-.25*(rgb[k-4]+rgb[k+8]+rgb[k+2-6*w]+rgb[k+2+6*w]);
      flat.push(Math.abs(.2126*r+.7152*g+.0722*b));colors.push(Math.abs(r-g),Math.abs(b-g));
    }
    // A high-contrast transition must be reasonably monotone across a 15 px scan.
    if(Math.max(gx,gy)<13)continue;
    const a=gx>gy?1:S,b=gx>gy?S:1;
    const line=j=>(Y[j-b]+2*Y[j]+Y[j+b])/4;
    const start=line(i-7*a),end=line(i+7*a),span=end-start;
    if(Math.abs(span)<36||(t-start)/span<.13||(t-start)/span>.87)continue;
    let prev=start,total=0,maxRise=0;
    for(let m=-6;m<=7;m++){const s=line(i+m*a);total+=Math.abs(s-prev);maxRise=Math.max(maxRise,Math.abs(s-prev));prev=s}
    if(total<1.25*Math.abs(span)){
      const slope=Math.min(1,maxRise/Math.abs(span));edges.push(slope);
      if(gx>gy*1.6)vertical.push(slope);
      if(gy>gx*1.6)horizontal.push(slope);
    }
  }
  const count=Math.ceil(n/2)**2,valid=flat.length>=count*.32;
  return {x:x+Math.floor(n/2),y:y+Math.floor(n/2),flat:round(flat.length/count),rough:round(rough/count),
    luma:valid?round(1.326*q(flat,.5)):null,chroma:valid?round(1.326*q(colors,.5)):null,
    edge:round(q(edges,.55)),count:edges.length,
    vertical:vertical.length>=5?round(q(vertical,.55)):null,horizontal:horizontal.length>=5?round(q(horizontal,.55)):null};
}
export function assess(rgb,w,h,mask,point){
  const observations=[];
  const step=Math.max(32,Math.ceil(Math.max(w,h)/35));
  for(let y=Math.min(h/2,step/2);y<h;y+=step)for(let x=Math.min(w/2,step/2);x<w;x+=step){
    const tile=measure(rgb,w,h,x,y),dx=x/w-.5,dy=y/h-.5;
    tile.center=Math.max(.05,1-1.8*(dx*dx+dy*dy));
    tile.fg=mask?mask.pixels[Math.floor(y/h*mask.height)*mask.width+Math.floor(x/w*mask.width)]/255:0;
    observations.push(tile);
  }
  // Reject textured patches even when some pixels happened to pass the high-pass gate.
  const valid=observations.filter(t=>t.luma!=null&&t.flat>=.52&&t.rough<11);
  const hasMask=mask&&observations.filter(t=>t.fg>.5).length>=3;
  const isSubject=t=>point?Math.hypot((t.x/w-point[0])*w,(t.y/h-point[1])*h)<Math.max(100,Math.min(w,h)*.11):hasMask?t.fg>.46:t.center>.73;
  const area=observations.filter(isSubject);
  const targetPoint=point||mask?.center;
  const priority=t=>targetPoint?1/(1+Math.hypot(t.x-targetPoint[0]*w,t.y-targetPoint[1]*h)/step):(.55+.45*t.center)*(hasMask?.68+.32*t.fg:1);
  const pick=(a,f)=>a.reduce((r,t)=>!r||f(t)>f(r)?t:r,null);
  const edgeTiles=area.filter(t=>t.count>=5);
  const detail=pick(edgeTiles.length?edgeTiles:area,t=>priority(t)*Math.sqrt(1+Math.min(40,t.count))*Math.min(1,.35+t.rough/23))||observations[0];
  const rate=t=>Math.max(t.luma/3.5,t.chroma/5);
  const subjectFlat=valid.filter(isSubject);
  // A recurring signal across flat tiles is stronger evidence than one noisy texture.
  const scores=valid.map(rate),stat=q(scores,.81),local=subjectFlat.length>=6?q(subjectFlat.map(rate),.76):null;
  const worst=stat==null?null:Math.max(stat,local||0);
  const target=pick(valid,t=>-Math.abs(rate(t)-worst)+.18*t.flat+.07*t.center+(isSubject(t)?.08:0))||observations[0];
  const noise=valid.length<5?'樣本不足':worst>=1?'明顯':worst>=.62?'可見':'輕微';
  const e=q(edgeTiles.map(t=>t.edge),.58);
  const focus=edgeTiles.length<3?'邊緣不足':e<.215?'偏柔，請複查':e<.24?'略柔':'邊緣清楚';
  const outside=observations.filter(t=>!isSubject(t)&&t.count>=5);
  const direction=key=>{const values=edgeTiles.map(t=>t[key]).filter(v=>v!=null);return values.length>=5?q(values,.5):null};
  const vertical=direction('vertical'),horizontal=direction('horizontal');
  const other=outside.length>=6?q(outside.map(t=>t.edge),.58):null;
  let focusHint='缺少足夠邊緣，請改選有輪廓的細節。';
  if(edgeTiles.length>=3){
    focusHint='未看到明確的方向差異。';
    if(vertical&&horizontal&&Math.max(vertical,horizontal)>1.35*Math.min(vertical,horizontal)&&Math.min(vertical,horizontal)<.22)focusHint='不同方向的邊緣差異較大，請檢查拖影與物體紋理。';
    else if(other&&e>other*1.18&&e>=.235)focusHint='主體比周圍清晰，請保留可能的景深效果。';
    else if(other&&other>e*1.18&&e<.22)focusHint='周圍比主體清晰，請核對焦點位置。';
    else if(e<.215)focusHint='主體偏柔，僅憑這張照片無法區分霧氣、失焦或移動。';
  }
  const sum=exposure(rgb);
  const flags=[];
  if(noise==='明顯')flags.push('噪點');
  if(focus.startsWith('偏柔'))flags.push('清晰度');
  if(sum.white>=.5)flags.push('高光');
  if(sum.black>=1)flags.push('暗部');
  if(sum.pink>=.05)flags.push('粉紅亮部');
  if(sum.channel>=3)flags.push('通道截斷');
  if(sum.cast.endsWith('候選'))flags.push('色調');
  return {width:w,height:h,scope:point?'指定位置':hasMask?'顯著主體':'中央候選區',focus,edge:e,edgeTiles:edgeTiles.length,noise,
    luma:round(q(valid.map(t=>t.luma),.81)),chroma:round(q(valid.map(t=>t.chroma),.81)),
    subjectLuma:round(q(subjectFlat.map(t=>t.luma),.76)),subjectChroma:round(q(subjectFlat.map(t=>t.chroma),.76)),
    focusHint,vertical,horizontal,other,samples:valid.length,tiles:observations.length,flags,exposure:sum,regions:[detail,target].map(({x,y})=>({x,y}))};
}
