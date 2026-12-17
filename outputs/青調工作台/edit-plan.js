"use strict";

// A plan is evaluated against the original image, in normalized pre-crop coordinates.
// Keep the working draft separate from the user's history until commit.
const planEditor = (() => {

  const localRanges = { ...EDIT_RANGES, foliage: [0,100], sunset: [0,100], softLight: [-100,100], denoise:[0,100] };
  function check(ok, message) { if (!ok) throw Error(message); }
  function keys(value, allowed) {
    check(value && typeof value === "object" && !Array.isArray(value), "預期 JSON 物件。");
    for (const k of Object.keys(value)) check(allowed.includes(k), "不支援的欄位 " + k);
  }
  function number(x, min, max, name) {
    check(Number.isFinite(x) && x >= min && x <= max, name + " 超出範圍 " + min + " 至 " + max);
    return x;
  }
  function tuple(a, size, name, min = 0, max = 1) {
    check(Array.isArray(a) && a.length === size, name + " 需要 " + size + " 個數值。");
    return a.map(n => number(n, min, max, name));
  }
  function box(value) {
    const b = tuple(value, 4, "box");
    check(b[2] - b[0] >= .005 && b[3] - b[1] >= .005, "範圍須由左上至右下。");
    return b;
  }
  function update(target, values, ranges) {
    keys(values, Object.keys(ranges));
    for (const [k,v] of Object.entries(values)) target[k] = number(v, ...ranges[k], k);
  }
  function canvas(width, height) {
    const c = document.createElement("canvas");
    c.width = width; c.height = height;
    return c.getContext("2d", { willReadFrequently: true });
  }
  const sample=rangeEngine.sample;
  async function semantic(src, data) {
    if (!data.cache.has(src)) {
      const path = src === "sky" ? "sky" : src === "subject" ? "subject?strategy=semantic" :
        "subject?target=" + encodeURIComponent(src);
      const res = await fetch("./ai/" + path, { method: "POST", body: data.preview, signal: AbortSignal.timeout(60000) });
      const result = await res.json();
      const raster = res.ok && readAiRaster(result);
      check(raster, result.error || "本機無法辨識 " + src);
      data.cache.set(src, state.renderer.aiRasterAlpha(raster, data.w, data.h));
    }
    return data.cache.get(src);
  }

  // Preserve original-pixel guidance only for plain subject selections.
  // Do not sharpen a user-defined feather, colour range, or geometric limit.
  function plainSubject(mask) {
    return mask.source === "subject" && !mask.feather &&
      Object.keys(mask).every(k => ["source","feather","op"].includes(k));
  }
  async function maskAlpha(m, data, images, depth = 0) {
    check(depth <= 5, "遮罩組合太深。");
    keys(m, ["source","op","box","points","rgb","colors","samples","tolerance","depth","luminance","softness","feather","invert","combine"]);
    const { w,h,light,rgb } = data;
    const src = m.source ?? "all";
    const bounds = m.box ? box(m.box) : FULL_CROP;
    const [x0,y0,x1,y1] = bounds;
    const alpha = new Uint8Array(w*h).fill(255);
    check(typeof src === "string" && (depth || !m.op), "遮罩來源或運算位置錯誤。");
    if (src.startsWith("layer:")) {
      const item=state.masks.find(a=>String(a.id)===src.slice(6));
      check(item?.ai && !item.extra?.length && !item.color,"請指定現有單一點陣遮罩的 ID。");
      alpha.set(state.renderer.aiRasterAlpha(item.ai,w,h));
      if(item.invert)for(let i=0;i<alpha.length;i++)alpha[i]=255-alpha[i];
    } else if (src === "subject" || src === "sky" || Object.hasOwn(sceneNames, src)) {
      alpha.set(await semantic(src, data));
    } else if (/\.png$/i.test(src)) {
      check(Object.hasOwn(images, src), "找不到灰階遮罩 " + src);
      const bitmap = await createImageBitmap(new Blob([decodeGradeMask({ data: images[src] })], { type: "image/png" }));
      const ctx = canvas(w,h);
      try {
        check(Math.abs(bitmap.width*h - bitmap.height*w) <= Math.max(w,h,bitmap.width,bitmap.height), "灰階遮罩比例與原圖不符。");
        ctx.drawImage(bitmap,0,0,w,h);
      } finally { bitmap.close(); }
      const p = ctx.getImageData(0,0,w,h).data;
      for (let i=0; i<alpha.length; i++) alpha[i] = Math.round((.2126*p[i*4]+.7152*p[i*4+1]+.0722*p[i*4+2])*p[i*4+3]/255);
    } else if (src === "polygon" || src === "linear") {
      const ctx = canvas(w,h);
      check(Array.isArray(m.points) && m.points.length <= 2048 &&
        (src === "linear" ? m.points.length === 2 : m.points.length >= 3), "請提供漸層兩端或多邊形頂點。");
      const points = m.points.map(v => { const [x,y] = tuple(v,2,"points"); return [x*w,y*h]; });
      if (src === "linear") {
        check(points[0].some((v,i) => v !== points[1][i]), "漸層兩端不可重疊。");
        const g = ctx.createLinearGradient(...points[0],...points[1]);
        g.addColorStop(0,"white"); g.addColorStop(1,"black"); ctx.fillStyle=g; ctx.fillRect(0,0,w,h);
      } else {
        ctx.fillStyle="white"; ctx.beginPath(); ctx.moveTo(...points[0]);
        for (const pt of points.slice(1)) ctx.lineTo(...pt);
        ctx.closePath(); ctx.fill();
      }
      const p = ctx.getImageData(0,0,w,h).data;
      for (let i=0;i<alpha.length;i++) alpha[i]=p[4*i];
    } else check(["rect","ellipse","color","all","depth"].includes(src), "未知遮罩來源 " + src);
    if (src === "rect" || src === "ellipse") check(m.box, "幾何遮罩需要 box。");
    check(src==="color" || !("colors" in m || "samples" in m || "rgb" in m),"色樣請搭配 source: color。");
    const colors = src==="color" ? rangeEngine.palette(m,data) : null;
    const tolerance=number(m.tolerance ?? .18,.001,1,"tolerance");
    const fade=number(m.softness ?? .06,0,.5,"softness");
    const lightStops=rangeEngine.stops(m.luminance ?? [0,1],fade,"明度");
    const depthStops=src==="depth" || "depth" in m ? rangeEngine.stops(m.depth,fade,"景深") : null;
    const near=depthStops ? await rangeEngine.depth(data) : null;
    for (let i=0;i<alpha.length;i++) {
      const x=(i%w+.5)/w, y=(Math.floor(i/w)+.5)/h;
      if (x<x0 || x>x1 || y<y0 || y>y1 ||
          (src==="ellipse" && ((2*x-x0-x1)/(x1-x0))**2 + ((2*y-y0-y1)/(y1-y0))**2>1)) {
        alpha[i]=0; continue;
      }
      let weight=rangeEngine.weight(lightStops,light[i]);
      if (near) weight*=rangeEngine.weight(depthStops,1-near[i]/255);
      if (colors) weight*=rangeEngine.colorWeight(colors,tolerance,rgb,i*4);
      alpha[i]=Math.round(alpha[i]*weight);
    }
    const feather=number(m.feather ?? 0,0,100,"feather");
    if (feather) {
      const input=canvas(w,h), output=canvas(w,h);
      const image=input.createImageData(w,h);
      for(let i=0;i<alpha.length;i++)image.data[4*i+3]=alpha[i];
      input.putImageData(image,0,0);
      output.filter="blur(" + (feather*Math.max(w,h)/960) + "px)";
      output.drawImage(input.canvas,0,0);
      const p=output.getImageData(0,0,w,h).data;
      for(let i=0;i<alpha.length;i++)alpha[i]=p[4*i+3];
    }
    check(Array.isArray(m.combine ?? []) && (m.combine?.length ?? 0)<=24,"combine 格式錯誤或過長。");
    for (const part of m.combine ?? []) {
      check(["add","intersect","subtract"].includes(part.op), "需指定 add、intersect 或 subtract。");
      const b=await maskAlpha(part,data,images,depth+1);
      for (let i=0;i<alpha.length;i++) {
        const x=alpha[i], y=b[i]/255;
        alpha[i]=Math.round(part.op==="add" ? x+(255-x)*y : part.op==="subtract" ? x*(1-y) : x*y);
      }
    }
    if ("invert" in m) {
      check(typeof m.invert==="boolean","invert 需為布林值。");
      if (m.invert) for (let i=0;i<alpha.length;i++) alpha[i]=255-alpha[i];
    }
    return alpha;
  }

  const activeDraft = () => state.workflowPreview?.precision && state.workflowPreview.source === state.source;
  function current() {
    return { masks: state.masks, develop: activeDevelop(), crop: state.crop, enabled: state.aiStyleEnabled };
  }
  const visible = p => p.enabled ? p.all : p.all.filter(m => !m.aiGrade);
  // Reuse a revision only for the same loaded photo and unchanged working state.
  // Mask pixels are immutable base64 strings. Compare them directly instead of
  // copying megabytes of raster data into JSON for each safety check.
  function captureEdit(draftId=null) {
    const pixels=[];
    const key=JSON.stringify([state.loadNumber,state.rotation,current(),draftId],(name,value)=>{
      if(name==="data" && typeof value==="string") return pixels.push(value);
      return value;
    });
    return {key,pixels};
  }
  function unchanged(previous,next=captureEdit()) {
    return previous?.key===next.key && previous.pixels.length===next.pixels.length &&
      previous.pixels.every((value,i)=>value===next.pixels[i]);
  }
  let lastKey, revision;
  function editRevision() {
    const key=captureEdit(state.workflowPreview?.draftId);
    if(!unchanged(lastKey,key)) { lastKey=key; revision=crypto.randomUUID(); }
    return revision;
  }
  function guardAssistant(mode) {
    check(!document.querySelector("dialog[open]"),"請先完成或關閉工作室中的對話框。");
    check(mode.revision===editRevision(),"照片或編輯內容已變更，請重新查詢。");
  }
  function summary(p, data, quick=false) {
    return { interface: 1, photo: state.name, revision:editRevision(), draftId:p.draftId,
      draft: Boolean(activeDraft()), maxLayers: MAX_MASKS,
      width: state.source.width, height: state.source.height, rotation: state.rotation, crop: p.crop,
      output: outputSize(state.source, state.rotation, p.crop), inputLumaP05P50P95: data?.percentiles,
      depthSource:data?.depthSource, probes:data?.probes,
      develop: p.develop, layers: p.all.map(m => ({
        id:m.id, name:m.name, range:m.rangeRecipe, visible:m.enabled && (!m.aiGrade || p.enabled), opacity:m.opacity,
        type:m.type, adjustments:Object.fromEntries(Object.entries(m.adjustments).filter(([,v])=>v)),
        maskSize:m.ai ? [m.ai.width,m.ai.height] : undefined,
          maskSource:m.ai && !m.extra?.length && !m.color ? "layer:"+m.id : undefined,
          coverage:m.ai && !quick ? +((decodeGradeMask(m.ai).reduce((n,x)=>n+x,0)/255)/(m.ai.width*m.ai.height)).toFixed(5) : undefined,
      })) };
  }
  function material() {
    if (activeDraft()) return state.workflowPreview;
    const base=current();
    return { ...base, all:base.masks, masks:visibleMasks() };
  }
  async function prepare({plan, images={}, assistant, extend}) {
    keys(plan,["photo","base","global","curves","hsl","crop","layers","depthMap","probes"]);
    check(!plan.photo || plan.photo===state.name,"照片已切換。");
    check(["auto","current"].includes(plan.base ?? "current"),"base 可選 auto 或 current。");
    const input=state.source, before=state.workflowPreview;
    const ticket=state.loadNumber, rotation=state.rotation;
    check(!before || activeDraft(), "請先結束工作室原有的建議預覽。");
    if(extend!==undefined){
      check(activeDraft() && extend===before.draftId && unchanged(before.original),"草稿已更換，請重新取得版本。");
      check(!assistant && !plan.base && !plan.depthMap,"局部修改不能更換基底或景深圖。");
    }
    const saved=captureEdit();
    const quick=extend!==undefined ? !plan.probes && !(plan.layers??[]).some(l=>l.mask) :
      assistant && plan.base==="current" && !("probes" in plan || "depthMap" in plan || "layers" in plan);
    const data=quick ? {} : await sample(input);
    if(!quick && extend!==undefined && before.depthInput){
      data.near=before.depthInput.near;
      data.depthSource=before.depthSource;
    }
    if ("depthMap" in plan) {
      check(typeof plan.depthMap==="string" && /\.png$/i.test(plan.depthMap),"depthMap 需指定白近黑遠的灰階 PNG。");
      data.near=await maskAlpha({source:plan.depthMap},data,images);
      data.depthSource="png";
    }
    if ("probes" in plan) {
      check(Array.isArray(plan.probes) && plan.probes.length<=64,"probes 最多 64 個取樣點。");
      const indices=plan.probes.map(pt=>rangeEngine.pixel(data,pt));
      const near=indices.length ? await rangeEngine.depth(data) : null;
      data.probes=indices.map((i,j)=>({point:plan.probes[j],rgb:rangeEngine.sampleRGB(data,plan.probes[j]),
        luminance:+data.light[i].toFixed(4),depth:+(1-near[i]/255).toFixed(4)}));
    }
    const base=extend!==undefined ? {masks:before.all,develop:before.develop,crop:before.crop,enabled:before.enabled} : current();
    base.develop=structuredClone(base.develop);
    base.crop=[...base.crop];
    base.masks=quick ? [...base.masks] : structuredClone(base.masks);
    const p={source:input,all:base.masks,develop:base.develop,enabled:base.enabled,crop:plan.crop?box(plan.crop):base.crop};
    let next=extend!==undefined ? before.next : state.sequence;
    if (plan.base==="auto") {
      check(!p.all.some(m=>m.aiGrade),"已有自動調色層，請用 current 保留或以原圖開始。");
      const auto=await suggestPhotoGrade(input,DEFAULT_GRADE_PROMPT,null,{preview:data.preview});
      if (!auto.preserveGlobal) p.develop=auto.develop;
      for (const region of auto.regions) p.all.push({...gradeMask(region,++next),aiGrade:false});
    }
    update(p.develop.values,plan.global ?? {},EDIT_RANGES);
    for (const [k,len,min,max] of [["curves",5,0,1],["hsl",3,-100,100]]) {
      const rows=plan[k] ?? {};
      keys(rows,Object.keys(p.develop[k]));
      for(const [index,values] of Object.entries(rows))p.develop[k][index]=tuple(values,len,k,min,max);
    }
    check(Array.isArray(plan.layers ?? []),"layers 需為陣列。");
    for(const layer of plan.layers ?? []) {
      keys(layer,["id","name","opacity","enabled","mask","adjustments"]);
      const existing=layer.id===undefined ? null : p.all.find(m=>m.id===layer.id);
      check(layer.id===undefined || existing,"找不到遮罩 ID " + layer.id);
      check(existing || (layer.mask && p.all.length<MAX_MASKS),"需要 mask 且圖層不可超過 " + MAX_MASKS);
      const name=layer.name ?? existing?.name;
      check(typeof name==="string" && name.trim() && name.length<=50,"每個新遮罩需有 1 至 50 字名稱。");
      const id=existing?.id ?? ++next;
        let mask=quick && existing ? {...existing,adjustments:{...existing.adjustments}} : existing;
      if(layer.mask) {
        const alpha=await maskAlpha(layer.mask,data,images);
        check(alpha.some(v=>v>2), name+" 選區為空，請檢查位置或類別。");
        mask=readMask({name,type:"ai-region",ai:{width:data.w,height:data.h,data:encodeColorMask(alpha),
          subjectEdge:plainSubject(layer.mask)},
          rangeRecipe:plan.depthMap && layer.mask.depth ? null : resolveRecipe(layer.mask,data),
          enabled:existing?.enabled, opacity:existing?.opacity, aiGrade:existing?.aiGrade,
          adjustments:existing?.adjustments},id);
      }
      mask.name=name.trim();
      if("enabled" in layer) {
        check(typeof layer.enabled==="boolean","enabled 需為布林值。"); mask.enabled=layer.enabled;
      }
      if("opacity" in layer)mask.opacity=number(layer.opacity,0,100,"opacity");
      update(mask.adjustments,layer.adjustments ?? {},localRanges);
      if(existing)p.all[p.all.indexOf(existing)]=mask; else p.all.push(mask);
    }
    check(p.all.length<=MAX_MASKS,"目前設備最多支援 "+MAX_MASKS+" 層。");
    check(input===state.source && ticket===state.loadNumber && rotation===state.rotation &&
      state.workflowPreview===before && !state.pointer && !state.busy &&
      unchanged(saved),"分析期間編輯已變更，請重新檢查。");
    p.masks=visible(p);
    p.depthInput=data.near ? {w:data.w,h:data.h,near:data.near} : extend!==undefined ? before.depthInput : null;
    p.depthSource=data.depthSource ?? (extend!==undefined ? before.depthSource : undefined);
    p.next=next; p.original=saved;
    if(assistant) guardAssistant(assistant);
    p.draftId=crypto.randomUUID();
    changePanel("global");
    p.precision=true; state.workflowPreview=p;
    selectPhotoComparison(true); state.overlay=$("overlay").checked=false;
    syncUI(); fit(); setStatus("精修分割預覽，尚未套用。");
    return summary(p,data,quick);
  }
  function resolveRecipe(m,data) {
    if (m.source!=="color" || !m.samples) return m;
    const {samples,...rest}=m;
    return {...rest,colors:rangeEngine.palette(m,data)};
  }
  function accept(commit) {
    check(activeDraft(),"沒有有效的精修預覽，請重新執行 draft。");
    const p=state.workflowPreview;
    if(commit) {
      check(unchanged(p.original),"照片已修改，請重做預覽。");
      remember();
      state.masks=p.all; state.sequence=p.next;
      replaceActiveDevelop(p.develop);
      state.crop=[...p.crop]; state.cropDraft=[...p.crop];
      state.active=p.masks[0]?.id ?? null; state.component=0;
      state.aiPending=null; clearCropSuggestion();
    }
    state.workflowPreview=null;
    selectPhotoComparison(true); syncUI(); fit();
    setStatus(commit?"已套用精修，可用復原回到前一步。":"已放棄精修預覽。");
    return summary(material());
  }
  function grayPng(width,height,data,invert=false) {
    const ctx=canvas(width,height), image=ctx.createImageData(width,height);
    for(let i=0;i<data.length;i++) {
      const v=invert?255-data[i]:data[i];
      image.data[4*i]=image.data[4*i+1]=image.data[4*i+2]=v;
      image.data[4*i+3]=255;
    }
    ctx.putImageData(image,0,0);
    return new Promise(resolve=>ctx.canvas.toBlob(resolve,"image/png"));
  }
  // Keep at most one short-lived WebGL context. Each request still redraws all edits.
  let previewRenderer, previewSource, previewTimer;
  function releasePreview() {
    clearTimeout(previewTimer);
    previewRenderer?.dispose();
    previewRenderer=previewSource=null;
  }
  window.addEventListener("pagehide",releasePreview);
  async function output(type) {
    check(!state.workflowPreview || activeDraft(),"請先確認或結束一般 AI 建議預覽。");
    const p=material(), source=state.source, rotation=state.rotation;
    check(!activeDraft() || unchanged(p.original),"照片已修改，請重做預覽。");
    if (type==="depth") {
      const data=p.depthInput ?? await sample(source);
      const near=await rangeEngine.depth(data);
      check(source===state.source,"照片已切換。");
      return grayPng(data.w,data.h,near);
    }
    if (type?.mask) {
      const layer=p.all.find(m=>m.id===type.mask);
      check(layer?.ai && !layer.extra.length && !layer.color,"請指定單一點陣遮罩的 ID。");
      const {width,height}=layer.ai, data=decodeGradeMask(layer.ai);
      return grayPng(width,height,data,layer.invert);
    }
    if(type==="project") {
      const saved={...snapshot(),format:"qingtone-edit",version:1,filename:state.name,
        masks:p.all, crop:p.crop, aiPending:activeDraft()?null:state.aiPending};
      if(p.enabled) saved.aiDevelop=p.develop; else saved.global=p.develop;
      const frozen=JSON.stringify(saved);
      const encoded=await readDataURL(state.file);
      const blob=new Blob([frozen.slice(0,-1),',"source":',JSON.stringify(encoded),'}'],{type:"application/json"});
      check(blob.size<=250000000,"專案超過工作室可重新開啟的大小。");
      return blob;
    }
    if(type==="qualityBase"){
      const {blob}=await renderPhotoBlob(source,{rotation,crop:p.crop,format:"png"});
      check(source===state.source,"照片已切換。");
      const masks=p.masks.filter(m=>m.enabled&&m.ai).map(({name,ai,invert,opacity})=>({name,ai,invert,opacity}));
      return {blob,meta:JSON.stringify({rotation,crop:p.crop,masks})};
    }
    check(type==="png" || type==="preview","輸出格式錯誤。");
    const opts={masks:p.masks,crop:p.crop,global:p.develop,rotation};
    if(type==="png")return (await window.lcPanel.full(source,opts)).blob;
    const size=outputSize(source,rotation,p.crop);
    const scale=Math.min(1,1600/Math.max(size.width,size.height));
    const w=Math.max(1,Math.round(size.width*scale)),h=Math.max(1,Math.round(size.height*scale));
    clearTimeout(previewTimer);
    try {
      if(previewSource!==source || previewRenderer.gl.isContextLost() ||
         previewRenderer.canvas.width!==w || previewRenderer.canvas.height!==h ||
         previewRenderer.rawGain!==(source.gain??1)) {
        releasePreview();
        const canvas=document.createElement("canvas");
        canvas.width=w; canvas.height=h;
        previewRenderer=new PhotoRenderer(canvas,false);
        previewRenderer.setSource(source);
        previewSource=source;
      }
      const c=previewRenderer.canvas;
      previewRenderer.draw(opts.masks,opts);
      const blob=await new Promise(resolve=>c.toBlob(resolve,"image/jpeg",.95));
      check(blob && !previewRenderer?.gl.isContextLost() && source===state.source,"無法建立預覽。");
      previewTimer=setTimeout(releasePreview,20000);
      return blob;
    } catch(error) { releasePreview(); throw error; }
  }
  return async function command(action,mode,session) {
    if(action==="job-open") {
      check(!state.file,"獨立工作室已有照片。");
      const res=await fetch("./control/input?session="+session);
      check(res.ok,"無法取得本機輸入。");
      const ext=mode.split(".").pop().toLowerCase();
      const type=({jpg:"image/jpeg",jpeg:"image/jpeg",png:"image/png",webp:"image/webp",avif:"image/avif"})[ext];
      check(type || isRawName(mode) || ext==="qingtone","不支援的原圖格式。");
      const file=new File([await res.arrayBuffer()],mode,{type:type || "application/octet-stream"});
      check(await (ext==="qingtone"?openProject(file):openPhoto(file)),$("status").textContent);
      return {interface:1};
    }
    check(state.source,"請先開啟照片。");
    if(mode?.assistant) {
      guardAssistant(mode.assistant);
      if(action==="draft") check(!state.workflowPreview,"已有未完成的預覽，請先處理。");
      if(action==="commit" || action==="discard") {
        check(activeDraft() && mode.assistant.draftId===state.workflowPreview.draftId,"預覽已更換。");
      }
      if(action==="export") {
        const blob=await output("preview");
        guardAssistant(mode.assistant);
        return blob;
      }
    }
    if (action==="draft")return prepare(mode);
    if (action==="inspect") {
      if(mode?.settingsOnly) return summary(material(),undefined,true);
      const source=state.source, data=await sample(source);
      check(source===state.source,"照片已切換。");
      return summary(material(),data);
    }
    if (action==="export")return output(mode);
    return accept(action==="commit");
  };
})();

async function runPlanCommand(action,mode,session,id) {
  const result=await planEditor(action,mode,session);
  if(action!=="export")return result;
  // The server serializes transfers. Release the UI lock before the next CLI request.
  liveCommand=false;
  const res=await fetch("./control/output?"+new URLSearchParams({session,id}),{method:"POST",body:result});
  if(!res.ok)throw Error("輸出傳輸失敗。");
}

for (const action of ["commit","discard"]) {
  $("precision-"+action).onclick=async()=>{
    if (state.busy || state.pointer || liveCommand) return;
    try { await planEditor(action); }
    catch(error) { setStatus(error.message); }
  };
}
