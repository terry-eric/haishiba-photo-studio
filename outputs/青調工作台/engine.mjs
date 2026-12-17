import {fileURLToPath} from 'node:url';
import {samAvailable} from './models.mjs';
import {finish} from './finish.mjs';

const executable=fileURLToPath(new URL('../../runtime/lightcraft/lightcraft-cli.exe',import.meta.url));
const methods=new Set(['/finish/render','/finish/inspect','/finish/rank','/finish/segment']);
let running=false;

export async function finishRequest(req,res,path){
 const headers={'Cache-Control':'no-store','Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff'};
 const reply=(code,type,value)=>{
  if(!res.destroyed&&!res.headersSent)res.writeHead(code,{...headers,'Content-Type':type}).end(value);
 };
 const error=(code,msg)=>reply(code,'text/plain; charset=utf-8',msg);
 if(path==='/finish/status'&&req.method==='GET'){
  return reply(200,'application/json',JSON.stringify({app:'haishiba-one',version:1,release:'0.2.3',subjectRefinement:'sam-primary-v3',engine:'bundled',sam3:samAvailable()}));
 }
 if(!methods.has(path))return error(404,'未知功能');
 if(req.method!=='POST'||req.headers.origin!=='http://'+req.headers.host||req.headers['x-studio-lc']!=='1')return error(403,'請從本機工作室操作');
 if(running)return error(409,'正在處理另一個預覽，請稍後再試');
 const n=Number(req.headers['content-length']);
 if(!Number.isSafeInteger(n)||n<8||n>245000000)return error(413,'檔案過大或不完整');
 const ctl=new AbortController();
 res.once('close',()=>ctl.abort());
 running=true;
 try{
  let total=0;const buf=Buffer.allocUnsafe(n);
  for await(const data of req){total+=data.length;if(total>n)throw Error('超過檔案上限');data.copy(buf,total-data.length)}
  if(total!==n)throw Error('傳輸中斷');
  const result=await finish(buf,executable,ctl.signal,path.slice(8));
  return Buffer.isBuffer(result)?reply(200,'image/png',result):reply(200,'application/json; charset=utf-8',JSON.stringify(result));
 }catch(e){error(422,String(e.message).slice(0,210))}
 finally{running=false}
}
