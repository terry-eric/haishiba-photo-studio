import { access } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { samAvailable } from "./models.mjs";
import { samMasks } from "./subject-objects.mjs";

const runtime = fileURLToPath(new URL("../../work/qingtone-ai/", import.meta.url));
const requireRuntime = createRequire(join(runtime, "package.json"));
const MODEL_INPUT = 512;
const MASK_EDGE = 960;
const SKY_CLASS = 2;
// Class IDs from the pinned SegFormer ADE20K model's config.json.
const SCENE_GROUPS = [
  { name: "person", classes: [12], priority: 2.5, minimum: 0.006 },
  { name: "animal", classes: [126], priority: 2.5, minimum: 0.006 },
  { name: "vehicle", classes: [20, 76, 80, 83, 90, 103], priority: 2.1, minimum: 0.01 },
  { name: "water", classes: [21, 26, 60, 104, 109, 113, 128], priority: 1.3, minimum: 0.045 },
  { name: "architecture", classes: [1, 25, 61, 84], priority: 1.05, minimum: 0.045 },
  { name: "trees", classes: [4, 17, 72], priority: 0.95, minimum: 0.05 },
  { name: "mountain", classes: [16, 34, 68], priority: 0.92, minimum: 0.05 },
];
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];
const modelFile = { sky: join(runtime, "sky.onnx"), researchSky: join(runtime, "segformer-research.onnx"), subject: join(runtime, "subject.onnx"),
  portableSubject: join(runtime, "u2netp.onnx"), depth: join(runtime, "depth-v2-small.onnx") };
const models = new Map();
let recentPhoto = null;
const clamp = (value, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, value));

export async function segmentationStatus() {
  try {
    requireRuntime.resolve("onnxruntime-node");
    requireRuntime.resolve("sharp");
  } catch {
    return { sky: false, subject: false, saliency: false };
  }
  const checks = await Promise.all(Object.values(modelFile).map((path) => access(path).then(() => true, () => false)));
  const [localSky, researchSky, standardSubject, portableSubject, depth] = checks;
  const sky = localSky || researchSky;
  const saliency = standardSubject || portableSubject;
  const sam3 = samAvailable();
  return { sam3, sky: sky || sam3, researchSky, depth, subject: sam3 || sky || saliency, saliency, portableSubject: !standardSubject && portableSubject };
}

function loadModel(kind) {
  if (!models.has(kind)) {
    const ort = requireRuntime("onnxruntime-node");
    const pending = ort.InferenceSession.create(modelFile[kind], {
      executionProviders: ["cpu"],
      graphOptimizationLevel: "all",
      intraOpNumThreads: Math.min(6, availableParallelism()),
      interOpNumThreads: 1,
    }).catch((error) => { models.delete(kind); throw error; });
    models.set(kind, pending);
  }
  return models.get(kind);
}

function channelInput(rgb, peak = 255) {
  const pixels = rgb.length / 3;
  const result = new Float32Array(3 * pixels);
  for (let i = 0; i < pixels; i++) {
    for (let channel = 0; channel < 3; channel++) {
      result[channel * pixels + i] = (rgb[i * 3 + channel] / peak - MEAN[channel]) / STD[channel];
    }
  }
  return result;
}

// Keep only one result in memory. The model returns relative inverse depth, not metres.
let lastDepth;
export async function estimateDepth(photo) {
  const key = createHash("sha256").update(photo).digest("hex");
  if (key === lastDepth?.key) return lastDepth.map;
  const sharp = requireRuntime("sharp");
  const ort = requireRuntime("onnxruntime-node");
  const image = sharp(photo, { limitInputPixels: 50_000_000 }).rotate().removeAlpha().toColourspace("srgb");
  const info = await image.metadata();
  const {width:w, height:h} = info.autoOrient ?? info;
  // Preserve framing, align ViT patches and bound quadratic attention memory for panoramas.
  const scale = Math.min(518 / Math.min(w,h), 798 / Math.max(w,h));
  const aligned = n => Math.max(14, Math.round(n*scale/14)*14);
  const width = aligned(w), height = aligned(h);
  const pixels = await image.resize(width,height,{fit:"fill",kernel:"cubic"}).raw().toBuffer();
  const session = await loadModel("depth");
  const tensor = new ort.Tensor("float32", channelInput(pixels), [1,3,height,width]);
  const {predicted_depth: output} = await session.run({pixel_values:tensor});
  const values = output.data;
  if (output.dims.join() !== [1,height,width].join() || !values.every(Number.isFinite))
    throw Error("無效的深度圖。");
  const sorted = values.slice().sort();
  const lo = sorted[Math.floor(values.length*.002)], hi = sorted[Math.floor(values.length*.998)];
  if (hi - lo < 1e-5) throw Error("無法分辨照片中的遠近。");
  const bytes = Buffer.alloc(values.length);
  for (let i=0; i<values.length; i++) bytes[i] = Math.round(255*clamp((values[i]-lo)/(hi-lo)));
  const map = {width,height,data:bytes.toString("base64"), source:"depth-anything-v2-small"};
  lastDepth = {key,map};
  return map;
}

