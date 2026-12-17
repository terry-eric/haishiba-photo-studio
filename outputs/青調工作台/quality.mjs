import {objectBank} from './object-bank.mjs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {basename,dirname,join,resolve} from 'node:path';
import {readFile,stat,mkdir,writeFile} from 'node:fs/promises';
import {assess,measure} from './quality-metrics.mjs';
import {segmentationStatus,segmentPhoto} from './segmentation.mjs';
import {finish} from './finish.mjs';
import {projectMasks,subjectMask,compare} from './quality-compare.mjs';
import {autoPosition} from './quality-target.mjs';
import {lightPosition} from './light-target.mjs';
import {shadowProbe,issues} from './postcheck.mjs';
const sharp=createRequire(new URL('../../work/qingtone-ai/package.json',import.meta.url))('sharp');
const exe=fileURLToPath(new URL('../../runtime/lightcraft/lightcraft-cli.exe',import.meta.url));
const limit=245000000, asURL=b=>'data:image/png;base64,'+b.toString('base64');
const asset=f=>readFile(new URL('./'+f,import.meta.url),'utf8');
function bounds(x,y,w,h,W,H){
  return {left:Math.max(0,Math.min(W-w,Math.round(x-w/2))),top:Math.max(0,Math.min(H-h,Math.round(y-h/2))),width:w,height:h};
}
function getResidual(buf,info){
  const s=measure(buf,info.width,info.height,info.width/2,info.height/2,Math.min(112,info.width-16,info.height-16));
  return {luma:s.luma,chroma:s.chroma,edge:s.count>=5?s.edge:null};
}
export async function quality(bytes,{point,signal=new AbortController().signal,reference,project,output}={}){
  const start=performance.now();
  if(bytes.length>limit)throw Error('單張上限 245 MB');
  if(point&&(!Array.isArray(point)||point.length!==2||!point.every(x=>Number.isFinite(x)&&x>=0&&x<=1)))throw Error('無效的主體位置');
  const loader=sharp(bytes,{limitInputPixels:55000000,failOn:'error'});
  const meta=await loader.metadata();
  if(!['jpeg','png','webp'].includes(meta.format)||meta.pages>1||Math.min(meta.width,meta.height)<64||Math.max(meta.width,meta.height)>20000)throw Error('請選擇短邊至少 64 像素的單張 JPG、PNG 或 WebP。');
  const {data,info}=await loader.autoOrient().flatten({background:'#888888'}).toColourspace('srgb').removeAlpha().raw().toBuffer({resolveWithObject:true});
  const {width:W,height:H}=info;
  const src=()=>sharp(data,{raw:info});
  const thumb=await src().resize(768,768,{fit:'inside',withoutEnlargement:true}).png().toBuffer();
  signal.throwIfAborted();
  const layers=projectMasks(project,W,H);
  // The automatic lighting stack is an output, never evidence for the detail target.
  const guides=layers.filter(l=>!['自動補光 · 柔光','主體層次','外圍收光','亮部保護','暗面冷調','分區降噪'].includes(l.name));
  let mask=point?null:subjectMask(guides,W,H);
  if(!point&&!mask)try{
    const models=await segmentationStatus();
    if(models.sam3||models.saliency){
      const seg=await segmentPhoto('subject',thumb,{...models,sky:false,researchSky:false});
      if(seg.coverage>.002&&seg.coverage<.90)mask={width:seg.width,height:seg.height,pixels:Buffer.from(seg.data,'base64')};
    }
  }catch{ /* The scope field explicitly labels the centre fallback. */ }
  signal.throwIfAborted();
  let base;
  if(reference){
    const ref=sharp(reference,{limitInputPixels:55000000,failOn:'error'});
    const meta=await ref.metadata();
    if(!['png','jpeg','webp'].includes(meta.format)||meta.pages>1)throw Error('請提供單張修圖前照片');
    const raw=await ref.autoOrient().flatten({background:'#888888'}).toColourspace('srgb').removeAlpha().raw().toBuffer({resolveWithObject:true});
    if(raw.info.width!==W||raw.info.height!==H)throw Error('修圖前後的尺寸不同，請使用相同裁切與像素。');
    base=raw.data;
  }
  const sceneThumb=base?await sharp(base,{raw:info}).resize(768,768,{fit:'inside',withoutEnlargement:true}).png().toBuffer():thumb;
  const bank=objectBank(sceneThumb,signal);
  const lighting=await lightPosition(sceneThumb,W,H,signal,sharp(base??data,{raw:info}),undefined,bank);
  const selection=point?null:await autoPosition(data,W,H,mask,guides,sceneThumb,signal,bank,lighting);
  if(selection)point=selection.position.map((p,i)=>p/((i===0?W:H)-1));
  const result=assess(data,W,H,mask,point);
  if(selection){
    if(result.edgeTiles<3){
      selection.review=true;
      selection.confidence='低';
      selection.reason+='，周圍可用邊緣不足';
    }
    result.selection=selection;
    result.scope='畫質取樣 · '+selection.label;
    if(selection.review)result.flags.push('選點待看');
  }
  if(reference){
    result.review=compare(base,data,W,H,mask,point,layers);
    result.review.fixed=shadowProbe(base,W,H)(data);
    result.review.alerts=issues(result.review,result.review.fixed).flags;
    result.flags.push(...result.review.alerts);
    result.originalThumb=asURL(await sharp(base,{raw:info}).resize(768,768,{fit:'inside',withoutEnlargement:true}).png().toBuffer());
  }
  result.lighting=lighting;
  const w=Math.min(352,W),h=Math.min(224,H);
  if(point)result.regions[0]={x:Math.round(point[0]*(W-1)),y:Math.round(point[1]*(H-1))};
  const boxes=result.regions.map(({x,y})=>bounds(x,y,w,h,W,H));
  const boundary=result.review?.bounds;
  if(boundary?.position&&boundary.peak>=10)boxes.push(bounds(boundary.position.x,boundary.position.y,w,h,W,H));
  const strength=result.noise==='明顯'?35:result.noise==='可見'?23:12;
  // Two native-scale crops with context on all sides. Never touch the user's full-size image.
  const pw=Math.min(W,w+96),ph=Math.min(H,h+96);
  const patches=await Promise.all(boxes.map(async (b,i)=>{
    const r=bounds(b.left+w/2,b.top+h/2,pw,ph,W,H);
    const input=await src().extract(r).png().toBuffer();
    return {input,left:i*pw,top:0,roi:{...b,left:i*pw+b.left-r.left,top:b.top-r.top}};
  }));
  const sheet=await sharp({create:{width:pw*boxes.length,height:ph,channels:3,background:'black'}}).composite(patches.map(({input,left,top})=>({input,left,top}))).png().toBuffer();
  const spec=Buffer.from(JSON.stringify({side:512,layers:[{global:true,name:'Quality check',values:{noise:strength}}]}));
  const n=Buffer.alloc(4);n.writeUInt32LE(spec.length);
  let after;
  try{after=await finish(Buffer.concat([n,spec,sheet]),exe,signal)}
  catch(err){signal.throwIfAborted();result.warning='降噪預覽無法產生。請確認整合版引擎可用。'}
  signal.throwIfAborted();
  const regions=[];
  let candidate;
  if(output&&result.noise==='明顯'&&after){
    try{
      const trial=await denoise(data,info,strength,signal);
      const check=compare(data,trial,W,H,mask,point,layers,base);
      const reassessed=assess(trial,W,H,mask,point);
      const safe=!selection?.review&&check.edge.from!=null&&check.edge.to>=check.edge.from*.94&&
        check.chroma.from!=null&&check.chroma.to<=check.chroma.from*.94&&!check.alerts.length;
      result.trial={file:typeof output==='string'?basename(output):null,check,noise:reassessed.noise,luma:reassessed.luma,chroma:reassessed.chroma,safe};
      if(typeof output==='string')await writeFile(output,await sharp(trial,{raw:info}).png().toBuffer(),{flag:'wx'});
      candidate=trial;
    }catch(err){delete result.trial;result.warning='分區降噪試算失敗。'+err.message}
  }
  for(const [i,{roi}] of patches.entries()){
    const out={...boxes[i]};
    for(const [key,buf] of [['original',base],['candidate',candidate]]){
      if(!buf)continue;
      const cut=sharp(buf,{raw:info}).extract(boxes[i]);
      const raw=await cut.clone().raw().toBuffer({resolveWithObject:true});
      out[key+'Stats']=getResidual(raw.data,raw.info);
      out[key]=asURL(await cut.png().toBuffer());
    }
    for(const [key,input] of [['before',sheet],['after',after]]){
      if(!input)continue;
      const image=sharp(input).extract(roi).removeAlpha().toColourspace('srgb');
      const {data:buf,info:mi}=await image.clone().raw().toBuffer({resolveWithObject:true});
      out[key+'Stats']=getResidual(buf,mi);
      out[key]=asURL(await image.png().toBuffer());
    }
    regions.push(out);
  }
  return {...result,regions,thumbnail:asURL(thumb),strength:after?strength:null,elapsedMs:Math.round(performance.now()-start)};
}
// Keep high contrast edges and highlights. Blend the local engine's result
// mainly into dim, smooth pixels and remeasure it before recommending a copy.
async function denoise(rgb,info,strength,signal){
  const meta=Buffer.from(JSON.stringify({side:512,layers:[{name:'Noise',global:true,values:{noise:strength}}]}));
  const length=Buffer.alloc(4);length.writeUInt32LE(meta.length);
  const png=await sharp(rgb,{raw:info}).png().toBuffer();
  const output=await finish(Buffer.concat([length,meta,png]),exe,signal);
  const {data,info:out}=await sharp(output).removeAlpha().toColourspace('srgb').raw().toBuffer({resolveWithObject:true});
  if(out.width!==info.width||out.height!==info.height||data.length!==rgb.length)throw Error('試算尺寸不符');
  const light=await sharp(rgb,{raw:info}).greyscale().blur(1.5).raw().toBuffer();
  const w=info.width,h=info.height;
  for(let y=0,k=0;y<h;y++)for(let x=0;x<w;x++,k++){
    const grad=Math.abs(light[k+Math.min(2,w-1-x)]-light[k-Math.min(x,2)])+Math.abs(light[k+w*Math.min(2,h-1-y)]-light[k-w*Math.min(2,y)]);
    const weight=Math.max(0,Math.min(1,(230-light[k])/120))/(1+(grad/16)**2);
    for(let i=k*3;i<k*3+3;i++)data[i]=Math.round(rgb[i]+(data[i]-rgb[i])*weight);
  }
  return data;
}
let busy=false;
export async function qualityRequest(req,res,url){
  const send=(status,value)=>{if(!res.destroyed)res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff'}).end(JSON.stringify(value))};
  if(req.method!=='POST'||req.headers.origin!=='http://'+req.headers.host||req.headers['x-studio-quality']!=='1')return send(403,{error:'請從本機工作室操作'});
  const n=Number(req.headers['content-length']);
  const paired=req.headers['x-quality-pair']==='1';
  if(!Number.isSafeInteger(n)||n<32||n>(paired?limit*2+40000008:limit))return send(413,{error:'不支援此檔案大小'});
  if(busy)return send(409,{error:'另有畫質檢查進行中'});
  const ctrl=new AbortController();res.once('close',()=>ctrl.abort());busy=true;
  try{
    const buf=Buffer.allocUnsafe(n);let total=0;
    for await(const c of req){if(total+c.length>n)throw Error('檔案過大');c.copy(buf,total);total+=c.length}
    if(n!==total)throw Error('檔案不完整');
    const point=url.searchParams.has('at')?url.searchParams.get('at').split(',').map(Number):null;
    let reference,project,payload=buf;
    if(paired){
      const m=buf.readUInt32LE(0),size=buf.readUInt32LE(4);
      if(m>40000000||!size||size>limit||m+size+8>=n)throw Error('配對資料長度不正確');
      project=JSON.parse(buf.subarray(8,m+8));
      reference=buf.subarray(m+8,m+8+size);payload=buf.subarray(m+8+size);
    }
    send(200,await quality(payload,{point,signal:ctrl.signal,reference,project,output:paired}));
  }catch(e){send(400,{error:String(e.message).slice(0,160)})}finally{busy=false}
}
export function summary({thumbnail,originalThumb,regions,...r}){
  return {...r,regions:regions?.map(({before,after,original,candidate,...rest})=>rest)};
}
async function inputFile(path,max=limit){
  const s=await stat(path);
  if(!s.isFile()||s.size>max)throw Error('請提供有效的本機檔案。');
  return readFile(path);
}
export async function runQuality(files,dir,plan){
  if(plan){
    if(files.length)throw Error('配對模式請將照片放入清單');
    const pairs=JSON.parse((await inputFile(plan,1000000)).toString().replace(/^\uFEFF/,''));
    if(!Array.isArray(pairs)||!pairs.length||pairs.length>30)throw Error('配對清單需有 1 至 30 組照片');
    const path=f=>resolve(dirname(plan),f);
    files=pairs.map(p=>({before:path(p.before),after:path(p.after),project:p.project?path(p.project):null,point:p.point,trial:p.trial===true}));
  }
  if(!files.length||!dir)throw Error('quality --output-dir 新資料夾 照片...');
  const dest=resolve(dir);
  await mkdir(dirname(dest),{recursive:true});await mkdir(dest);
  const rows=[];
  for(const entry of files){
    const file=plan?entry.after:entry;
    const name=basename(dirname(resolve(file)))+'/'+basename(file);
    let item;
    try{
      const options=plan?{reference:await inputFile(entry.before),point:entry.point,
        output:entry.trial?join(dest,'trial-'+String(rows.length+1).padStart(2,'0')+'.png'):null}:{};
      if(entry.project){
        const p=JSON.parse(await inputFile(entry.project,250000000));
        if(p.format!=='qingtone-edit')throw Error('請指定灰柴專案');
        options.project={masks:p.masks,crop:p.crop,rotation:p.rotation,aiStyleEnabled:p.aiStyleEnabled};
      }
      item={name,...await quality(await inputFile(file),options)};
    }catch(e){item={name,error:e.message}}
    if(item.error||item.warning)process.exitCode=1;
    rows.push(item);
    console.log(JSON.stringify(item.error?item:{name,noise:item.noise,focus:item.focus,flags:item.flags,ms:item.elapsedMs,warning:item.warning,
      target:item.scope,engine:item.selection?.engine,confidence:item.selection?.confidence,candidates:item.selection?.candidates.length}));
  }
  await writeFile(join(dest,'report.json'),JSON.stringify(rows.map(summary),null,2));
  const doc='<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>灰柴｜畫質檢查</title><style>'+await asset('quality.css')+'</style><body class="hq-page"><div id="hq-root"></div><script id="hq-data" type="application/json">'+JSON.stringify(rows).replaceAll('<','\\u003c')+'</script><script>'+await asset('quality.js')+'</script></body></html>';
  await writeFile(join(dest,'index.html'),doc);
}
