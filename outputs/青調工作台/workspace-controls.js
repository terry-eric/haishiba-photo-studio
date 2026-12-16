"use strict";

const componentModes = { add: "相加", subtract: "相減", intersect: "交集" };
const curveCanvas = $("curve");
const curveContext = curveCanvas.getContext("2d");
const CURVE_PAD = 10;
let curveDrag = null;
let gradeRequest = null;
let cropRequest = null;
let reviewFraming = null;
const cropViews = [...document.querySelectorAll("[data-crop-view]")];

function setCropNote(message) {
  const note = $("crop-suggestion-status");
  note.hidden = !message;
  note.textContent = message;
  if (typeof syncSelectionWorkflow === "function") syncSelectionWorkflow();
}

function clearCropSuggestion() {
  cropRequest = null;
  syncCropSuggestion();
  setCropNote("");
}

function syncCropSuggestion() {
  const suggest = $("crop-suggest");
  suggest.disabled = !state.source || state.busy || Boolean(cropRequest);
  suggest.textContent = cropRequest ? "正在分析構圖…" : "構圖建議";
  const preview = $("crop-preview");
  preview.disabled = !state.source || state.busy;
  preview.setAttribute("aria-pressed", state.cropView === "after");
  preview.textContent = state.cropView === "after" ? "回到裁切框" : "預覽裁後";
  $("crop-compare").hidden = state.panel !== "crop";
  $("color-compare").hidden = state.panel === "crop";
  for (const control of cropViews) {
    control.disabled = state.busy;
    control.setAttribute("aria-pressed", control.dataset.cropView === state.cropView);
  }
  if (typeof syncSelectionWorkflow === "function") syncSelectionWorkflow();
}

function changePanel(panel) {
  if (state.pointer || panel === state.panel) return;
  const framing = currentReviewFraming();
  if (state.panel === "crop" && framing) framing.crop = readCrop(state.cropDraft);
  state.workflowPreview = null;
  state.cropView = "frame";
  state.cropMove = false;
  clearCropSuggestion();
  state.panel = panel;
  state.pick = false;
  if (panel === "crop") {
    state.cropDraft = [...(framing?.crop ?? state.crop)];
    state.view = 1;
  }
  $("controls-panel").scrollTop = 0;
  syncUI();
  fit();
}

function syncWorkspacePanels(mask, component) {
  syncAiControls();
  syncGradeControls();
  syncCropSuggestion();
  for (const control of document.querySelectorAll("[data-panel]")) {
    control.setAttribute("aria-pressed", state.panel === control.dataset.panel);
  }
  $("mask-panels").hidden = state.panel !== "masks";
  $("global-panels").hidden = state.panel !== "global";
  $("crop-panels").hidden = state.panel !== "crop";
  for (const id of ["global-fields", "curve-panel", "mixer-panel", "crop-fields"]) $(id).hidden = !state.source;
  $("global-empty").hidden = $("crop-empty").hidden = Boolean(state.source);
  $("reset-global").disabled = !state.source;
  $("mask-compare").disabled = !mask?.enabled;
  $("mask-compare").setAttribute("aria-pressed", state.compareMask && state.view === 2);
  $("subject-brighten").hidden = mask?.type !== "ai-subject";
  $("subject-brighten").disabled = !mask?.enabled || mask.adjustments.exposure !== 0;
  if (state.source) {
    const size = outputSize(state.source, state.rotation, state.workflowPreview?.crop ?? state.crop);
    $("dimensions").textContent = `${size.width} × ${size.height} px${state.source.raw ? " · RAW" : ""}`;
    paintCurve();
    refreshCropSize();
  }
  if (!component) return;
  $("invert").checked = mask.invert;
  $("duplicate").disabled = state.masks.length >= MAX_MASKS;
  $("add-component").disabled = mask.extra.length >= MAX_COMPONENTS - 1;
  $("add-component").title = `每張遮色片最多 ${MAX_COMPONENTS} 個範圍`;
  $("operation-label").hidden = $("remove-component").hidden = state.component === 0;
  $("component-mode").value = component.mode;
  const list = $("components");
  list.replaceChildren(...[mask, ...mask.extra].map((part, index) => {
    const label = `${index === 0 ? "基礎" : componentModes[part.mode]} · ${toolNames[part.type]}`;
    const control = button(label, () => {
      state.component = index;
      state.pick = false;
      syncUI();
      requestDraw();
    });
    control.setAttribute("aria-pressed", state.component === index);
    return control;
  }));
}

function enterName(label, current) {
  const dialog = $("name-dialog");
  $("name-label").textContent = label;
  $("name-input").value = current;
  dialog.returnValue = "";
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => {
      resolve(dialog.returnValue === "save" ? $("name-input").value.trim() : "");
    }, { once: true });
    dialog.showModal();
    $("name-input").select();
  });
}

