const clip=(n,l,h)=>Math.min(h,Math.max(l,n)),round=n=>Math.round(n*100)/100;
export function lightLimits(s,metrics){
 const low=s.confidence==='低',fallback=!s.prompt,colour=!!s.colourRisk?.protect;
 const grainGuard=low&&!colour&&['可見','明顯'].includes(metrics?.noise);
 const scale=colour?.16:fallback?.18:low?.4:1;
 return {scale,grainGuard,cap:colour?.08:fallback?.08:low?.16:.82,globalCap:colour?(s.colourRisk.p99>=242?0:.08):grainGuard?.26:fallback?.35:low?.85:2.48,
  radius:low?.31:.245,previewEV:colour?.06:fallback?.06:low?.12:.42,
  ...(s.apply===false||fallback?{cap:0,previewEV:0}:{})};
}
export function globalExposure(s,metrics,frame){
 const [,p10,mid,,p99]=frame,night=p10<16&&mid<65;
 return round(Math.min(lightLimits(s,metrics).globalCap,clip(2.05*Math.log2(209/Math.max(50,p99))+(mid<68?.14:0),.08,p99<90?2.48:night?1.84:1.58)));
}
export function lightPlan(photo,lighting,metrics,light){
 const s=lighting;
 const spot=(radius,feather,options={})=>{
  const [px,py]=s.position,[w,h]=[metrics.width,metrics.height],u=px/(w-1),v=py/(h-1);
  const dx=Math.min(radius*Math.min(w,h)/w,u,1-u),dy=Math.min(radius*Math.min(w,h)/h,v,1-v);
  return {source:'ellipse',box:[u-dx,v-dy,u+dx,v+dy],feather,...options};
 };
 const [,p10,mid,,p99]=light.frame,focus=light.subject?.[2]??mid;
 const local=s.apply===true&&!!s.position;
 const noisy=metrics.noise==='明顯',soft=s.confidence==='低',high=p99>200,night=p10<16&&mid<65;
 const {scale,cap,globalCap,radius,grainGuard}=lightLimits(s,metrics);
 const colour=!!s.colourRisk?.protect;
 const exposure=globalExposure(s,metrics,light.frame);
 const fill=round(Math.min(cap,clip((122-focus*2**(exposure/2.18))/105+.16,.12,noisy?.46:.82)*scale));
 const shadows=Math.round(clip(Math.round((83-p10)*.34),6,noisy?16:26)*(soft?Math.sqrt(scale):1));
 if(colour){
  const nearLimit=globalCap===0;
  return {photo,global:{exposure,shadows:0,highlights:nearLimit?-10:-4,saturation:nearLimit?-3:0,temperature:0,tint:0},
   layers:local?[{name:'自動補光 · 柔光',mask:spot(radius,76,{luminance:[0,.025,.55,.83]}),adjustments:{exposure:fill,temperature:0,saturation:0}}]:[]};
 }
 const layers=[
 ...(local?[
 {name:'自動補光 · 柔光',mask:spot(radius,70,{luminance:[0,.025,.61,.88]}),adjustments:{exposure:fill,temperature:Math.round(4*scale),saturation:Math.round(3*scale)}},
 {name:'主體層次',mask:spot(.4,48,{luminance:[.014,.08,.35,.61],combine:[{op:'intersect',source:'subject',feather:10}]}),adjustments:{exposure:round(clip((110-focus)/240,.04,.29)*scale),shadows:Math.round(8*scale),saturation:Math.round(2*scale)}},
 {name:'外圍收光',mask:spot(.52,100,{invert:true}),adjustments:{exposure:round((night?-.19:-.28)*scale),saturation:Math.round(-4*scale),temperature:Math.round(-3*scale)}},
 ]:[]),
 {name:'亮部保護',mask:{source:'all',luminance:[.54,.85,1,1],feather:9},adjustments:{highlights:high?-24:-10,exposure:high?-.15:-.04,temperature:4}},
 {name:'暗面冷調',mask:{source:'all',luminance:[0,0,.12,.37],feather:16},adjustments:{temperature:-5,tint:-2,saturation:-3}}
 ];
 if(p99<90)layers.splice(local?3:0,1);
 const plan={photo,global:{exposure,shadows,highlights:high?-34:-15,saturation:grainGuard?5:night?8:11,temperature:2,tint:-1},
 curves:{0:[night?.014:.008,night?.241:.227,.519,.797,1],1:[.003,.24,.504,.764,1],2:[.004,.252,.505,.751,1],3:[.014,.263,.501,.739,.991]},layers};
 return plan;
}