function foregroundProbability(output, portable) {
  if (!portable) return modelProbability(output);
  const [batch, channels, height, width] = output.dims;
  if (batch !== 1 || channels !== 1 || !height || !width) throw new Error("前景模型傳回了無法辨識的遮罩。");
  let min = 1, max = 0;
  for (const value of output.data) { min = Math.min(min, value); max = Math.max(max, value); }
  const range = Math.max(max - min, 1e-6);
  return { probability: output.data.map((value) => (value - min) / range), width, height };
}

function modelProbability(output, labels = null) {
  const [batch, channels, height, width] = output.dims;
  if (batch !== 1 || !height || !width || !channels || (labels && channels <= Math.max(...labels))) {
    throw new Error("模型傳回了無法辨識的遮罩。");
  }
  const count = width * height;
  const probability = new Float32Array(count);
  if (!labels) {
    for (let i = 0; i < count; i++) probability[i] = 1 / (1 + Math.exp(-output.data[i]));
    return { probability, width, height };
  }
  const included = new Set(labels);
  for (let i = 0; i < count; i++) {
    let selected = -Infinity;
    let other = -Infinity;
    for (let channel = 0; channel < channels; channel++) {
      const score = output.data[channel * count + i];
      if (included.has(channel)) selected = Math.max(selected, score);
      else other = Math.max(other, score);
    }
    const margin = selected - other;
    probability[i] = 1 / (1 + Math.exp(-margin));
  }
  return { probability, width, height };
}

// A connected, confident person near a third or the centre can matter more than a canopy.
// Use the existing logits. Reject isolated detections and bystanders along the frame edges.
function prominentWalker(output, person) {
  const [, channels, height, width] = output.dims;
  const count = width * height, offset = person.classes[0] * count;
  const core = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const cutoff = output.data[offset + i] - 1.1;
    let label = 0;
    for (; label < channels; label++) {
      if (label !== person.classes[0] && output.data[label * count + i] > cutoff) break;
    }
    core[i] = Number(label === channels);
  }
  const queue = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    if (!core[i]) continue;
    let end = 0, sumX = 0, bottom = 0;
    const add = j => { if (core[j]) { core[j] = 0; queue[end++] = j; } };
    add(i);
    for (let head = 0; head < end; head++) {
      const j = queue[head], x = j % width;
      sumX += x + .5;
      bottom = Math.max(bottom, Math.floor(j / width));
      if (x) add(j - 1);
      if (x + 1 < width) add(j + 1);
      if (j >= width) add(j - width);
      if (j + width < count) add(j + width);
    }
    if (end >= count * .002 && bottom - Math.floor(i / width) + 1 >= height * .09 &&
        Math.abs(sumX / end / width - .5) < .29) return true;
  }
  return false;
}

function sceneSubject(output, preferred) {
  const [, channels, height, width] = output.dims;
  const count = width * height;
  const groups = new Map(SCENE_GROUPS.flatMap((group) => group.classes.map((id) => [id, group])));
  const areas = new Map(SCENE_GROUPS.map((group) => [group, { count: 0, weighted: 0 }]));
  for (let i = 0; i < count; i++) {
    let category = 0;
    for (let channel = 1; channel < channels; channel++) {
      if (output.data[channel * count + i] > output.data[category * count + i]) category = channel;
    }
    const area = areas.get(groups.get(category));
    if (!area) continue;
    const x = (i % width + 0.5) / width - 0.5;
    const y = (Math.floor(i / width) + 0.5) / height - 0.5;
    area.count++;
    area.weighted += 1 - 0.7 * Math.hypot(x, y);
  }
  let best = null;
  let highest = 0;
  for (const [group, area] of areas) {
    if (area.count < count * group.minimum || area.count > count * 0.90) continue;
    const score = group.priority * area.weighted * (group.name === preferred ? 2.5 : 1);
    if (score > highest) { highest = score; best = group; }
  }
  const person = groups.get(12);
  if (best?.name === "trees" && areas.get(person).count >= count * person.minimum &&
      prominentWalker(output, person)) return person;
  return best;
}

async function infer(kind, tensor) {
  const model = await loadModel(kind);
  const outputs = await model.run({ [model.inputNames[0]]: tensor });
  return outputs[kind === "portableSubject" ? model.outputNames[0] : model.outputNames.at(-1)];
}

// Subject and grade requests use the same preview. Keep only the last decoded image and its model output.
async function photoAnalysis(bytes) {
  const key = createHash("sha256").update(bytes).digest("hex");
  if (recentPhoto?.key !== key) {
    const entry = { key, inputs: photoInputs(bytes), predictions: new Map() };
    recentPhoto = entry;
    entry.inputs.catch(() => { if (recentPhoto === entry) recentPhoto = null; });
  }
  const { inputs, predictions } = recentPhoto;
  const { tensorFor, guidePixels } = await inputs;
  return { guidePixels, predict(kind) {
    if (!predictions.has(kind)) {
      const prediction = tensorFor(kind === "portableSubject" ? 320 : MODEL_INPUT).then((tensor) => infer(kind, tensor)).catch((error) => {
        predictions.delete(kind);
        throw error;
      });
      predictions.set(kind, prediction);
    }
    return predictions.get(kind);
  } };
}