function editImage(change, message) {
  if (!state.source || state.busy || state.pointer) return;
  remember();
  change();
  syncUI();
  requestDraw();
  if (message) setStatus(message);
}

function startMaskComparison() {
  state.compareMask = true;
  state.view = 2;
  state.pick = false;
  state.overlay = $("overlay").checked = false;
}

$("mask-compare").onclick = () => {
  const mask = activeMask();
  if (!mask?.enabled || state.pointer) return;
  if (state.compareMask && state.view === 2) {
    state.compareMask = false;
    state.view = 1;
    setStatus("已顯示完整調色效果。");
  } else {
    startMaskComparison();
    setStatus(`「${mask.name}」對照：左側調整前，右側套用後。`);
  }
  syncUI();
  requestDraw();
};

$("subject-brighten").onclick = () => {
  const mask = activeMask();
  if (mask?.type !== "ai-subject" || !mask.enabled || mask.adjustments.exposure !== 0) return;
  editImage(() => {
    mask.adjustments.exposure = 0.55;
    startMaskComparison();
  }, "已將主體曝光提高 0.55 EV。左側調整前，右側套用後。");
};

$("rename").onclick = async () => {
  const mask = activeMask();
  if (!mask) return;
  const name = await enterName("遮色片名稱", mask.name);
  if (name && name !== mask.name) editImage(() => { mask.name = name; });
};
$("duplicate").onclick = () => {
  const mask = activeMask();
  if (!mask || state.masks.length >= MAX_MASKS) return;
  editImage(() => {
    const copy = structuredClone(mask);
    copy.id = ++state.sequence;
    copy.name = `${mask.name.slice(0, 45)} 副本`;
    state.masks.splice(state.masks.indexOf(mask) + 1, 0, copy);
    state.active = copy.id;
  }, "已複製遮色片與調整。");
};
$("invert").onchange = (event) => {
  const mask = activeMask();
  if (mask) editImage(() => { mask.invert = event.target.checked; });
};
$("add-component").onclick = () => {
  const mask = activeMask();
  if (!mask || mask.extra.length >= MAX_COMPONENTS - 1) return;
  editImage(() => {
    mask.extra.push(freshComponent());
    state.component = mask.extra.length;
    state.pick = false;
    state.view = 1;
  }, "拖曳建立新範圍，並選擇相加、相減或交集。");
};
$("component-mode").onchange = (event) => {
  const part = activeComponent();
  if (state.component && part) editImage(() => { part.mode = event.target.value; });
};
$("remove-component").onclick = () => {
  const mask = activeMask();
  if (!mask || !state.component) return;
  editImage(() => {
    mask.extra.splice(state.component - 1, 1);
    state.component = 0;
    state.pick = false;
  });
};

function paintCurve() {
  const { clientWidth: width, clientHeight: height } = curveCanvas;
  if (width <= 2 * CURVE_PAD || height <= 2 * CURVE_PAD) return;
  const scale = window.devicePixelRatio || 1;
  const pixelsWide = Math.round(width * scale);
  const pixelsHigh = Math.round(height * scale);
  if (curveCanvas.width !== pixelsWide || curveCanvas.height !== pixelsHigh) {
    curveCanvas.width = pixelsWide;
    curveCanvas.height = pixelsHigh;
  }
  const c = curveContext;
  const pad = CURVE_PAD;
  c.setTransform(pixelsWide / width, 0, 0, pixelsHigh / height, 0, 0);
  c.clearRect(0, 0, width, height);
  c.strokeStyle = "#2a4145";
  c.lineWidth = 1;
  c.beginPath();
  for (let i = 0; i < 5; i++) {
    const x = pad + i / 4 * (width - 2 * pad);
    const y = pad + i / 4 * (height - 2 * pad);
    c.moveTo(x, pad); c.lineTo(x, height - pad);
    c.moveTo(pad, y); c.lineTo(width - pad, y);
  }
  c.stroke();
  const accent = ["#a4e9c9", "#f7a6a4", "#a4e9a9", "#91bffa"][state.curveChannel];
  const points = activeDevelop().curves[state.curveChannel].map((value, i) => [
    pad + i / 4 * (width - 2 * pad), pad + (1 - value) * (height - 2 * pad),
  ]);
  c.strokeStyle = c.fillStyle = accent;
  c.lineWidth = 2;
  c.beginPath();
  c.moveTo(...points[0]);
  for (const point of points.slice(1)) c.lineTo(...point);
  c.stroke();
  for (const [x, y] of points) {
    c.beginPath();
    c.arc(x, y, 4.5, 0, Math.PI * 2);
    c.fill();
  }
}

