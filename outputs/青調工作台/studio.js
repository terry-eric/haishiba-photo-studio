"use strict";

const $ = (id) => document.getElementById(id);
const preview = $("preview");
const guide = $("guide");
const context = guide.getContext("2d");
const frame = $("frame");
const stage = $("stage");
const sampler = document.createElement("canvas");
sampler.width = sampler.height = 1;
const sampleContext = sampler.getContext("2d", { willReadFrequently: true });

const toolNames = {
  rect: "矩形", ellipse: "橢圓", linear: "漸層", light: "光源", brush: "筆刷", color: "色彩",
  "ai-sky": "AI 天空", "ai-subject": "AI 主體", "ai-region": "AI 區域",
};
const prompts = {
  rect: "在照片上拖出矩形。可再取色，讓調整只作用於範圍內的相近顏色。",
  ellipse: "在照片上拖出橢圓。羽化會讓邊緣逐漸淡出。",
  linear: "從調色最強處拖到淡出處。再點遮色片名稱，可拖曳兩端調整方向或長度。",
  light: "在照片上點選或拖曳放置光源。滑桿可控制光束的大小、方向和柔邊。",
  brush: "在照片上塗抹。選擇擦除可縮減已選範圍。",
  color: "用吸管在照片上點選顏色，以容差控制相近顏色的選取範圍。",
  "ai-sky": "模型已選取天空。可用遮色片強度或加減範圍修整選區。",
  "ai-subject": "模型已選取它辨識到的主體。可用加減範圍修整選區。",
  "ai-region": "這是調色計畫中的局部選區。可用加減範圍修整邊緣。",
};
const adjustmentFields = [
  ["exposure", "曝光", -3, 3, 0.05, " EV"],
  ["contrast", "對比", -100, 100, 1, ""],
  ["highlights", "亮部", -100, 100, 1, ""],
  ["shadows", "陰影", -100, 100, 1, ""],
  ["temperature", "色溫", -100, 100, 1, ""],
  ["tint", "色偏", -100, 100, 1, ""],
  ["saturation", "飽和度", -100, 100, 1, ""],
  ["hue", "色相", -180, 180, 1, "°"],
];
const neutral = readLocalAdjustments();
const state = {
  source: null, name: "", renderer: null, masks: [], active: null, past: [], future: [],
  view: 1, split: 0.5, compareMask: false, pick: false, overlay: false, erase: false, brushSize: 12,
  pointer: null, sequence: 0, animation: 0, loadNumber: 0, busy: false,
  file: null, component: 0, global: freshDevelop(), panel: "masks", curveChannel: 0, hslBand: 0,
  aiStyle: null, aiDevelop: null, aiStyleEnabled: false,
  aiPending: null, workflowPreview: null,
  selectionFlow: null,
  rotation: 0, crop: [...FULL_CROP], cropDraft: [...FULL_CROP], cropView: "frame", cropMove: false,
};
const visibleMasks = () => state.aiStyleEnabled ? state.masks : state.masks.filter((mask) => !mask.aiGrade);
const activeMask = () => visibleMasks().find((mask) => mask.id === state.active);
const activeComponent = (mask = activeMask()) => state.component ? mask?.extra[state.component - 1] : mask;
const setStatus = (message) => { $("status").textContent = message; };
const activeDevelop = () => state.aiStyleEnabled && state.aiDevelop ? state.aiDevelop : state.global;

function replaceActiveDevelop(develop) {
  if (state.aiStyleEnabled) state.aiDevelop = develop;
  else state.global = develop;
}

const clamp = (n) => Math.max(0, Math.min(1, n));
const navigation = { zoom: 1, center: { x: 0.5, y: 0.5 }, window: FULL_CROP, fit: null, pan: false };
let sliderEdit;

function makeMask(name) {
  return {
    ...freshComponent(), id: ++state.sequence, name, enabled: true, opacity: 100, invert: false,
    extra: [], adjustments: { ...neutral },
  };
}

function snapshot() {
  return { ...structuredClone({ masks: state.masks, id: state.active, component: state.component,
    lcFinish: state.lcFinish, global: state.global, aiDevelop: state.aiDevelop, aiStyleEnabled: state.aiStyleEnabled,
    crop: state.crop, rotation: state.rotation, selectionFlow: state.selectionFlow }),
    aiStyle: state.aiStyle, aiPending: state.aiPending, rawProtect:state.source?.protect===true };
}

function remember() {
  if (state.workflowPreview) {
    state.workflowPreview = null;
    fit();
    syncGradeControls();
  }
  state.past.push(snapshot());
  if (state.past.length > 32) state.past.shift();
  state.future.length = 0;
  syncHistory();
}

function syncHistory() {
  $("undo").disabled = !state.past.length;
  $("redo").disabled = !state.future.length;
}

function restore(from, to, note) {
  if (!from.length || state.pointer || state.busy) return;
  to.push(snapshot());
  const saved = from.pop();
  state.masks = saved.masks;
  state.active = saved.id;
  state.component = saved.component;
  state.lcFinish = saved.lcFinish || {}; state.global = saved.global;
  state.aiStyle = saved.aiStyle ?? state.aiStyle;
  state.aiPending = saved.aiPending ?? null;
  state.workflowPreview = null;
  state.aiDevelop = saved.aiDevelop;
  state.aiStyleEnabled = saved.aiStyleEnabled && Boolean(state.aiStyle && state.aiDevelop);
  state.rotation = saved.rotation;
  state.crop = saved.crop;
  state.selectionFlow = saved.selectionFlow;
  state.cropDraft = [...state.crop];
  state.cropView = "frame";
  state.cropMove = false;
  clearCropSuggestion();
  state.pick = false;
  sliderEdit = undefined;
  syncUI();
  fit();
  setStatus(note);
}

