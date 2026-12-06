"use strict";

let selectionStep = 1;
const subjectInput = $("selection-subject-name");
const stepButtons = [...document.querySelectorAll("[data-selection-step]")];

function resetSelectionWorkflow() {
  selectionStep = 1;
  subjectInput.value = "";
}

function selectableSubject(mask) {
  if (!mask?.enabled || mask.invert || mask.aiGrade) return false;
  if (mask.type === "ai-subject") return Boolean(mask.ai);
  if (mask.type !== "rect" || !mask.region) return false;
  const [left, top, right, bottom] = mask.region;
  return right - left >= .005 && bottom - top >= .005;
}

function selectionSubject() {
  const entry = state.selectionFlow;
  const mask = state.masks.find(({ id }) => id === entry?.subjectId);
  if (!selectableSubject(mask)) return null;
  const region = mask.type === "rect" ? [...mask.region] : null;
  const raster = region ? null : mask.ai;
  const name = entry.subjectName;
  return { region, raster, name, key: JSON.stringify([name, region, raster?.scene, raster?.width, raster?.height]) };
}

function selectionAppearsInFrame(subject) {
  const frame = state.selectionFlow?.frame;
  return Boolean(subject && frame && frame.subjectKey === subject.key && frame.rotation === state.rotation &&
    frame.crop.every((coordinate, index) => Math.abs(coordinate - state.crop[index]) < 1e-6));
}

function selectionSampler({ raster, region } = {}) {
  if (raster) {
    const alpha = decodeGradeMask(raster);
    return ({ x, y }) => alpha[Math.min(raster.height - 1, Math.floor(y * raster.height)) * raster.width +
      Math.min(raster.width - 1, Math.floor(x * raster.width))] / 255;
  }
  if (!region) return null;
  const [left, top, right, bottom] = region;
  const feather = Math.max(.002, Math.min(right - left, bottom - top) * .16);
  return ({ x, y }) => colorRamp(0, feather, Math.min(x - left, right - x, y - top, bottom - y));
}

