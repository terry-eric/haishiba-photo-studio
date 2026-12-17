import {createInterface} from 'node:readline/promises';
import {spawn} from 'node:child_process';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createReadStream,createWriteStream} from 'node:fs';
import {copyFile,mkdir,rename,unlink,stat} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {pipeline} from 'node:stream/promises';
import {setTimeout as wait} from 'node:timers/promises';
import {engineRoot,samDir} from '../outputs/studio/models.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const seg=join(root,'work/qingtone-ai/segformer-research.onnx');
const segHash='3e5c18a4be395f16646438d54c42377ddc202edfa33d5eced0c9506de75c44c2';
const files={
 'model.safetensors':'6d06f0a5f84e435071fe6603e61d0b4cc7b40e0d39d487cfd4d67d8cc11cc14a',
 'merges.txt':'9fd691f7c8039210e0fced15865466c65820d09b63988b0174bfe25de299051a',
 'vocab.json':'5047b556ce86ccaf6aa22b3ffccfc52d391ea4accdab9c2f2407da5b742d4363'
};
async function exists(path){
 try{return (await stat(path)).isFile()}catch(e){if(e.code==='ENOENT')return false;throw e}
}
async function verify(path,expected){
 const hash=createHash('sha256');
 for await(const chunk of createReadStream(path))hash.update(chunk);
 if(hash.digest('hex')!==expected)throw Error('SHA-256 驗證失敗 '+path);
}
async function verifySam(){
 for(const [name,hash] of Object.entries(files))await verify(join(samDir,name),hash);
}
async function installSeg(){
 if(await exists(seg))return verify(seg,segHash);
 const response=await fetch('https://huggingface.co/Xenova/segformer-b0-finetuned-ade-512-512/resolve/d3e5499fa8701ff0453ca940a8dfeae39b2f1504/onnx/model.onnx',{signal:AbortSignal.timeout(600000)});
 if(!response.ok)throw Error('模型下載失敗 HTTP '+response.status);
 const temp=seg+'.'+randomUUID()+'.part';
 try{
  await pipeline(response.body,createWriteStream(temp,{flags:'wx'}));
  await verify(temp,segHash);
  await rename(temp,seg);
 }finally{await unlink(temp).catch(()=>{})}
}
// LightCraft owns its official mirrors, resume handling and model installation.
async function installSam(download){
 const env={...process.env};
 for(const k of Object.keys(env))if(k.toUpperCase().startsWith('LIGHTCRAFT_'))delete env[k];
 env.LIGHTCRAFT_SAM3_DIR=samDir;
 const proc=spawn(join(engineRoot,'lightcraft-cli.exe'),['mcp','--headless'],{cwd:engineRoot,env,windowsHide:true,stdio:['pipe','pipe','inherit']});
 const lines=createInterface({input:proc.stdout})[Symbol.asyncIterator]();
 const send=m=>proc.stdin.write(JSON.stringify({jsonrpc:'2.0',...m})+'\n');
 let seq=0;
 async function rpc(method,params){
  const id=++seq;
  send({id,method,params});
  const timer=setTimeout(()=>proc.kill(),60000);
  try{
   while(true){
    const line=await lines.next();
    if(line.done)throw Error('LightCraft 連線中斷');
    const m=JSON.parse(line.value);
    if(m.id!==id)continue;
    if(m.error)throw Error(m.error.message);
    return m.result;
   }
  }finally{clearTimeout(timer)}
 }
 async function command(id,params={}){
  const r=await rpc('tools/call',{name:'command_run',arguments:{id,params}});
  if(r.isError)throw Error(r.content[0].text);
  return JSON.parse(r.content[0].text);
 }
 try{
  await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'haishiba',version:'0.2.3'}});
  send({method:'notifications/initialized'});
  const status=()=>command('segment.model.status');
  let s=await status();
  if(s.remote||!s.dir||resolve(s.dir).toLowerCase()!==resolve(samDir).toLowerCase())throw Error('非預期的模型目錄');
  if(!download){console.log('LightCraft SAM 3',s.installed?'已安裝':'未安裝');return}
  if(!s.installed){
   await command('segment.model.download',{acknowledged:true});
   for(let i=0;!s.installed;i++){
    await wait(2000);
    s=await status();
    if(s.download.error||s.download.cancelled||i>7200||(!s.installed&&i>4&&!s.download.running))throw Error(s.download.error||'下載中斷，請重新執行 Models.cmd');
    console.log('SAM 3',s.download.file,Math.round(s.download.done/1e6),'MB');
   }
  }
  await verifySam();
  await copyFile(join(root,'licenses/SAM-LICENSE.txt'),join(samDir,'LICENSE'));
 }finally{proc.stdin.end();proc.kill()}
}
async function main(){
 if(process.argv[2]==='--check'){
  await installSam(false);
  if(await exists(join(samDir,'model.safetensors'))){await verifySam();console.log('SAM 3 SHA-256 OK')}
  if(await exists(seg)){await verify(seg,segHash);console.log('SegFormer SHA-256 OK')}else console.log('SegFormer 未安裝');
  return;
 }
 const rl=createInterface({input:process.stdin,output:process.stdout});
 try{
  const k=(await rl.question('1 檢查或補下載內附的 Meta SAM 3 (3.44 GB)\n2 選裝 SegFormer（限非商業研究或評估）\n3 檢查模型\n其他鍵離開 > ')).trim();
  if(k==='3'){rl.close();process.argv[2]='--check';return main()}
  if(!['1','2'].includes(k))return;
  const sam=k==='1';
  console.log(sam?'Meta SAM License · licenses/SAM-LICENSE.txt\nhttps://github.com/facebookresearch/sam3/blob/main/LICENSE':'NVIDIA SegFormer · outputs/studio/SegFormer-LICENSE.txt\nhttps://github.com/NVlabs/SegFormer/blob/master/LICENSE');
  console.log('模型另行授權，下載會連線至模型供應商。請先閱讀授權。');
  if((await rl.question(sam?'同意 Meta SAM License 並下載請輸入 YES > ':'同意 NVIDIA 授權且僅用於非商業研究或評估，請輸入 YES > ')).trim()!=='YES')return;
  rl.close();
  if(sam){await mkdir(samDir,{recursive:true});await installSam(true)}else await installSeg();
  console.log('模型驗證完成，請重新開啟工作室。');
 }finally{rl.close()}
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