function button(label, action, ariaLabel) {
  const element = document.createElement("button");
  element.type = "button";
  element.textContent = label;
  if (ariaLabel) element.setAttribute("aria-label", ariaLabel);
  element.addEventListener("click", action);
  return element;
}

function maskList() {
  const list = $("mask-list");
  list.replaceChildren();
  const masks = visibleMasks();
  if (!masks.length) {
    const text = document.createElement("p");
    text.className = "empty";
    text.textContent = state.source ? "新增一張遮色片以開始。" : "開啟照片以開始局部調色。";
    list.append(text);
  }
  for (const mask of masks) {
    const row = document.createElement("div");
    row.className = `layer${mask.id === state.active ? " active" : ""}${mask.enabled ? "" : " off"}`;
    const select = button(mask.name, () => {
      if (mask.id === state.active && state.overlay) {
        revealAdjustment();
        requestDraw();
        return;
      }
      showMaskSelection(mask, `已選取「${mask.name}」。再點名稱可收起範圍。`);
    });
    select.setAttribute("aria-pressed", mask.id === state.active);
    row.append(select, button(mask.enabled ? "隱藏" : "顯示", () => {
      remember();
      mask.enabled = !mask.enabled;
      syncUI();
      requestDraw();
    }, `${mask.enabled ? "隱藏" : "顯示"} ${mask.name}`), button("×", () => {
      remember();
      state.masks = state.masks.filter(({ id }) => id !== mask.id);
      if (state.active === mask.id) {
        state.active = visibleMasks().at(-1)?.id;
        state.component = 0;
      }
      state.pick = false;
      syncUI();
      requestDraw();
    }, `移除 ${mask.name}`));
    list.append(row);
  }
}

const sliderWidgets = new Map();

function revealAdjustment() {
  const hadOverlay = state.overlay;
  const wasOriginal = state.view === 0;
  if (!hadOverlay && !wasOriginal) return;
  state.overlay = $("overlay").checked = false;
  if (wasOriginal) {
    selectPhotoComparison();
    syncUI();
  }
  if (hadOverlay) setStatus("已顯示調色結果。再點遮色片名稱可查看範圍。");
}

function addSlider(container, key, title, min, max, step, suffix, binding = null) {
  const label = document.createElement("label");
  label.className = "range";
  const heading = document.createElement("span");
  heading.textContent = title;
  const value = document.createElement("output");
  const input = document.createElement("input");
  input.type = "range";
  const id = binding?.id ?? `adjust-${key}`;
  input.id = id;
  input.min = min;
  input.max = max;
  input.step = step;
  input.setAttribute("aria-label", title);
  value.htmlFor = input.id;
  const format = (number) => `${step < 1 ? number.toFixed(2) : number}${suffix}`;
  label.append(heading, value, input);
  container.append(label);
  const target = binding?.target ?? (() => activeComponent());
  const property = binding?.property ?? key;
  sliderWidgets.set(id, { heading, input, value, format, target, property });
  input.addEventListener("input", () => {
    const edited = target();
    if (!edited || !state.source || state.busy) return;
    if (sliderEdit?.target !== edited || sliderEdit.id !== id) {
      remember();
      sliderEdit = { target: edited, id };
    }
    const number = Number(input.value);
    edited[property] = number;
    value.value = format(number);
    if (binding?.showsResult) revealAdjustment();
    requestDraw();
  });
  input.addEventListener("change", () => { sliderEdit = undefined; });
}

for (const [key, title, min] of [
  ["foliage", "葉色去黃", 0], ["sunset", "晚霞增色", 0], ["softLight", "柔光（黑／白）", -100],
  ["denoise", "分區降噪", 0],
]) {
  addSlider($("ride-sliders"), key, title, min, 100, 1, "%", { target: () => activeMask()?.adjustments, showsResult: true });
}
addSlider($("spatial-sliders"), "opacity", "遮色片強度", 0, 100, 1, "%", { target: activeMask, showsResult: true });
addSlider($("spatial-sliders"), "feather", "邊緣羽化", 0, 90, 1, "%", { showsResult: true });
for (const [key, title, min, max, unit] of [
  ["lightSize", "光源大小", 5, 150, "%"],
  ["lightSpread", "光束寬度", 15, 100, "%"],
  ["lightAngle", "照射方向", -180, 180, "°"],
  ["lightDirection", "方向性", 0, 100, "%"],
]) addSlider($("light-tools"), key, title, min, max, 1, unit, { showsResult: true });
addSlider($("color-sliders"), "tolerance", "色彩容差", 0, 100, 1, "%");
addSlider($("color-sliders"), "colorFeather", "色彩過渡", 0, 100, 1, "%");
for (const [key, title, min, max, step, suffix] of adjustmentFields) {
  addSlider($("adjust-sliders"), key, title, min, max, step, suffix, { target: () => activeMask()?.adjustments, showsResult: true });
  addSlider($("global-sliders"), key, title, min, max, step, suffix, {
    id: `global-${key}`, target: () => activeDevelop().values, showsResult: true,
  });
}
for (const [index, key, label] of [[0, "hue", "色段色相"], [1, "saturation", "色段飽和度"], [2, "lightness", "色段明度"]]) {
  addSlider($("hsl-sliders"), key, label, -100, 100, 1, "", {
    id: `hsl-${key}`, target: () => activeDevelop().hsl[state.hslBand], property: index, showsResult: true,
  });
}