async function analyzePhotoWorkflow(source, { prompt = savedGradePrompt, rotation = 0, crop = FULL_CROP,
  format = "free", subject = null, signal, onPhase = () => {} } = {}) {
  const preview = await photoGradePreview(source);
  onPhase("正在辨識主體…");
  if (!subject) {
    const timeout = AbortSignal.timeout(35_000);
    const response = await fetch("./ai/subject?strategy=semantic", { method: "POST", body: preview,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "無法辨識主體。");
    const raster = readAiRaster(result);
    if (raster && result.coverage >= .002 && result.coverage <= .985) {
      subject = { raster, name: sceneNames[raster.scene] ?? "AI 辨識主體" };
    }
  }
  signal?.throwIfAborted();
  onPhase("正在比較構圖與主體周圍的留白…");
  const proposed = subject ? await suggestCrop(source, rotation, crop, format, subject, { preview, guided: true }) : null;
  const composition = {
    base: [...crop], crop: proposed?.crop ?? [...crop], rotation,
    note: !subject ? "主體範圍不夠明確，建議保留原構圖。" : proposed ?
      `建議保留原框約 ${Math.round(proposed.area * 100)}% 的畫面。${proposed.contextKept === null ? "" :
        `畫面保留了主體附近約 ${Math.round(proposed.contextKept * 100)}% 的可辨識細節。`}` :
      "候選裁切未充分改善構圖，建議保留現有畫面。",
  };
  signal?.throwIfAborted();
  onPhase("正在規劃調色與各區域的遮色片…");
  const grade = await suggestPhotoGrade(source, prompt, subject, { preview, signal });
  return { ...grade, subjectName: subject ? grade.subjectName : "未辨識到明確主體", composition };
}

function samePhotoFrame(a, b) {
  return a.every((value, index) => Math.abs(value - b[index]) < 1e-6);
}

function suggestedPhotoCrop(suggestion) {
  const frame = suggestion?.composition;
  if (!frame || frame.rotation !== state.rotation || !samePhotoFrame(frame.base, state.crop) ||
    samePhotoFrame(frame.crop, state.crop)) return null;
  return frame.crop;
}

function syncSelectionWorkflow() {
  const section = $("selection-workflow");
  section.hidden = !state.source;
  if (!state.source) return;
  const subject = selectionSubject();
  const framed = selectionAppearsInFrame(subject);
  const stage = framed ? 3 : subject ? 2 : 1;
  selectionStep = Math.min(selectionStep, stage);
  for (const [index, control] of stepButtons.entries()) {
    const step = index + 1;
    control.disabled = state.busy || step > stage;
    if (step === selectionStep) control.setAttribute("aria-current", "step");
    else control.removeAttribute("aria-current");
    $(`selection-step-${step}`).hidden = step !== selectionStep;
  }
  const candidate = activeMask();
  const ready = selectableSubject(candidate);
  $("selection-subject-ai").disabled = $("ai-subject").disabled;
  $("selection-subject-ai").textContent = aiJob?.kind === "subject" ? "辨識主體中…" : "AI 找主體";
  $("selection-subject-draw").disabled = $("add").disabled;
  $("selection-subject-confirm").disabled = state.busy || !ready || Boolean(aiJob);
  $("selection-candidate").textContent = ready ? `目前選取：${candidate.name}。確認後會用於構圖和調色。` :
    "辨識或手動畫出第一眼應該看到的主體。";
  const cropNote = $("crop-suggestion-status").textContent;
  $("selection-compose-status").textContent = subject ? [`已確認主體：${subject.name}。`, cropNote].filter(Boolean).join(" ") : "";
  $("selection-compose").disabled = state.busy || Boolean(cropRequest);
  $("selection-keep-frame").disabled = state.busy;
  $("selection-frame-confirm").disabled = state.busy || Boolean(cropRequest);
  const waiting = gradeRequest?.source === state.source;
  const hasGrade = workflowGradeMatches(currentPhotoSuggestion(), subject);
  $("selection-grade").disabled = state.busy || waiting || !framed;
  $("selection-grade").textContent = waiting ? "正在分析調色…" : hasGrade ? "查看調色建議" : "分析調色與遮色片";
  $("selection-grade-note").textContent = subject ?
    `先依「${subject.name}」規劃局部明暗與顏色，再檢查周圍景物。按「啟用 AI 調色」套用，遮色片可逐張微調。` : "";
}

function workflowGradeMatches(suggestion, subject) {
  return Boolean(suggestion && (suggestion.selectionKey ?? null) === (subject?.key ?? null) &&
    !gradePromptNeedsReview(suggestion));
}

for (const control of stepButtons) control.onclick = () => {
  if (state.pointer) return;
  selectionStep = Number(control.dataset.selectionStep);
  if (selectionStep === 1) {
    const subjectId = state.selectionFlow?.subjectId;
    const mask = state.masks.find(({ id }) => id === subjectId);
    if (selectableSubject(mask)) {
      subjectInput.value = state.selectionFlow.subjectName;
      showMaskSelection(mask, "確認或重新選擇主體。");
    }
  } else if (selectionStep === 2) {
    changePanel("crop");
  } else {
    showSelectionComparison("global");
  }
  syncSelectionWorkflow();
};

$("selection-subject-ai").onclick = async () => {
  const source = state.source;
  const mask = await addAiMask("subject");
  if (state.source !== source || !mask) return;
  subjectInput.value ||= sceneNames[mask.ai.scene] ?? mask.name;
  syncSelectionWorkflow();
};

$("selection-subject-draw").onclick = () => {
  const mask = addMask("rect", "手動主體範圍");
  if (!mask) return;
  setStatus("在照片上拖曳，框出主體範圍。");
  syncSelectionWorkflow();
};

$("selection-subject-confirm").onclick = () => {
  const mask = activeMask();
  if (!selectableSubject(mask) || state.pointer) return;
  const last = state.selectionFlow;
  const name = subjectInput.value.trim() || sceneNames[mask.ai?.scene] || (mask.type === "rect" ? "手選主體" : mask.name);
  editImage(() => {
    state.selectionFlow = { subjectId: mask.id, subjectName: name, frame: last?.frame ?? null };
    selectionStep = 2;
    state.overlay = $("overlay").checked = false;
    changePanel("crop");
  }, "已選定主體。比較原框與裁切，確認要保留的環境範圍。");
};

$("selection-compose").onclick = () => {
  if (!selectionSubject() || state.pointer) return;
  changePanel("crop");
  return reviewCropSuggestion();
};

$("selection-keep-frame").onclick = () => {
  if (state.busy || state.pointer) return;
  changePanel("crop");
  state.cropDraft = [...state.crop];
  state.cropPreview = false;
  $("crop-ratio").value = "free";
  clearCropSuggestion();
  refreshCropSize();
  fit();
  setCropNote("已回到原本保留的範圍。");
};

function showSelectionComparison(panel) {
  changePanel(panel);
  selectPhotoComparison();
  state.overlay = $("overlay").checked = false;
  syncUI();
  fit();
}

$("selection-frame-confirm").onclick = () => {
  const subject = selectionSubject();
  if (!subject || state.busy || state.pointer || cropRequest) return;
  const crop = state.panel === "crop" ? readCrop(state.cropDraft) : [...state.crop];
  editImage(() => {
    state.crop = crop;
    state.selectionFlow.frame = { crop: [...crop], rotation: state.rotation, subjectKey: subject.key };
    selectionStep = 3;
    showSelectionComparison("global");
  }, "已確認構圖。可分析調色與局部遮色片。");
};

$("selection-grade").onclick = async () => {
  const subject = selectionSubject();
  if (!selectionAppearsInFrame(subject) || state.pointer) return;
  const source = state.source;
  if (!workflowGradeMatches(currentPhotoSuggestion(), subject)) await reviewPhotoGrade(source, subject);
  if (state.source === source && workflowGradeMatches(currentPhotoSuggestion(), subject)) {
    $("ai-grade-apply").focus();
    $("ai-grade-plan").open = true;
  }
};

$("selection-masks").onclick = () => {
  if (!state.pointer) showSelectionComparison("masks");
};

function readSelectionFlow(project) {
  const entry = project.selectionFlow;
  if (!entry || !Number.isInteger(entry.subjectId) || typeof entry.subjectName !== "string") return;
  const index = Array.isArray(project.masks) ? project.masks.findIndex((mask) => mask?.id === entry.subjectId) : -1;
  const mask = state.masks[index];
  if (!selectableSubject(mask)) return;
  const { frame } = entry;
  state.selectionFlow = {
    subjectId: mask.id,
    subjectName: entry.subjectName.slice(0, 40),
    frame: typeof frame?.subjectKey === "string" && frame.subjectKey.length <= 180 ?
      { subjectKey: frame.subjectKey, rotation: frame.rotation, crop: readCrop(frame.crop) } : null,
  };
  const subject = selectionSubject();
  subjectInput.value = subject.name;
  selectionStep = selectionAppearsInFrame(subject) ? 3 : 2;
}
