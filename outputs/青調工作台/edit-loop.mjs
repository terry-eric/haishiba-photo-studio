import {createInterface} from 'node:readline';
import {join,dirname} from 'node:path';
import {mkdir,readFile,writeFile,copyFile,realpath,stat} from 'node:fs/promises';
import {constants} from 'node:fs';
import {createHash} from 'node:crypto';

const emit=value=>console.log(JSON.stringify(value));
const picture=part=>part && (/\.png$/i.test(part.source)?[part.source]:[]).concat((part.combine??[]).flatMap(picture));
const references=plan=>new Set([plan.depthMap,...(plan.layers||[]).flatMap(l=>picture(l.mask)||[])].filter(Boolean));
function assets(plan,images){
 const files={};
 for(const key of references(plan)){
  if(!Object.hasOwn(images,key))throw Error('找不到本張照片的遮罩 '+key);
  files[key]=images[key];
 }
 return files;
}
const allowed=new Set(['global','curves','hsl','crop','probes','layers']);
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
async function restoreAnalysis(folder,referenceHash){
 const dir=await realpath(folder);
 let budget=16*1024*1024;
 async function get(name){
  const file=await realpath(join(dir,name)),s=await stat(file);
  if(dirname(file)!==dir||!s.isFile()||s.size>budget)throw Error('分析檔路徑或大小不符');
  budget-=s.size;
  return readFile(file);
 }
 const saved=JSON.parse(await get('analysis.json'));
 if(saved.referenceHash!==referenceHash)throw Error('分析檔的原圖指紋不符，拒絕沿用。');
 const {selection,metrics,lighting,light,objects,hashes}=saved;
 if(!selection?.position||!lighting||!metrics?.width||!Array.isArray(objects?.masks)||objects.masks.length>64)throw Error('分析檔不完整');
 const images=Object.create(null);
 for(const name of ['depth.png',...objects.masks.map(m=>m.file)]){
  if(typeof name!=='string'||!/^((primary|subject|depth)|object-[0-9]+)\.png$/.test(name)||Object.hasOwn(images,name))throw Error('分析遮罩名稱錯誤');
  const bytes=await get(name);
  if(bytes.length<24||bytes.toString('hex',0,8)!=='89504e470d0a1a0a'||bytes.readUInt32BE(16)*bytes.readUInt32BE(20)>4000000||
     digest(bytes)!==hashes?.[name])throw Error('分析遮罩受損 '+name);
  images[name]=bytes.toString('base64');
 }
 return {selection,metrics,lighting,light,objects,images};
}
export async function runLoop({api,initial,destination,profile,photo,started,values}){
 const path=name=>join(destination,name);
 const save=(f,v)=>writeFile(path(f),JSON.stringify(v,null,2),{flag:'wx'});
 const ms=()=>Math.round(performance.now()-started);
 await mkdir(destination);
 const images=Object.create(null),timing={open:ms()},steps=[];
 let info;
 if(values.insights){
  // Use an ungraded native-size reference for grain, never a resized JPEG.
  const ref=join(profile,'reference.png');
  await api.save(path('source.jpg'));
  emit({source:'source.jpg',ms:ms(),status:'analyzing'});
  await api.save(ref);
  const bytes=await readFile(ref);
  const referenceHash=digest(bytes),reuse=values['reuse-insights'];
  let scan;
  if(reuse)scan=await restoreAnalysis(reuse,referenceHash);
  else {
   const {autoLight}=await import('./auto-light.mjs');
   await api.save(path('depth.png'),undefined,true);
   scan=await autoLight(bytes,photo,undefined,{object:values.object,analysisOnly:true});
  }
  const {images:masks,...a}=scan;
  Object.assign(images,masks);
  for(const [name,b64] of Object.entries(masks)){
   if(!/^[a-z0-9-]+\.png$/.test(name))throw Error('分析遮罩名稱不正確');
   await writeFile(path(name),Buffer.from(b64,'base64'),{flag:'wx'});
  }
  images['depth.png']=(await readFile(path('depth.png'))).toString('base64');
  const {metrics:m,lighting:s,objects:o,selection:q}=a;
  await save('objects.json',o);
  const hashes=Object.fromEntries(Object.entries(images).map(([name,data])=>[name,digest(Buffer.from(data,'base64'))]));
  await save('analysis.json',{photo,referenceHash,hashes,depth:'depth.png',...a});
  info={reused:!!reuse,subject:s.label,fill:s.apply?s.position:null,check:q.position,noise:m.noise,focus:m.focus,
   masks:o.masks.map(k=>k.id),depth:'depth.png',source:'source.jpg',report:'analysis.json'};
  timing.insights=ms()-timing.open;
 }
 // Explicit plan resources win. Keep generated assets separate on disk.
 await mkdir(path('recipe'));
 for(const [key,b64] of Object.entries(initial.images)){
  if(images[key]&&images[key]!==b64&&values.insights)throw Error('同名遮罩內容不一致，請更名 '+key);
  images[key]=b64;
 }
 if(values.insights)initial.plan.depthMap??='depth.png';
 const start=ms();
 let current=await api.command('draft',{plan:initial.plan,images:assets(initial.plan,images)});
 let rev=1;
 await api.save(path('p1.jpg'));
 timing.firstPreview=ms()-start;
 const layerNames=()=>current.layers.map(l=>[l.id,l.name]);
 const ids=()=>current.layers.map(l=>l.id);
 await save('recipe/initial.json',initial.plan);
 const used=references(initial.plan);
 const snap=()=>save('revision-'+rev+'.json',{rev,photo,layers:layerNames(),draft:current,steps});
 await snap();
 emit({rev,photo,preview:'p1.jpg',layers:layerNames(),analysis:info,ms:ms()});
 const input=createInterface({input:process.stdin,terminal:false,crlfDelay:Infinity});
 let blocked=false,timer,expired=false,finishing=false;
 const wait=()=>{timer=setTimeout(()=>{expired=true;input.close()},900000);timer.unref()};
 wait();
 try{
  for await(const line of input){
   clearTimeout(timer);
   let request,accepted=false;
   try{
    if(line.length>1000000)throw Error('修改指令過長');
    request=JSON.parse(line);
    if(request?.op==='exit')return;
    if(request?.rev!==rev)throw Error('版本不符，請確認目前 rev');
    const {op,rev:expected,...plan}=request;
    if(op==='finish'){
     if(blocked||Object.keys(plan).length)throw Error('請先送出有效的修正，再單獨指定 finish');
     finishing=true;break;
    }
    if(op!=='patch'||!Object.keys(plan).length||Object.keys(plan).some(k=>!allowed.has(k)))throw Error('請指定 patch 及可編輯欄位');
    const tick=ms(),prior=ids();
    const attached=assets(plan,images);
    const next=await api.command('draft',{extend:current.draftId,plan,images:attached});
    current=next;rev++;accepted=true;
    for(const name of Object.keys(attached))used.add(name);
    const preview='p'+rev+'.jpg';
    await api.save(path(preview));
    steps.push({rev,plan,ms:ms()-tick});
    await snap();blocked=false;
    emit({rev,preview,ms:steps.at(-1).ms,added:current.layers.filter(l=>!prior.includes(l.id)).map(l=>[l.id,l.name])});
   }catch(err){
    if(accepted)throw err;
    blocked=true;emit({rev,error:String(err.message).slice(0,200)});
   }
   request=undefined;
   wait();
  }
  if(expired)throw Error('精修閒置 15 分鐘，已保留預覽與記錄');
 }finally{clearTimeout(timer);input.close();process.stdin.pause()}
 if(!finishing){if(blocked)throw Error('最後一筆指令失敗，未輸出成品');return}
 const finalStart=ms();
 const files=[];
 await copyFile(path('p'+rev+'.jpg'),path('preview.jpg'),constants.COPYFILE_EXCL);
 for(const name of ['result.png','edit.qingtone'])files.push(await api.save(path(name)));
 for(const key of used)await writeFile(path('recipe/'+key),Buffer.from(images[key],'base64'),{flag:'wx'});
 await save('recipe/steps.json',steps.map(s=>({op:'patch',rev:s.rev-1,...s.plan})).concat({op:'finish',rev}));
 timing.export=ms()-finalStart;
 const report={...current,files,rev,steps,timing,elapsedMs:ms()};
 await save('report.json',report);
 emit({rev,done:true,ms:report.elapsedMs,output:report.output,report:'report.json'});
}
