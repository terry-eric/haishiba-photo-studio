const round=n=>Math.round(n*100)/100;
export function direction(from){
 const points={left:[[0,.5],[1,.5]],right:[[1,.5],[0,.5]],top:[[.5,0],[.5,1]],bottom:[[.5,1],[.5,0]]}[from];
 if(!points)throw Error('未知光源方向');
 return {source:'linear',op:'intersect',points};
}
export function look(recipe,id,targets){
 const plan=structuredClone(recipe),g=plan.global;
 const soft=id==='soft',protect=targets.lighting.colourRisk?.protect;
 plan.curves??={};
 plan.curves[0]=soft?[.023,.264,.532,.777,.982]:[.004,.202,.505,.813,.998];
 g.temperature+=soft?-5:5;
 g.highlights=Math.max(-100,g.highlights-(soft?10:4));
 g.shadows+=soft?5:-3;
 g.saturation+=soft?-8:protect?-2:4;
 for(const l of plan.layers){
  const a=l.adjustments;
  if(l.name==='外圍收光')a.exposure=round(a.exposure*(soft?.45:1.42));
  if(soft&&l.name==='自動補光 · 柔光')a.exposure=round(a.exposure*.72);
 }
 return plan;
}
export function smoothing(row,targets){
 const f=row.fixed;
 if(!f.valid||row.noise==='樣本不足')return null;
 if(!row.risk.noise&&row.noise==='輕微'&&f.luma.to<1.8&&f.chroma.to<2.5)return null;
 const denoise=row.noise==='明顯'||f.chroma.to>=4?78:row.noise==='可見'?58:40;
 return {name:'分區降噪',mask:{source:targets.objects?.protection?.file||'all',luminance:[0,0,.35,.68],feather:3},adjustments:{denoise}};
}
export function improvement(a,b){
 if(!b.fixed.valid||b.fixed.n<.98*a.fixed.n||b.risk.clip&&!a.risk.clip||b.risk.black&&!a.risk.black)return false;
 const from=a.review.edge.to,to=b.review.edge.to;
 if(!(from>0&&to>=.9*from)||Math.abs(a.brightness-b.brightness)>1.5)return false;
 const c=b.fixed.chroma.to-a.fixed.chroma.to,l=b.fixed.luma.to-a.fixed.luma.to;
 return c<=.08&&l<=.08&&Math.min(c,l)<=-.14;
}
