import {createRequire} from 'node:module';
import {segmentationStatus,segmentPhoto} from './segmentation.mjs';
import {autoPosition} from './quality-target.mjs';
import {assess} from './quality-metrics.mjs';
import {lightPosition} from './light-target.mjs';
import {lightPlan} from './light-plan.mjs';
import {objectBank} from './object-bank.mjs';
import {direction} from './looks.mjs';
const sharp=createRequire(new URL('../../work/qingtone-ai/package.json',import.meta.url))('sharp');
export async function autoLight(bytes,photo,signal=new AbortController().signal,options={}){
 const {data,info}=await sharp(bytes,{limitInputPixels:55000000}).autoOrient().removeAlpha().toColourspace('srgb').raw().toBuffer({resolveWithObject:true});
 const {width:w,height:h}=info;
 if(Math.min(w,h)<64)throw Error('自動補光需要短邊至少 64 像素。');
 const image=()=>sharp(data,{raw:info});
 const thumb=await image().resize(768,768,{fit:'inside',withoutEnlargement:true}).png().toBuffer();
 let guide=null;
 try{
  const models=await segmentationStatus();
  if(models.sam3||models.saliency){
   const seg=await segmentPhoto('subject',thumb,{...models,sky:false,researchSky:false});
   if(seg.coverage>.002&&seg.coverage<.9)guide={width:seg.width,height:seg.height,pixels:Buffer.from(seg.data,'base64')};
  }
 }catch{signal.throwIfAborted()}
 // Separate decisions on the original. Neither receives the other's coordinates.
 const bank=objectBank(thumb,signal);
 bank.put('subject','顯著區域',guide,'saliency');
 let selection,metrics;
 const {light,...lighting}=await lightPosition(thumb,w,h,signal,image(),async subject=>{
  selection=await autoPosition(data,w,h,guide,[],thumb,signal,bank,subject);
  metrics=assess(data,w,h,guide,selection.position.map((v,i)=>v/((i?h:w)-1)));
  return metrics;
 },bank);
 if(metrics.edgeTiles<3){selection.review=true;selection.confidence='低';selection.reason+='，周圍可用邊緣不足'}
 for(const text of options.object||[])await bank.query({text});
 if(options.analysisOnly){
  const {images,inventory:objects}=await bank.exportMasks(w,h);
  return {selection,metrics,lighting,light,objects,images};
 }
 const plan=lightPlan(photo,lighting,metrics,light);
 const key=bank.use('primary','detailProtection')?'primary':guide?'subject':null;
 if(key)bank.use(key,'detailProtection');
 for(const layer of plan.layers){
  if(layer.name==='主體層次'&&key){
   layer.mask.combine[0].source=key+'.png';
   bank.use(key,'subjectLayer');
  }
  if(options['light-from']&&layer.name==='自動補光 · 柔光')
   layer.mask.combine=[direction(options['light-from'])];
 }
 const {images,inventory:objects}=await bank.exportMasks(w,h);
 if(key){
  images['zones.png']=(await sharp(Buffer.from(images[key+'.png'],'base64')).greyscale().linear(-.24,255).png().toBuffer()).toString('base64');
  objects.protection={source:key,file:'zones.png',reduction:.24};
 }
 return {selection,metrics,lighting,light,skipped:[],plan,images,objects};
}
