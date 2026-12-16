"use strict";
(() => {
  const dialog=$("range-dialog"), canvas=$("range-canvas"), ctx=canvas.getContext("2d");
  const mode=$("range-view"), action=$("range-action"), save=$("range-save");
  const labels={depth:"AI 景深",luminance:"明度範圍",color:"多點取色"};
  const presets=[[0,0,.22,.45],[.16,.36,.62,.84],[.55,.78,1,1]];
  let session=null;
  function message(text) { $("range-message").textContent=text; }
  const sliders=["開始選取","完全選取","開始淡出","結束選取"].map((label,i)=>{
    const row=document.createElement("label"),control=document.createElement("input"),value=document.createElement("output");
    row.className="range-tuning";
    control.type="range"; control.min=0; control.max=1000;
    row.append(label,control,value); $("range-sliders").append(row);
    control.oninput=()=>{
      const stops=session.stops;
      stops[i]=+control.value/1000;
      for(let j=0;j<i;j++) stops[j]=Math.min(stops[j],stops[i]);
      for(let j=i+1;j<4;j++) stops[j]=Math.max(stops[j],stops[i]);
      draw();
    };
    return {control,value};
  });
  function draw() {
    if (!session?.ready) return;
    const {data,kind,stops,colors,tolerance,alpha,image}=session;
    const {rgb,light,near}=data;
    if (kind!=="color") {
      sliders.forEach(({control,value},i)=>{
        control.value=Math.round(stops[i]*1000);value.value=+(stops[i]*100).toFixed(1)+"%";
      });
      $("range-curve").setAttribute("points",stops.map((v,i)=>[v*300,i===0||i===3?46:2].join(",")).join(" "));
    } else {
      $("range-tol").value=+(tolerance*100).toFixed(1)+"%";
      $("range-tolerance").value=Math.round(tolerance*1000);
      $("range-swatches").replaceChildren(...colors.map((c,i)=>{
        const b=document.createElement("button");
        b.type="button"; b.style.backgroundColor="rgb("+c.join(",")+")"; b.textContent="×";
        b.title="移除色樣 "+c.join(", "); b.setAttribute("aria-label",b.title);
        b.onclick=()=>{ colors.splice(i,1);draw(); };
        return b;
      }));
    }
    const view=mode.value;
    let total=0;
    for(let i=0;i<alpha.length;i++) {
      const j=4*i, v=kind==="depth"?1-near[i]/255:light[i];
      const a=kind==="color"?rangeEngine.colorWeight(colors,tolerance,rgb,j):rangeEngine.weight(stops,v);
      total+=alpha[i]=Math.round(255*a);
      const mix=view==="overlay"?.62*a:0;
      const gray=kind==="depth"?near[i]:light[i]*255;
      for(let k=0;k<3;k++) image.data[j+k]=view==="gray"?gray:view==="mask"?alpha[i]:
        rgb[j+k]*(1-mix)+(k===0?255:22)*mix;
      image.data[j+3]=255;
    }
    ctx.putImageData(image,0,0);
    $("range-stats").value="選取比重 "+(100*total/(255*alpha.length)).toFixed(1)+"%";
    const empty=!alpha.some(v=>v>2) || (kind!=="color" && stops[0]===stops[3]);
    save.disabled=empty;
    message(kind==="color" && !colors.length?"點選照片加入第一個色樣。":empty?"沒有有效選區，請放寬範圍。":
      kind==="color" ? "已選 "+colors.length+" / 5 色。點色塊可移除。":
      "中間兩點之間全選，左右分別控制漸變。");
  }
  async function open(kind,edit=null) {
    if (dialog.open || !state.source || state.busy || state.pointer) return;
    if (state.workflowPreview) { setStatus("請先套用或結束目前的預覽。");return; }
    const depth=kind==="depth",color=kind==="color",target=activeMask();
    const current=session={source:state.source,ticket:state.loadNumber,kind,target,edit,
      stops:[...(edit?.rangeRecipe[kind] ?? presets[depth?2:0])],
      colors:structuredClone(edit?.rangeRecipe.colors ?? []),tolerance:edit?.rangeRecipe.tolerance??.18};
    $("range-title").textContent=(edit?"調整":"建立")+labels[kind];
    $("range-help").textContent=depth?"在原圖點選遠近。深度圖白近黑遠，數值是本機 AI 推估的相對距離。":
      color?"在原圖點選最多五種顏色。調整容差可放寬或縮小相近色的範圍。":
      "在原圖點選亮度，或從暗部、中間調與亮部開始調整。";
    $("range-colors").hidden=!color; $("range-bands").hidden=color;
    $("range-start").textContent=depth?"近":"暗"; $("range-end").textContent=depth?"遠":"亮";
    $("range-bands").classList.toggle("near-first",depth);
    mode.value="overlay";mode.options[1].textContent=depth?"深度圖":"明度圖";
    const names=depth?["近景","中景","遠景"]:["暗部","中間調","亮部"];
    $("range-presets").replaceChildren(...names.map((name,i)=>{
      const b=document.createElement("button");b.type="button";b.textContent=name;
      b.onclick=()=>{current.stops=[...presets[i]];draw();};return b;
    }));
    for(const opt of action.options) {
      opt.hidden=Boolean(edit)!==(opt.value==="edit");
      opt.disabled=opt.value==="new"?state.masks.length>=MAX_MASKS:
        opt.value!=="edit" && (!target || target.extra.length>=MAX_COMPONENTS-1);
    }
    action.value=edit?"edit":action.options[0].disabled?"intersect":"new";
    save.disabled=true; canvas.width=canvas.height=1; $("range-stats").value="";
    message(depth?"正在本機估算景深…":"讀取原圖中…");
    dialog.showModal();
    try {
      const data=await rangeEngine.sample(current.source);
      if (current!==session) return;
      if (depth) await rangeEngine.depth(data);
      if (current!==session) return;
      canvas.width=data.w; canvas.height=data.h;
      Object.assign(current,{data,ready:true,alpha:new Uint8Array(data.w*data.h),image:ctx.createImageData(data.w,data.h)});
      draw();
    } catch(err) { if (session===current) message(err.message); }
  }
  canvas.onclick=e=>{
    if (!session?.ready) return;
    const {kind,data,colors}=session, rect=canvas.getBoundingClientRect();
    const point=[(e.clientX-rect.left)/rect.width,(e.clientY-rect.top)/rect.height].map(x=>Math.max(0,Math.min(1,x)));
    const i=rangeEngine.pixel(data,point);
    if(kind==="color") {
      if(colors.length>=5){message("最多五個色樣，請先移除一個。");return;}
      colors.push(rangeEngine.sampleRGB(data,point));
    } else {
      const v=kind==="depth"?1-data.near[i]/255:data.light[i];
      session.stops=[-.16,-.05,.05,.16].map(a=>Math.max(0,Math.min(1,+(v+a).toFixed(3))));
    }
    mode.value="overlay"; draw();
  };
  mode.onchange=draw;
  $("range-tolerance").oninput=e=>{ if(session) {session.tolerance=+e.target.value/1000;draw();} };
  save.onclick=()=>{
    if (!session?.ready || save.disabled) return;
    const {source,ticket,kind,target,edit,colors,tolerance,stops,alpha,data}=session;
    const op=action.value;
    if (state.source!==source || state.loadNumber!==ticket || state.busy || state.workflowPreview ||
      state.pointer || (op==="new" ? state.masks.length>=MAX_MASKS : !target || activeMask()!==target ||
      (edit?activeComponent()!==edit:target.extra.length>=MAX_COMPONENTS-1))) {
      message("照片或遮色片已變動，請取消後重試。"); return;
    }
    const rangeRecipe=kind==="color"?{source:"color",colors,tolerance}:{source:"all",[kind]:stops};
    const ai={width:data.w,height:data.h,data:encodeColorMask(alpha)};
    remember();
    const mask=op==="new"?makeMask(labels[kind]):target;
    const part=edit ?? (op==="new"?mask:freshComponent(op));
    Object.assign(part,{type:"ai-region",ai,rangeRecipe});part.revision++;
    if(op==="new") state.masks.push(mask);
    else if(!edit) mask.extra.push(part);
    state.pick=false;state.compareMask=false;
    dialog.close();
    showMaskSelection(mask,"已更新"+labels[kind]+"。紅色顯示選取結果。");
    state.component=part===mask?0:mask.extra.indexOf(part)+1;
    syncUI();requestDraw();
  };
  $("range-cancel").onclick=()=>dialog.close();
  dialog.onclose=()=>{session=null;};
  dialog.addEventListener("keydown",e=>e.stopPropagation());
  for(const b of document.querySelectorAll("[data-range]")) b.onclick=()=>open(b.dataset.range);
  $("range-edit").onclick=()=>{
    const part=activeComponent(), r=part?.rangeRecipe;
    if(r) open(r.depth?"depth":r.luminance?"luminance":"color",part);
  };
})();
