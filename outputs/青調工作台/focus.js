(()=>{
'use strict';
const $f=k=>document.getElementById('fc-'+k),dialog=$f('dialog'),art=$f('art'),ctx=art.getContext('2d');
const method=$f('method'),input=$f('query'),style=$f('style');
const bound=(v,lo=0,hi=1)=>Math.max(lo,Math.min(hi,v)),round=n=>Math.round(n*100)/100;
const objNames={'人':'person','人物':'person','行人':'person','兩人':'person','兩個人':'person','登山客':'hiker','背包':'backpack','花朵':'flower','花':'flower','櫻花':'cherry blossoms','天空':'sky','樹':'tree','樹木':'tree','樹幹':'tree trunk','紅色外套':'red jacket','橘色衣服':'orange shirt','橘色外套':'orange jacket','外套':'jacket','自行車':'bicycle','腳踏車':'bicycle','機車':'motorcycle','摩托車':'motorcycle','騎士':'rider','汽車':'car','山':'mountain','小徑':'path','步道':'path','道路':'road','狗':'dog','貓':'cat','建築':'building','水面':'water'};
const modes=['original','mask','split','result'];
let active;
const note=(message,err=false)=>{$f('status').textContent=message;$f('status').dataset.error=String(err)};
const canvas=(w,h)=>Object.assign(document.createElement('canvas'),{width:w,height:h});
const dims=(size,max)=>{const f=Math.min(1,max/Math.max(size.width,size.height));return [Math.max(1,Math.round(size.width*f)),Math.max(1,Math.round(size.height*f))]};
const asPng=c=>new Promise((ok,fail)=>c.toBlob(b=>b?.size?ok(b):fail(Error('無法準備辨識預覽')),'image/png'));
const encode=arr=>{if(arr.toBase64)return arr.toBase64();let out='';for(let i=0;i<arr.length;i+=8192)out+=String.fromCharCode(...arr.subarray(i,i+8192));return btoa(out)};
const decode=str=>Uint8Array.fromBase64?Uint8Array.fromBase64(str):Uint8Array.from(atob(str),c=>c.charCodeAt(0));
const paintNext=()=>new Promise(ok=>requestAnimationFrame(()=>setTimeout(ok,0)));
const stageInfo='試算三組光線，檢查主體亮度、周圍反差與亮暗部細節，保留較自然的一組。';
function check(s){if(active!==s||s.source!==state.source)throw Error('照片已變更，請重開智慧布光')}
function layer(name,ai,adjustments={},id=-1){
 return {...freshComponent(),type:'ai-region',id,name,enabled:true,opacity:100,invert:false,extra:[],ai,adjustments:{...neutral,...adjustments}};
}
function sourceAt(s,x,y){
 const [l,t,r,b]=s.opts.crop,u=l+x*(r-l),v=t+y*(b-t);
 switch(s.opts.rotation){case 1:return [v,1-u];case 2:return [1-u,1-v];case 3:return [1-v,u];default:return [u,v]}
}
function visibleAt(s,x,y){
 const [l,t,r,b]=s.opts.crop,p=rotatedPoint({x,y},s.opts.rotation);
 return [(p.x-l)/(r-l),(p.y-t)/(b-t)];
}
function render(s,extra=[],mask=null,raw=false){
 const c=s.work,r=s.renderer;
 const [w,h]=raw?dims(s.source,1440):s.dims;
 if(c.width!==w||c.height!==h){c.width=w;c.height=h}
 const opts=raw?{crop:FULL_CROP,rotation:0,mode:0,global:freshDevelop()}:mask?{...s.opts,mode:3,overlayId:mask.id}:s.opts;
 r.draw(raw?[]:mask?[mask]:s.layers.concat(extra),opts);
 if(r.gl.isContextLost()||r.gl.getError()!==r.gl.NO_ERROR)throw Error('顯示卡無法完成這次預覽。');
 const out=canvas(w,h);out.getContext('2d').drawImage(c,0,0);return out;
}
function renderRaster(s,m){
 const [w,h]=dims(s.source,960),c=s.work;
 c.width=w;c.height=h;
 s.renderer.draw([m],{global:s.opts.global,rotation:0,crop:FULL_CROP,mode:3,overlayId:m.id});
 const tmp=canvas(w,h),g=tmp.getContext('2d');g.drawImage(c,0,0);
 const arr=g.getImageData(0,0,w,h).data;
 return {width:w,height:h,data:encode(Uint8Array.from({length:w*h},(_,i)=>arr[4*i]))};
}
function show(mode){
 const s=active;if(!s)return;
 const {width:w,height:h}=art;
 if(mode==='mask'&&!s.maskView)mode='original';
 if((mode==='result'||mode==='split')&&!s.chosen)mode='original';
 s.mode=art.dataset.mode=mode;
 ctx.drawImage(s.base,0,0);
 if(mode==='mask')ctx.drawImage(s.maskView,0,0);
 if(mode==='split'||mode==='result'){
  const x=mode==='split'?Math.round(w*s.cut):0;
  ctx.save();ctx.beginPath();ctx.rect(x,0,w-x,h);ctx.clip();ctx.drawImage(s.chosen.picture,0,0);ctx.restore();
  if(mode==='split'){
   const scale=w/Math.max(art.clientWidth,300);
   ctx.fillStyle='#ffffff';ctx.fillRect(x-scale,0,2*scale,h);
   ctx.beginPath();ctx.arc(x,h/2,15*scale,0,Math.PI*2);ctx.fill();
   ctx.fillStyle='#153e39';ctx.textAlign='center';ctx.font='bold '+18*scale+'px sans-serif';ctx.fillText('↔',x,h/2+5*scale);
  }
 }
 if(s.mark&&mode==='original'){
  const [x,y]=s.mark;
  ctx.beginPath();ctx.arc(x*w,y*h,w*.012,0,Math.PI*2);ctx.strokeStyle='#0b1b1a';ctx.lineWidth=7;ctx.stroke();ctx.strokeStyle='#ffe391';ctx.lineWidth=4;ctx.stroke();
 }
 for(const m of modes)$f(m).setAttribute('aria-pressed',String(m===mode));
 if(s.chosen)note(({original:'顯示這次布光前的灰柴底圖。',mask:'紅色標示主體選區。',split:(s.chosen===s.best?'已選取最接近目標的試算。':'已切換試算。')+'左側調整前，右側布光後。',result:'顯示所選組合的布光效果。'})[mode]);
}
function controls(s){
 for(const c of dialog.querySelectorAll('button,input,select'))c.disabled=!!s.busy;
 $f('cancel').disabled=false;
 $f('mask').disabled=s.busy||!s.maskView;
 $f('split').disabled=$f('result').disabled=s.busy||!s.chosen;
 $f('keep').disabled=s.busy||!s.target;
 $f('keep').textContent=s.chosen?'保留圖層':'僅保留遮罩';
 $f('text').hidden=!s.sam3||!['auto','prompt'].includes(method.value);
 $f('hit').hidden=method.value!=='point';
 $f('hit').textContent=s.mark?'已標記位置，再點一下可更換。':'請在照片上按一下目標物件。';
}
function reset(clear=true){
 const s=active;if(!s)return;
 s.chosen=null;s.trials=[];$f('trials').replaceChildren();
 if(clear){s.target=s.maskView=s.mark=null;$f('coverage').textContent='';$f('model').textContent='本機運算'}
 $f('summary').textContent=stageInfo;controls(s);show(s.target?'mask':'original');
 note(s.sam3?'可先檢查選區，或直接按「自動精修」。':'使用灰柴主體辨識。文字與點選需另執行 Models.cmd 選裝 SAM 3。');
}
async function sam(s,args){
 check(s);const preview=s.proxy??=await asPng(render(s,[],null,true));check(s);
 const bytes=new TextEncoder().encode(JSON.stringify(args)),n=new DataView(new ArrayBuffer(4));n.setUint32(0,bytes.length,true);
 const response=await fetch('./finish/segment',{method:'POST',body:new Blob([n.buffer,bytes,preview]),signal:s.abort.signal,headers:{'X-Studio-LC':'1'}});
 if(!response.ok){
  const message=await response.text();
  throw Error(/no .*found|nothing|no mask|no .*match|no .*detect/i.test(message)?'SAM 3 找不到目標。請改用物件名稱或點選。':message);
 }
 const raster=readAiRaster(await response.json());
 if(!raster)throw Error('SAM 3 未傳回有效選區');
 return raster;
}
async function grey(s){
 const blob=await photoGradePreview(s.source);check(s);
 const res=await fetch('./ai/subject',{method:'POST',body:blob,signal:s.abort.signal});
 const result=await res.json(),raster=readAiRaster(result);
 if(!res.ok||!raster)throw Error(result.error||'沒有偵測到主體，請改為手動指定。');
 return raster;
}
async function select(s){
 const choice=method.value,word=input.value.trim();let ai,name,engine;
 if(s.target)return;
 if(choice==='point'){
  if(!s.mark)throw Error('請先在畫面上點選主體。');
  engine='SAM 3 點選';name='點選物件';note('SAM 3 正在分析點選位置…');
  ai=await sam(s,{point:sourceAt(s,...s.mark)});
 }else if(choice==='prompt'||(choice==='auto'&&word)){
  if(!word)throw Error('請輸入物件名稱，或選取下方快捷詞。');
  const text=Object.hasOwn(objNames,word)?objNames[word]:word;
  if(/[\u3400-\u9fff]/.test(text))throw Error('此中文詞尚未收錄，請使用英文物件名稱或直接點選。');
  engine='SAM 3 文字';name=word;note('SAM 3 正在尋找「'+text+'」…');
  ai=await sam(s,{text});
 }else if(choice.startsWith('layer-')){
  const m=s.layers[Number(choice.slice(6))];ai=renderRaster(s,m);name=m.name;engine='既有遮罩';
 }else{
  note('正在辨識主體與場景…');
  ai=await grey(s);name='主體';engine='灰柴 AI';
  if(choice==='auto'&&s.sam3){
   const key={person:'person',animal:'animal',vehicle:'vehicle',water:'water',architecture:'building',trees:'tree',mountain:'mountain'}[ai.scene];
   {
    const ref=decode(ai.data),w=ai.width,h=ai.height;
    let cx=0,cy=0,sum=0,best=-Infinity,index=0;
    for(let i=0;i<ref.length;i++){
     const weight=(ref[i]/255)**3;sum+=weight;cx+=(i%w+.5)*weight;cy+=(Math.floor(i/w)+.5)*weight;
    }
    if(!sum)throw Error('無法判斷主體，請輸入物件名稱。');
    for(let i=0;i<ref.length;i++){
     const q=ref[i]/255-Math.hypot((i%w+.5-cx/sum)/w,(Math.floor(i/w)+.5-cy/sum)/h);
     if(q>best){best=q;index=i}
    }
    const point=[(index%w+.5)/w,(Math.floor(index/w)+.5)/h];
    note('正在用 SAM 3 與灰柴交叉檢查輪廓…');
    try{
     const other=await sam(s,key?{text:key}:{point});check(s);
     const bytes=decode(other.data);
     let overlap=0,union=0,size=0;
     for(let i=0;i<ref.length;i++){
      const yy=Math.floor((Math.floor(i/w)+.5)/h*other.height),xx=Math.floor((i%w+.5)/w*other.width);
      const a=ref[i]>=128,b=bytes[yy*other.width+xx]>=128;
      overlap+=+(a&&b);union+=+(a||b);size+=+b;
     }
     const f=size/ref.length;
     if(f>.0008&&f<.82&&overlap/union>.34){ai=other;name=key||'主體';engine='灰柴 + SAM 3'}
     else engine='灰柴 AI 備援';
    }catch{check(s);engine='灰柴 AI 備援'}
   }
  }
 }
 check(s);
 const target=layer((engine.includes('SAM')?'SAM 3 · ':'選區 · ')+name.slice(0,32),ai);
 const gray=render(s,[],target),g=gray.getContext('2d'),d=g.getImageData(0,0,gray.width,gray.height);
 let sum=0,x=0,y=0;
 for(let i=0,j=0;i<d.data.length;i+=4,j++){
  const v=d.data[i]/255;sum+=v;x+=v*(j%gray.width+.5);y+=v*(Math.floor(j/gray.width)+.5);
  d.data[i]=255;d.data[i+1]=69;d.data[i+2]=89;d.data[i+3]=Math.round(155*v);
 }
 const share=sum/(gray.width*gray.height);
 if(share<.0002||share>.992)throw Error('畫面中選區過小或涵蓋整張照片，請改用點選或指定其他物件。');
 g.putImageData(d,0,0);
 s.target=target;s.maskView=gray;s.share=share;s.cx=x/sum/gray.width;s.cy=y/sum/gray.height;
 $f('coverage').textContent='選區 '+(100*share).toFixed(1)+'%';$f('model').textContent=engine;
 $f('summary').textContent='紅色是選取範圍。確認後可按「自動精修」，或只保留遮罩自行調整。';
 show('mask');note('選區已建立，尚未修改照片。');
}
function sample(canvasImage,size){
 const c=canvas(...size),g=c.getContext('2d');
 g.drawImage(canvasImage,0,0,c.width,c.height);return g.getImageData(0,0,c.width,c.height).data;
}
function measure(s,picture){
 const [w,h]=s.sampleSize,rgb=sample(picture,s.sampleSize),a=s.weights;
 let main=0,total=0,rim=0,rimW=0,bg=0,bgW=0,black=0,white=0,clip=0,brightX=0,brightY=0,brightW=0;
 const hist=new Float64Array(256);
 for(let i=0;i<w*h;i++){
  const p=i*4,r=rgb[p],g=rgb[p+1],b=rgb[p+2],y=.2126*r+.7152*g+.0722*b;
  const v=a[p+3]/255,x=(i%w+.5)/w,t=(Math.floor(i/w)+.5)/h;
  const edge=(1-v)*bound((Math.hypot((x-s.cx)*1.2,t-s.cy)-.24)*3);
  main+=y*v;total+=v;hist[Math.round(y)]+=v;
  bg+=y*(1-v);bgW+=1-v;
  rim+=edge*y;rimW+=edge;
  const bright=(1-v)*Math.pow(bound((y-95)/160),3);
  brightX+=bright*x;brightY+=bright*t;brightW+=bright;
  black+=y<=2;white+=y>=253;clip+=+(Math.max(r,g,b)===255);
 }
 let q=0,acc=0;while(q<255&&(acc+=hist[q])<total*.92)q++;
 return {main:main/Math.max(.01,total),bright:q,rim:rim/Math.max(.01,rimW),bg:bg/Math.max(.01,bgW),black:black/(w*h),white:white/(w*h),clip:clip/(w*h),x:brightW?brightX/brightW:.5,y:brightW?brightY/brightW:.28};
}
function plan(s,base){
 const intent=style.value,hard=intent==='focus',soft=intent==='soft';
 const silhouette=intent==='silhouette'||(intent==='auto'&&base.main<40&&base.bright<75&&base.bg>126);
 const shade=base.main<base.bg-18;
 const high=base.main>170||base.bright>237;
 const goal=silhouette?base.main:base.main+bound((132-base.main)*.27+(shade?4:0),-11,hard?31:21)*(soft?.68:1);
 const room=1-Math.max(0,s.share-.28)*1.1;
 const drop=(silhouette?2:hard?23:soft?5:base.rim>base.main?14:9)*bound(room,.25,1)*bound((base.rim-15)/76,.15,1);
 const warm=base.x>s.cx?'右':'左',up=base.y<s.cy?'上方':'側';
 const description=silhouette?'保留深色輪廓，利用周圍光線勾邊。':high?'主體已有亮部，收斂高光並壓低外圍。':shade?'主體比環境暗，先補陰影，再收斂周圍亮點。':'保留現場明暗，順著較亮的'+warm+up+'引導視線。';
 return {goal,drop,high,hard,soft,silhouette,description,shade,room};
}
function regionMaps(s,base,look){
 // Keep the model matte in the same source coordinates and pixel grid as
 // the renderer. The 480px cropped preview is for statistics only.
 const [w,h]=dims(s.source,960),mask=s.renderer.aiRasterAlpha(s.target.ai,w,h);
 const outer=new Uint8Array(w*h),spill=new Uint8Array(w*h);
 const width=.20+.25*Math.sqrt(s.share),height=.26+.30*Math.sqrt(s.share);
 const dx=base.x-s.cx,dy=Math.min(-.035,base.y-s.cy);
 for(let i=0;i<w*h;i++){
  const [x,y]=visibleAt(s,(i%w+.5)/w,(Math.floor(i/w)+.5)/h);
  const fx=x-s.cx,fy=y-s.cy;
  const outside=Math.hypot(fx/width,fy/height);
  const t=bound((outside-.45)/1.65);
  const v=mask[i]/255;
  outer[i]=Math.round(255*t*t*(3-2*t)*(1-v));
  const k=bound((fx*dx+fy*dy)/(dx*dx+dy*dy),0,1);
  const distance=((fx-k*dx)/(.09+.16*k))**2+((fy-k*dy)/(.11+.18*k))**2;
  spill[i]=Math.round(255*Math.exp(-1.2*distance)*(1-.5*k)*(1-v));
 }
 const create=bytes=>({width:w,height:h,data:encode(bytes)});
 return {outer:create(outer),spill:create(spill)};
}
function candidate(s,factor,adjust){
 const b=s.original,l=s.plan,avail=s.free;
 const f=factor,high=l.high;
 let exposure=l.silhouette?-.035:bound((l.goal-b.main)/Math.max(42,b.main*.63),-.24,.55);
 const shadows=l.silhouette?0:b.main<120?bound((126-b.main)*.32,3,25):2;
 const highlight=b.bright>227?-26:b.bright>194?-14:-5;
 const subject=layer(s.target.name,s.target.ai,{
  exposure:round(bound(exposure*f+adjust.main,-.38,.76)),shadows:Math.round(shadows*f),
  highlights:Math.round(highlight*f),saturation:l.silhouette?0:Math.round((high?-2:3)*f)
 });
 const masks=[subject];
 if(avail>1){
  const strength=bound(l.drop/Math.max(26,b.rim*.37),0,.68);
  masks.push(layer('視線引導 · 外圍收光',s.maps.outer,{
   exposure:round(bound(-strength*f+adjust.edge,-.92,0)),shadows:Math.round((b.black>.005?14:6)*f),
   highlights:-Math.round((l.hard?17:9)*f),saturation:-Math.round((l.hard?11:5)*f)
  },-2));
 }
 if(avail>2){
  masks.push(layer('環境反光 · 柔和過渡',s.maps.spill,{
   exposure:round((l.silhouette?.20:l.soft?.075:l.hard?.18:.105)*f),
   temperature:Math.round((l.silhouette?1:4)*f),highlights:-Math.round((b.white>.001?23:13)*f),
   shadows:Math.round((l.silhouette?1:6)*f)
  },-3));
 }
 return masks;
}
function loss(s,m){
 const b=s.original,l=s.plan;
 return Math.abs(m.main-l.goal)+(s.free>1?.92*Math.abs(m.rim-b.rim+l.drop):0)
   +Math.max(0,m.white-b.white)*1800+Math.max(0,m.black-b.black)*1100
   +Math.max(0,m.clip-b.clip-.001)*280+Math.max(0,m.bright-Math.max(235,b.bright))*.6;
}
function choose(s,c){
 s.chosen=c;
 for(const [i,x] of s.trials.entries())$f('trials').children[i].setAttribute('aria-pressed',String(x===c));
 const b=s.original,m=c.stats,fmt=n=>Math.round(n);
 const count=c.masks.length;
 $f('summary').textContent=s.plan.description+'\n主體亮度 '+fmt(b.main)+' → '+fmt(m.main)+'　外圍 '+fmt(b.rim)+' → '+fmt(m.rim)+'\n'+count+' 層 · '+c.masks.map(x=>x.adjustments.exposure.toFixed(2)).join(' / ')+' EV';
 controls(s);show('split');
}
async function refine(s){
 await select(s);check(s);
 s.chosen=null;s.trials=[];$f('trials').replaceChildren();
 s.weights=sample(s.maskView,s.sampleSize);
 const b=s.original=measure(s,s.base);s.plan=plan(s,b);s.maps=regionMaps(s,b,s.plan);
 const adjust={main:0,edge:0};
 for(const [i,factor] of [.74,1.12,1].entries()){
  note('正在檢查第 '+(i+1)+' / 3 組的主體亮度、外圍反差與亮暗細節…');await paintNext();check(s);
  const masks=candidate(s,factor,adjust),picture=render(s,masks),stats=measure(s,picture);
  s.trials.push({masks,picture,stats,loss:loss(s,stats)});
  if(i===1){
   const [lo,hi]=s.trials.map(x=>x.stats);
   adjust.main=bound((s.plan.goal-(lo.main*.32+hi.main*.68))/Math.max(35,b.main*.61),-.18,.18);
   adjust.edge=bound((b.rim-s.plan.drop-(lo.rim*.32+hi.rim*.68))/Math.max(25,b.rim*.46),-.19,.19);
   if(hi.black>b.black+.002)adjust.edge=Math.max(.07,adjust.edge);
   if(hi.white>b.white+.002)adjust.main=Math.min(-.05,adjust.main);
  }
 }
 const best=s.best=s.trials.reduce((a,b)=>a.loss<=b.loss?a:b);
 for(const [i,x] of s.trials.entries()){
  const btn=document.createElement('button');btn.textContent=['輕調','加強','回測'][i]+(x===best?' ✓':'');
  btn.onclick=()=>choose(s,x);$f('trials').append(btn);
 }
 choose(s,best);
}
async function run(task){
 const s=active;if(!s||s.busy)return;s.busy=true;controls(s);
 try{await task(s)}catch(e){if(active===s)note(e.message,true)}
 finally{if(active===s){s.busy=false;controls(s)}}
}
function close(){
 const s=active;if(!s)return;
 active=null;s.abort.abort();s.renderer.dispose();dialog.close();art.width=art.height=1;
}
function commit(){
 const s=active;if(!s||s.busy||!s.target)return;
 const layers=s.chosen?.masks||[s.target];
 if(s.source!==state.source||s.layers.some((m,i)=>visibleMasks()[i]!==m)||state.masks.length+layers.length>MAX_MASKS){note('畫布已變更或遮罩空間不足。請取消後重試。',true);return}
 remember();
 for(const m of layers){m.id=++state.sequence;state.masks.push(m)}
 state.active=layers[0].id;state.component=0;state.pick=false;state.compareMask=false;state.view=1;
 const maskOnly=!s.chosen;close();
 if(state.panel!=='masks')changePanel('masks');
 state.overlay=$('overlay').checked=maskOnly;
 syncUI();requestDraw();
 setStatus(maskOnly?'已加入遮罩。紅色顯示選區，可用局部調整修圖。':'已加入 '+layers.length+' 個可編輯布光圖層。請從「專案」儲存編輯檔。');
}
async function open(look){
 if(active||!state.source||state.busy)return;
 if(state.workflowPreview){setStatus('請先保留或放棄目前的預覽。');return}
 const free=MAX_MASKS-state.masks.length;if(free<1){setStatus('已達遮罩上限，需至少一個空位才能布光。');return}
 const source=state.source,size=outputSize(source,state.rotation,state.crop),work=canvas(1,1);
 const s=active={source,work,free,layers:visibleMasks().slice(),abort:new AbortController(),cut:.5,
  opts:{rotation:state.rotation,crop:[...state.crop],global:activeDevelop()},dims:dims(size,1440),sampleSize:dims(size,480)};
 try{
  s.renderer=new PhotoRenderer(work,false);s.renderer.setSource(source);s.base=render(s);
  art.width=s.base.width;art.height=s.base.height;art.style.setProperty('--aspect',art.width/art.height);
  let status={};
  try {status=await (await fetch('./finish/status',{signal:s.abort.signal,cache:'no-store'})).json()} catch {}
  if(active!==s)return;
  if(state.source!==s.source){close();return}
  s.sam3=!!status.sam3;
  $f('name').textContent=state.name+'　'+size.width+' × '+size.height+(s.sam3?'　·　SAM 3':'　·　灰柴 AI');
  for(const option of method.options)if(['point','prompt'].includes(option.value))option.disabled=!s.sam3;
  while(method.options.length>4)method.remove(4);
  s.layers.forEach((m,i)=>{if(m.enabled&&m.opacity>0)method.add(new Option('遮罩 · '+m.name,'layer-'+i))});
  method.value='auto';input.value='';style.value='auto';dialog.showModal();reset();
  if(look==='people'){if(s.sam3){method.value='prompt';input.value='人物';}style.value='focus';run(refine)}
 }catch(e){active=null;s.renderer?.dispose();if(dialog.open)dialog.close();setStatus('無法開啟布光。'+e.message)}
}
for(const k of modes)$f(k).onclick=()=>show(k);
$f('open').onclick=()=>open();
$f('scan').onclick=()=>run(select);$f('run').onclick=()=>run(refine);
$f('keep').onclick=commit;$f('cancel').onclick=close;
dialog.oncancel=e=>{e.preventDefault();close()};dialog.onkeydown=e=>{e.stopPropagation();if(e.key==='Enter'&&e.target===input)run(refine)};
method.onchange=()=>{if(method.value==='auto')input.value='';reset()};
style.onchange=()=>reset(false);
input.oninput=()=>{method.value=input.value.trim()?'prompt':'auto';reset()};
for(const btn of $f('words').querySelectorAll('button'))btn.onclick=()=>{method.value='prompt';input.value=btn.textContent;reset();run(select)};
function drag(e){const box=art.getBoundingClientRect();active.cut=bound((e.clientX-box.left)/box.width);show('split')}
art.onpointerdown=e=>{
 const s=active;if(!s||s.busy)return;
 if(s.mode==='split'){art.setPointerCapture(e.pointerId);drag(e);return}
 if(!s.sam3){note('點選物件需選裝 SAM 3。也可直接按「預覽選區」。');return}
 const rect=art.getBoundingClientRect();method.value='point';reset();
 s.mark=[bound((e.clientX-rect.left)/rect.width),bound((e.clientY-rect.top)/rect.height)];
 show('original');run(select);
};
art.onpointermove=e=>{if(active&&art.hasPointerCapture(e.pointerId))drag(e)};
window.fcPanel={open};
})();