function curvePosition(event) {
  const box = curveCanvas.getBoundingClientRect();
  const { clientWidth: width, clientHeight: height, clientLeft, clientTop } = curveCanvas;
  const x = event.clientX - box.left - clientLeft;
  const y = event.clientY - box.top - clientTop;
  return { index: Math.round(clamp((x - CURVE_PAD) / (width - 2 * CURVE_PAD)) * 4),
    value: 1 - clamp((y - CURVE_PAD) / (height - 2 * CURVE_PAD)) };
}

new ResizeObserver(paintCurve).observe(curveCanvas);
window.addEventListener("resize", paintCurve);

curveCanvas.onpointerdown = (event) => {
  if (!state.source || state.busy || event.button !== 0 ||
    curveCanvas.clientWidth <= 2 * CURVE_PAD || curveCanvas.clientHeight <= 2 * CURVE_PAD) return;
  const position = curvePosition(event);
  remember();
  curveDrag = { pointerId: event.pointerId, index: position.index };
  curveCanvas.setPointerCapture(event.pointerId);
  curveCanvas.onpointermove(event);
};
curveCanvas.onpointermove = (event) => {
  if (curveDrag?.pointerId !== event.pointerId) return;
  activeDevelop().curves[state.curveChannel][curveDrag.index] = curvePosition(event).value;
  paintCurve();
  requestDraw();
};
curveCanvas.onpointerup = curveCanvas.onpointercancel = () => { curveDrag = null; };
for (const control of document.querySelectorAll("[data-curve]")) {
  control.onclick = () => {
    state.curveChannel = Number(control.dataset.curve);
    for (const item of document.querySelectorAll("[data-curve]")) item.setAttribute("aria-pressed", item === control);
    paintCurve();
  };
}
$("hsl-band").onchange = (event) => { state.hslBand = Number(event.target.value); syncUI(); };
$("reset-curve").onclick = () => editImage(() => { activeDevelop().curves[state.curveChannel] = [...CURVE_DEFAULT]; });
$("reset-global").onclick = () => editImage(() => { replaceActiveDevelop(freshDevelop()); }, "已重設全圖調整。");

const gradePromptInput = $("grade-prompt-text");
const gradePromptStatus = $("grade-prompt-status");
gradePromptInput.maxLength = GRADE_PROMPT_MAX_LENGTH;
gradePromptInput.value = savedGradePrompt;
$("grade-prompt-styles").textContent = `風格可填自動、${Array.from(gradeStyleNames.keys()).join("、")}。`;

const rideMode = $("ride-mode");
function syncRideMode() {
  const setting = gradePromptInput.value.match(/^\s*騎旅修圖\s*[：:]\s*(\S+)\s*$/m);
  rideMode.value = setting?.[1] ?? "自動";
}
syncRideMode();
rideMode.onchange = () => {
  const lines = gradePromptInput.value.split(/\r?\n/).filter(line => !/^\s*騎旅修圖\s*[：:]/.test(line));
  gradePromptInput.value = [...lines, "騎旅修圖：" + rideMode.value].join("\n");
  gradePromptInput.oninput();
};

function gradePromptNeedsReview(suggestion) {
  return Boolean(suggestion) && (suggestion.prompt ?? DEFAULT_GRADE_PROMPT) !== savedGradePrompt;
}

function saveGradePrompt(input) {
  gradePromptStatus.hidden = false;
  let prompt;
  try { prompt = compileGradePrompt(input).text; }
  catch (error) { gradePromptStatus.textContent = error.message; return; }
  gradePromptInput.value = savedGradePrompt = prompt;
  syncRideMode();
  const next = gradePromptNeedsReview(currentPhotoSuggestion()) ? "。按「更新 AI 建議」可重新分析這張照片" : "";
  try {
    localStorage.setItem(GRADE_PROMPT_KEY, prompt);
    gradePromptStatus.textContent = `已儲存為預設${next}。`;
  } catch {
    gradePromptStatus.textContent = `已套用至這個分頁的後續分析${next}。瀏覽器無法長期儲存。`;
  }
  syncGradeControls();
  if (typeof syncBatchControls === "function") syncBatchControls();
}

gradePromptInput.oninput = () => { syncRideMode(); gradePromptStatus.hidden = true; };
$("grade-prompt-save").onclick = () => saveGradePrompt(gradePromptInput.value);
$("grade-prompt-reset").onclick = () => saveGradePrompt(DEFAULT_GRADE_PROMPT);
window.addEventListener("storage", (event) => {
  if (event.key !== GRADE_PROMPT_KEY) return;
  try {
    const prompt = compileGradePrompt(event.newValue ?? "").text;
    if (gradePromptInput.value === savedGradePrompt) gradePromptInput.value = prompt;
    savedGradePrompt = prompt;
    syncRideMode();
    syncGradeControls();
    if (typeof syncBatchControls === "function") syncBatchControls();
  } catch { /* Keep the last valid default for this tab. */ }
});