function resample(values, sourceWidth, sourceHeight, width, height) {
  const result = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const yy = clamp((y + 0.5) * sourceHeight / height - 0.5, 0, sourceHeight - 1);
    const y0 = Math.floor(yy);
    const y1 = Math.min(sourceHeight - 1, y0 + 1);
    const dy = yy - y0;
    for (let x = 0; x < width; x++) {
      const xx = clamp((x + 0.5) * sourceWidth / width - 0.5, 0, sourceWidth - 1);
      const x0 = Math.floor(xx);
      const x1 = Math.min(sourceWidth - 1, x0 + 1);
      const dx = xx - x0;
      const row0 = values[y0 * sourceWidth + x0] * (1 - dx) + values[y0 * sourceWidth + x1] * dx;
      const row1 = values[y1 * sourceWidth + x0] * (1 - dx) + values[y1 * sourceWidth + x1] * dx;
      result[y * width + x] = row0 * (1 - dy) + row1 * dy;
    }
  }
  return result;
}

function boxBlur(values, width, height, radius) {
  const scratch = new Float32Array(values.length);
  const blurred = new Float32Array(values.length);
  const window = radius * 2 + 1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    for (let x = -radius; x <= radius; x++) sum += values[row + clamp(x, 0, width - 1)];
    for (let x = 0; x < width; x++) {
      scratch[row + x] = sum / window;
      sum += values[row + Math.min(width - 1, x + radius + 1)] - values[row + Math.max(0, x - radius)];
    }
  }
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let y = -radius; y <= radius; y++) sum += scratch[clamp(y, 0, height - 1) * width + x];
    for (let y = 0; y < height; y++) {
      blurred[y * width + x] = sum / window;
      sum += scratch[Math.min(height - 1, y + radius + 1) * width + x] - scratch[Math.max(0, y - radius) * width + x];
    }
  }
  return blurred;
}

function refineEdges(probability, rgb, width, height, kind) {
  const count = probability.length;
  const guide = new Float32Array(count);
  const self = new Float32Array(count);
  const pair = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const j = i * 3;
    guide[i] = (0.2126 * rgb[j] + 0.7152 * rgb[j + 1] + 0.0722 * rgb[j + 2]) / 255;
    self[i] = guide[i] ** 2;
    pair[i] = guide[i] * probability[i];
  }
  const blur = (values) => boxBlur(values, width, height, kind === "sky" ? 7 : 4);
  const average = blur(guide);
  const averageProbability = blur(probability);
  const cov = blur(pair);
  const variance = blur(self);
  for (let i = 0; i < count; i++) {
    cov[i] = (cov[i] - average[i] * averageProbability[i]) / Math.max(0.002, variance[i] - average[i] ** 2 + 0.002);
    variance[i] = averageProbability[i] - cov[i] * average[i];
  }
  const slope = blur(cov);
  const offset = blur(variance);
  return probability.map((value, i) => clamp(0.48 * value + 0.52 * (slope[i] * guide[i] + offset[i])));
}

// The model predicts a coarse matte. At its boundary, estimate foreground and
// background colours from nearby, confident pixels. A luminance guide alone
// cannot distinguish two different colours with the same brightness.
const edgeSamples = [];
for (const radius of [1, 2, 4, 6, 9, 13, 18]) {
  for (let k = 0; k < 12; k++) {
    const angle = k * Math.PI / 6;
    edgeSamples.push({dx: Math.round(radius * Math.cos(angle)), dy: Math.round(radius * Math.sin(angle)), penalty: 4 * radius ** 2});
  }
}

// Thin openings can be assigned to the object with high confidence. Only
// discount a coloured patch if it is common just outside the selection and
// rare in the surrounding object. Similar colours on both sides are ambiguous.
function gapEvidence(i, rgb, probability, width, height) {
  const j = 3 * i, r = rgb[j], g = rgb[j+1], b = rgb[j+2];
  const chroma = Math.max(r, g, b) - Math.min(r, g, b);
  if (chroma < 26) return 0;
  const x = i % width, y = (i / width) | 0;
  let fg = 0, bg = 0, fgMatch = 0, bgMatch = 0, closest = Infinity;
  for (let yy = Math.max(y - 36, 0); yy <= Math.min(height - 1, y + 36); yy += 4) {
    for (let xx = Math.max(x - 36, 0); xx <= Math.min(width - 1, x + 36); xx += 4) {
      if (Math.abs(xx - x) < 8 && Math.abs(yy - y) < 8) continue;
      const n = yy * width + xx, p = probability[n];
      if (p > .1 && p < .9) continue;
      const dr = r - rgb[3*n], dg = g - rgb[3*n+1], db = b - rgb[3*n+2];
      // Prefer matches in chroma but keep a brightness penalty to protect
      // decorations that resemble a darker / lighter background.
      const d = (dr-dg)**2 + (dg-db)**2 + (db-dr)**2 + .14*(dr**2+dg**2+db**2);
      const match = clamp(1 - d / 2500);
      if (p <= .1) { bg++; bgMatch += match; closest = Math.min(closest, d); }
      else { fg++; fgMatch += match; }
    }
  }
  if (bg < 18 || fg < 28) return 0;
  return clamp((790 - closest) / 470) * clamp((chroma - 26) / 22) * clamp((bgMatch/bg - .05) / .20) *
    clamp((bgMatch/bg - 3 * fgMatch/fg) / .16);
}

