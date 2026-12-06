"use strict";

const aiTools = {
  sky: { label: "AI 選天空", name: "AI 天空", kind: "ai-sky", region: "天空" },
  subject: { label: "AI 選主體", name: "AI 主體", kind: "ai-subject", region: "主體" },
};
const sceneNames = { person: "人物", animal: "動物", vehicle: "交通工具", water: "水域", architecture: "建築", trees: "樹木", mountain: "山石" };
let aiAvailable = { sky: false, subject: false };
let aiJob = null;
const GRADE_PROMPT_KEY = "qingtone.grade-prompt.v3";
const GRADE_PROMPT_MAX_LENGTH = 800;
const DEFAULT_SELECTION_RULE = "選片：先比原檔畫質、構圖、天氣與光線。優先選主體清楚、細節乾淨、構圖完整、能見度好的照片。同場景有更好的原檔時，換掉較弱的照片。";
const DEFAULT_COLOR_STRENGTH = "色彩強度：高";
const DEFAULT_COLOR_SEPARATION = "分區調色：拉開主體與背景";
const DEFAULT_GRADE_PROMPT = [
  "風格：自動", DEFAULT_COLOR_STRENGTH, DEFAULT_COLOR_SEPARATION,
  "主體：自動", "背景：自動", "雪地：自動", "天空：自動", DEFAULT_SELECTION_RULE,
].join("\n");
const localColorStrength = new Map([["自然", 0.55], ["中", 1], ["高", 1.55]]);
const gradeStyleNames = new Map(Object.entries(DEVELOP_PRESETS).map(([key, { name }]) => [name, key]));
const gradeActions = new Map([
  ["提亮", ["exposure", 0.35]], ["壓暗", ["exposure", -0.30]],
  ["加飽和", ["saturation", 12]], ["降飽和", ["saturation", -16]],
  ["偏冷", ["temperature", -10]], ["偏暖", ["temperature", 10]],
  ["加對比", ["contrast", 13]], ["降對比", ["contrast", -15]], ["保留亮部", ["highlights", -26]],
]);

function compileGradePrompt(input) {
  const text = input.trim() || DEFAULT_GRADE_PROMPT;
  if (text.length > GRADE_PROMPT_MAX_LENGTH) throw new Error(`調色 Prompt 最多 ${GRADE_PROMPT_MAX_LENGTH} 字。`);
  const rules = new Map();
  let style;
  let selection;
  let strength;
  let separation;
  let hasStyle = false;
  for (const line of text.split(/\r?\n/).map((value) => value.trim()).filter(Boolean)) {
    const match = /^(選片|色彩強度|分區調色|風格|主體|背景|雪地|天空)\s*[：:]\s*(.+)$/.exec(line);
    if (!match) throw new Error(`無法辨識「${line.slice(0, 32)}」。請用「項目：指令」格式。`);
    const [, zone, instruction] = match;
    if (zone === "選片") {
      if (selection !== undefined) throw new Error("選片請填在同一行。");
      selection = instruction;
      continue;
    }
    if (zone === "色彩強度") {
      if (strength !== undefined) throw new Error("色彩強度請填一行。");
      if (!localColorStrength.has(instruction)) throw new Error("色彩強度請填自然、中或高。");
      strength = localColorStrength.get(instruction);
      continue;
    }
    if (zone === "分區調色") {
      if (separation !== undefined) throw new Error("分區調色請填一行。");
      if (!["自動", "拉開主體與背景"].includes(instruction)) {
        throw new Error("分區調色請填自動或拉開主體與背景。");
      }
      separation = instruction === "拉開主體與背景";
      continue;
    }
    if (zone === "風格") {
      if (hasStyle) throw new Error("風格請填一行。");
      hasStyle = true;
      if (instruction !== "自動" && !gradeStyleNames.has(instruction)) throw new Error(`沒有「${instruction}」這個內建風格。`);
      style = gradeStyleNames.get(instruction);
      continue;
    }
    if (rules.has(zone)) throw new Error(`「${zone}」請填在同一行。`);
    const commands = instruction.split(/[、，,]/).map((entry) => entry.trim());
    const changes = {};
    if (instruction !== "自動" && instruction !== "不調整") {
      for (const command of commands) {
        const action = gradeActions.get(command);
        if (!action) throw new Error(`「${zone}」目前不支援「${command}」。`);
        const [key, value] = action;
        if (Object.hasOwn(changes, key) && changes[key] !== value) throw new Error(`「${zone}」有互相衝突的指令。`);
        changes[key] = value;
      }
    }
    rules.set(zone, { skip: instruction === "不調整", changes, instruction });
  }
  return { text, style, rules, selection, strength, separation };
}