function currentPhotoSuggestion() {
  return state.aiPending ?? state.aiStyle;
}

function currentReviewFraming(suggestion = currentPhotoSuggestion()) {
  if (reviewFraming && reviewFraming.suggestion === suggestion && reviewFraming.source === state.source &&
    reviewFraming.base === state.crop && reviewFraming.rotation === state.rotation) return reviewFraming;
  return null;
}

function framedPhotoCrop(suggestion) {
  const framing = currentReviewFraming(suggestion);
  if (!framing) return typeof suggestedPhotoCrop === "function" ? suggestedPhotoCrop(suggestion) : null;
  const crop = state.panel === "crop" ? readCrop(state.cropDraft) : framing.crop;
  return samePhotoFrame(state.crop, crop) ? null : crop;
}

function syncGradeControls() {
  const precision = Boolean(state.workflowPreview?.precision);
  $("precision-commit").hidden = $("precision-discard").hidden = !precision;
  $("undo").hidden = $("redo").hidden = precision;
  if (precision) $("export").disabled = $("project-save").disabled = true;
  else if (!state.busy) { $("export").disabled = !state.source; $("project-save").disabled = !state.file; }
  const available = location.protocol !== "file:";
  const waiting = gradeRequest?.source === state.source;
  const suggestion = currentPhotoSuggestion();
  const canApply = Boolean(suggestion && !state.busy && !waiting);
  const composed = suggestion?.composition;
  const crop = framedPhotoCrop(suggestion);
  $("ai-grade-details").hidden = !available;
  $("ai-grade-analyze").hidden = !available || !state.source;
  $("ai-grade-analyze").disabled = state.busy || waiting;
  $("ai-grade-analyze").textContent = waiting ? "正在分析照片…" : suggestion ? "更新 AI 建議" : "AI 自動調色";
  $("ai-grade-progress").hidden = !waiting;
  $("ai-grade-progress").textContent = waiting ? gradeRequest.phase : "";
  $("ai-review-actions").hidden = !composed;
  $("ai-compose-summary").hidden = !composed;
  const originalSuggestion = typeof suggestedPhotoCrop === "function" ? suggestedPhotoCrop(suggestion) : null;
  const editedCrop = crop && (!originalSuggestion || !samePhotoFrame(crop, originalSuggestion));
  $("ai-compose-summary").textContent = composed ?
    `構圖建議 · ${composed.note}${editedCrop ? " 目前預覽採用手動裁切框。" : ""}` : "";
  $("ai-compose-preview").hidden = !composed;
  $("ai-compose-preview").disabled = !canApply;
  $("ai-result-preview").hidden = !composed;
  $("ai-result-preview").disabled = !canApply;
  $("ai-result-preview").textContent = state.workflowPreview ? "結束建議預覽" : "分割預覽建議";
  $("ai-result-preview").setAttribute("aria-pressed", Boolean(state.workflowPreview));
  $("ai-apply-all").hidden = !crop;
  $("ai-apply-all").disabled = !canApply;
  $("ai-grade-apply").hidden = !suggestion;
  $("ai-grade-apply").disabled = !canApply;
  const enabled = state.aiStyleEnabled && !state.aiPending;
  $("ai-grade-apply").textContent = enabled ? "關閉 AI 調色" : crop ? "只套用 AI 調色" : "啟用 AI 調色";
  $("ai-grade-apply").setAttribute("aria-pressed", enabled);
  const summary = $("ai-grade-summary");
  summary.hidden = !suggestion;
  const subject = suggestion?.subjectName ? ` · 主體：${suggestion.subjectName}` : "";
  summary.textContent = suggestion ? `AI 判斷：${suggestion.sceneName}${subject} · 建議風格：${suggestion.styleName}` : "";
  const plan = $("ai-grade-plan");
  plan.hidden = !suggestion?.subjectName;
  if (plan.hidden) plan.open = false;
  const regions = suggestion?.regions ?? [];
  const lines = regions.map(({ name, reason }) => `${name}｜${reason}`);
  const slots = MAX_MASKS - state.masks.filter(mask => !mask.aiGrade).length;
  if (lines.length > slots) {
    lines.splice(slots);
    lines.push("手動遮色片已占用部分名額，剩餘 " + (regions.length - slots) + " 項不會套用。");
  }
  const list = $("ai-grade-regions");
  const content = regions.length ? lines : ["這份建議沒有局部遮色片。"];
  if (list.textContent !== content.join("")) list.replaceChildren(...content.map((description) => {
    const item = document.createElement("li");
    item.textContent = description;
    return item;
  }));
}