function alignPixel(i, p, rgb, probability, local, width, height) {
  const x = i % width, y = (i / width) | 0, j = 3 * i;
  let fg = Infinity, bg = Infinity;
  for (const {dx, dy, penalty} of edgeSamples) {
    const xx = x + dx, yy = y + dy;
    if (xx < 0 || xx >= width || yy < 0 || yy >= height) continue;
    const n = yy * width + xx;
    const outside = probability[n] < .1 && local[n] < .25;
    if (!outside && !(probability[n] > .9 && local[n] > .75)) continue;
    const a = 3 * n;
    const distance = (rgb[j] - rgb[a]) ** 2 + (rgb[j+1] - rgb[a+1]) ** 2 +
      (rgb[j+2] - rgb[a+2]) ** 2 + penalty;
    if (outside) bg = Math.min(bg, distance);
    else fg = Math.min(fg, distance);
  }
  // Compare distances only when one match is convincing. Leave ambiguous
  // colours, fine strands without a foreground core and flat areas alone.
  if (!Number.isFinite(bg + fg)) return p;
  const evidence = (bg - fg) / (bg + fg + 900);
  const confidence = clamp((Math.abs(evidence) - .18) / .65) * clamp(1 - Math.min(fg, bg) / 6000);
  const target = evidence < 0 ? 0 : 1;
  const strength = evidence < 0 ? .86 : .56 * clamp((p - .25) / .26);
  return p + (target - p) * strength * confidence;
}

export function refineSubjectEdges(probability, rgb, width, height) {
  const guided = refineEdges(probability, rgb, width, height, "subject");
  const local = boxBlur(probability, width, height, 4);
  const result = new Float32Array(guided);
  const changed = [];
  // Keep the wider colour search within a narrow band around confident background.
  const surround = boxBlur(probability.map(p => Number(p <= .1)), width, height, 32);
  for (let i = 0; i < guided.length; i++) {
    const p = guided[i];
    // Do not apply a global erosion or invent detail outside the selection.
    if (p < .13) continue;
    const gap = p > .25 && surround[i] > .035 ? gapEvidence(i, rgb, probability, width, height) : 0;
    const aligned = p > .95 && local[i] > .997 ? p : alignPixel(i, p, rgb, probability, local, width, height);
    result[i] = aligned * (1 - .88 * gap);
    if (result[i] !== p) changed.push(i);
  }
  // Dampen isolated corrections in texture without blurring across a strong
  // colour step. Read only the completed first pass so scan order never matters.
  const output = new Float32Array(result);
  for (const i of changed) {
    const x = i % width, j = i * 3;
    let total = 2 * result[i], weights = 2;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const n = i + dy * width + dx;
        if (n < 0 || n >= result.length || x + dx < 0 || x + dx >= width || n === i) continue;
        const a = n * 3;
        const delta = (rgb[j] - rgb[a]) ** 2 + (rgb[j+1] - rgb[a+1]) ** 2 + (rgb[j+2] - rgb[a+2]) ** 2;
        const weight = 1 / (1 + delta / 2400);
        total += weight * result[n];
        weights += weight;
      }
    }
    output[i] = total / weights;
  }
  return output;
}

async function photoInputs(bytes) {
  const sharp = requireRuntime("sharp");
  const ort = requireRuntime("onnxruntime-node");
  const image = sharp(bytes, { limitInputPixels: 90_000_000 })
    .autoOrient().flatten({ background: "#e9e9e9" }).toColourspace("srgb");
  const guidePixels = await image.clone().resize(MASK_EDGE, MASK_EDGE, { fit: "inside", withoutEnlargement: true })
    .removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const tensors = new Map();
  async function tensorFor(size) {
    if (!tensors.has(size)) tensors.set(size, (async () => {
      const pixels = await image.clone().resize(size, size, { fit: "fill", kernel: "cubic" }).removeAlpha().raw().toBuffer();
      const peak = size === 320 ? pixels.reduce((max, value) => Math.max(max, value), 1) : 255;
      return new ort.Tensor("float32", channelInput(pixels, peak), [1, 3, size, size]);
    })().catch((error) => { tensors.delete(size); throw error; }));
    return tensors.get(size);
  }
  return { tensorFor, guidePixels };
}

