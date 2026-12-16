import {samAvailable} from './models.mjs';
import {finish} from './finish.mjs';
import {fileURLToPath} from 'node:url';
const exe=fileURLToPath(new URL('../../runtime/lightcraft/lightcraft-cli.exe',import.meta.url));
const lexicon=[
 [/安全帽|頭盔|helmet/i,'helmet','頭盔','object'],
 [/眼鼻|眼睛|狗|貓|動物|毛髮|黑毛|pet|dog|cat|animal/i,'animal head','動物頭部','pet'],
 [/行人|人物|人像|騎士|人臉|臉部|衣料|小孩|person|people|portrait|face/i,'person','人物','portrait'],
 [/花瓣|花心|花朵|櫻花|花串|flower|blossom/i,'flower','花朵','flower'],
 [/飛機|機身|airplane|aircraft/i,'airplane','飛機','object'],
 [/機車|重機|油箱|前叉|車身|motorcycle|motorbike/i,'motorcycle','機車','vehicle'],
 [/單車|自行車|腳踏車|bicycle/i,'bicycle','自行車','vehicle'],
 [/汽車|轎車|car\b/i,'car','汽車','vehicle'],
 [/燈塔|燈室|lighthouse/i,'lighthouse','燈塔','tower'],
 [/堤防|堤岸|防波堤|pier|breakwater/i,'breakwater','堤防','object'],
 [/山坳|山峰|山脈|遠山|山嶺|遠稜|山稜|mountain/i,'mountain','山稜','ridge'],
 [/船|boat|ship/i,'boat','船','object'],
 [/建築|房屋|building/i,'building','建築','object'],
 [/鳥|bird/i,'bird','鳥','pet']
];
export function concept(mask,layers){
 const names=[mask?.name,...layers.filter(l=>l.priority>=0).map(l=>l.name),layers.map(l=>l.name).join(' ')];
 for(const n of names){
  const hit=n&&lexicon.find(([re])=>re.test(n));
  if(hit)return {text:hit[1],label:hit[2],kind:hit[3]};
 }
 return {kind:'object',label:'主體'};
}
export async function semantic(thumb,query,signal){
 if(!samAvailable())return {reason:'未選裝 SAM 3，改用本機輪廓與畫質取樣'};
 const settings=Buffer.from(JSON.stringify(query)),len=Buffer.alloc(4);
 len.writeUInt32LE(settings.length);
 try{
  const r=await finish(Buffer.concat([len,settings,thumb]),exe,signal,'segment');
  const pixels=Buffer.from(r.data,'base64');
  let x0=r.width,x1=-1,y0=r.height,y1=-1,n=0;
  for(let i=0;i<pixels.length;i++)if(pixels[i]>=128){
   const x=i%r.width,y=Math.floor(i/r.width);
   x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);n++;
  }
  const coverage=n/pixels.length;
  if(coverage<.0002||coverage>.88)return {reason:'模型選區過小或過大'};
  return {width:r.width,height:r.height,pixels,coverage,bounds:[x0/r.width,y0/r.height,(x1+1)/r.width,(y1+1)/r.height]};
 }catch(e){
  signal.throwIfAborted();
  return {reason:/no .*found|nothing|no mask|no .*match|no .*detect|沒有找到/i.test(e.message)?'模型未辨識到目標':'本機語意模型未回傳可用遮罩'};
 }
}