async function reviewPhotoGrade(source, subject = null) {
  if (!source || state.busy || state.pointer || gradeRequest?.source === source) return;
  gradeRequest?.controller.abort();
  const request = { source, controller: new AbortController(), phase: "正在準備照片…" };
  const rotation = state.rotation;
  const crop = [...state.crop];
  gradeRequest = request;
  syncGradeControls();
  syncSelectionWorkflow();
  try {
    const suggestion = await analyzePhotoWorkflow(source, { subject, rotation, crop,
      format: state.panel === "crop" ? $("crop-ratio").value : "free",
      signal: request.controller.signal, onPhase: (phase) => {
        if (state.source !== source || gradeRequest !== request) return;
        request.phase = phase;
        syncGradeControls();
      },
    });
    if (state.source !== source || gradeRequest !== request) return;
    if (state.busy || state.pointer || rotation !== state.rotation || !samePhotoFrame(crop, state.crop) ||
      (subject && selectionSubject()?.key !== subject.key)) {
      setStatus("照片的構圖或主體已變更，請重新分析。");
      return;
    }
    showPhotoSuggestion(suggestion);
  } catch (error) {
    if (state.source === source && gradeRequest === request) setStatus(`AI 調色建議無法完成：${error.message}`);
  } finally {
    if (gradeRequest === request) gradeRequest = null;
    syncGradeControls();
    syncSelectionWorkflow();
  }
}

function showPhotoSuggestion(suggestion) {
  state.aiPending = suggestion;
  state.workflowPreview = null;
  reviewFraming = null;
  syncUI();
  fit();
  $("ai-grade-plan").open = Boolean(suggestion.regions.length);
  setStatus("主體、構圖與調色建議已完成。可先預覽，再手動套用。");
}

$("ai-grade-analyze").onclick = () => {
  const subject = selectionSubject();
  return reviewPhotoGrade(state.source, selectionAppearsInFrame(subject) ? subject : null);
};

$("ai-compose-preview").onclick = () => {
  const suggestion = currentPhotoSuggestion();
  if (!suggestion?.composition || state.pointer || state.busy) return;
  const current = framedPhotoCrop(suggestion);
  const crop = current ?? (state.panel === "crop" && !currentReviewFraming(suggestion) ? readCrop(state.cropDraft) : state.crop);
  state.workflowPreview = null;
  changePanel("crop");
  state.cropDraft = [...crop];
  reviewFraming = { suggestion, source: state.source, base: state.crop, rotation: state.rotation, crop: [...crop] };
  const hasCrop = !samePhotoFrame(crop, state.crop);
  setCropView(hasCrop ? "after" : "frame");
  setCropNote(hasCrop ? "用照片上方的「裁切前／裁切框／裁切後」比較。" :
    "AI 建議維持構圖。可選比例或拖曳裁切框，再比較裁切前後。");
};

$("ai-result-preview").onclick = () => {
  const suggestion = currentPhotoSuggestion();
  if (!suggestion || state.pointer || state.busy) return;
  const show = !state.workflowPreview;
  const crop = framedPhotoCrop(suggestion);
  changePanel("global");
  const manualMasks = state.masks.filter((mask) => !mask.aiGrade);
  state.workflowPreview = show ? {
    crop: crop ?? state.crop,
    develop: suggestion.preserveGlobal ? state.global : suggestion.develop,
    masks: [...manualMasks, ...suggestion.regions.slice(0, MAX_MASKS - manualMasks.length)
      .map((region, index) => gradeMask(region, -1 - index))],
  } : null;
  selectPhotoComparison(true);
  state.overlay = $("overlay").checked = false;
  syncUI();
  fit();
  setStatus(show ? (crop ? "同一裁切的分割預覽 · 左側原色，右側為建議調色。" :
    "分割預覽建議 · 左側原圖，右側為建議效果。") : "已回到目前編輯結果。");
};

function applyPhotoSuggestion(withCrop = false) {
  const suggestion = currentPhotoSuggestion();
  if (!state.source || !suggestion || state.busy || state.pointer || gradeRequest?.source === state.source) return;
  const isNew = Boolean(state.aiPending);
  const crop = withCrop ? framedPhotoCrop(suggestion) : null;
  if (withCrop && !crop) return;
  const enable = isNew || withCrop || !state.aiStyleEnabled;
  const { regions = [], develop, preserveGlobal, styleName } = suggestion;
  editImage(() => {
    if (isNew) {
      state.aiStyle = suggestion;
      state.aiPending = null;
      state.aiDevelop = null;
      state.masks = state.masks.filter((mask) => !mask.aiGrade);
    }
    if (crop) {
      state.crop = [...crop];
      state.cropDraft = [...crop];
    }
    if (enable && !state.aiDevelop) {
      state.aiDevelop = structuredClone(preserveGlobal ? state.global : develop);
      state.masks.push(...regions.slice(0, MAX_MASKS - state.masks.length).map((region) => gradeMask(region, ++state.sequence)));
    }
    state.aiStyleEnabled = enable;
    const target = enable ? state.masks.find((mask) => mask.aiGrade) : visibleMasks().at(-1);
    if (enable || !activeMask()) {
      state.active = target?.id ?? null;
      state.component = 0;
    }
    if (enable) state.panel = target ? "masks" : "global";
    selectPhotoComparison();
    state.overlay = $("overlay").checked = false;
    $("controls-panel").scrollTop = 0;
    fit();
  }, enable ? `已${crop ? "套用建議裁切並" : ""}啟用「${styleName}」。` : "已關閉 AI 調色，回到原本的調色。");
}