// A closer occluder can continue across the selection (e.g. a railing).
// Require a compact, well-supported subject depth AND continuity with an
// unselected part of the same foreground surface. Ignore small isolated details.
function removeOccluders(mask, rgb, near, width, height) {
  const hist = new Uint32Array(256);
  let count = 0;
  for (let i=0; i<mask.length; i++) {
    if (mask[i] >= 235) { hist[Math.round(near[i])]++; count++; }
  }
  if (count < 500) return mask;
  function quantile(f) {
    let n = 0;
    for (let d=0; d<256; d++) if ((n+=hist[d]) >= count*f) return d;
  }
  const median = quantile(.5), spread = quantile(.75)-quantile(.25);
  const threshold = median + Math.max(22,1.5*spread);
  if (threshold >= 252 || spread > 38) return mask;
  const strong = new Float32Array(mask.length);
  for (let i=0; i<mask.length; i++) {
    if (near[i] > threshold && mask[i] > 20) strong[i] = 1;
  }
  const density = boxBlur(strong,width,height,7);
  const connected = new Float32Array(mask.length);
  for (let i=0; i<mask.length; i++) {
    if (strong[i] === 0 || density[i]<.28) continue;
    const x=i%width, y=Math.floor(i/width);
    let hits=0;
    for (let dy=-27;dy<=27;dy+=3) {
      if (y+dy<0 || y+dy>=height) continue;
      for (let dx=-27;dx<=27;dx+=3) {
        if (x+dx<0 || x+dx>=width) continue;
        const n=i+dx+dy*width;
        if (mask[n]>20 || near[n]<threshold-6 || Math.abs(near[i]-near[n])>16) continue;
        const d=(rgb[3*i]-rgb[3*n])**2+(rgb[3*i+1]-rgb[3*n+1])**2+(rgb[3*i+2]-rgb[3*n+2])**2;
        hits+=clamp(1-d/7000);
      }
    }
    connected[i]=clamp((hits-2)/10);
  }
  if (!connected.some(v => v > 0)) return mask;
  const support=boxBlur(connected,width,height,9);
  // Continue only through contiguous high-confidence, closer pixels. Limit
  // travel to prevent one depth error spreading across the whole frame.
  const queue = new Int32Array(mask.length);
  let end=0, start=0;
  for (let i=0;i<mask.length;i++) {
    if (support[i]>.20 && strong[i]) {
      queue[end++]=i;
      connected[i]=1;
    } else connected[i]=0;
  }
  for (let step=0;step<52 && start<end;step++) {
    const stop=end;
    while (start<stop) {
      const i=queue[start++], x=i%width;
      for (const n of [i-1,i+1,i-width,i+width]) {
        if (!strong[n] || connected[n] || Math.abs(n%width-x)>1 || Math.abs(near[n]-near[i])>10) continue;
        connected[n]=1;
        queue[end++]=n;
      }
    }
  }
  if (!end) return mask;
  const extended=boxBlur(connected,width,height,10);
  const nearby=boxBlur(connected,width,height,21);
  // Follow the same surface a short distance into the depth transition.
  // Require independent colour support to avoid cutting into the subject.
  const result=mask.slice();
  for (let i=0; i<mask.length; i++) {
    if (mask[i]===0 || nearby[i]<.001) continue;
    let weight=clamp((extended[i]-.03)/.18)*clamp((near[i]-threshold+22)/19);
    if (weight < .98 && near[i] > median-10) {
      const x=i%width, y=Math.floor(i/width);
      let evidence=0;
      for (let dy=-18;dy<=18;dy+=3) {
        if (y+dy<0 || y+dy>=height) continue;
        for (let dx=-18;dx<=18;dx+=3) {
          if (x+dx<0 || x+dx>=width) continue;
          const n=i+dy*width+dx;
          if (!strong[n] || !connected[n]) continue;
          const d=(rgb[3*i]-rgb[3*n])**2+(rgb[3*i+1]-rgb[3*n+1])**2+(rgb[3*i+2]-rgb[3*n+2])**2;
          evidence+=clamp(1-d/3800);
        }
      }
      weight=Math.max(weight,clamp((evidence-3)/9)*clamp((near[i]-median+10)/18));
    }
    // Depth estimation blurs the rim of a foreground obstruction. Suppress
    // spill where the matte ends just beyond a broad, confirmed obstruction,
    // but not on the side facing the body of the subject.
    if (weight<.98 && nearby[i]>.04 && near[i]<threshold && !(near[i]>median-23 && near[i]<median+6)) {
      let rim=0;
      const x=i%width, y=Math.floor(i/width);
      for (const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1]]) {
        const step=dx+dy*width;
        if (x+dx*12<0 || x+dx*12>=width || y+dy*12<0 || y+dy*12>=height ||
            x-dx*12<0 || x-dx*12>=width || y-dy*12<0 || y-dy*12>=height) continue;
        if (mask[i-step*12]>24 || mask[i-step*6]>60) continue;
        const inner=extended[i+step*12], outer=extended[i-step*9];
        rim=Math.max(rim,clamp((inner-.28)/.36)*clamp((.10-outer)/.08));
      }
      weight=Math.max(weight,rim*clamp((nearby[i]-.04)/.12));
    }
    result[i]=Math.round(mask[i]*(1-.98*weight));
  }
  return result;
}