function hasColorAdjustments() {
  const { values, curves, hsl } = activeDevelop();
  return Object.values(values).some((value) => value !== 0) ||
    curves.some((curve) => curve.some((value, index) => value !== CURVE_DEFAULT[index])) ||
    hsl.some((band) => band.some((value) => value !== 0)) ||
    visibleMasks().some((mask) => mask.enabled && mask.opacity > 0 &&
      Object.values(mask.adjustments).some((value) => value !== 0) &&
      [mask, ...mask.extra].some((part) => part.region || part.ai ||
        (part.type === "brush" && part.strokes.length) || (part.type === "color" && part.color)));
}

function syncComparison() {
  const canCompare = Boolean(state.source && (state.workflowPreview || hasColorAdjustments()));
  const showingMask = state.compareMask || (state.overlay && state.panel === "masks" && activeMask());
  if (state.view === 2 && !canCompare && !showingMask) state.view = 1;
  for (const control of document.querySelectorAll("[data-view]")) {
    const view = Number(control.dataset.view);
    control.disabled = !state.source || (view === 2 && !canCompare);
    control.setAttribute("aria-pressed", view === state.view);
    if (view === 2) control.title = state.source && !canCompare ? "這張照片尚無可比對的調色" : "";
  }
  $("split-control").hidden = state.view !== 2;
  $("split-line").hidden = state.view !== 2;
  $("split-position").value = state.split * 100;
  $("split-line").style.left = `${state.split * 100}%`;
}

function syncUI() {
  const mask = activeMask();
  const component = activeComponent(mask);
  for (const btn of document.querySelectorAll("[data-range]")) {
    btn.disabled=!state.source || state.busy || (state.masks.length>=MAX_MASKS && (!mask || mask.extra.length>=MAX_COMPONENTS-1));
  }
  $("range-edit").hidden=!component?.rangeRecipe;
  if (state.compareMask && !mask?.enabled) {
    state.compareMask = false;
    if (state.view === 2) state.view = 1;
  }
  for (const control of [$("add"), $("add-gradient"), $("add-light")]) {
    control.disabled = !state.source || state.busy || state.masks.length >= MAX_MASKS;
    control.title = state.masks.length >= MAX_MASKS ? `最多 ${MAX_MASKS} 張遮色片` : "";
  }
  $("open").disabled = state.busy;
  $("drop-prompt").disabled = state.busy;
  $("export").disabled = !state.source || state.busy; $("fc-open").disabled = $("lc-open").disabled = !state.source || state.busy; window.lcPanel?.badge();
  $("project-save").disabled = !state.file || state.busy;
  $("settings").hidden = !mask;
  $("adjustments").hidden = !mask;
  syncComparison();
  syncNavigation();
  if (component) {
    $("brush").hidden = component.type !== "brush";
    $("color-sliders").hidden = !component.color;
    $("clear-color").hidden = !component.color;
    $("swatch").style.backgroundColor = component.color ? `rgb(${component.color.rgb.map((n) => Math.round(n * 255)).join(" ")})` : "";
    $("pick").setAttribute("aria-pressed", state.pick);
    $("pick-label").textContent = state.pick ? "點一下照片取色" : component.color ? "重新取色" : "吸管取色";
    $("hint").textContent = state.pick ? "點一下照片上的目標色。" : prompts[component.type];
    for (const control of document.querySelectorAll("[data-tool]")) {
      control.setAttribute("aria-pressed", control.dataset.tool === component.type);
    }
    const feather = sliderWidgets.get("adjust-feather");
    feather.input.parentElement.hidden = !["rect", "ellipse", "linear", "light"].includes(component.type);
    const label = component.type === "linear" ? "過渡柔和度" : component.type === "light" ? "光源柔邊" : "邊緣羽化";
    feather.heading.textContent = label;
    feather.input.setAttribute("aria-label", label);
  }
  $("gradient-tools").hidden = component?.type !== "linear";
  $("gradient-reverse").disabled = !component?.region || state.busy || Boolean(state.pointer);
  $("light-tools").hidden = component?.type !== "light";
  for (const widget of sliderWidgets.values()) {
    const number = widget.target()?.[widget.property];
    if (number === undefined) continue;
    widget.input.value = number;
    widget.value.value = widget.format(number);
  }
  maskList();
  syncWorkspacePanels(mask, component);
  syncHistory();
}

function renderGuide() {
  const { width, height } = guide;
  context.clearRect(0, 0, width, height);
  if (state.panel === "crop") {
    if (state.cropView === "frame") drawCropGuide(context, width, height);
    return;
  }
  const mask = activeComponent();
  if (!mask || state.view === 0 || (state.view === 2 && !["linear", "light"].includes(mask.type)) ||
    !(state.overlay || state.pointer?.mask)) return;
  const g = mask.region;
  if (!g && !mask.color) return;
  context.save();
  context.strokeStyle = "#fff8d2";
  context.lineWidth = 2;
  context.setLineDash([7, 5]);
  context.beginPath();
  if (g) {
    const a = sourceToDisplay({ x: g[0], y: g[1] });
    const b = sourceToDisplay({ x: g[2], y: g[3] });
    const [x0, y0, x1, y1] = [a.x * width, a.y * height, b.x * width, b.y * height];
    if (mask.type === "rect") context.rect(x0, y0, x1 - x0, y1 - y0);
    if (mask.type === "ellipse") {
      context.ellipse((x0 + x1) / 2, (y0 + y1) / 2, Math.abs(x1 - x0) / 2, Math.abs(y1 - y0) / 2, 0, 0, Math.PI * 2);
    }
    if (mask.type === "linear") drawGradientGuide(x0, y0, x1, y1);
    else if (mask.type === "light") drawLightGuide(mask, width, height);
    else context.stroke();
  }
  if (mask.color) {
    context.setLineDash([]);
    context.beginPath();
    const point = sourceToDisplay(mask.color.point);
    context.arc(point.x * width, point.y * height, 6, 0, Math.PI * 2);
    context.stroke();
  }
  context.restore();
}