$("ai-grade-apply").onclick = () => applyPhotoSuggestion();
$("ai-apply-all").onclick = () => applyPhotoSuggestion(true);

const PRESET_KEY = "qingtone.global-presets.v1";
for (const [key, preset] of Object.entries(DEVELOP_PRESETS)) {
  $("presets").append(new Option(preset.name, key));
}
let savedPresets = [];
try {
  const value = JSON.parse(localStorage.getItem(PRESET_KEY) || "[]");
  if (Array.isArray(value)) savedPresets = value.filter((preset) => typeof preset?.name === "string").slice(0, 30);
} catch { /* The built-in presets work when browser storage is unavailable. */ }

function showSavedPresets() {
  const menu = $("presets");
  for (const option of menu.querySelectorAll("[data-custom]")) option.remove();
  for (const [index, preset] of savedPresets.entries()) {
    const option = document.createElement("option");
    option.value = `custom-${index}`;
    option.textContent = preset.name;
    option.dataset.custom = "";
    menu.append(option);
  }
}

showSavedPresets();
$("presets").onchange = (event) => {
  const selection = event.target.value;
  if (!selection) return;
  const builtin = DEVELOP_PRESETS[selection];
  const saved = savedPresets[Number(selection.slice(7))];
  if (builtin || saved) editImage(() => {
    replaceActiveDevelop(readDevelop(builtin ?? saved.develop));
    selectPhotoComparison();
  }, `已套用「${builtin?.name ?? saved.name}」預設。`);
  event.target.value = "";
};
$("save-preset").onclick = async () => {
  const name = await enterName("全圖預設名稱", "");
  if (!name) return;
  const next = [{ name, develop: structuredClone(activeDevelop()) },
    ...savedPresets.filter((preset) => preset.name !== name)].slice(0, 30);
  try {
    localStorage.setItem(PRESET_KEY, JSON.stringify(next));
    savedPresets = next;
    showSavedPresets();
    setStatus(`已儲存「${name}」預設。`);
  } catch {
    setStatus("這個瀏覽器無法儲存預設。");
  }
};

function refreshCropSize() {
  if (!state.source) return;
  const size = outputSize(state.source, state.rotation, state.cropDraft);
  $("crop-size").textContent = `裁切後 ${size.width} × ${size.height} px`;
  $("crop-move").disabled = state.cropView !== "frame" || !canMoveCrop();
  $("crop-move").setAttribute("aria-pressed", state.cropMove);
  if (state.panel === "crop") {
    const shown = outputSize(state.source, state.rotation, previewCrop());
    $("dimensions").textContent = `${shown.width} × ${shown.height} px${state.source.raw ? " · RAW" : ""}`;
    syncGradeControls();
  }
}

function setCropDraft(start, end) {
  const ratio = $("crop-ratio").value;
  if (ratio !== "free") {
    const original = outputSize(state.source, state.rotation, FULL_CROP);
    const normalizedRatio = ratio === "original" ? 1 : Number(ratio) * original.height / original.width;
    const x = end.x - start.x;
    const y = end.y - start.y;
    const width = Math.min(Math.abs(x), Math.abs(y) * normalizedRatio);
    end = { x: start.x + Math.sign(x) * width, y: start.y + Math.sign(y) * width / normalizedRatio };
  }
  state.cropDraft = bounds(start, end);
  refreshCropSize();
  requestDraw();
}

function drawCropGuide(c, width, height) {
  const [l, t, r, b] = state.cropDraft;
  const start = photoToViewport({ x: l, y: t });
  const end = photoToViewport({ x: r, y: b });
  const x = start.x * width, y = start.y * height;
  const w = (end.x - start.x) * width, h = (end.y - start.y) * height;
  c.save();
  c.fillStyle = "rgba(6,15,19,0.66)";
  c.beginPath();
  c.rect(0, 0, width, height);
  c.rect(x, y, w, h);
  c.fill("evenodd");
  c.strokeStyle = "#edf6f0";
  c.lineWidth = 1.5;
  c.strokeRect(x, y, w, h);
  c.strokeStyle = "rgba(237,246,240,0.52)";
  c.beginPath();
  for (const division of [1 / 3, 2 / 3]) {
    c.moveTo(x + w * division, y); c.lineTo(x + w * division, y + h);
    c.moveTo(x, y + h * division); c.lineTo(x + w, y + h * division);
  }
  c.stroke();
  c.restore();
}