// Relative depth alone cannot separate parts of a long object. Only suppress
// pixels near a boundary when local background matches both depth and colour.
// Work from the original matte, never from partially corrected neighbours.
export function refineDepthGaps(mask, rgb, near, width, height) {
  if (!near || near.length !== mask.length || Math.min(width, height) < 24) return mask;
  const result = mask.slice();
  const outer = boxBlur(Float32Array.from(mask, v => +(v < 20)), width, height, 30);
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] < 4 || outer[i] < .035 || outer[i] > .96) continue;
    const x = i % width, y = Math.floor(i / width), j = i * 3;
    const r = rgb[j], g = rgb[j+1], b = rgb[j+2];
    let core = 0, nearer = 0, farther = 0, outside = 0, matching = 0, similar = 0;
    let best = Infinity;
    for (let dy = -30; dy <= 30; dy += 3) {
      if (y+dy < 0 || y+dy >= height) continue;
      for (let dx = -30; dx <= 30; dx += 3) {
        if (x+dx < 0 || x+dx >= width || dx*dx+dy*dy < 36) continue;
        const n = i + dy*width + dx;
        if (mask[n] > 20 && mask[n] < 235) continue;
        const delta = near[n]-near[i];
        const dr = r-rgb[3*n], dg = g-rgb[3*n+1], db = b-rgb[3*n+2];
        const dist = dr*dr+dg*dg+db*db;
        if (mask[n] >= 235) {
          core++;
          nearer += clamp((delta-10)/16);
          farther += clamp((-delta-10)/16);
          similar += clamp(1-dist/2600);
        } else {
          outside++;
          if (Math.abs(delta) > 30) continue;
          best = Math.min(best, dist);
          matching += clamp(1-dist/4500) * clamp((32-Math.abs(delta))/16);
        }
      }
    }
    if (outside < 12 || core < 22 || matching < 1.2 || best >= 2200) continue;
    const separation = clamp((Math.max(nearer,farther)/core-.30)/.34);
    const background = clamp((matching/outside - 1.3*similar/core)/.07);
    const confidence = separation * background * clamp((2200-best)/1500);
    result[i] = Math.round(mask[i] * (1 - .96*confidence));
  }
  return removeOccluders(result, rgb, near, width, height);
}

async function depthGuide(bytes, guide, enabled) {
  if (!enabled) return null;
  try {
    const {width,height,data} = await estimateDepth(bytes);
    return resample(Buffer.from(data,"base64"),width,height,guide.info.width,guide.info.height);
  } catch (error) {
    // A flat frame or unavailable optional model must not break subject selection.
    if (!error.message.includes("無法分辨照片中的遠近")) console.warn("Depth refinement unavailable:", error.message);
    return null;
  }
}

// Apply this only to the automatic SAM cross-check. A point or text
// selection is explicit user input and must retain its original matte.
export async function refineAutoObject(bytes, raw, side) {
  const {guidePixels:guide}=await photoAnalysis(bytes);
  const {width,height}=guide.info;
  const alpha=Uint8Array.from(resample(raw,side,side,width,height),Math.round);
  const near=await depthGuide(bytes,guide,(await segmentationStatus()).depth);
  const refined=refineDepthGaps(alpha,guide.data,near,width,height);
  return { ...encodeRegion(refined,guide,null), subjectEdge:true };
}

function rasterize(estimated, guidePixels, kind, near = null) {
  const { width, height } = guidePixels.info;
  const alpha = resample(estimated.probability, estimated.width, estimated.height, width, height);
  const refined = kind === "subject"
    ? refineSubjectEdges(alpha, guidePixels.data, width, height)
    : refineEdges(alpha, guidePixels.data, width, height, kind);
  const mask = new Uint8Array(refined.length);
  for (let i = 0; i < refined.length; i++) {
    const strength = clamp((refined[i] - 0.26) / 0.52);
    mask[i] = Math.round(255 * strength * strength * (3 - 2 * strength));
  }
  return near && kind === "subject" ? refineDepthGaps(mask,guidePixels.data,near,width,height) : mask;
}

function rasterCoverage(mask) {
  return mask.reduce((total, pixel) => total + Number(pixel > 127), 0) / mask.length;
}

function encodeRegion(mask, guide, scene, coverage = rasterCoverage(mask)) {
  const { width, height } = guide.info;
  return { width, height, data: Buffer.from(mask).toString("base64"), coverage, scene };
}

