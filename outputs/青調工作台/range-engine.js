"use strict";
// Pre-crop photo coordinates throughout. Depth controls run near -> far, while the
// interchange PNG follows the conventional white = near representation.
const rangeEngine = (() => {
  function validate(ok, message) { if (!ok) throw Error(message); }
  const finite = (x, max=1) => Number.isFinite(x) && x>=0 && x<=max;
  function stops(input, softness, label) {
    validate(Array.isArray(input) && [2,4].includes(input.length) &&
      input.every((v,i)=>finite(v) && (!i || v>=input[i-1])) && input[0]<input.at(-1),
      label+" 需 2 或 4 個由小到大的 0–1 數值，首尾不可相等。");
    if (input.length===4) return input;
    const [a,d]=input, fade=Math.min((d-a)/2,softness);
    return [a, a===0 ? 0 : a+fade, d===1 ? 1 : d-fade, d];
  }
  function weight([a,b,c,d],v) {
    if (v<a || v>d) return 0;
    if (v<b) return colorRamp(a,b,v);
    if (v>c) return 1-colorRamp(c,d,v);
    return 1;
  }
  function pixel({w,h},p) {
    validate(Array.isArray(p) && p.length===2 && p.every(x=>finite(x)), "取樣點需為 [x,y]，座標 0–1。");
    return Math.min(w-1,Math.floor(w*p[0]))+w*Math.min(h-1,Math.floor(h*p[1]));
  }
  function sampleRGB(data,p) {
    const i=pixel(data,p)*4;
    return Array.from(data.rgb.slice(i,i+3));
  }
  function palette(m,data) {
    validate([m.rgb,m.colors,m.samples].filter(x=>x!==undefined).length===1, "請擇一提供 rgb、colors 或 samples。");
    const list=m.rgb!==undefined ? [m.rgb] : m.colors ?? m.samples;
    validate(Array.isArray(list) && list.length>=1 && list.length<=5,"請提供 1–5 個色樣。");
    return list.map(v=>{
      if (m.samples!==undefined) return sampleRGB(data,v);
      validate(Array.isArray(v) && v.length===3 && v.every(x=>finite(x,255)),"色樣需要 3 個 0–255 的 RGB 數值。");
      return [...v];
    });
  }
  function colorWeight(colors,tolerance,rgb,j) {
    let distance=Infinity;
    for (const c of colors) {
      const r=rgb[j]-c[0],g=rgb[j+1]-c[1],b=rgb[j+2]-c[2];
      distance=Math.min(distance,r*r+g*g+b*b);
    }
    return 1-colorRamp(tolerance*.45,tolerance,Math.sqrt(distance)/255);
  }
  function recipe(m) {
    // Only round-trip recipes which the four-handle editor can completely reproduce.
    if (!m || typeof m!=="object" || Array.isArray(m)) return null;
    try {
      const keys=Object.keys(m);
      if (m.source==="color" && keys.every(k=>["source","colors","rgb","tolerance"].includes(k))) {
        const tolerance=m.tolerance ?? .18;
        if (finite(tolerance) && tolerance>=.001) return {source:"color",colors:palette(m),tolerance};
      }
      for (const key of ["luminance","depth"]) {
        if ((m.source===undefined || m.source==="all" || (key==="depth" && m.source==="depth")) &&
          m[key] && keys.every(k=>[key,"source","softness"].includes(k)) && finite(m.softness??.06,.5)) {
          return {source:"all",[key]:stops(m[key],m.softness??.06,key).slice()};
        }
      }
    } catch { /* Ignore invalid metadata. The saved raster remains authoritative. */ }
    return null;
  }
  async function sample(source) {
    const scale=Math.min(1,960/Math.max(source.width,source.height));
    const w=Math.max(1,Math.round(source.width*scale)),h=Math.max(1,Math.round(source.height*scale));
    const preview=await photoGradePreview(source);
    const rgb=await gradePreviewPixels(preview,w,h);
    const hist=new Uint32Array(256);
    const light=Float32Array.from({length:w*h},(_,i)=>{
      const v=.2126*rgb[i*4]+.7152*rgb[i*4+1]+.0722*rgb[i*4+2];
      hist[Math.round(v)]++;
      return v/255;
    });
    const percentiles=[.05,.5,.95].map(p=>{let n=0;return hist.findIndex(t=>(n+=t)>=p*w*h);});
    return {preview,w,h,rgb,light,percentiles,cache:new Map()};
  }
  async function depth(data) {
    if (!data.near) {
      const res=await fetch("./ai/depth",{method:"POST",body:data.preview,signal:AbortSignal.timeout(90000)});
      const result=await res.json();
      const raster=res.ok && readAiRaster(result);
      validate(raster,res.status===404 ? "請重開新版工作室以啟用景深模型。" : result.error || "無法取得本機景深圖。");
      data.near=state.renderer.aiRasterAlpha(raster,data.w,data.h);
      data.depthSource="depth-anything-v2-small";
    }
    return data.near;
  }
  return {stops,weight,pixel,sampleRGB,palette,colorWeight,recipe,sample,depth};
})();