function applyRatio() {
  const value = $("crop-ratio").value;
  if (value === "free" || !state.source) return;
  const original = outputSize(state.source, state.rotation, FULL_CROP);
  const goal = value === "original" ? 1 : Number(value) * original.height / original.width;
  const [l, t, r, b] = state.cropDraft;
  const width = Math.min(r - l, (b - t) * goal);
  const height = width / goal;
  const x = (l + r) * 0.5;
  const y = (t + b) * 0.5;
  state.cropDraft = [x - width / 2, y - height / 2, x + width / 2, y + height / 2];
  refreshCropSize();
  requestDraw();
}

function rotatePhoto(amount) {
  editImage(() => {
    clearCropSuggestion();
    state.rotation = (state.rotation + amount) % 4;
    state.crop = rotatedCrop(state.crop, amount);
    state.cropDraft = rotatedCrop(state.cropDraft, amount);
    $("crop-ratio").value = "free";
    fit();
  });
}

$("rotate-left").onclick = () => rotatePhoto(3);
$("rotate-right").onclick = () => rotatePhoto(1);
$("crop-ratio").onchange = () => {
  clearCropSuggestion();
  applyRatio();
  if (state.cropView === "after") fit();
};
$("crop-reset").onclick = () => {
  state.cropView = "frame";
  state.cropMove = false;
  clearCropSuggestion();
  state.cropDraft = [...FULL_CROP];
  $("crop-ratio").value = "free";
  refreshCropSize();
  syncCropSuggestion();
  fit();
};
$("crop-apply").onclick = () => {
  if (state.busy || state.pointer || !state.source) return;
  const crop = readCrop(state.cropDraft);
  if (crop.some((value, i) => Math.abs(value - state.crop[i]) > 1e-6)) {
    editImage(() => { state.crop = crop; }, "已套用裁切。");
  }
  selectPhotoComparison();
  changePanel("masks");
};
function setCropView(view) {
  if (state.busy || state.pointer || !state.source || state.panel !== "crop") return;
  state.cropView = view;
  if (view !== "frame") state.cropMove = false;
  refreshCropSize();
  syncCropSuggestion();
  fit();
}

$("crop-preview").onclick = () => setCropView(state.cropView === "after" ? "frame" : "after");
for (const control of cropViews) control.onclick = () => setCropView(control.dataset.cropView);
$("crop-move").onclick = () => {
  if (state.busy || state.pointer || state.cropView !== "frame" || !canMoveCrop()) return;
  state.cropMove = !state.cropMove;
  refreshCropSize();
  setCropNote(state.cropMove ? "拖曳照片或用方向鍵移動裁切框，大小與比例會保留。" : "");
};
$("crop-move").onkeydown = (event) => {
  if (!state.cropMove || state.cropView !== "frame" || state.pointer) return;
  const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
  if (!direction) return;
  event.preventDefault();
  const step = event.shiftKey ? .04 : .01;
  state.cropDraft = translatedCrop(state.cropDraft, direction[0] * step, direction[1] * step);
  refreshCropSize();
  requestDraw();
};
async function reviewCropSuggestion() {
  if (cropRequest || state.busy || state.pointer || !state.source) return;
  const source = state.source;
  const draft = state.cropDraft;
  const request = {};
  cropRequest = request;
  syncCropSuggestion();
  setCropNote("正在比較主體、邊緣細節與留白…");
  const raster = visibleMasks().find((mask) => mask.type === "ai-subject" && mask.enabled && !mask.invert)?.ai ??
    state.aiStyle?.regions?.find((region) => region.role === "subject")?.raster;
  try {
    const subject = selectionSubject();
    const crop = await suggestCrop(source, state.rotation, state.crop, $("crop-ratio").value, subject ?? { raster });
    if (cropRequest !== request || state.source !== source || state.cropDraft !== draft || state.pointer) return;
    if (!crop) {
      setCropNote("目前沒有更好的自動裁切候選。可以保留原框，或手動移動裁切框再比較。");
      return;
    }
    state.cropView = "frame";
    state.cropDraft = crop;
    refreshCropSize();
    syncCropSuggestion();
    fit();
    setCropNote("已標出建議範圍。可預覽裁後畫面，滿意再套用。");
  } catch (error) {
    if (cropRequest === request) setCropNote(`無法分析構圖：${error.message}`);
  } finally {
    if (cropRequest === request) {
      cropRequest = null;
      syncCropSuggestion();
    }
  }
}
$("crop-suggest").onclick = reviewCropSuggestion;
for (const control of document.querySelectorAll("[data-panel]")) {
  control.onclick = () => changePanel(control.dataset.panel);
}