// Keep manual edits independent from the base SAM outline. Depth and RGB
// refine boundaries only after the object has been selected.
async function samRegions(bytes, guide, options, kind, snow=false) {
  const {width,height}=guide.info;
  const target=options.target??null;
  const raw=await samMasks(bytes,guide,{kind,target,snow});
  const near=await depthGuide(bytes,guide,kind!=="sky" && !target && !!raw.subject && options.depth);
  const refine=(mask,role)=>mask ? rasterize({probability:Float32Array.from(mask,v=>v/255),width,height},guide,role,near) : new Uint8Array(width*height);
  const sky=kind==="grade"||kind==="sky"?refine(raw.sky,"sky"):null;
  const base=kind!=="sky"&&raw.subject?refine(raw.subject.mask,"subject"):null;
  const cut=raw.subject?.check?.cut;
  const subject=base&&cut?base.map((v,i)=>Math.round(v*(1-cut[i]/255))):base;
  return {sky,subject,base,cut,subjectKind:raw.subject?.scene,prompt:raw.subject?.prompt,snowMask:raw.snow};
}

export async function segmentPhoto(kind, bytes, options) {
  if (!options.sam3) return initialMask(kind,bytes,options);
  const {guidePixels:guide}=await photoAnalysis(bytes);
  const r=await samRegions(bytes,guide,options,kind);
  const mask=(kind==="sky"?r.sky:r.subject)??new Uint8Array(guide.info.width*guide.info.height);
  const result={...encodeRegion(mask,guide,kind==="sky"?null:r.subjectKind??null),engine:"SAM 3"};
  if(kind==="subject"){
    result.subjectEdge=true;
    result.prompt=r.prompt;
    if(r.cut&&options.editable){
      result.objectCheck="applied";
      result.originalData=Buffer.from(r.base).toString("base64");
      result.subtractData=Buffer.from(r.cut).toString("base64");
    }
  }
  return result;
}

async function initialMask(kind, bytes, { sky, researchSky, saliency, portableSubject, depth, semanticFirst = false, target = null }) {
  const { predict, guidePixels } = await photoAnalysis(bytes);
  const near = await depthGuide(bytes, guidePixels, kind === "subject" && !target && depth);
  const skyModel = researchSky ? "researchSky" : "sky";
  if (kind === "subject" && target) {
    const group = SCENE_GROUPS.find(g => g.name === target);
    if (!sky || !group) throw new Error("無法選取指定類別。");
    const logits = await predict(skyModel);
    return encodeRegion(rasterize(modelProbability(logits, group.classes), guidePixels, kind), guidePixels, group.name);
  }
  if (kind === "subject" && sky && (semanticFirst || !saliency)) {
    const logits = await predict(skyModel);
    const group = sceneSubject(logits);
    if (group) {
      const mask = rasterize(modelProbability(logits, group.classes), guidePixels, kind, near);
      const coverage = rasterCoverage(mask);
      if (coverage >= .002 && coverage <= .985) return { ...encodeRegion(mask, guidePixels, group.name, coverage), subjectEdge:true };
    }
    if (!saliency) return encodeRegion(new Uint8Array(guidePixels.info.width * guidePixels.info.height), guidePixels, null);
  }
  const portable = kind === "subject" && portableSubject;
  let estimated = kind === "sky" ? modelProbability(await predict(skyModel), [SKY_CLASS]) :
    foregroundProbability(await predict(portable ? "portableSubject" : "subject"), portable);
  let scene = null;
  if (kind === "subject") {
    const detected = estimated.probability.reduce((count, value) => count + Number(value > 0.5), 0);
    const ratio = detected / estimated.probability.length;
    if (sky && (ratio < 0.002 || ratio > 0.985)) {
      const logits = await predict(skyModel);
      const group = sceneSubject(logits);
      if (group) {
        scene = group.name;
        estimated = modelProbability(logits, group.classes);
      }
    }
  }
  const result = encodeRegion(rasterize(estimated, guidePixels, kind, near), guidePixels, scene);
  if (kind === "subject") result.subjectEdge = true;
  return result;
}

const regionNames = {
  person: "人物", animal: "動物", vehicle: "車輛", water: "水面或冰面",
  architecture: "建築", trees: "林線", mountain: "山石", road: "道路", subject: "主體",
};

function regionLightness(mask, guide) {
  const bins = new Uint32Array(256);
  let count = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] < 128) continue;
    const j = i * 3;
    bins[Math.round(0.2126 * guide.data[j] + 0.7152 * guide.data[j + 1] + 0.0722 * guide.data[j + 2])]++;
    count++;
  }
  const percentile = (fraction) => {
    let cumulative = 0;
    return bins.findIndex((value) => (cumulative += value) >= fraction * count) / 255;
  };
  return { middle: percentile(0.5), bright: percentile(0.9) };
}

function subjectEdit(subject, light) {
  if (subject === "water") return {
    reason: "保留水面或冰面的青藍色與紋理。",
    adjustments: { exposure: light.middle < 0.45 ? 0.13 : -0.10, highlights: light.bright > 0.78 ? -18 : -6, contrast: 10, saturation: 8 },
  };
  const exposure = light.middle < 0.34 ? 0.35 : light.middle < 0.64 ? 0.22 : light.bright > 0.92 ? 0 : 0.08;
  return {
    reason: light.bright > 0.87 ? "保住主體亮部，微調陰影和細節。" : "提亮主體陰影，加強與周圍的明暗分離。",
    adjustments: { exposure, highlights: light.bright > 0.87 ? -20 : -6, shadows: 14, contrast: subject === "person" ? 3 : 8 },
  };
}