let savedGradePrompt = DEFAULT_GRADE_PROMPT;
try {
  const current = localStorage.getItem(GRADE_PROMPT_KEY);
  const legacy = current === null
    ? localStorage.getItem("qingtone.grade-prompt.v2") ?? localStorage.getItem("qingtone.grade-prompt.v1")
    : null;
  if (current !== null) {
    savedGradePrompt = compileGradePrompt(current).text;
  } else if (legacy) {
    const prompt = compileGradePrompt(legacy);
    const lines = [prompt.text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).join("\n")];
    if (prompt.strength === undefined) lines.push(DEFAULT_COLOR_STRENGTH);
    if (prompt.separation === undefined) lines.push(DEFAULT_COLOR_SEPARATION);
    if (!prompt.selection) lines.push(DEFAULT_SELECTION_RULE);
    savedGradePrompt = compileGradePrompt(lines.join("\n")).text;
    localStorage.setItem(GRADE_PROMPT_KEY, savedGradePrompt);
  }
} catch { /* Keep the last valid default. */ }

function applyGradePrompt(regions, { rules }) {
  return regions.flatMap((region) => {
    const zone = region.role === "subject" ? "主體" : region.role === "sky" ? "天空" :
      region.name === "雪景亮部" ? "雪地" : "背景";
    const rule = rules.get(zone);
    if (rule?.skip) return [];
    if (!rule || rule.instruction === "自動") return [region];
    return [{ ...region, reason: `自訂 Prompt：${rule.instruction}。`, adjustments: { ...region.adjustments, ...rule.changes } }];
  });
}

function colorRamp(low, high, value) {
  const t = Math.max(0, Math.min(1, (value - low) / (high - low)));
  return t * t * (3 - 2 * t);
}

function colorRegionStats(pixels, mask) {
  const alpha = new Uint8Array(mask.length);
  let weight = 0;
  let warmth = 0;
  let chroma = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] <= 30) continue;
    const offset = i * 4;
    const r = pixels[offset] / 255, g = pixels[offset + 1] / 255, b = pixels[offset + 2] / 255;
    const span = Math.max(r, g, b) - Math.min(r, g, b);
    const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    // Preserve nearly neutral colors, deep shadows, and the brightest highlights.
    const amount = colorRamp(0.22, 0.83, mask[i] / 255) * colorRamp(0.025, 0.12, span) *
      colorRamp(0.055, 0.22, light) * (1 - colorRamp(0.72, 0.94, light));
    alpha[i] = Math.round(255 * amount);
    weight += amount;
    warmth += amount * (r - b);
    chroma += amount * span;
  }
  return weight > mask.length * 0.006 ? { alpha, warmth: warmth / weight, chroma: chroma / weight } : null;
}

function automaticZoneColor(rule) {
  return !rule?.skip && !["saturation", "temperature", "tint", "hue"].some((key) => Object.hasOwn(rule?.changes ?? {}, key));
}

function encodeColorMask(alpha) {
  let bytes = "";
  for (let i = 0; i < alpha.length; i += 8192) {
    bytes += String.fromCharCode(...alpha.subarray(i, i + 8192));
  }
  return btoa(bytes);
}

function decodeGradeMask({ data }) {
  return Uint8Array.fromBase64 ? Uint8Array.fromBase64(data) : Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
}

async function gradePreviewPixels(preview, width, height) {
  const bitmap = await createImageBitmap(preview);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  try {
    context.drawImage(bitmap, 0, 0, width, height);
  } finally {
    bitmap.close();
  }
  return context.getImageData(0, 0, width, height).data;
}