function drawGradientGuide(x0, y0, x1, y1) {
  context.moveTo(x0, y0);
  context.lineTo(x1, y1);
  context.stroke();
  context.setLineDash([]);
  context.fillStyle = "#fff8d2";
  for (const [x, y] of [[x0, y0], [x1, y1]]) {
    context.beginPath();
    context.arc(x, y, 7, 0, Math.PI * 2);
    if (x === x0 && y === y0) context.fill();
    else context.stroke();
  }
}

function gradientHandleAt(region, display) {
  if (!region) return -1;
  const distance = (offset) => {
    const end = sourceToDisplay({ x: region[offset], y: region[offset + 1] });
    return Math.hypot((end.x - display.x) * guide.clientWidth, (end.y - display.y) * guide.clientHeight);
  };
  const start = distance(0), end = distance(2);
  return Math.min(start, end) <= 15 ? (start <= end ? 0 : 2) : -1;
}

function drawLightGuide(light, width, height) {
  const [cx, cy] = light.region;
  const angle = light.lightAngle * Math.PI / 180;
  const radius = light.lightSize / 200;
  const aspect = state.source.width / state.source.height;
  const direction = light.lightDirection / 100;
  const point = (radians) => {
    const cosine = Math.cos(radians);
    const along = radius * cosine / (1 + direction * (cosine >= 0 ? -.38 : 1.2));
    const across = radius * light.lightSpread / 100 * Math.sin(radians);
    const p = sourceToDisplay({
      x: cx + (along * Math.cos(angle) - across * Math.sin(angle)) / aspect,
      y: cy + along * Math.sin(angle) + across * Math.cos(angle),
    });
    return [p.x * width, p.y * height];
  };
  context.moveTo(...point(0));
  for (let step = 1; step <= 48; step++) context.lineTo(...point(step * Math.PI / 24));
  context.stroke();
  const center = sourceToDisplay({ x: cx, y: cy });
  context.setLineDash([]);
  context.beginPath();
  context.moveTo(center.x * width, center.y * height);
  context.lineTo(...point(0));
  context.stroke();
  context.beginPath();
  context.arc(center.x * width, center.y * height, 5, 0, Math.PI * 2);
  context.fillStyle = "#fff8d2";
  context.fill();
}

function requestDraw() {
  if (!state.source || state.animation) return;
  state.animation = requestAnimationFrame(() => {
    state.animation = 0;
    syncComparison();
    const analysis = state.workflowPreview;
    state.renderer.draw(analysis?.masks ?? visibleMasks(), {
      mode: state.view, split: state.split,
      compareId: state.compareMask && state.view === 2 ? state.active : null,
      overlayId: state.overlay && state.panel === "masks" ? state.active : null,
      rotation: state.rotation, crop: visibleCrop(), global: analysis?.develop ?? activeDevelop(),
    });
    renderGuide();
  });
}

function previewCrop() {
  if (state.panel === "crop") {
    if (state.cropView === "before") return state.crop;
    return state.cropView === "after" ? readCrop(state.cropDraft) : FULL_CROP;
  }
  return state.workflowPreview?.crop ?? state.crop;
}

function visibleCrop() {
  const [left, top, right, bottom] = previewCrop();
  const [x0, y0, x1, y1] = navigation.window;
  return [left + x0 * (right - left), top + y0 * (bottom - top),
    left + x1 * (right - left), top + y1 * (bottom - top)];
}

function photoToViewport(point) {
  const [left, top, right, bottom] = navigation.window;
  return { x: (point.x - left) / (right - left), y: (point.y - top) / (bottom - top) };
}

function viewportToPhoto(point) {
  const [left, top, right, bottom] = navigation.window;
  return { x: left + point.x * (right - left), y: top + point.y * (bottom - top) };
}

function sourceToDisplay(point) {
  const [left, top, right, bottom] = previewCrop();
  const rotated = rotatedPoint(point, state.rotation);
  return photoToViewport({ x: (rotated.x - left) / (right - left), y: (rotated.y - top) / (bottom - top) });
}

function displayToSource(point) {
  const [left, top, right, bottom] = visibleCrop();
  return rotatedPoint({ x: left + point.x * (right - left), y: top + point.y * (bottom - top) },
    (4 - state.rotation) % 4);
}

function navigationDimensions(zoom) {
  const { width, height, fittedWidth, fittedHeight } = navigation.fit;
  const fullWidth = fittedWidth * zoom;
  const fullHeight = fittedHeight * zoom;
  const visibleWidth = Math.min(width, fullWidth);
  const visibleHeight = Math.min(height, fullHeight);
  return { width: visibleWidth, height: visibleHeight, spanX: visibleWidth / fullWidth, spanY: visibleHeight / fullHeight };
}

function zoomLimits() {
  const actual = navigation.fit?.actualZoom ?? 1;
  return [Math.min(1, actual), Math.max(12, actual)];
}