export async function segmentGrade(bytes, scene, capabilities) {
  const { predict, guidePixels: guide } = await photoAnalysis(bytes);
  let sky, subject, subjectKind, snowMask;
  if (capabilities.sam3) {
    ({sky,subject,subjectKind,snowMask}=await samRegions(bytes,guide,capabilities,"grade",scene==="snow"));
    if (subject && rasterCoverage(subject)<.006) subject=null;
  } else {
    const logits = capabilities.sky ? await predict(capabilities.researchSky ? "researchSky" : "sky") : null;
    const near = await depthGuide(bytes, guide, capabilities.depth);
    const semanticMask = (labels, kind = "subject") => rasterize(modelProbability(logits, labels), guide, kind, near);
    sky = logits ? semanticMask([SKY_CLASS], "sky") : new Uint8Array(guide.info.width * guide.info.height);
    const preferred = { water: "water", portrait: "person", garden: "trees" }[scene];
    const group = logits && sceneSubject(logits, preferred);
    subject = group ? semanticMask(group.classes) : null;
    subjectKind = group?.name;
    if (subject && rasterCoverage(subject) < 0.006) subject = null;
    if (!subject && capabilities.saliency) {
      const portable = capabilities.portableSubject;
      const candidate = rasterize(foregroundProbability(await predict(portable ? "portableSubject" : "subject"), portable), guide, "subject", near);
      const coverage = rasterCoverage(candidate);
      if (coverage >= 0.012 && coverage <= 0.65) { subject = candidate; subjectKind = "subject"; }
    }
  }
  const regions = [];
  const add = (role, name, mask, edit, min = 0.008, max = 0.90) => {
    const coverage = rasterCoverage(mask);
    if (coverage < min || coverage > max) return;
    regions.push({ role, name, ...(capabilities.sam3?{engine:"SAM 3"}:{}), ...edit(regionLightness(mask, guide)),
      raster: role === "subject" ? { ...encodeRegion(mask, guide, subjectKind, coverage), subjectEdge:true } : encodeRegion(mask, guide, null, coverage) });
  };
  if (subject) add("subject", regionNames[subjectKind], subject, (light) => subjectEdit(subjectKind, light), 0.006);
  // A secondary mask should not grade the pixels already assigned to the subject or to the sky.
  const surround = (index) => (1 - (subject?.[index] ?? 0) / 255) * (1 - sky[index] / 255);
  if (scene === "snow") {
    const { width, height } = guide.info;
    const lowerScene = sky.map((_, i) => Math.round((capabilities.sam3 ? (snowMask?.[i] ?? 0) : 255) * surround(i) * clamp((i / width / height - 0.40) / 0.10)));
    const bright = rasterCoverage(lowerScene) >= 0.025 ? regionLightness(lowerScene, guide).bright : 0.84;
    // An underexposed RAW can have plenty of snow without any outright white pixels in the preview.
    const threshold = clamp(bright * 255 - 56, 60, 163);
    const snowLight = lowerScene.map((foreground, i) => {
      const j = i * 3;
      const r = guide.data[j], g = guide.data[j + 1], b = guide.data[j + 2];
      const neutral = clamp((54 - (Math.max(r, g, b) - Math.min(r, g, b))) / 36);
      return Math.round(foreground * neutral * clamp((0.2126 * r + 0.7152 * g + 0.0722 * b - threshold) / 36));
    });
    add("region", "雪景亮部", snowLight, (light) => ({
      reason: "保留雪景亮部紋理，減少灰藍色偏。",
      adjustments: { exposure: light.middle < 0.83 ? 0.08 : 0, highlights: -22, saturation: -9, temperature: 4 },
    }), 0.025);
  } else if (subject && regions.length && rasterCoverage(subject) < 0.70) {
    const background = sky.map((_, i) => Math.round(255 * surround(i)));
    add("region", "周圍景物", background, (light) => ({
      reason: "輕收周圍的亮度與飽和度，讓視線留在主體。",
      adjustments: { exposure: light.middle < 0.30 ? -0.06 : -0.18, highlights: light.bright > 0.75 ? -12 : -4, saturation: -10 },
    }), 0.08, 0.87);
  }
  add("sky", "天空", sky, (light) => ({
    reason: light.bright > 0.78 ? "壓回天空亮部，保留雲層層次。" : "輕收天空亮度，降低對主體的干擾。",
    adjustments: { exposure: light.middle > 0.55 ? -0.13 : -0.05, highlights: light.bright > 0.78 ? -25 : -10, saturation: scene === "warm" ? 0 : -5 },
  }), 0.025);
  return { subjectName: regions.find(({ role }) => role === "subject")?.name ?? "未辨識到明確主體", regions };
}
