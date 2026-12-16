import {sceneStyleScores} from './scene-style.mjs';
import {createRequire} from 'node:module';
const sharp=createRequire(new URL('../../work/qingtone-ai/package.json',import.meta.url))('sharp');
// Fixed CLIP vocabulary. No image names, project layers or user-specified points.
const classes={
 person:[2533,5352,1047],sport:[7388,2477,2054],cat:[2368],dog:[1929],bird:[3329],animal:[4668,16464,4558],
 statue:[33306,8222,5988,9286,8757,23409],food:[1559],drink:[3979,2453],motorcycle:[10297],bicycle:[11652],car:[1615],
 mountain:[3965,5727],sunset:[3424],sea:[2102,2117],night:[930],flower:[4055],building:[2307,1305],boat:[4440],forest:[4167],airplane:[16451],other:[14115]
};
const words=Object.entries(classes).flatMap(([key,ids])=>ids.map(id=>[key,[49406,320,1125,539,320,id,49407]]));
// Compare specialised prompts to the strongest ordinary class, not just each other.
for(const [key,...ids] of [['jellyfish',30988],['aquarium',16814],['underwater',14760],['gate',3302],['arch',8557],['shrine',16156],['torii',4925,3302]]){
 words.push([key,[49406,320,1125,539,320,...ids,49407]]);
}
export async function lightScene(thumb){
 const scores=await sceneStyleScores(thumb,words);
 const ordinary=Object.keys(classes).map(k=>[k,scores[k]]);
 const best=Math.max(...ordinary.map(x=>x[1]));
 if(scores.jellyfish>best+1.2&&scores.jellyfish>=22)ordinary.push(['jellyfish',scores.jellyfish]);
 if(scores.torii>best+1.4&&scores.torii>=24&&scores.gate>best+.5)ordinary.push(['torii',scores.torii]);
 else if(Math.max(scores.gate,scores.arch)>best+1.5)ordinary.push(['gate',Math.max(scores.gate,scores.arch)]);
 if(scores.shrine>best+1.5)ordinary.push(['shrine',scores.shrine]);
 if(Math.max(scores.aquarium,scores.underwater)>best+1.2)ordinary.push(['aquarium',Math.max(scores.aquarium,scores.underwater)]);
 return ordinary.sort((a,b)=>b[1]-a[1]).slice(0,3).map(([name,v])=>({name,score:Math.round(v*100)/100}));
}

// A low luminance reading need not imply headroom in individual colour channels.
export async function colourRisk(thumb){
 const rgb=await sharp(thumb).resize(320,320,{fit:'inside'}).removeAlpha().toColourspace('srgb').raw().toBuffer();
 const hist=new Uint32Array(256),dominant=[0,0,0],n=rgb.length/3;
 let total=0;
 for(let k=0;k<rgb.length;k+=3){
  const r=rgb[k],g=rgb[k+1],b=rgb[k+2],mx=Math.max(r,g,b);
  hist[mx]++;total+=.2126*r+.7152*g+.0722*b;
  if(mx>44&&mx>1.8*(r+g+b-mx-Math.min(r,g,b)))dominant[mx===r?0:mx===g?1:2]++;
 }
 let p99=255,top=0;while(p99>0&&(top+=hist[p99])<n*.01)p99--;
 const coverage=Math.max(...dominant)/n;
 return {p99,coverage:+coverage.toFixed(3),mean:+(total/n).toFixed(2),protect:coverage>.32&&p99>=185&&total/n<100};
}
