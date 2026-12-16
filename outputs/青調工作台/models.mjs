import {statSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

export const engineRoot = fileURLToPath(new URL('../../runtime/lightcraft/',import.meta.url));
export const samDir = join(engineRoot,'LightCraftData','models','sam3');
export const samHelp = 'SAM 3 尚未就緒。請執行 Models.cmd 選裝，或使用「自動判斷主體」。';
// Cheap availability check for UI and batch routing. Models.cmd checks SHA-256.
export function samAvailable(){
  try {
    return [['model.safetensors',3439938512],['merges.txt',524619],['vocab.json',862328]]
      .every(([name,size])=>statSync(join(samDir,name)).size===size);
  } catch {return false}
}
