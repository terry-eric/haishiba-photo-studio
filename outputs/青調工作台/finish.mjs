import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {samAvailable,samDir,samHelp} from './models.mjs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {deflateRawSync,inflateRawSync} from 'node:zlib';

const limits={whites:-100,blacks:-100,texture:-100,clarity:-100,dehaze:-100,sharpness:-100,noise:0,defringe:0};
const lut=Uint8Array.from({length:256},(_,v)=>!v?129:v===255?127:Math.round(8*Math.log(v/(255-v)))&255);
function pack(plane,side){
 const logits=Buffer.allocUnsafe(side*side);
 if(plane){for(let i=0;i<plane.length;i++)logits[i]=lut[plane[i]]}else logits.fill(127);
 return {side,data:deflateRawSync(logits,{level:4}).toString('base64')};
}
function parse(input){
 const n=input.readUInt32LE(0);
 if(!n||n>32768||input.length<n+4)throw Error('設定格式錯誤');
 const meta=JSON.parse(input.subarray(4,4+n).toString());
 const {layers,side}=meta;
 if(!Array.isArray(layers)||!layers.length||layers.length>17||![512,960].includes(side))throw Error('遮色片數量或尺寸異常');
 let offset=n+4;
 const stack=layers.map(({name,values,global})=>{
   const v={};
   for(const [key,x] of Object.entries(values)){
    if(!Object.hasOwn(limits,key)||!Number.isInteger(x)||x<limits[key]||x>100)throw Error('調整值超出範圍');
    v[key]=x;
   }
   const plane=global?null:input.subarray(offset,offset+=side*side);
   if(plane&&plane.length!==side*side)throw Error('遮色片不完整');
   return {name:String(name).slice(0,58),values:v,seg:plane?pack(plane,side):pack(null,32)};
 });
 const photo=input.subarray(offset);
 if(photo.length<33||photo.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw Error('需使用 PNG 底圖');
 const width=photo.readUInt32BE(16),height=photo.readUInt32BE(20);
 if(!width||!height||width*height>55000000||Math.max(width,height)>20000)throw Error('尺寸超出測試版支援範圍');
 const settings={};
 if(meta.tone){
  settings.light={};settings.color={};
  for(const k of ['exposure','contrast','shadows','highlights','whites','blacks','vibrance','saturation']){
   const v=meta.tone[k];
   if(!Number.isFinite(v)||Math.abs(v)>(k==='exposure'?5:100))throw Error('無效的自動調色');
   settings[['vibrance','saturation'].includes(k)?'color':'light'][k]=v;
  }
 }
 if(meta.balance){
  const {temp,tint}=meta.balance;
  if(!Number.isFinite(temp)||temp<2000||temp>50000||!Number.isFinite(tint)||Math.abs(tint)>150)throw Error('無效的白平衡');
  settings.wb={mode:'custom',temp,tint};
 }
 return {stack:stack.filter(l=>Object.keys(l.values).length),photo,width,height,settings};
}
function samples(input,batch){
 let pos=0;const files=[];
 while(pos<input.length){
  if(files.length>=12)throw Error('每次最多 12 張');
  const size=batch?input.readUInt32LE(pos):input.length;
  if(batch)pos+=4;
  const photo=input.subarray(pos,pos+size);pos+=size;
  if(size<33||photo.length!==size||photo.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw Error('預覽格式無效');
  const w=photo.readUInt32BE(16),h=photo.readUInt32BE(20);
  if(!w||!h||Math.max(w,h)>2048)throw Error('分析預覽長邊上限 2048');
  files.push(photo);
 }
 if(!files.length)throw Error('沒有照片');
 return files;
}
export async function finish(input,exe,signal,op='render',withObjects=null){
 let query,autoSubject=false;
 if(op==='segment'){
  if(!samAvailable())throw Error(samHelp);
  const length=input.readUInt32LE(0);
  if(length>1024||length+4>=input.length)throw Error('請輸入簡短的物件名稱');
  const {text,point,autoSubject:automatic}=JSON.parse(input.subarray(4,4+length).toString());
  autoSubject=automatic===true;
  if(Array.isArray(point)&&point.length===2&&point.every(n=>Number.isFinite(n)&&n>=0&&n<=1))query={kind:'object',points:[point]};
  else if(typeof text==='string'&&text.trim().length>0&&text.length<=90&&!/[\x00-\x1f]/.test(text))query={kind:'prompt',text:text.trim()};
  else throw Error('請輸入物件名稱或點選照片');
  input=input.subarray(length+4);
 }
 const {stack,photo,width,height,settings}=op==='render'?parse(input):{};
 const photos=photo?[photo]:samples(input,op==='rank');
 if(signal.aborted)throw Error('取消處理');
 const dir=await mkdtemp(join(tmpdir(),'haishiba-lc-'));
 const sources=photos.map((_,i)=>join(dir,'photo'+i+'.png')),out=join(dir,'finished.png');
 let child,closed,timer;
 const abort=()=>{if(child&&child.exitCode===null)child.kill()};
 try{
   await Promise.all(photos.map((bytes,i)=>writeFile(sources[i],bytes,{flag:'wx'})));
   const env={...process.env};
   for(const key of Object.keys(env))if(key.toUpperCase().startsWith('LIGHTCRAFT_'))delete env[key];
   env.LIGHTCRAFT_SAM3_DIR=samDir;
   child=spawn(exe,['mcp','--headless',...sources],{windowsHide:true,cwd:dir,env,stdio:['pipe','pipe','ignore']});
   closed=new Promise(res=>child.once('close',res));
   let seq=0,waiting,dead;
   const fail=e=>{dead=e;waiting?.reject(e)};
   child.on('error',()=>fail(Error('找不到內建引擎，請完整解壓縮灰柴整合版。')));
   child.stdin.on('error',()=>fail(Error('LightCraft 已中斷')));
   child.on('close',()=>fail(Error('LightCraft 已停止，請重新預覽。')));
   timer=setTimeout(()=>{fail(Error('LightCraft 處理超時'));abort()},120000);
   signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
   createInterface({input:child.stdout}).on('line',line=>{
     try{
       const msg=JSON.parse(line);if(!waiting||msg.id!==waiting.id)return;
       const w=waiting;waiting=null;
       if(msg.error||msg.result?.isError)w.reject(Error(String(msg.error?.message||msg.result.content?.[0]?.text||'LightCraft 計算失敗').replaceAll(dir,'[temp]').slice(0,180)));
       else w.resolve(msg.result);
     }catch{fail(Error('無法解讀 LightCraft 回應'))}
   });
   const rpc=(method,params)=>new Promise((resolve,reject)=>{
     if(dead)return reject(dead);
     waiting={resolve,reject,id:++seq};
     child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:seq,method,params})+'\n');
   });
   const tool=(name,args)=>rpc('tools/call',{name,arguments:args});
   const command=(id,params)=>tool('command_run',{id,params});
   await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'haishiba-lightcraft',version:'1.0'}});
   child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
   const data=async request=>JSON.parse((await request).content[0].text);
   const run=(key,params={})=>data(command(key,params));
   if(op==='segment'||withObjects){
    const status=await run('segment.model.status');
    if(!status.installed||status.remote||!status.dir||resolve(status.dir).toLowerCase()!==resolve(env.LIGHTCRAFT_SAM3_DIR).toLowerCase())throw Error('SAM 3 檔案有誤，請用 Models.cmd 檢查。');
    async function selectOne(request){
     signal.throwIfAborted();
     await command('mask.add',{...request,name:'Focus'});
     const mask=(await data(tool('get_develop',{}))).masks.at(-1);
     const seg=mask?.components?.[0]?.shape?.seg;
     if(!seg||!Number.isInteger(seg.side)||seg.side<1||seg.side>1024)throw Error('沒有找到這個物件。請改用簡短英文名詞，或點選主體。');
     const n=seg.side**2;
     const logits=inflateRawSync(Buffer.from(seg.data,'base64'),{maxOutputLength:n});
     if(logits.length!==n)throw Error('SAM 3 回傳的遮罩不完整');
     const raw=Buffer.alloc(n);
     for(let i=0;i<n;i++)raw[i]=Math.round(255/(1+Math.exp(-logits.readInt8(i)/8)));
     return {width:seg.side,height:seg.side,pixels:raw};
    }
    if(withObjects)return await withObjects(point=>selectOne(typeof point==='string'?{kind:'prompt',text:point}:{kind:'object',points:[point]}));
    const {width:side,pixels:raw}=await selectOne(query);
    if(autoSubject){
     const {refineAutoObject}=await import('./segmentation.mjs');
     return {...await refineAutoObject(input,raw,side),engine:'SAM 3'};
    }
    return {width:side,height:side,data:raw.toString('base64'),engine:'SAM 3'};
   }
   if(op==='rank'){
    const list=await data(tool('query_photos',{}));
    const ids=sources.map((_,i)=>list.photos.find(p=>p.fileName==='photo'+i+'.png')?.id);
    if(ids.some(id=>id==null))throw Error('選片清單不完整');
    const batch=await run('photo.analyze',{ids,burstGap:86400,similarity:0.93});
    return ids.map((id,index)=>{
     const r=batch.photos.find(x=>x.id===id);
     if(!r)throw Error('選片分析不完整');
     return {index,score:r.sharpness,group:r.group,best:r.best};
    });
   }
   if(op==='inspect'){
    const opts={size:1024,cells:true,space:'srgb'};
    const w=await run('photo.waveform',opts),v=await run('photo.vectorscope',opts);
    const score=(await run('photo.analyze')).photos[0]?.sharpness;
    if(!w.total||!Number.isFinite(score)||!v.gridSize)throw Error('分析資料不完整');
    const tone=await run('develop.auto');
    const balance=await run('develop.wb',{mode:'auto'});
    return {tone,balance,score,total:w.total,white:w.clippedWhite,black:w.clippedBlack,skin:v.skinShare,
     channels:[w.red,w.green,w.blue].map(c=>c.clippedHigh),
     wave:{w:w.columns,h:w.levels,bins:w.counts},vector:{w:v.gridSize,h:v.gridSize,bins:v.counts}};
   }
   if(Object.keys(settings).length){
    await tool('set_develop',{settings});
    const actual=await data(tool('get_develop',{}));
    for(const [group,values] of Object.entries(settings))for(const [k,v] of Object.entries(values)){
     const a=actual[group]?.[k];
     if(typeof v==='string'?a!==v:!Number.isFinite(a)||Math.abs(v-a)>0.001)throw Error('設定未套用 '+k);
    }
   }
   for(const {name,values,seg} of stack){
     await command('mask.add',{name,kind:'object',seg});
     await command('mask.adjust',{values});
   }
   const applied=JSON.parse((await tool('get_develop',{})).content[0].text).masks;
   if(applied.length!==stack.length||stack.some(({values},i)=>Object.entries(values).some(([k,v])=>applied[i].adjust[k]!==v)))throw Error('有調整未成功套用，請檢查 LightCraft 版本。');
   await tool('export',{format:'png',path:out,bitDepth:8,longEdge:0,colorSpace:'srgb'});
   const result=await readFile(out);
   if(result.readUInt32BE(16)!==width||result.readUInt32BE(20)!==height)throw Error('輸出尺寸不符');
   return result;
 }finally{
   clearTimeout(timer);signal.removeEventListener('abort',abort);
   if(child){child.stdin.end();const t=setTimeout(abort,1250);await closed;clearTimeout(t)}
   await rm(dir,{recursive:true,force:true,maxRetries:3,retryDelay:150});
 }
}