async function softenMountainGrade(preview, regions, prompt) {
  const subject = regions.find(({ role }) => role === "subject");
  const { width, height } = subject.raster;
  const pixels = await gradePreviewPixels(preview, width, height);
  const strength = prompt.separation ? prompt.strength ?? 1 : 0.7;
  return regions.flatMap((region) => {
    const { role, name, raster } = region;
    const zone = role === "subject" ? "主體" : role === "sky" ? "天空" : "背景";
    const rule = prompt.rules.get(zone);
    if ((rule && rule.instruction !== "自動") || name === "雪景亮部" ||
      raster.width !== width || raster.height !== height) return [region];

    const alpha = decodeGradeMask(raster);
    for (let i = 0; i < alpha.length; i++) {
      if (!alpha[i]) continue;
      const y = (Math.floor(i / width) + 0.5) / height;
      const r = pixels[i * 4] / 255, g = pixels[i * 4 + 1] / 255, b = pixels[i * 4 + 2] / 255;
      const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const span = Math.max(r, g, b) - Math.min(r, g, b);
      const shoulder = 1 - colorRamp(0.86, 0.98, light);
      const weight = role === "subject"
        ? colorRamp(0.57, 0.76, light) * (1 - colorRamp(0.08, 0.18, span)) * shoulder
        : role === "sky"
          ? (1 - colorRamp(0.14, 0.46, y)) * shoulder
          : colorRamp(0.025, 0.16, r - b) * colorRamp(0.35, 0.64, y) * shoulder;
      alpha[i] = Math.round(255 * colorRamp(0.16, 0.91, alpha[i] / 255) * weight);
    }
    if (!alpha.some((value) => value > 20)) return [];

    const edits = role === "subject"
      ? { name: "山脊亮部", reason: "微提山脊亮部並保留山坡和薄霧原有的階調。",
        adjustments: { exposure: Math.min(0.14, strength * 0.09), saturation: -8, highlights: -4 } }
      : role === "sky"
        ? { reason: "只微調上方天空，靠近山稜的區域保留自然過渡。",
          adjustments: { exposure: -0.035, saturation: Math.round(strength * 4) } }
        : { reason: "微暖下方前景原有的顏色，保留山腳的空氣感。",
          adjustments: { temperature: Math.round(strength * 3), saturation: Math.round(strength * 5) } };
    return [{ ...region, ...edits, raster: { ...raster, data: encodeColorMask(alpha) } }];
  });
}

async function separateGradeColors(preview, regions, prompt) {
  const subject = regions.find(({ role }) => role === "subject");
  if (!subject) return [];
  const autoSubject = automaticZoneColor(prompt.rules.get("主體"));
  const autoBackground = automaticZoneColor(prompt.rules.get("背景"));
  if (!autoSubject && !autoBackground) return [];
  const { width, height, scene } = subject.raster;
  const aligned = regions.filter(({ raster }) => raster.width === width && raster.height === height);
  const subjectAlpha = decodeGradeMask(subject.raster);
  const background = aligned.find(({ role, name }) => role === "region" && name === "周圍景物");
  const sky = aligned.find(({ role }) => role === "sky");
  const snow = aligned.find(({ name }) => name === "雪景亮部");
  const skyAlpha = sky ? decodeGradeMask(sky.raster) : null;
  const snowAlpha = snow ? decodeGradeMask(snow.raster) : null;
  const backgroundAlpha = background ? decodeGradeMask(background.raster) : subjectAlpha.map((value, i) =>
    Math.round((255 - value) * (1 - (skyAlpha?.[i] ?? 0) / 255) * (1 - (snowAlpha?.[i] ?? 0) / 255)));

  const pixels = await gradePreviewPixels(preview, width, height);
  const subjectColor = colorRegionStats(pixels, subjectAlpha);
  if (!subjectColor) return [];
  const landColor = colorRegionStats(pixels, backgroundAlpha);
  const skyColor = !landColor && skyAlpha && automaticZoneColor(prompt.rules.get("天空"))
    ? colorRegionStats(pixels, skyAlpha)
    : null;
  const backgroundColor = landColor ?? skyColor;
  if (!backgroundColor) return [];

  const difference = subjectColor.warmth - backgroundColor.warmth;
  const direction = Math.abs(difference) >= 0.035
    ? Math.sign(difference)
    : subjectColor.warmth < -0.015 || scene === "water" ? -1 : 1;
  const strength = prompt.strength ?? 1;
  const subjectWarm = direction > 0 ? "偏暖" : "偏冷";
  const makeRegion = (name, reason, color, adjustments) => ({
    role: "region", name, reason, adjustments, raster: { width, height, data: encodeColorMask(color.alpha), scene: null },
  });
  const result = [];
  if (autoSubject) result.push(makeRegion("主體色彩", `依主體原色加強${subjectWarm}色彩，保留亮部。`,
    subjectColor, {
      temperature: direction * Math.round(strength * (scene === "person" ? 2 : 8)),
      saturation: Math.round(strength * (scene === "person" ? 4 : 13)),
    }));
  if (autoBackground) result.push(makeRegion("背景色彩",
    `${skyColor ? "以天空作為背景" : "沿背景範圍"}微調${direction > 0 ? "冷" : "暖"}色，拉開與主體的色彩。`,
    backgroundColor, {
      temperature: -direction * Math.round(strength * 7),
      saturation: -Math.round(strength * (backgroundColor.chroma > 0.16 ? 7 : 3)),
    }));
  return result;
}