function canPan() {
  const [x0, y0, x1, y1] = navigation.window;
  return x1 - x0 < 0.9999 || y1 - y0 < 0.9999;
}

function syncNavigation() {
  const ready = Boolean(state.source && navigation.fit);
  $("zoom-controls").hidden = !ready;
  const [min, max] = zoomLimits();
  $("zoom-level").value = `${Math.round(navigation.zoom * 100)}%`;
  $("zoom-out").disabled = !ready || navigation.zoom <= min + 0.0001;
  $("zoom-in").disabled = !ready || navigation.zoom >= max - 0.0001;
  $("zoom-pan").disabled = !ready || !canPan();
  $("zoom-pan").setAttribute("aria-pressed", navigation.pan && canPan());
  guide.style.cursor = state.pointer?.pan ? "grabbing" : navigation.pan && canPan() ? "grab" :
    state.view === 2 && !state.pick ? "col-resize" : "crosshair";
}

function changeZoom(requested, pointer = null) {
  if (!navigation.fit || state.pointer) return;
  const zoom = numberIn(requested, zoomLimits(), navigation.zoom);
  if (pointer) {
    const box = guide.getBoundingClientRect();
    const anchor = viewportToPhoto(pointFrom(pointer));
    const next = navigationDimensions(zoom);
    const targetX = clamp(0.5 + (pointer.clientX - box.left - box.width / 2) / next.width);
    const targetY = clamp(0.5 + (pointer.clientY - box.top - box.height / 2) / next.height);
    navigation.center = {
      x: anchor.x + (0.5 - targetX) * next.spanX,
      y: anchor.y + (0.5 - targetY) * next.spanY,
    };
  }
  navigation.zoom = zoom;
  if (zoom <= 1) navigation.pan = false;
  fit();
}

function fit() {
  if (!state.source) return;
  const styles = getComputedStyle(stage);
  const width = stage.clientWidth - parseFloat(styles.paddingLeft) - parseFloat(styles.paddingRight);
  const height = stage.clientHeight - parseFloat(styles.paddingTop) - parseFloat(styles.paddingBottom);
  const size = outputSize(state.source, state.rotation, previewCrop());
  const scale = Math.min(width / size.width, height / size.height);
  if (scale <= 0) return;
  const deviceScale = window.devicePixelRatio || 1;
  navigation.fit = { width, height, fittedWidth: size.width * scale, fittedHeight: size.height * scale,
    actualZoom: 1 / (scale * deviceScale) };
  navigation.zoom = numberIn(navigation.zoom, zoomLimits(), 1);
  const { width: cssWidth, height: cssHeight, spanX, spanY } = navigationDimensions(navigation.zoom);
  const x = numberIn(navigation.center.x - spanX / 2, [0, 1 - spanX], 0);
  const y = numberIn(navigation.center.y - spanY / 2, [0, 1 - spanY], 0);
  navigation.window = [x, y, x + spanX, y + spanY];
  navigation.center = { x: x + spanX / 2, y: y + spanY / 2 };
  frame.style.width = `${cssWidth}px`;
  frame.style.height = `${cssHeight}px`;
  const pixelScale = Math.min(deviceScale, 2400 / Math.max(cssWidth, cssHeight));
  const pixelsWide = Math.max(1, Math.round(cssWidth * pixelScale));
  const pixelsHigh = Math.max(1, Math.round(cssHeight * pixelScale));
  if (preview.width !== pixelsWide || preview.height !== pixelsHigh) {
    preview.width = guide.width = pixelsWide;
    preview.height = guide.height = pixelsHigh;
  }
  syncNavigation();
  requestDraw();
}

function takeSample(source, point) {
  const x = Math.min(source.width - 1, Math.floor(point.x * source.width));
  const y = Math.min(source.height - 1, Math.floor(point.y * source.height));
  if (source.raw) return { point, rgb: rawDisplayPixel(source, x, y) };
  sampleContext.clearRect(0, 0, 1, 1);
  sampleContext.drawImage(source, x, y, 1, 1, 0, 0, 1, 1);
  const rgb = Array.from(sampleContext.getImageData(0, 0, 1, 1).data.slice(0, 3), (byte) => byte / 255);
  return { point, rgb };
}

