import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve,sep} from 'node:path';
const root=fileURLToPath(new URL('../',import.meta.url));
const manifest=JSON.parse(await readFile(resolve(root,'checksums.json'),'utf8'));
let ok=0,failed=0;
for(const [relative,expected] of Object.entries(manifest)){
 const path=resolve(root,relative);
 if(!path.startsWith(root.endsWith(sep)?root:root+sep))throw Error('Invalid manifest path');
 try{
  const hash=createHash('sha256');
  for await(const data of createReadStream(path,{highWaterMark:1024*1024}))hash.update(data);
  if(hash.digest('hex')!==expected)throw Error('Mismatch');
  ok++;
 }catch{console.error('Missing or changed: '+relative);failed++}
}
console.log('SHA-256 check: '+ok+' passed, '+failed+' missing or changed.');
if(!ok||failed)process.exitCode=1;