function readPhotoSuggestion(style) {
  if (typeof style?.sceneName === "string" &&
    typeof style.styleName === "string" && style.develop?.values) {
    const frame = style.composition;
    return {
      sceneName: style.sceneName.slice(0, 80), styleName: style.styleName.slice(0, 80),
      develop: readDevelop(style.develop),
      prompt: typeof style.prompt === "string" ? style.prompt.slice(0, GRADE_PROMPT_MAX_LENGTH) : DEFAULT_GRADE_PROMPT,
      selectionKey: typeof style.selectionKey === "string" ? style.selectionKey.slice(0, 180) : null,
      subjectName: typeof style.subjectName === "string" ? style.subjectName.slice(0, 80) : null,
      regions: readGradeRegions(style.regions),
      preserveGlobal: style.preserveGlobal === true,
      composition: frame && typeof frame.note === "string" && Number.isInteger(frame.rotation) &&
        frame.rotation >= 0 && frame.rotation <= 3 && Array.isArray(frame.base) && Array.isArray(frame.crop) ?
        { note: frame.note.slice(0, 260), rotation: frame.rotation, base: readCrop(frame.base), crop: readCrop(frame.crop) } : null,
    };
  }
  return null;
}

function restoreProjectEdits(project) {
  state.masks = Array.isArray(project.masks) ? project.masks.slice(0, MAX_MASKS).map((mask, i) => readMask(mask, i + 1)) : [];
  state.sequence = state.masks.length;
  state.global = readDevelop(project.global);
  state.aiStyle = readPhotoSuggestion(project.aiStyle);
  state.aiPending = readPhotoSuggestion(project.aiPending);
  if (state.aiStyle) {
    state.aiDevelop = project.aiDevelop ? readDevelop(project.aiDevelop) : null;
    state.aiStyleEnabled = project.aiStyleEnabled === true && Boolean(state.aiDevelop);
  }
  state.active = visibleMasks()[0]?.id ?? null;
  state.rotation = Number.isInteger(project.rotation) && project.rotation >= 0 && project.rotation <= 3 ? project.rotation : 0;
  state.crop = readCrop(project.crop);
  state.cropDraft = [...state.crop];
  readSelectionFlow(project);
}

async function saveProject() {
  if (!state.file || state.busy) return;
  state.busy = true;
  $("project-save").disabled = true;
  $("project-save").closest("details").open = false;
  try {
    const saved = {
      ...snapshot(), format: "qingtone-edit", version: 1,
      filename: state.name, source: await readDataURL(state.file),
    };
    saveDownload(new Blob([JSON.stringify(saved)], { type: "application/json" }),
      `${state.name.replace(/\.[^.]+$/, "")}.qingtone`);
    setStatus("已產生編輯檔，內含原圖及調整設定。");
  } catch (error) {
    setStatus(`儲存編輯檔失敗：${error.message}`);
  } finally {
    state.busy = false;
    syncUI();
  }
}

async function openProject(file, photoKey = null) {
  if (!file || state.busy) return false;
  try {
    if (file.size > 250_000_000) throw new Error("編輯檔過大。");
    const project = JSON.parse(await file.text());
    const filename = typeof project?.filename === "string" ? project.filename : "";
    const encoded = typeof project?.source === "string" ?
      /^data:([a-z0-9.+/-]*);base64,([a-z0-9+/=]+)$/i.exec(project.source) : null;
    if (project?.format !== "qingtone-edit" || project.version !== 1 || !encoded) {
      throw new Error("請選擇灰柴照片工作室的 .qingtone 編輯檔。");
    }
    if (project.masks?.length > MAX_MASKS) throw new Error(`此裝置支援 ${MAX_MASKS} 層，無法載入全部遮罩。`);
    const type = encoded[1].toLowerCase();
    if (!isRawName(filename) && !["image/jpeg", "image/png", "image/webp", "image/avif"].includes(type)) {
      throw new Error("編輯檔裡的照片格式不受支援。");
    }
    const pixels = Uint8Array.fromBase64 ? Uint8Array.fromBase64(encoded[2]) : Uint8Array.from(atob(encoded[2]), (c) => c.charCodeAt(0));
    const name = filename.trim() || "灰柴照片.jpg";
    const source = new File([pixels], name, { type });
    if (photoKey) libraryFileKeys.set(source, photoKey);
    return await openPhoto(source, false, project);
  } catch (error) {
    setStatus(`無法開啟編輯檔：${error.message}`);
    return false;
  }
}

$("project-save").onclick = saveProject;
$("project-open").onclick = () => {
  $("project-open").closest("details").open = false;
  $("project-file").click();
};
$("project-file").onchange = (event) => { openProject(event.target.files[0]); event.target.value = ""; };
$("export-format").onchange = (event) => {
  $("export").textContent = event.target.value === "png" ? "匯出 PNG" : "匯出 JPG";
};
syncUI();