async function openPhoto(file, demo = false, project = null) {
  if (!file || state.busy) return;
  const raw = isRawName(file.name);
  if (!raw && file.type && !["image/jpeg", "image/png", "image/webp", "image/avif", "application/octet-stream"].includes(file.type)) {
    setStatus("請選擇 RAW、JPG、PNG、WebP 或 AVIF。");
    return;
  }
  const ticket = ++state.loadNumber;
  let bitmap;
  setStatus(raw ? "正在本機解碼 RAW…" : "正在讀取照片…");
  try {
    bitmap = await decodePhotoSource(file,!project||project.rawProtect===true);
    if (ticket !== state.loadNumber) return;
    state.renderer ??= new PhotoRenderer(preview);
    state.renderer.setSource(bitmap);
    state.source?.close?.();
    state.source = bitmap;
    bitmap = undefined;
    navigation.zoom = 1;
    navigation.center = { x: 0.5, y: 0.5 };
    navigation.pan = false;
    state.name = file.name || "青池.jpg";
    state.file = file; state.lcFinish = project?.lcFinish || {};
    state.masks = [];
    state.active = null;
    state.past = [];
    state.future = [];
    state.sequence = 0;
    state.component = 0;
    state.panel = "masks";
    state.global = freshDevelop();
    state.aiStyle = null;
    state.aiDevelop = null;
    state.aiStyleEnabled = false;
    state.aiPending = null;
    state.workflowPreview = null;
    state.selectionFlow = null;
    resetSelectionWorkflow();
    state.rotation = 0;
    state.crop = [...FULL_CROP];
    state.cropDraft = [...FULL_CROP];
    state.cropView = "frame";
    state.cropMove = false;
    $("crop-ratio").value = "free";
    clearCropSuggestion();
    state.view = 1;
    state.compareMask = false;
    state.pick = false;
    state.split = 0.5;
    state.overlay = $("overlay").checked = false;
    if (demo) {
      const mask = makeMask("青池冰面");
      mask.region = [0.005, 0.35, 0.995, 0.997];
      mask.color = takeSample(state.source, { x: 0.44, y: 0.61 });
      mask.tolerance = 29;
      mask.adjustments = { ...neutral, exposure: -0.4, saturation: 18, temperature: -5 };
      state.masks.push(mask);
      state.active = mask.id;
    }
    if (project) restoreProjectEdits(project);
    if (hasColorAdjustments()) selectPhotoComparison();
    $("filename").textContent = state.name;
    $("dimensions").textContent = `${state.source.width} × ${state.source.height} px`;
    $("drop-prompt").hidden = true;
    frame.hidden = false;
    syncUI();
    fit();
    if (!demo && typeof recordOpenedPhoto === "function") recordOpenedPhoto(file);
    setStatus(project ? "編輯檔已開啟，調整和遮色片可繼續修改。" :
      demo ? "青池範例已套用冰面遮色片。" : "按「AI 自動調色」分析主體、構圖與調色建議。");
    return true;
  } catch (error) {
    if (ticket === state.loadNumber) setStatus(`照片無法開啟：${error.message}`);
  } finally {
    bitmap?.close?.();
  }
  return false;
}

function pointFrom(event) {
  const box = guide.getBoundingClientRect();
  return { x: clamp((event.clientX - box.left) / box.width), y: clamp((event.clientY - box.top) / box.height) };
}

function canMoveCrop() {
  const [left, top, right, bottom] = state.cropDraft;
  return right - left < 0.999 || bottom - top < 0.999;
}

function insideMovableCrop({ x, y }) {
  const [left, top, right, bottom] = state.cropDraft;
  return canMoveCrop() && (state.cropMove || (x >= left && x <= right && y >= top && y <= bottom));
}

function translatedCrop(crop, dx, dy) {
  const [left, top, right, bottom] = crop;
  const width = right - left, height = bottom - top;
  const x = Math.max(0, Math.min(1 - width, left + dx));
  const y = Math.max(0, Math.min(1 - height, top + dy));
  return [x, y, x + width, y + height];
}

function selectPhotoComparison(center = false) {
  state.view = 2;
  state.compareMask = false;
  state.pick = false;
  if (center) state.split = 0.5;
}

function showMaskSelection(mask, message) {
  state.active = mask.id;
  state.component = 0;
  selectPhotoComparison();
  state.overlay = $("overlay").checked = true;
  if (state.panel !== "masks") changePanel("masks");
  syncUI();
  requestDraw();
  setStatus(message);
}

function showSplit(where) {
  state.split = Math.max(0.02, Math.min(0.98, where));
  $("split-line").style.left = `${state.split * 100}%`;
  $("split-position").value = state.split * 100;
  requestDraw();
}

$("zoom-in").onclick = () => changeZoom(navigation.zoom * 1.5);
$("zoom-out").onclick = () => changeZoom(navigation.zoom / 1.5);
$("zoom-fit").onclick = () => {
  if (state.pointer) return;
  navigation.center = { x: 0.5, y: 0.5 };
  changeZoom(1);
};
$("zoom-actual").onclick = () => changeZoom(navigation.fit?.actualZoom ?? 1);
$("zoom-pan").onclick = () => {
  if (state.pointer || !canPan()) return;
  navigation.pan = !navigation.pan;
  syncNavigation();
};
guide.addEventListener("wheel", (event) => {
  if (!state.source || state.pointer || !event.deltaY) return;
  event.preventDefault();
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? guide.clientHeight : 1;
  const delta = numberIn(event.deltaY * unit, [-200, 200], 0);
  changeZoom(navigation.zoom * Math.exp(-delta / 240), event);
}, { passive: false });

