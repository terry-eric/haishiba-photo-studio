(()=>{
'use strict';
const el=k=>document.getElementById('lc-'+k);
const fields={whites:'白色',blacks:'黑色',texture:'紋理',clarity:'清晰度',dehaze:'去霧',sharpness:'銳利化',noise:'降噪',defringe:'去紫邊'};
const presets={clear:{whites:8,blacks:-6,texture:9,clarity:14,dehaze:16},soft:{whites:-8,blacks:15,texture:-14,clarity:-22,dehaze:-6},detail:{texture:28,clarity:10,sharpness:24,noise:6}};
const min=k=>['noise','defringe'].includes(k)?0:-100;
function clean(values,global=false){
 const result={};
 for(const k of Object.keys(fields)){
   const v=values?.[k];
   if(Number.isInteger(v)&&v&&v>=min(k)&&v<=100)result[k]=v;
 }
 if(global){
  const t=values?.tone,w=values?.balance;
  const keys=['exposure','contrast','highlights','shadows','whites','blacks','saturation','vibrance'];
  if(t&&keys.every(k=>Number.isFinite(t[k])&&Math.abs(t[k])<=(k==='exposure'?5:100)))result.tone=Object.fromEntries(keys.map(k=>[k,t[k]]));
  if(w&&Number.isFinite(w.temp)&&w.temp>=2000&&w.temp<=50000&&Number.isFinite(w.tint)&&Math.abs(w.tint)<=150)result.balance={temp:w.temp,tint:w.tint};
 }
 return result;
}
const used=v=>Object.keys(v).length>0;
const scopes=masks=>[state,...masks.filter(m=>m.enabled&&m.opacity>0)];
const title=(item,i)=>i?item.name||'遮罩 '+i:'全圖';
function stackOf(list,draft){
 return list.map((target,i)=>({mask:i?target:null,global:i===0,name:title(target,i),values:clean(draft?draft[i]:target.lcFinish,i===0)})).filter(x=>used(x.values));
}
const options=()=>({masks:visibleMasks(),rotation:state.rotation,crop:state.crop,global:activeDevelop(),format:'png'});
const canvasOf=(w,h)=>Object.assign(document.createElement('canvas'),{width:w,height:h});
const encode=(canvas,type)=>new Promise((resolve,reject)=>canvas.toBlob(b=>b?.size&&b.type===type?resolve(b):reject(Error('無法編碼照片')),type,.95));
async function preview(source,opts,size){
 const f=Math.min(1,1440/Math.max(size.width,size.height));
 const c=canvasOf(Math.max(1,Math.round(size.width*f)),Math.max(1,Math.round(size.height*f)));
 const r=new PhotoRenderer(c,false);
 try{r.setSource(source);r.draw(opts.masks,opts);return await encode(c,'image/png')}finally{r.dispose()}
}
function planesFor(source,opts,layers,side){
 const local=layers.filter(l=>l.mask);
 if(!local.length)return [];
 const r=new PhotoRenderer(canvasOf(side,side),false);
 try{
  r.setSource(source);
  const gl=r.gl,rgba=new Uint8Array(side*side*4);
  return local.map(({mask})=>{
   r.draw([mask],{...opts,mode:3,overlayId:mask.id});
   gl.readPixels(0,0,side,side,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
   if(gl.getError()!==gl.NO_ERROR)throw Error('無法讀取遮罩');
   const bytes=new Uint8Array(side*side);
   for(let y=0;y<side;y++)for(let x=0;x<side;x++)bytes[y*side+x]=rgba[((side-1-y)*side+x)*4];
   return bytes;
  });
 }finally{r.dispose()}
}
async function apply(base,source,opts,layers,side,signal){
 if(!layers.length)return base;
 const {tone,balance}=layers.find(l=>l.global)?.values||{};
 const json=new TextEncoder().encode(JSON.stringify({side,tone,balance,layers:layers.map(({name,global,values})=>({name,global,values:clean(values)}))}));
 const n=new DataView(new ArrayBuffer(4));n.setUint32(0,json.length,true);
 const body=new Blob([n.buffer,json,...planesFor(source,opts,layers,side),base]);
 const res=await fetch('./finish/render',{method:'POST',headers:{'X-Studio-LC':'1'},credentials:'omit',signal,body});
 if(!res.ok)throw Error(await res.text()||'LightCraft 無法完成處理');
 return res.blob();
}
async function full(source,opts,layers=stackOf(scopes(opts.masks||[]))){
 if(!layers.length)return renderPhotoBlob(source,opts);
 const base=await renderPhotoBlob(source,{...opts,format:'png'});
 let blob=await apply(base.blob,source,opts,layers,960);
 if(opts.format&&opts.format!=='png'){
  const bitmap=await createImageBitmap(blob);
  try{
   const c=canvasOf(bitmap.width,bitmap.height);
   c.getContext('2d').drawImage(bitmap,0,0);blob=await encode(c,'image/jpeg');
  }finally{bitmap.close()}
 }
 return {blob,size:base.size};
}
function badge(){
 const layers=stackOf(scopes(visibleMasks()));
 el('open').dataset.used=String(!!layers.length);
 el('open').title=layers.length?'已啟用 '+layers.length+' 個精修範圍，匯出時會套用':'使用本機 LightCraft 調整全圖或遮罩';
}
window.lcPanel={full,badge};
const dialog=el('dialog'),select=el('scope'),stage=el('stage'),presetsUI=[...dialog.querySelectorAll('[data-lc]')];
let session;
function report(text,error=false){el('status').textContent=text;el('status').dataset.error=String(error)}
function split(n){
 el('split').value=n;
 stage.style.setProperty('--percent',n+'%');el('divider').hidden=n<=0||n>=100;
 for(const [k,x] of [['base',100],['half',50],['result',0]])el(k).setAttribute('aria-pressed',String(n===x));
}
el('base').onclick=()=>split(100);el('half').onclick=()=>split(50);el('result').onclick=()=>split(0);
el('split').oninput=e=>split(+e.target.value);
function slide(e){const rect=stage.getBoundingClientRect();split(Math.max(0,Math.min(100,Math.round(100*(e.clientX-rect.left)/rect.width))))}
stage.onpointerdown=e=>{stage.setPointerCapture(e.pointerId);slide(e)};
stage.onpointermove=e=>{if(stage.hasPointerCapture(e.pointerId))slide(e)};
function current(){return session.draft[select.selectedIndex]}
function paint(){
 const v=current();
 session.items.forEach((item,i)=>{select.options[i].textContent=title(item,i)+(used(session.draft[i])?'  ●':'')});
 for(const k of Object.keys(fields)){
  const val=v[k]||0;el(k).value=val;el(k+'-v').value=(val>0?'+':'')+val;
 }
 for(const b of presetsUI)b.setAttribute('aria-pressed',String(JSON.stringify(clean(v))===JSON.stringify(clean(presets[b.dataset.lc]))));
}
select.onchange=paint;
for(const [k,label] of Object.entries(fields)){
 const row=document.createElement('label'),name=document.createElement('span'),out=document.createElement('output'),slider=document.createElement('input');
 name.textContent=label;out.id='lc-'+k+'-v';slider.id='lc-'+k;
 Object.assign(slider,{type:'range',min:min(k),max:100,value:0,step:1});
 slider.setAttribute('aria-label',label);
 slider.oninput=()=>change({...current(),[k]:+slider.value},480);
 slider.ondblclick=()=>change({...current(),[k]:0});
 row.append(name,out,slider);el('fields').append(row);
}
for(const b of presetsUI)b.onclick=()=>change({...presets[b.dataset.lc],tone:current().tone,balance:current().balance});
el('reset').onclick=()=>change({});
function clearFile(){
 if(el('download').hasAttribute('href'))URL.revokeObjectURL(el('download').href);
 el('download').removeAttribute('href');el('ready').hidden=true;
}
function change(values,delay=40){
 session.draft[select.selectedIndex]=clean(values,select.selectedIndex===0);session.previous=null;session.note='';session.trial=null;paint();clearFile();
 if(+el('split').value===100)split(0);
 schedule(delay);
}
function controls(s){
 const lock=!!(s.exporting||s.checking||s.ranking);
 for(const item of dialog.querySelectorAll('input,button,select'))item.disabled=lock;
 el('export').disabled=el('keep').disabled=lock||!s.valid||s.running;
 el('refresh').disabled=lock||s.running;
 el('cancel').disabled=!!s.exporting;
 el('choose').disabled=lock||s.running||!s.valid;
 el('guard').disabled=lock||!s.valid||!s.stats||!(s.stats.black+s.stats.white);
 for(const k of ['tone','balance','back'])el(k).disabled=lock||!s.valid;
}
function schedule(delay){
 const s=session;
 clearTimeout(s.timer);s.version++;s.valid=false;s.stats=null;controls(s);
 el('metrics').hidden=el('retry').hidden=true;el('empty').hidden=false;el('empty').textContent='等候精修預覽…';
 report('等待更新預覽…');
 s.timer=setTimeout(()=>refresh(s),delay);
}
async function refresh(s){
 if(session!==s||s.running||s.exporting)return;
 const version=s.version,layers=stackOf(s.items,s.draft);
 s.running=true;controls(s);report('正在準備灰柴底圖…');
 try{
  if(!s.base){
   s.base=await preview(s.source,s.opts,s.size);
   if(session!==s)return;
   el('after').src=el('before').src=s.url=URL.createObjectURL(s.base);
  }
  if(version!==s.version)return;
  report('LightCraft 正在本機處理 '+layers.length+' 個範圍…');
  const blob=await apply(s.base,s.source,s.opts,layers,512,s.abort.signal);
  if(session!==s||version!==s.version)return;
  if(s.result)URL.revokeObjectURL(s.result);
  s.result=blob===s.base?null:URL.createObjectURL(blob);
  el('after').src=s.result||s.url;await el('after').decode();
  if(session!==s||version!==s.version)return;
  s.valid=true;s.currentBlob=blob;
  report(layers.length?'已更新 '+layers.length+' 個範圍　·　拖曳照片比較，左側是灰柴底圖，右側是精修結果。':'目前顯示灰柴底圖。選擇範圍後，拖動滑桿或試用預設。');
 }catch(e){
  if(session===s){
   if(s.trial){
    s.draft[0]=s.previous;s.previous=null;s.trial=null;
    s.note='試算失敗，已退回原先設定。';paint();schedule(0);
   }else{
    el('empty').textContent='請先按「更新預覽」重試。';
    report('預覽失敗，請重試。'+e.message,true);
   }
  }
 }
 finally{
  s.running=false;
  if(session===s&&s.valid&&version===s.version&&(s.tab==='assess'||s.trial))await inspect(s);
  if(session===s){controls(s);if(version!==s.version){clearTimeout(s.timer);s.timer=setTimeout(()=>refresh(s),90)}}
 }
}
el('refresh').onclick=()=>schedule(0);
el('export').onclick=async()=>{
 const s=session;if(!s.valid||s.running||s.exporting)return;
 clearFile();s.exporting=true;controls(s);report('正在產生原尺寸 PNG，請稍候…');
 try{
  const {blob,size}=await full(s.source,s.opts,stackOf(s.items,s.draft));
  if(session!==s)return;
  const file=el('download');file.href=URL.createObjectURL(blob);
  file.download=state.name.replace(/\.[^.]+$/,'')+'-LightCraft.png';
  el('size').textContent=size.width+' × '+size.height+'　'+(blob.size/1048576).toFixed(1)+' MB';
  el('ready').hidden=false;report('PNG 已備妥。請按「下載 PNG」存檔。');
 }catch(e){report('輸出失敗。'+e.message,true)}
 finally{s.exporting=false;if(session===s)controls(s)}
};
function close(){
 const s=session;if(!s||s.exporting)return;
 session=null;clearTimeout(s.timer);s.abort.abort();clearPicks();
 for(const url of [s.url,s.result])if(url)URL.revokeObjectURL(url);
 for(const k of ['after','before'])el(k).removeAttribute('src');
 clearFile();dialog.close();
}
el('cancel').onclick=close;
dialog.oncancel=e=>{e.preventDefault();close()};
dialog.onkeydown=e=>e.stopPropagation();
el('keep').onclick=()=>{
 const s=session;if(!s.valid||s.exporting||s.running)return;
 if(s.source!==state.source){close();setStatus('照片已更換，請重新開啟精修。');return}
 if(JSON.stringify(s.draft)!==s.initial){
  remember();s.items.forEach((item,i)=>{item.lcFinish=clean(s.draft[i],i===0)});
 }
 close();syncUI();badge();
 setStatus('已保留設定。主畫布顯示灰柴底圖，請在 分析與精修查看效果。匯出時會套用精修。');
};
function open(look){
 if(!state.source||state.busy||session)return;
 if(state.workflowPreview){setStatus('請先套用或關閉目前的調色預覽。');return}
 const opts=options(),size=outputSize(state.source,opts.rotation,opts.crop);
 const items=scopes(opts.masks),draft=items.map((i,n)=>clean(i.lcFinish,n===0));
 session={items,draft,opts,source:state.source,size,version:0,initial:JSON.stringify(draft),abort:new AbortController()};
 if(look==='clear')draft[0]=clean(presets.clear);
 el('photo').textContent=state.name+'　'+size.width+' × '+size.height+'　·　灰柴整合版';
 stage.style.setProperty('--ratio',size.width/size.height);
 select.replaceChildren(...items.map((item,i)=>new Option(title(item,i),String(i))));select.selectedIndex=0;
 paint();split(look==='clear'?50:0);tab('assess');dialog.showModal();schedule(0);
}
const tabs=['assess','tune','pick'];
function tab(name){
 const s=session;s.tab=name;
 for(const k of tabs){
  el(k+'-page').hidden=k!==name;el(k).setAttribute('aria-pressed',String(k===name));
 }
 if(name==='assess'&&s.valid&&!s.stats&&!s.checking)inspect(s);
}
for(const k of tabs)el(k).onclick=()=>tab(k);
async function send(op,body,s){
 const res=await fetch('./finish/'+op,{method:'POST',headers:{'X-Studio-LC':'1'},credentials:'omit',body,signal:s.abort.signal});
 if(!res.ok)throw Error((await res.text()).slice(0,155)||'LightCraft 無法完成分析');
 return res.json();
}
function drawGraph(key,{w,h,bins}){
 const canvas=el(key),ctx=canvas.getContext('2d');
 canvas.width=w;canvas.height=h;
 const pic=ctx.createImageData(w,h),pixels=pic.data;
 let max=1;for(const n of bins)max=Math.max(max,n);
 const wave=key==='wave';
 for(let i=0;i<bins.length;i++){
  const v=bins[i],x=i%w,y=Math.floor(i/w);
  if(!v)continue;
  const f=.23+.77*Math.pow(Math.log1p(v)/Math.log1p(max),.7);
  const cb=x/w-.5,cr=.5-y/h;
  const c=wave?[164,255,218]:[212+cr*650,212-cb*160-cr*320,212+cb*710];
  for(let k=0;k<3;k++)pixels[4*i+k]=c[k]*f;
  pixels[4*i+3]=255;
 }
 ctx.putImageData(pic,0,0);ctx.strokeStyle='#b8cdc338';ctx.lineWidth=1;ctx.beginPath();
 if(wave){
  for(const n of [0,.25,.5,.75,1]){ctx.moveTo(0,h*n);ctx.lineTo(w,h*n)}
 }else{
  ctx.moveTo(w/2,0);ctx.lineTo(w/2,h);ctx.moveTo(0,h/2);ctx.lineTo(w,h/2);
  for(const n of [.22,.43]){ctx.moveTo(w/2+w*n,h/2);ctx.arc(w/2,h/2,w*n,0,Math.PI*2)}
 }
 ctx.stroke();
}
const percent=v=>(100*v).toFixed(1)+'%';
const sign=v=>v>0?'+'+v:String(v);
function present(s){
 const a=s.reference,b=s.stats,settings=s.draft[0];
 el('empty').hidden=el('retry').hidden=true;el('metrics').hidden=false;
 drawGraph('wave',b.wave);drawGraph('vector',b.vector);
 for(const [i,z] of [a,b].entries()){
  el('b'+i).textContent=z.black.toLocaleString();el('w'+i).textContent=z.white.toLocaleString();
  el('q'+i).textContent=z.score.toFixed(1);el('k'+i).textContent=percent(z.skin);
 }
 el('readout').textContent=b.total.toLocaleString()+' 像素 · RGB 觸頂 '+b.channels.join(' / ')+'。膚色占比依色相估算。';
 let msg='純黑和純白都很少，可保留目前反差。';
 if(b.black>Math.max(b.total*.002,a.black*1.25))msg='暗部有細節流失的可能。先看深色衣料和陰影，再決定是否拉高黑色。';
 else if(b.white>Math.max(b.total*.001,a.white*1.25))msg='亮部可能失去紋理。請檢查高光，或試著下調白色。';
 else if(Math.max(...b.channels)>b.total*.005)msg='部分色彩通道已達上限。請檢查亮部是否有偏色。';
 else if(b.black+b.white>b.total*.002)msg='畫面有純黑或純白區域，可試算一次修正，再比較是否保留。';
 el('advice').textContent=s.note||msg;
 const t=settings.tone||a.tone,c=settings.balance||a.balance;
 el('suggestion').textContent='全圖'+(settings.tone?'已套用':'建議')+'　曝光 '+sign(t.exposure)+' EV，對比 '+sign(t.contrast)+'，亮部 '+sign(t.highlights)+'，陰影 '+sign(t.shadows)+'。白平衡'+(settings.balance?'已套用':'建議')+' '+c.temp+' K，色調 '+sign(c.tint)+'。';
 for(const k of ['tone','balance'])el(k).setAttribute('aria-pressed',String(!!settings[k]));
 el('back').hidden=!s.previous;
}
async function inspect(s){
 if(session!==s||s.checking||!s.valid)return;
 s.checking=true;controls(s);
 el('retry').hidden=true;el('empty').hidden=false;el('empty').textContent='LightCraft 正在量測明暗、色彩及清晰度…';
 try{
  s.reference??=await send('inspect',s.base,s);
  if(session!==s)return;
  s.stats=s.base===s.currentBlob?s.reference:await send('inspect',s.currentBlob,s);
  if(session!==s)return;
  if(s.trial){
   const old=s.trial,now=s.stats;
   s.trial=null;
   const before=old.black+old.white,after=now.black+now.white;
   if(after>=before||now.black>old.black+Math.max(8,old.black*.05)||now.white>old.white+Math.max(8,old.white*.05)){
    s.draft[0]=s.previous;s.previous=null;s.note='試算未改善亮暗部，已還原修正前的設定。';
    paint();schedule(0);return;
   }
   s.note='已試調全圖黑白值。純黑與純白合計從 '+before+' 降到 '+after+' 像素。請比較反差是否自然。';
  }
  present(s);
 }catch(e){
  if(session===s){
   el('retry').hidden=false;el('empty').textContent='分析未完成。'+e.message;
   if(s.trial){s.draft[0]=s.previous;s.previous=null;s.trial=null;paint();schedule(0)}
  }
 }finally{s.checking=false;if(session===s)controls(s)}
}
el('retry').onclick=()=>inspect(session);
function adjustGlobal(values){
 const s=session;s.draft[0]=clean(values,true);paint();clearFile();
 if(+el('split').value===100)split(50);
 schedule(0);
}
for(const k of ['tone','balance'])el(k).onclick=()=>{
 const s=session,settings={...s.draft[0]};s.previous=null;s.note='';
 if(settings[k])delete settings[k];else settings[k]=s.reference[k];
 adjustGlobal(settings);
};
el('guard').onclick=()=>{
 const s=session,z=s.stats,old=s.draft[0];if(!z)return;
 const v={...old},step=n=>Math.min(14,Math.ceil(3+1200*n/z.total));
 if(z.black)v.blacks=Math.min(100,(v.blacks||0)+step(z.black));
 if(z.white)v.whites=Math.max(-100,(v.whites||0)-step(z.white));
 s.trial=z;s.previous=old;s.note='';adjustGlobal(v);
};
el('back').onclick=()=>{
 const s=session,v=s.previous;s.previous=null;s.note='已退回修正前的全圖設定。';if(v)adjustGlobal(v);
};
function clearPicks(){
 el('files').value='';el('list').replaceChildren();
 el('batch-status').textContent='僅在本機比較，不會更換畫布或修改原檔。';
}
el('choose').onclick=()=>el('files').click();
el('files').onchange=async()=>{
 const files=[...el('files').files],s=session;
 if(!files.length)return;
 clearPicks();const info=el('batch-status');
 if(files.length<2||files.length>12){info.textContent='請選擇 2 至 12 張照片。';return}
 const parts=[],thumbs=[];s.ranking=true;controls(s);
 try{
  for(const [i,file] of files.entries()){
   if(session!==s)return;
   if(!['image/jpeg','image/png','image/webp'].includes(file.type))throw Error('只支援 JPG、PNG 和 WebP');
   info.textContent='準備預覽 '+(i+1)+' / '+files.length;
   const img=await createImageBitmap(file);
   try{
    const resize=max=>{
     const f=Math.min(1,max/Math.max(img.width,img.height));
     const c=canvasOf(Math.max(1,Math.round(f*img.width)),Math.max(1,Math.round(f*img.height)));
     c.getContext('2d').drawImage(img,0,0,c.width,c.height);return c;
    };
    const png=await encode(resize(1440),'image/png'),size=new DataView(new ArrayBuffer(4));
    size.setUint32(0,png.size,true);parts.push(size.buffer,png);
    thumbs.push(resize(148));
   }finally{img.close()}
  }
  if(session!==s)return;
  info.textContent='正在比對相似照片與清晰度…';
  const ranked=await send('rank',new Blob(parts),s);
  if(session!==s)return;
  ranked.sort((a,b)=>b.score-a.score||a.index-b.index);
  for(const r of ranked){
   const row=document.createElement('div'),label=document.createElement('b'),desc=document.createElement('span');
   label.textContent=files[r.index].name;label.title=label.textContent;
   desc.textContent='清晰度 '+r.score.toFixed(1)+(r.group!=null?' · 第 '+r.group+' 組':'')+(r.best?' · 建議保留':'');
   row.append(thumbs[r.index],label,desc);el('list').append(row);
  }
  info.textContent='已比較 '+ranked.length+' 張 · 依長邊最多 1440 像素的預覽評分，同分依選取順序。';
 }catch(e){if(session===s)info.textContent='選片未完成。'+e.message}
 finally{s.ranking=false;if(session===s)controls(s)}
};

el('open').onclick=()=>open();
badge();
})();