function syncAiControls() {
  const any = aiAvailable.sky || aiAvailable.subject;
  for (const notice of document.querySelectorAll("[data-segformer-notice]")) notice.hidden = !aiAvailable.researchSky;
  $("ai-model-note").hidden = any;
  $("ai-model-note").textContent = location.protocol === "file:" ? "在本機預覽開啟工作台以使用 AI。" : "本機 AI 模型尚未就緒。";
  for (const [kind, tool] of Object.entries(aiTools)) {
    const control = $(tool.kind);
    const existing = visibleMasks().some((mask) => mask.type === tool.kind && mask.ai);
    control.disabled = !state.file || state.busy || Boolean(aiJob) ||
      !aiAvailable[kind] || (!existing && state.masks.length >= MAX_MASKS);
    control.textContent = aiJob?.kind === kind ? `辨識${tool.region}中…` : tool.label;
  }
  if (typeof syncSelectionWorkflow === "function") syncSelectionWorkflow();
}

async function addAiMask(kind) {
  if (!state.file || state.busy || aiJob || !aiAvailable[kind]) return;
  const tool = aiTools[kind];
  const existing = visibleMasks().find((mask) => mask.type === tool.kind && mask.ai);
  if (existing) {
    if (!existing.enabled) { remember(); existing.enabled = true; }
    const scene = sceneNames[existing.ai.scene];
    showMaskSelection(existing, scene ? `紅色顯示風景主體（${scene}）。調整滑桿時會顯示調色結果。` :
      `紅色顯示${tool.region}範圍。調整滑桿時會顯示調色結果。`);
    return existing;
  }
  if (state.masks.length >= MAX_MASKS) return;
  const job = { kind, file: state.file, source: state.source };
  aiJob = job;
  syncAiControls();
  setStatus(`正在本機辨識${tool.region}…`);
  try {
    const image = job.source.raw ? await createRawAiProxy(job.source) : job.file;
    if (state.file !== job.file) return;
    const response = await fetch(`./ai/${kind}`, { method: "POST", body: image });
    const result = await response.json();
    if (state.file !== job.file) return;
    if (!response.ok) throw new Error(result.error || "AI 選取失敗。");
    if (!Number.isFinite(result.coverage) || result.coverage < 0.002 || result.coverage > 0.985) {
      setStatus(`模型沒有辨識出明確的${tool.region}範圍。`);
      return;
    }
    const raster = readAiRaster(result);
    if (!raster) throw new Error("模型沒有傳回有效的遮色片。");
    if (state.masks.length >= MAX_MASKS) { setStatus("已達遮色片數量上限。"); return; }
    remember();
    const mask = makeMask(tool.name);
    mask.type = tool.kind;
    mask.ai = raster;
    state.masks.push(mask);
    showMaskSelection(mask, kind === "subject" ? "紅色顯示主體範圍。按「提亮主體」或調整局部滑桿即可預覽效果。" :
      "紅色顯示天空範圍。調整局部滑桿時會顯示調色結果。");
    return mask;
  } catch (error) {
    if (state.file === job.file) setStatus(`AI 選取失敗：${error.message}`);
  } finally {
    aiJob = null;
    syncAiControls();
  }
}

async function photoGradePreview(source) {
  if (source.raw) return createRawAiProxy(source);
  const scale = Math.min(1, 1024 / Math.max(source.width, source.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(source.width * scale));
  canvas.height = Math.max(1, Math.round(source.height * scale));
  const context = canvas.getContext("2d");
  context.fillStyle = "#e9e9e9";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  const preview = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.90));
  if (!preview) throw new Error("無法產生供 AI 分析的照片預覽。");
  return preview;
}