guide.addEventListener("pointerdown", (event) => {
  if (!state.source || state.pointer || state.busy) return;
  if (canPan() && (event.button === 1 || (event.button === 0 && navigation.pan))) {
    const box = guide.getBoundingClientRect();
    const [left, top, right, bottom] = navigation.window;
    state.pointer = { id: event.pointerId, pan: true, x: event.clientX, y: event.clientY,
      center: navigation.center, stepX: (right - left) / box.width, stepY: (bottom - top) / box.height };
    event.preventDefault();
    guide.setPointerCapture(event.pointerId);
    syncNavigation();
    return;
  }
  if (event.button !== 0) return;
  const display = pointFrom(event);
  if (state.panel === "crop") {
    if (state.cropView !== "frame") return;
    clearCropSuggestion();
    const point = viewportToPhoto(display), moveCrop = insideMovableCrop(point);
    state.pointer = { id: event.pointerId, crop: true, point, moveCrop, previousCrop: state.cropDraft };
    if (moveCrop) guide.style.cursor = "grabbing";
    guide.setPointerCapture(event.pointerId);
    return;
  }
  const mask = state.panel === "masks" ? activeComponent() : null;
  const handle = !state.pick && state.view !== 0 && state.overlay && mask?.type === "linear" ?
    gradientHandleAt(mask.region, display) : -1;
  if (!state.pick && state.view === 2 && handle < 0 && !(state.overlay && mask?.type === "light")) {
    state.pointer = { id: event.pointerId, split: true };
    guide.setPointerCapture(event.pointerId);
    showSplit(display.x);
    return;
  }
  if (state.panel !== "masks") return;
  const point = displayToSource(display);
  if (!mask) { setStatus("請先新增一張遮色片。"); return; }
  if (state.pick || mask.type === "color") {
    remember();
    mask.color = takeSample(state.source, point);
    state.pick = false;
    state.view = 1;
    syncUI();
    setStatus(mask.type === "color" ? "已取樣，調整會作用於相近顏色。" : "已取樣，範圍與色彩遮色片已取交集。");
    requestDraw();
    return;
  }
  if (mask.ai) {
    setStatus("可拖曳局部調整滑桿，或新增範圍修整 AI 選區。");
    return;
  }
  remember();
  state.view = 1;
  if (mask.type === "linear") state.overlay = $("overlay").checked = true;
  state.pointer = { id: event.pointerId, point, mask, handle, oldRegion: mask.region };
  guide.setPointerCapture(event.pointerId);
  if (mask.type === "brush") {
    mask.strokes.push({ size: state.brushSize / 100, erase: state.erase, points: [point] });
    mask.revision++;
  } else if (handle < 0) {
    mask.region = [point.x, point.y, point.x, point.y];
  }
  syncUI();
  requestDraw();
});

function movePointer(event) {
  const action = state.pointer;
  if (!action) {
    if (state.panel === "crop" && !navigation.pan && state.cropView === "frame") {
      guide.style.cursor = insideMovableCrop(viewportToPhoto(pointFrom(event))) ? "move" : "crosshair";
    }
    return;
  }
  if (action.id !== event.pointerId) return;
  if (action.pan) {
    navigation.center = {
      x: action.center.x - (event.clientX - action.x) * action.stepX,
      y: action.center.y - (event.clientY - action.y) * action.stepY,
    };
    fit();
    return;
  }
  const display = pointFrom(event);
  if (action.split) { showSplit(display.x); return; }
  if (action.crop) {
    const point = viewportToPhoto(display);
    if (action.moveCrop) {
      state.cropDraft = translatedCrop(action.previousCrop, point.x - action.point.x, point.y - action.point.y);
      requestDraw();
    } else {
      setCropDraft(action.point, point);
    }
    return;
  }
  const point = displayToSource(display);
  const mask = action.mask;
  if (mask.type === "brush") {
    const points = mask.strokes.at(-1).points;
    const last = points.at(-1);
    if (Math.hypot(point.x - last.x, point.y - last.y) < 0.002 / Math.max(1, navigation.zoom)) return;
    points.push(point);
    mask.revision++;
  } else if (mask.type === "light") {
    mask.region = [point.x, point.y, point.x, point.y];
  } else if (action.handle >= 0) {
    const region = [...action.oldRegion];
    region[action.handle] = clamp(region[action.handle] + point.x - action.point.x);
    region[action.handle + 1] = clamp(region[action.handle + 1] + point.y - action.point.y);
    mask.region = region;
  } else {
    mask.region = [action.point.x, action.point.y, point.x, point.y];
  }
  requestDraw();
}

guide.addEventListener("pointermove", movePointer);
guide.addEventListener("pointerup", (event) => {
  const action = state.pointer;
  if (action?.id !== event.pointerId) return;
  movePointer(event);
  state.pointer = null;
  if (action.pan) { syncNavigation(); return; }
  if (action.split) return;
  if (action.crop) {
    if (state.cropDraft[2] - state.cropDraft[0] < 0.005 || state.cropDraft[3] - state.cropDraft[1] < 0.005) {
      state.cropDraft = action.previousCrop;
    }
    refreshCropSize();
    if (action.moveCrop) guide.style.cursor = "move";
    requestDraw();
    return;
  }
  const mask = action.mask;
  if (mask.type !== "light" && mask.region && Math.hypot(mask.region[2] - mask.region[0], mask.region[3] - mask.region[1]) < 0.006) {
    mask.region = action.oldRegion;
  }
  syncUI();
  setStatus(mask.type === "linear" ? "漸層範圍已更新。調整滑桿即可看效果。" :
    mask.type === "light" ? "光源位置已更新。" : "局部範圍已建立。拖曳滑桿可即時調色。");
  requestDraw();
});
guide.addEventListener("pointercancel", () => {
  const mask = state.pointer?.mask;
  if (state.pointer?.crop) {
    state.cropDraft = state.pointer.previousCrop;
    refreshCropSize();
  }
  if (mask?.type === "brush") { mask.strokes.pop(); mask.revision++; }
  else if (mask) mask.region = state.pointer.oldRegion;
  state.pointer = null;
  syncUI();
  requestDraw();
});

