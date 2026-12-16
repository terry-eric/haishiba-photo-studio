import { access } from "node:fs/promises";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";

const runtime = new URL("../../work/qingtone-ai/", import.meta.url);
const requireRuntime = createRequire(new URL("package.json", runtime));
const modelPath = fileURLToPath(new URL("scene-clip.onnx", runtime));
const edge = 224;
const mean = [0.48145466, 0.4578275, 0.40821073];
const std = [0.26862954, 0.26130258, 0.27577711];
// CLIP BPE tokens for the scene prompts, including the start and end tokens.
const prompts = [
  ["snow", [49406, 320, 5727, 593, 2583, 9462, 518, 2461, 49407]], // a landscape with snow covering the ground
  ["snow", [49406, 320, 14191, 2541, 3562, 593, 1579, 2583, 525, 518, 2461, 49407]], // a snowy winter scene with white snow on the ground
  ["water", [49406, 320, 8853, 23048, 638, 320, 2553, 267, 2473, 541, 518, 4918, 49407]], // a photograph dominated by a lake, river or the ocean
  ["water", [49406, 320, 15394, 8853, 539, 320, 1746, 2553, 541, 2102, 49407]], // a scenic photograph of a blue lake or sea
  ["portrait", [49406, 320, 5352, 8853, 539, 320, 2533, 530, 20809, 49407]], // a portrait photograph of a person in daylight
  ["portrait", [49406, 320, 8853, 539, 320, 2533, 601, 518, 2623, 10300, 49407]], // a photograph of a person as the main subject
  ["garden", [49406, 320, 16263, 1901, 4167, 541, 2756, 1476, 539, 4682, 537, 5829, 49407]], // a lush green forest or garden full of trees and plants
  ["garden", [49406, 320, 1125, 539, 320, 3288, 5727, 593, 1901, 5829, 537, 3773, 1395, 49407]], // a photo of a natural landscape with green plants and soft light
  ["warm", [49406, 320, 3424, 5727, 593, 550, 4287, 2390, 537, 3878, 1395, 49407]], // a sunset landscape with an orange sky and golden light
  ["warm", [49406, 550, 6110, 5727, 593, 3878, 5579, 537, 4287, 26350, 49407]], // an autumn landscape with golden leaves and orange foliage
  ["neutral", [49406, 550, 8012, 8853, 539, 550, 9546, 1530, 267, 550, 14115, 541, 1559, 49407]], // an ordinary photograph of an indoor room, an object or food
  ["neutral", [49406, 320, 20809, 8853, 539, 320, 1305, 2012, 267, 2307, 541, 6368, 3562, 49407]], // a daylight photograph of a city street, building or outdoor scene
  ["neutral", [49406, 320, 1125, 539, 320, 3965, 541, 1570, 525, 550, 8012, 13106, 575, 49407]], // a photo of a mountain or field on an ordinary cloudy day
  ["neutral", [49406, 320, 3144, 930, 8853, 49407]], // a dark night photograph
];
let classifier;

export async function sceneStyleReady() {
  try {
    requireRuntime.resolve("onnxruntime-node");
    requireRuntime.resolve("sharp");
    await access(modelPath);
    return true;
  } catch {
    return false;
  }
}

function loadClassifier(ort) {
  if (classifier) return classifier;
  classifier = ort.InferenceSession.create(modelPath, {
    executionProviders: ["cpu"],
    intraOpNumThreads: Math.min(6, availableParallelism()),
    interOpNumThreads: 1,
  }).then((session) => {
    const width = Math.max(...prompts.map(([, tokens]) => tokens.length));
    const shape = [prompts.length, width];
    const ids = new BigInt64Array(prompts.length * width).fill(49407n);
    const mask = new BigInt64Array(ids.length);
    prompts.forEach(([, tokens], row) => {
      ids.set(tokens.map(BigInt), row * width);
      mask.fill(1n, row * width, row * width + tokens.length);
    });
    return {
      session,
      tokens: {
        input_ids: new ort.Tensor("int64", ids, shape),
        attention_mask: new ort.Tensor("int64", mask, shape),
      },
    };
  }).catch((error) => { classifier = null; throw error; });
  return classifier;
}

export async function sceneStyleScores(bytes, vocabulary=prompts) {
  const sharp = requireRuntime("sharp");
  const ort = requireRuntime("onnxruntime-node");
  const [{ session, tokens }, rgb] = await Promise.all([
    loadClassifier(ort),
    sharp(bytes, { limitInputPixels: 16_000_000 }).autoOrient()
      .flatten({ background: "#e9e9e9" }).toColourspace("srgb")
      .resize(edge, edge, { fit: "cover", kernel: "cubic" }).removeAlpha().raw().toBuffer(),
  ]);
  const area = edge ** 2;
  const channels = new Float32Array(area * 3);
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < area; i++) channels[c * area + i] = (rgb[i * 3 + c] / 255 - mean[c]) / std[c];
  }
  let inputs=tokens;
  if(vocabulary!==prompts){
    const n=Math.max(...vocabulary.map(v=>v[1].length)),shape=[vocabulary.length,n];
    const ids=new BigInt64Array(n*shape[0]).fill(49407n),mask=new BigInt64Array(ids.length);
    vocabulary.forEach(([,seq],i)=>{ids.set(seq.map(BigInt),i*n);mask.fill(1n,i*n,i*n+seq.length)});
    inputs={input_ids:new ort.Tensor("int64",ids,shape),attention_mask:new ort.Tensor("int64",mask,shape)};
  }
  const { logits_per_image: output } = await session.run({
    ...inputs,
    pixel_values: new ort.Tensor("float32", channels, [1, 3, edge, edge]),
  }, ["logits_per_image"]);
  const scores = {};
  vocabulary.forEach(([scene], index) => {
    scores[scene] = Math.max(scores[scene] ?? -Infinity, output.data[index]);
  });
  return scores;
}

export async function classifySceneStyle(bytes) {
  const scores = await sceneStyleScores(bytes);
  const [[scene, score], [, next]] = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  if (scene !== "neutral" && (score < 20 || score - next < 1.2)) return { scene: "uncertain" };
  return { scene };
}