function alignGradeToSelection(regions, subject) {
  if (!subject) return regions;
  const sample = selectionSampler(subject);
  const detected = regions.find(({ role }) => role === "subject");
  const template = detected?.raster ?? regions[0]?.raster ?? subject.raster ?? { width: 256, height: 256 };
  const { width, height } = template;
  const selection = Uint8Array.from({ length: width * height }, (_, index) =>
    Math.round(255 * sample({ x: (index % width + .5) / width, y: (Math.floor(index / width) + .5) / height })));
  const analysis = detected && decodeGradeMask(detected.raster);
  const overlap = analysis && selection.reduce((sum, value, index) => sum + Math.min(value, analysis[index]), 0);
  const sameSubject = Boolean(overlap && overlap > .45 * analysis.reduce((sum, value) => sum + value, 0));
  const useDetectedEdges = Boolean(subject.region && sameSubject);
  const mask = useDetectedEdges ? selection.map((value, index) => Math.min(value, analysis[index])) : selection;
  const primary = {
    role: "subject", name: sameSubject && subject.name === "AI 辨識主體" ? detected.name : subject.name,
    reason: sameSubject ? detected.reason : "依已確認的主體範圍微調明暗，保留亮部。",
    adjustments: sameSubject ? detected.adjustments : { exposure: .1, highlights: -6 },
    raster: { width, height, scene: subject.raster?.scene ?? (sameSubject ? detected.raster.scene : null),
      data: encodeColorMask(mask) },
  };
  const secondary = regions.filter(({ role }) => role !== "subject").flatMap((region) => {
    const { raster } = region;
    const alpha = decodeGradeMask(raster);
    for (let i = 0; i < alpha.length; i++) {
      const x = (i % raster.width + .5) / raster.width;
      const y = (Math.floor(i / raster.width) + .5) / raster.height;
      alpha[i] = Math.round(alpha[i] * (1 - sample({ x, y })));
    }
    return alpha.some((value) => value > 20) ? [{ ...region, raster: { ...raster, data: encodeColorMask(alpha) } }] : [];
  });
  return [primary, ...secondary];
}

async function suggestPhotoGrade(source, promptText = savedGradePrompt, subject = null, options = {}) {
  const prompt = compileGradePrompt(promptText);
  const preview = options.preview ?? await photoGradePreview(source);
  const timeout = (ms) => options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);
  const url = new URL("./ai/grade", location.href);
  if (source.cameraPreview) {
    // Camera rendering is useful for classifying a RAW scene, while masks need decoded pixel coordinates.
    try {
      const style = await fetch("./ai/style", { method: "POST", body: source.cameraPreview, signal: timeout(18_000) });
      if (style.ok) {
        const { scene } = await style.json();
        if (Object.hasOwn(sceneStyles, scene)) url.searchParams.set("scene", scene);
      }
    } catch { /* Fall back to scene classification from the decoded preview. */ }
  }
  const response = await fetch(url, { method: "POST", body: preview, signal: timeout(60_000) });
  const analysis = await response.json();
  if (!response.ok) throw new Error(analysis.error || "本機照片分析失敗。");
  const style = styleForScene(analysis.scene, source.raw ? estimateRawTone(source) : null, prompt.style);
  const originalRegions = alignGradeToSelection(readGradeRegions(analysis.regions), subject);
  const mountain = originalRegions.some(({ role, raster }) => role === "subject" && raster.scene === "mountain");
  const naturalRegions = mountain ? await softenMountainGrade(preview, originalRegions, prompt) : originalRegions;
  const regions = applyGradePrompt(naturalRegions, prompt);
  if (prompt.separation && style.develop.values.saturation > -100) {
    if (prompt.style === undefined && style.develop.values.saturation > 0) style.develop.values.saturation = 0;
    if (!mountain) regions.push(...await separateGradeColors(preview, originalRegions, prompt));
  }
  const subjectName = originalRegions.find(({ role }) => role === "subject")?.name ?? subject?.name ?? analysis.subjectName;
  return { ...style, prompt: prompt.text, subjectName,
    selectionKey: subject?.key ?? null, regions };
}

for (const [kind, tool] of Object.entries(aiTools)) $(tool.kind).onclick = () => addAiMask(kind);
if (location.protocol !== "file:") {
  fetch("./ai/status").then(async (response) => {
    if (response.ok) aiAvailable = await response.json();
  }).catch(() => {}).finally(syncAiControls);
}