function addMask(type = "rect", name) {
  if (!state.source || state.busy || state.pointer || state.masks.length >= MAX_MASKS) return;
  remember();
  const mask = makeMask(name || `${type === "rect" ? "遮色片" : toolNames[type]} ${state.sequence + 1}`);
  mask.type = type;
  if (type === "light") {
    const p = displayToSource({ x: .5, y: .5 });
    Object.assign(mask, readComponent({ type, feather: 82, region: [p.x, p.y, p.x, p.y] }));
    mask.adjustments.exposure = .55;
  }
  state.masks.push(mask);
  state.active = mask.id;
  state.component = 0;
  state.pick = false;
  state.view = 1;
  state.compareMask = false;
  state.overlay = $("overlay").checked = type === "linear";
  if (state.panel !== "masks") changePanel("masks");
  $("controls-panel").scrollTop = 0;
  syncUI();
  requestDraw();
  setStatus(type === "linear" ? "在照片上從調色最強的位置拖到淡出的位置。" :
    type === "light" ? "已補光。拖曳照片可移動中心，滑桿可即時改方向和大小。" : "選擇工具，在照片上建立局部範圍。");
  return mask;
}

function changeTool(type) {
  const mask = activeComponent();
  if (!mask || state.pointer) return;
  if (mask.type !== type) {
    remember();
    mask.type = type;
    delete mask.ai;
    delete mask.rangeRecipe;
    mask.region = null;
    mask.strokes = [];
    mask.revision++;
  }
  state.pick = type === "color";
  state.view = 1;
  syncUI();
  requestDraw();
}

async function exportPhoto() {
  if (!state.source || state.busy) return;
  state.busy = true;
  syncUI();
  setStatus("正在匯出…");
  try {
    const format = $("export-format").value;
    const ext = format === "png" ? "png" : "jpg";
    const { blob, size } = await window.lcPanel.full(state.source, {
      masks: visibleMasks(), rotation: state.rotation, crop: state.crop, global: activeDevelop(), format,
    });
    saveDownload(blob, `${state.name.replace(/\.[^.]+$/, "")}-灰柴.${ext}`);
    setStatus(`${ext.toUpperCase()} 已產生 · ${size.width} × ${size.height} px`);
  } catch (error) {
    setStatus(`匯出失敗：${error.message}`);
  } finally {
    state.busy = false;
    syncUI();
    requestDraw();
  }
}

$("open").onclick = $("drop-prompt").onclick = () => $("file").click();
$("file").onchange = (event) => { openPhoto(event.target.files[0]); event.target.value = ""; };
$("add").onclick = () => addMask();
$("add-gradient").onclick = () => addMask("linear");
$("add-light").onclick = () => addMask("light");
$("gradient-reverse").onclick = () => {
  const gradient = activeComponent();
  if (gradient?.type !== "linear" || !gradient.region) return;
  const [left, top, right, bottom] = gradient.region;
  editImage(() => { gradient.region = [right, bottom, left, top]; }, "已反轉漸層方向。");
};
$("export").onclick = exportPhoto;
$("undo").onclick = () => restore(state.past, state.future, "已復原。");
$("redo").onclick = () => restore(state.future, state.past, "已重做。");
$("overlay").onchange = (event) => {
  state.overlay = event.target.checked;
  if (state.overlay && state.compareMask) {
    state.compareMask = false;
    state.view = 1;
    syncUI();
  }
  requestDraw();
};
$("split-position").oninput = (event) => showSplit(Number(event.target.value) / 100);
$("brush-size").oninput = (event) => {
  state.brushSize = Number(event.target.value);
  $("brush-value").value = `${state.brushSize}%`;
};
$("pick").onclick = () => { state.pick = !state.pick; syncUI(); };
$("clear-color").onclick = () => {
  const mask = activeComponent();
  if (!mask?.color) return;
  remember();
  mask.color = null;
  state.pick = false;
  syncUI();
  requestDraw();
};
$("reset").onclick = () => {
  const mask = activeMask();
  if (!mask || Object.values(mask.adjustments).every((value) => value === 0)) return;
  remember();
  mask.adjustments = { ...neutral };
  revealAdjustment();
  syncUI();
  requestDraw();
  setStatus("局部調整已重設。");
};
for (const control of document.querySelectorAll("[data-tool]")) {
  control.onclick = () => changeTool(control.dataset.tool);
}
for (const control of document.querySelectorAll("[data-brush]")) {
  control.onclick = () => {
    state.erase = control.dataset.brush === "erase";
    for (const item of document.querySelectorAll("[data-brush]")) {
      item.setAttribute("aria-pressed", item === control);
    }
  };
}
for (const control of document.querySelectorAll("[data-view]")) {
  control.onclick = () => {
    if (state.panel === "crop") changePanel("masks");
    state.compareMask = false;
    state.view = Number(control.dataset.view);
    syncUI();
    requestDraw();
  };
}
stage.ondragover = (event) => { event.preventDefault(); stage.classList.add("dragging"); };
stage.ondragleave = () => stage.classList.remove("dragging");
stage.ondrop = (event) => {
  event.preventDefault();
  stage.classList.remove("dragging");
  const files = event.dataTransfer.files;
  if (openDroppedPhotos(files)) return;
  openPhoto(files[0]);
};
document.addEventListener("keydown", (event) => {
  if (!state.source || event.target.matches("input, textarea")) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
    event.preventDefault();
    if (event.shiftKey) $("redo").click();
    else $("undo").click();
  }
  if (!event.ctrlKey && !event.metaKey && event.key.toLowerCase() === "b") {
    document.querySelector(`[data-view="${state.view === 0 ? 1 : 0}"]`).click();
  }
});
new ResizeObserver(fit).observe(stage);
if (location.protocol !== "file:") {
  const initialLoad = state.loadNumber;
  fetch("./sample.jpg").then(async (response) => {
    if (!response.ok) return;
    const blob = await response.blob();
    if (initialLoad === state.loadNumber) await openPhoto(new File([blob], "青池.jpg", { type: "image/jpeg" }), true);
  }).catch(() => {});
}
