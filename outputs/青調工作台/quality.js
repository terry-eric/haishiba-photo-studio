(()=>{
'use strict';
const offline=document.getElementById('hq-data'),dlg=offline?null:document.createElement('dialog');
const root=offline?document.getElementById('hq-root'):document.createElement('div');
if(dlg){dlg.id='hq-dialog';dlg.append(root);document.body.append(dlg);root.id='hq-root'}
root.innerHTML='<div class="hq-bar"><div><strong>畫質檢查</strong><small id="hq-count"></small></div><div id="hq-actions"></div></div><p id="hq-status" role="status"></p><div class="hq-layout"><nav id="hq-list" aria-label="已檢查照片"></nav><div id="hq-detail"></div></div>';
const get=id=>root.querySelector('#hq-'+id),list=get('list'),detail=get('detail'),status=get('status'),actions=get('actions');
function add(p,tag,value,cls){const n=document.createElement(tag);if(value!=null)n.textContent=value;if(cls)n.className=cls;p.append(n);return n}
function btn(p,label,run){const b=add(p,'button',label);b.type='button';b.onclick=run;return b}
const rows=offline?JSON.parse(offline.textContent):[];
const num=n=>String(n+1).padStart(2,'0');
const val=x=>x==null?'—':x.toFixed(2);
let current=0,busy=false,controller;
// The editor only accepts local blob images. Keep data URLs in the portable report.
let urls=[];
function localImage(value){
 if(offline)return value;
 const data=atob(value.split(',')[1]),bytes=new Uint8Array(data.length);
 for(let i=0;i<data.length;i++)bytes[i]=data.charCodeAt(i);
 const url=URL.createObjectURL(new Blob([bytes],{type:'image/png'}));
 urls.push(url);return url;
}
function select(i){
 for(const url of urls)URL.revokeObjectURL(url);
 urls=[];
 current=i;
 if(offline){list.parentElement.hidden=false;board.hidden=true;actions.firstElementChild.hidden=false}
 list.querySelectorAll('button').forEach((b,k)=>b.setAttribute('aria-current',String(i===k)));
 detail.replaceChildren();const r=rows[i];
 if(!r){add(detail,'h3','確認照片在原尺寸下的表現');add(detail,'p','檢查目前工作室畫面，或一次選取多張 JPG、PNG、WebP。每張會建立主體和噪點兩個對照區，原檔與編輯保持不變。');return}
 const bar=add(detail,'div',null,'hq-line');add(bar,'h3',r.name);
 if(r.error){add(detail,'p',r.error,'hq-warn');return}
 add(bar,'small',r.width+' × '+r.height+'　·　'+(r.elapsedMs/1000).toFixed(1)+' 秒');
 const overview=add(detail,'div',null,'hq-info'),left=add(overview,'div'),photo=add(left,'div',null,'hq-img');
 const img=add(photo,'img');const finalURL=localImage(r.thumbnail);img.src=finalURL;img.alt=r.name+' 取樣位置';
 r.regions.forEach((a,i)=>{const k=add(photo,'span','ABC'[i]);Object.assign(k.style,{left:a.left/r.width*100+'%',top:a.top/r.height*100+'%',width:a.width/r.width*100+'%',height:a.height/r.height*100+'%'})});
 if(r.originalThumb){
  const originalURL=localImage(r.originalThumb);
  const toggle=btn(left,'查看修圖前',()=>{const show=img.src!==originalURL;img.src=show?originalURL:finalURL;toggle.textContent=show?'切回修圖後':'查看修圖前'});
  toggle.style.display='block';toggle.style.margin='8px auto';
 }
 if(!offline){
  photo.classList.add('hq-target');photo.title='只變更畫質取樣位置，補光另行判斷';
  photo.onclick=e=>{if(busy)return;const box=img.getBoundingClientRect();run([r.source],[(e.clientX-box.left)/box.width,(e.clientY-box.top)/box.height],i)};
  add(left,'small','點照片只會調整 A 畫質取樣');
  if(r.scope==='指定位置')btn(left,'自動找主體',()=>{if(!busy)run([r.source],null,i)});
 }
 const metrics=add(overview,'div'),ex=r.exposure;
 if(r.lighting?.apply===false){
  add(metrics,'b','不做局部補光');
  add(metrics,'p',r.lighting.reason+'。'+(r.lighting.review?'建議複查。':''));
 }else if(r.lighting){
  const light=r.lighting,[x,y]=light.position;
  const mark=add(photo,'b','光');
  Object.assign(mark.style,{position:'absolute',left:x/(r.width-1)*100+'%',top:y/(r.height-1)*100+'%',transform:'translate(-50%,-50%)',pointerEvents:'none',color:'#ffe49a',background:'#261f11bf',border:'2px solid #ffe49a',borderRadius:'50%',font:'bold 11px/22px system-ui',width:'26px',textAlign:'center'});
  add(metrics,'b','主體補光 · '+light.label+'　('+x+', '+y+')');
  add(metrics,'p',light.reason+'。'+light.engine+'　·　信心'+light.confidence+(light.review?'，請複查':''));
  if(light.limits&&light.limits.scale<1)add(metrics,'small',(light.colourRisk?.protect?'強色光保護':'保守補光')+'　·　預覽 +'+light.limits.previewEV+' EV');
  if(!offline&&r.source?.pair){
   btn(metrics,'預覽局部補光',async()=>{
    if(busy)return;
    if(state.busy||state.pointer||liveCommand||state.workflowPreview||state.source!==r.source.src||state.rotation!==r.source.rotation||JSON.stringify(state.crop)!==r.source.crop){status.textContent='請結束現有預覽，重新檢查目前照片。';return}
    const [a,b,c,d]=state.crop||[0,0,1,1];
    const cx=a+x/(r.width-1)*(c-a),cy=b+y/(r.height-1)*(d-b);
    const [u,v]=[[cx,cy],[cy,1-cx],[1-cx,1-cy],[1-cy,cx]][state.rotation];
    const rad=Math.min(r.width,r.height)*(light.limits?.radius??.245);
    const rx=rad/r.width*(c-a),ry=rad/r.height*(d-b);
    const dx=Math.min(state.rotation%2?ry:rx,u,1-u),dy=Math.min(state.rotation%2?rx:ry,v,1-v);
    const scale=light.limits?.scale??1,colour=light.colourRisk?.protect;
    const layer={name:'自動補光 · 柔光',mask:{source:'ellipse',box:[u-dx,v-dy,u+dx,v+dy],feather:colour?76:70,luminance:colour?[0,.025,.55,.83]:[0,.025,.61,.88]},adjustments:{exposure:light.limits?.previewEV??.12,temperature:colour?0:Math.round(4*scale),saturation:colour?0:Math.round(3*scale)}};
    lock(true);
    try{await planEditor('draft',{plan:{photo:r.name,layers:[layer]}});dlg.close()}
    catch(e){status.textContent=e.message}
    finally{lock(false)}
   });
  }
 }
 const metric=(k,v,alert)=>{const x=add(metrics,'div',null,'hq-line hq-stat');add(x,'span',k);add(x,'b',v,alert?'hq-warn':'')};
 metric('噪點',r.noise,r.flags.includes('噪點'));
 metric(r.scope,r.focus,r.flags.includes('清晰度'));
 if(r.focusHint)add(metrics,'small',r.focusHint);
 metric('接近純白 / 純黑',ex.white+'% / '+ex.black+'%',ex.white>=.5||ex.black>=1);
 metric('亮部通道觸頂',ex.channel+'%',ex.channel>=3);
 metric('色調',ex.cast,ex.cast.endsWith('候選'));
 if(ex.pink)metric('高亮粉紅像素',ex.pink+'%',ex.pink>=.05);
 const change=v=>v.from==null?'樣本不足':val(v.from)+' → '+val(v.to);
 const sel=r.selection;
 if(sel){
  const panel=add(detail,'details',null,'hq-choice'),summary=add(panel,'summary');
  add(summary,'b','A 畫質取樣 · '+sel.label+'　'+sel.candidates.length+' 個候選　可信度 '+sel.confidence,sel.review?'hq-warn':'');
  add(panel,'p',[sel.engine,sel.guide,sel.prompt].filter(Boolean).join('　·　')+'　'+sel.reason+'。可信度是選區與輪廓的證據強度，不代表照片品質或辨識正確率。');
  const wrap=add(panel,'div',null,'hq-table'),table=add(wrap,'table');
  const title=add(table,'tr');for(const label of ['順位','中心位置','亮度','對比','邊緣','亮度噪點','彩噪'])add(title,'th',label);
  sel.candidates.forEach((c,j)=>{
   const line=add(table,'tr');
   for(const value of [j===0?'A':j+1,c.x+', '+c.y,val(c.brightness),val(c.contrast),val(c.edge),val(c.luma),val(c.chroma)])add(line,'td',value);
  });
  add(panel,'small','A 是自動選中的位置。展開時總覽圖會標出其他候選中心。破折號代表樣本不足。');
  panel.ontoggle=()=>{
   photo.querySelectorAll('i').forEach(n=>n.remove());
   if(panel.open)sel.candidates.slice(1).forEach(({x,y},j)=>{
    const el=add(photo,'i',j+2);el.style.left=x/r.width*100+'%';el.style.top=y/r.height*100+'%';
   });
  };
 }
 const rv=r.review;
 if(rv){
  const box=add(detail,'div',null,'hq-review');
  const hd=add(box,'div',null,'hq-line');add(hd,'b','修圖前 → 修圖後');
  add(hd,'small',rv.alerts.join(' · ')||'未觸發新增警示',rv.alerts.length?'hq-warn':'');
  const grid=add(box,'div',null,'hq-grid');
  const cell=(label,v)=>{const c=add(grid,'div');add(c,'small',label);add(c,'b',v)};
  cell('主體亮度',change(rv.subject));cell('主體邊緣',change(rv.edge));
  cell('暗部亮度',change(rv.shadow));cell('暗部彩噪',change(rv.chroma));
  cell('暗部亮度噪點',change(rv.luma));cell('近白像素',rv.original.white+'% → '+rv.final.white+'%');
  cell('單色通道觸頂',rv.original.channel+'% → '+rv.final.channel+'%');
  cell('近黑像素',rv.original.black+'% → '+rv.final.black+'%');
  if(rv.fixed){
   const f=rv.fixed;
   cell('原圖暗部固定取樣',f.n+' / '+f.available+' 處可比較');
   cell('固定區彩噪',change(f.chroma));
   cell('固定區亮度噪點',change(f.luma));
   if(!f.valid)add(box,'small','可比較的暗部樣本不足，無法確認噪點有沒有增加。');
   if(rv.alerts.includes('暗部噪點增加'))add(box,'small','暗部顆粒增加。可先降低全圖曝光，再確認主體亮度是否足夠。');
  }
  cell('遮罩邊緣',rv.bounds.samples?rv.bounds.hits+' / '+rv.bounds.samples+' 處待看':'無可用邊界');
  if(rv.bounds.position&&rv.bounds.peak>=10)add(box,'small','C 區顯示「'+rv.bounds.position.name+'」附近變化最大的位置。材質與反光也可能造成局部亮暗差。');
 }
 const info=add(detail,'details');add(info,'summary','取樣與判讀方式');
 if(rv)add(info,'p','前後採用同一構圖的同位置取樣。主體 '+rv.subject.n+' 區，邊緣 '+rv.edge.n+' 區，暗部 '+rv.shadow.n+' 區。亮度與噪點以 0–255 色階估算，邊緣數值越大通常越銳利。遮罩邊緣以點陣圖層為準，尋找修圖後沿邊界新增的亮帶或暗帶。旋轉或沒有點陣圖層時略過。');
 add(info,'p','全圖 '+r.tiles+' 區，平坦樣本 '+r.samples+' 區，主體有效邊緣 '+r.edgeTiles+' 區。亮度 / 彩色殘差第 81 百分位為 '+val(r.luma)+' / '+val(r.chroma)+'，主體區第 76 百分位為 '+val(r.subjectLuma)+' / '+val(r.subjectChroma)+'。殘差以 8 位元色階估算，越大越需要複查。破折號代表樣本不足。');
 add(info,'p','以多區邊緣明暗過渡估計清晰度。紋理、景深、霧氣、逆光與有意調色都可能影響結果。亮暗比例按 RGB 三通道皆 ≥253 或 ≤2 計算，通道觸頂指任一通道 ≥254。色調依近中性區估算。這些提示不能單獨證明失焦或白平衡錯誤。');
 const modes=add(detail,'div',null,'hq-tabs'),note=add(detail,'p',null,'hq-caption'),crops=add(detail,'div');
 const cropImages=new Map();
 function show(mode){
 const pairKeys=mode==='edit'?['original','before']:mode==='trial'?['before','candidate']:['before','after'];
 modes.querySelectorAll('button').forEach(el=>el.setAttribute('aria-current',String(el.dataset.mode===mode)));
 note.textContent=mode==='edit'?'同一位置，保留原始像素。A 看主體，B 看平坦區。':mode==='trial'?
  (r.trial.safe?'數值通過初檢，請確認質感。':'改善有限或證據不足，建議保留原版。')+'　暗部彩噪 '+change(r.trial.check.chroma)+'　主體邊緣 '+change(r.trial.check.edge)+'　'+(r.trial.file||'試算未套用'):
  r.warning||'局部試算　·　LightCraft 降噪 '+r.strength+'　·　未套用至原圖。';
 crops.replaceChildren();
 r.regions.forEach((a,k)=>{
  const head=add(crops,'div',null,'hq-line');
  add(head,'b',['A　主體細節','B　噪點取樣','C　遮罩邊界'][k]);
  add(head,'small','左上 '+a.left+', '+a.top+'　·　'+a.width+' × '+a.height);
  const pair=add(crops,'div',null,'hq-pair');
  for(const key of pairKeys){
   if(!a[key])continue;
   const label={original:'修圖前',before:rv?'修圖後':'降噪前',after:'局部降噪',candidate:'分區降噪候選'}[key];
   const fig=add(pair,'figure'),im=add(fig,'img');if(!cropImages.has(a[key]))cropImages.set(a[key],localImage(a[key]));im.src=cropImages.get(a[key]);im.alt=label+' '+'ABC'[k];
   const s=a[key+'Stats'];
   const cap=add(fig,'figcaption');add(cap,'b',label);
   add(cap,'small','亮度 '+val(s.luma)+'　彩色 '+val(s.chroma));
  }
 });
 }
 if(rv)btn(modes,'修圖前後',()=>show('edit')).dataset.mode='edit';
 if(r.trial)btn(modes,'分區降噪複查',()=>show('trial')).dataset.mode='trial';
 if(rv)btn(modes,'局部降噪試算',()=>show('local')).dataset.mode='local';
 show(rv?'edit':'local');
 if(rv){
  const choices=add(detail,'div',null,'hq-tabs');add(choices,'span','我偏好');
  const mark=()=>choices.querySelectorAll('button').forEach(b=>b.setAttribute('aria-current',String(b.textContent===r.pick)));
  for(const label of ['修圖前','修圖後',...(r.trial?['分區降噪版']:[])]){
   btn(choices,label,()=>{r.pick=r.pick===label?null:label;mark();save.disabled=!rows.some(row=>row.pick)});
  }
  const save=btn(detail,'匯出本批偏好',()=>{
   const data=rows.filter(x=>x.pick).map(({name,pick,noise,focus})=>({name,pick,noise,focus}));
   const link=document.createElement('a');link.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
   link.download='Haishiba-selections.json';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),3000);
  });save.disabled=!rows.some(row=>row.pick);mark();
  add(detail,'small','　選擇只保留在本次檢視，匯出可供下次調整參考。');
 }
}
function refresh(index){
 const flagged=rows.filter(r=>r.flags?.length).length,failed=rows.filter(r=>r.error).length;
 get('count').textContent=rows.length+' 張　·　'+flagged+' 張有提示'+(failed?'　·　'+failed+' 張失敗':'');
 list.replaceChildren(); rows.forEach((r,i)=>{
  const b=btn(list,'',()=>select(i));const title=add(b,'span',num(i)+'　'+r.name);title.title=r.name;
  add(b,'small',r.error?'檢查失敗':r.flags.join(' · ')||r.noise+'噪點',r.flags?.length||r.error?'hq-warn':'');
 });
 select(index);
}
function lock(on){busy=on;for(const b of actions.querySelectorAll('button'))if(b!==actions.lastElementChild)b.disabled=on}
async function run(files,point=null,replace=-1){
 if(busy||!files.length)return;
 if(files.length>30){status.textContent='一次最多 30 張，請分批檢查。';return}
 lock(true);controller=new AbortController();
 if(replace<0){rows.length=0;refresh(0)}
 try{
  for(let k=0;k<files.length;k++){
   const source=files[k],name=source.name;
   status.textContent=(point?'指定位置重測':'自動選點與畫質檢查中')+'　'+(k+1)+' / '+files.length+'　'+name;
   let r;
   try{
    const headers={'X-Studio-Quality':'1'};
    if(source.pair)headers['X-Quality-Pair']='1';
    const res=await fetch('./quality/check'+(point?'?at='+point.join(','):''),{method:'POST',headers,credentials:'omit',body:source.pair||source,signal:controller.signal});
    r=await res.json();if(!res.ok)throw Error(r.error||'未能檢查');
   }catch(e){if(controller.signal.aborted)return;if(replace>=0)throw e;r={error:e.message}}
   if(controller.signal.aborted)return;
   if(replace>=0)rows[replace]={...r,source,name};else rows.push({...r,source,name});
   refresh(replace>=0?replace:current);
  }
  status.textContent='僅供複查，未改動照片。選擇照片可查看原尺寸局部。';
 }catch(e){status.textContent=e.message}finally{lock(false)}
}
const board=add(root,'div',null,'hq-board');board.hidden=true;
if(!offline){
 const picker=add(actions,'input');picker.type='file';picker.accept='image/jpeg,image/png,image/webp';picker.multiple=true;picker.hidden=true;
 picker.onchange=()=>{const files=Array.from(picker.files);picker.value='';run(files)};
 const active=btn(actions,'檢查目前照片',async()=>{
  if(!state.source||state.busy||state.pointer||liveCommand){status.textContent='請先開啟照片，或等目前操作完成。';return}
  const src=state.source,name=state.name;lock(true);status.textContent='正在讀取完整輸出…';
  let pair;
  try{
   const raw=await planEditor('export','qualityBase'),meta=new Blob([raw.meta]);
   if(!dlg.open)return;
   const blob=await planEditor('export','png');if(state.source!==src)throw Error('照片已切換，請重試。');
   const header=new DataView(new ArrayBuffer(8));header.setUint32(0,meta.size,true);header.setUint32(4,raw.blob.size,true);
   pair=new Blob([header,meta,raw.blob,blob]);
  }
  catch(e){status.textContent=e.message;return}finally{lock(false)}
  if(dlg.open)run([{name,pair,src,rotation:state.rotation,crop:JSON.stringify(state.crop)}]);
 });
 btn(actions,'批次選圖',()=>picker.click());
 btn(actions,'關閉',()=>dlg.close());
 dlg.onclose=()=>{controller?.abort();if(busy)status.textContent='已停止檢查。'};
 dlg.addEventListener('keydown',e=>e.stopPropagation());
 document.getElementById('hq-open').onclick=()=>{
  dlg.showModal();
  if(!rows.length&&state.source&&!busy)active.click();
  else if(rows.length&&!busy)status.textContent='上次檢查的快照。調整或換圖後，按「檢查目前照片」重新分析。';
 };
}else{
 const overview=btn(actions,'全部選點',()=>{board.hidden=false;list.parentElement.hidden=true;overview.hidden=true;window.scrollTo(0,0)});
 status.textContent='A 是畫質細節，B 是噪點取樣。點照片查看補光判斷，只有建議補光時才顯示「光」。';
 rows.forEach((r,i)=>{
  const card=btn(board,'',()=>{select(i);window.scrollTo(0,0)});
  const h=add(card,'div',null,'hq-line');
  add(h,'b',num(i)+'　'+(r.selection?.label||r.scope||r.name));
  add(h,'small',r.selection?'可信度 '+r.selection.confidence:r.error?'檢查失敗':'',r.selection?.review?'hq-warn':'');
  if(r.error){add(card,'p',r.error);return}
  const pics=add(card,'div',null,'hq-shots'),scene=add(pics,'div',null,'hq-img');
  const pic=add(scene,'img');pic.src=r.thumbnail;pic.alt=r.name;
  const a=r.regions[0],box=add(scene,'span','A');
  Object.assign(box.style,{left:a.left/r.width*100+'%',top:a.top/r.height*100+'%',width:a.width/r.width*100+'%',height:a.height/r.height*100+'%'});
  const crop=add(pics,'img');crop.src=a.before;crop.alt='主體取樣 '+num(i);
  add(card,'small',[r.selection?.engine,r.selection?.review?'選點待看':null,r.focus,r.noise+'噪點'].filter(Boolean).join('　·　'));
 });
}
refresh(0);
if(offline&&rows.length>1)actions.firstElementChild.click();
})();
