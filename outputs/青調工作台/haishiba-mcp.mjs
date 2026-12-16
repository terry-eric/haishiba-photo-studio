// Local stdio bridge. Uses the same authenticated loopback service as HaishibaCli.
import {createInterface} from 'node:readline';
import {localControlToken} from './control-auth.mjs';

const port=Number(process.env.PHOTO_STUDIO_PORT || 47916);
if(!Number.isInteger(port)||port<1||port>65535) throw Error('Invalid port');
const url='http://127.0.0.1:'+port+'/control/';
const uuid={type:'string',pattern:'^[a-f0-9-]{36}$'};
const photo={session:uuid}, target={...photo,revision:uuid}, draft={...target,draftId:uuid};
const fields=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
const tool=(name,description,inputSchema,readOnlyHint=true)=>({name,description,inputSchema,
  annotations:{readOnlyHint,openWorldHint:false,destructiveHint:!readOnlyHint}});
const plan={type:'object',minProperties:1,additionalProperties:false,properties:{
  global:{type:'object',description:'Absolute exposure -3..3 EV, hue -180..180, contrast/highlights/shadows/temperature/tint/saturation -100..100.'},
  layers:{type:'array',items:{type:'object'},description:'Update by id or add {name, mask, adjustments}. Reuse a committed raster layer via its maskSource as mask.source, or use ellipse, rect, sky, subject, all. Optional box [left,top,right,bottom] in 0..1, feather 0..100, invert boolean, luminance [start,full,endFull,end], combine:[{op:"intersect",source:"linear",points:[[0,0],[1,1]]}] for directional falloff. Local adjustments include exposure EV and denoise 0..100.'},
  crop:{type:'array',items:{type:'number'},minItems:4,maxItems:4,description:'Normalized [left,top,right,bottom].'},
  curves:{type:'object'},hsl:{type:'object'},probes:{type:'array',items:{type:'array',items:{type:'number'}}}
}};
const tools=[
  tool('list_sessions','List connected Haishiba tabs. Select an explicit session.',fields({})),
  tool('get_settings','Fast read of the current revision, settings and layers. Skips brightness and mask coverage analysis.',fields(photo)),
  tool('inspect_photo','Read current photo, revision, parameters, layers and draft state. Does not send pixels.',fields(photo)),
  tool('render_preview','Return a JPEG of the Haishiba base edit or draft to the caller, excluding LightCraft finishing. Use only when authorized to share image data with the client.',fields(target)),
  tool('draft_edits','Try a batch against the inspected revision without committing. No existing draft is overwritten. Only request includePreview if image transfer to the client is authorized.',fields({...target,plan,includePreview:{type:'boolean'}},['session','revision','plan']),false),
  tool('commit_draft','Apply this draft in the open tab with undo support. Does not save files.',fields(draft),false),
  tool('discard_draft','Drop this draft and return to the existing edits.',fields(draft),false)
];
async function request(session,action,mode) {
  const headers={Authorization:'Bearer '+await localControlToken(port)};
  const options={headers,redirect:'error',signal:AbortSignal.timeout(action?155000:4000)};
  if(action) {
    options.method='POST'; headers['Content-Type']='application/json';
    options.body=JSON.stringify({action,mode});
  }
  const res=await fetch(url+(action?'command?session='+encodeURIComponent(session):'sessions'),options);
  if(action==='export'&&res.ok&&res.headers.get('content-type')==='application/octet-stream'){
    const data=Buffer.from(await res.arrayBuffer());
    if(data.length!==Number(res.headers.get('content-length'))||data[0]!==255||data[1]!==216) throw Error('預覽資料不完整。');
    return {type:'image',mimeType:'image/jpeg',data:data.toString('base64')};
  }
  const body=await res.json();
  if(!res.ok || body.error) throw Error(body.error||'工作室沒有回應。');
  if(!action) return body;
  if(body.result?.interface!==1 || !body.result.revision) throw Error('請先儲存專案並重開新版灰柴分頁。');
  return body.result;
}
const text=value=>({type:'text',text:JSON.stringify(value)});
const message=e=>e.code==='ENOENT'||e.message==='fetch failed'?'請開啟灰柴整合版並啟用即時 CLI。':e.message;
async function call(name,args={}) {
  const schema=tools.find(t=>t.name===name)?.inputSchema;
  if(!schema||!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!Object.hasOwn(schema.properties,k))
     ||schema.required.some(k=>!Object.hasOwn(args,k))) throw Error('工具或欄位不正確。');
  for(const k of ['session','revision','draftId']) if(k in args && (typeof args[k]!=='string'||!new RegExp(uuid.pattern).test(args[k]))) throw Error('無效的 '+k);
  const {session,revision,draftId,includePreview}=args;
  if(name==='list_sessions')return {content:[text(await request())]};
  if(name==='inspect_photo')return {content:[text(await request(session,'inspect'))]};
  if(name==='get_settings')return {content:[text(await request(session,'inspect',{settingsOnly:true}))]};
  const assistant={revision,draftId};
  const preview=revision=>request(session,'export',{assistant:{revision}});
  if(name==='render_preview')return {content:[await preview(revision)]};
  // A pre-upgrade tab ignores assistant guards. Refuse to write unless it supports revisions.
  const state=await request(session,'inspect',{settingsOnly:true});
  if(state.revision!==revision)throw Error('照片或編輯內容已變更，請重新查詢。');
  if(name==='draft_edits'){
    const p=args.plan;
    if(!p||typeof p!=='object'||Array.isArray(p)||!Object.keys(p).length||Object.keys(p).some(k=>!Object.hasOwn(plan.properties,k))
      ||JSON.stringify(p).length>1000000 || ('includePreview' in args && typeof includePreview!=='boolean')) throw Error('無效的調整計畫。');
    const result=await request(session,'draft',{assistant,plan:{...p,base:'current',photo:state.photo}});
    const content=[text(result)];
    if(includePreview) {
      try { content.push(await preview(result.revision)); }
      catch(e) { content.push(text({previewError:message(e),draftCreated:true})); }
    }
    return {content};
  }
  if(!state.draft||state.draftId!==draftId)throw Error('預覽已更換或不存在。');
  return {content:[text(await request(session,name==='commit_draft'?'commit':'discard',{assistant}))]};
}

const send=m=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...m})+'\n');
for await (const line of createInterface({input:process.stdin,crlfDelay:Infinity})) {
  let m;
  try { m=JSON.parse(line); } catch { send({id:null,error:{code:-32700,message:'Parse error'}}); continue; }
  if(m?.id==null)continue;
  const {id,method,params}=m;
  try{
    let result;
    if(method==='initialize')result={protocolVersion:['2024-11-05','2025-03-26','2025-06-18','2025-11-25'].includes(params?.protocolVersion)?params.protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'haishiba',version:'1.0.0'}};
    else if(method==='ping') result={};
    else if(method==='tools/list') result={tools};
    else if(method==='tools/call') result=await call(params?.name,params?.arguments);
    else {send({id,error:{code:-32601,message:'Unknown method'}}); continue;}
    send({id,result});
  } catch(e) {send({id,result:{isError:true,content:[text({error:message(e)})]}});}
}
