"use strict";

const liveConnect = $("live-connect");
const LIVE_SESSION_KEY = "qingtone.cli.session";
const LIVE_SETTING_KEY = "qingtone.cli.enabled";
let liveEvents = null;
let liveCommand = false;
let liveSession = null;
let liveEnabled = false;
let liveRetry = null;
let liveDelay = 250;

function livePhotoStatus() {
  const suggestion = currentPhotoSuggestion();
  return {
    precisionDraft: Boolean(state.workflowPreview?.precision),
    photo: state.source ? state.name : null,
    crop: state.crop, view: state.workflowPreview ? "建議預覽" : ["原圖", "調色", "分割"][state.view],
    aiApplied: state.aiStyleEnabled, suggestionReady: Boolean(state.aiPending),
    suggestion: suggestion ? {
      subject: suggestion.subjectName, composition: suggestion.composition?.note, style: suggestion.styleName,
      masks: suggestion.regions.map(({ name, reason }) => ({ name, reason })),
    } : null,
  };
}

async function openLivePhoto(photo) {
  const manifest = await readLibraryManifest();
  const next = photo === "next-unopened-raw";
  const open = async () => {
    const asset = next ? manifest.items.findLast((entry) => entry.raw && !hasOpenedPhoto(manifest.name, entry)) :
      manifest.items.find(({ id }) => id === photo);
    if (!asset) throw new Error(next ? "照片庫沒有尚未開啟的 RAW。" : "照片庫找不到此照片。");
    if (!await openPhoto(await libraryPhotoFile(asset, manifest.name))) throw new Error($("status").textContent);
  };
  if (next && navigator.locks) await navigator.locks.request(`qingtone-open-unseen:${manifest.name}`, open);
  else await open();
}

async function analyzeLivePhoto() {
  const source = state.source;
  const previous = state.aiPending;
  await $("ai-grade-analyze").onclick();
  if (state.source !== source || !state.aiPending || state.aiPending === previous) {
    throw new Error($("status").textContent || "分析未完成。");
  }
}

async function reviewLivePhoto(ratio, photo) {
  const ratioControl = $("crop-ratio");
  const option = [...ratioControl.options].find(({ text, value }) => text === ratio && Number(value) > 0);
  if (!option) throw new Error("工作室不支援此裁切比例。");
  if (photo) await openLivePhoto(photo);
  if (!state.source) throw new Error("請先開啟照片，或指定 --photo ID。");
  const source = state.source;
  changePanel("crop");
  ratioControl.value = option.value;
  ratioControl.onchange();
  await analyzeLivePhoto();
  if (state.source !== source || state.panel !== "crop" || ratioControl.value !== option.value) {
    throw new Error("分析期間照片或裁切設定有變更。");
  }
  $("ai-compose-preview").onclick();
  $("ai-result-preview").onclick();
  if (!state.workflowPreview) throw new Error("分割預覽未完成。");
  await new Promise((resolve) => {
    const timeout = setTimeout(resolve, 250);
    requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timeout); resolve(); }));
  });
  const { width, height } = outputSize(source, state.rotation, state.workflowPreview.crop);
  return { ...livePhotoStatus(), review: { ratio, width, height } };
}

async function livePhotoCommand({ id, action, photo, mode }) {
  if (action === "status") return livePhotoStatus();
  if (state.busy || state.pointer || gradeRequest?.source === state.source || $("library").open) {
    throw new Error("工作室正在操作照片，請完成目前操作後再試。");
  }
  if (["job-open","draft","inspect","commit","discard","export"].includes(action)) {
    return runPlanCommand(action, mode, liveSession, id);
  }
  if (state.workflowPreview?.precision) throw Error("請先用 commit 或 discard 結束精修預覽。");
  if (action === "open") await openLivePhoto(photo);
  if (action === "preview" && typeof mode === "string" && mode.startsWith("review:")) return reviewLivePhoto(mode.slice(7), photo);
  if (!state.source) throw new Error("請先開啟照片。");
  if (action === "analyze") await analyzeLivePhoto();
  if (action === "preview") {
    if (!currentPhotoSuggestion()?.composition) throw new Error("請先分析照片。");
    if (!state.workflowPreview) $("ai-result-preview").onclick();
  }
  if (action === "apply") {
    const suggestion = currentPhotoSuggestion();
    if (!suggestion) throw new Error("請先分析照片。");
    const crop = mode === "all" && framedPhotoCrop(suggestion);
    if (!state.aiStyleEnabled || state.aiPending || crop) {
      applyPhotoSuggestion(Boolean(crop));
    }
  }
  if (action === "disable" && state.aiStyleEnabled) {
    editImage(() => {
      state.aiStyleEnabled = false;
      selectPhotoComparison();
      state.overlay = $("overlay").checked = false;
    }, "已關閉 AI 調色。");
  }
  return livePhotoStatus();
}

function liveSessionId() {
  if (liveSession) return liveSession;
  if (/^#edit=[0-9a-f-]{36}$/.test(location.hash)) return liveSession = location.hash.slice(6);
  try {
    liveSession = sessionStorage.getItem(LIVE_SESSION_KEY) || crypto.randomUUID();
    sessionStorage.setItem(LIVE_SESSION_KEY, liveSession);
  } catch {
    liveSession ||= crypto.randomUUID();
  }
  return liveSession;
}

function showLiveStatus(label, connected = false) {
  liveConnect.textContent = label;
  liveConnect.setAttribute("aria-pressed", connected);
}

function closeLiveStream() {
  clearTimeout(liveRetry);
  liveRetry = null;
  const old = liveEvents;
  liveEvents = null;
  old?.close();
}

function connectLiveStream() {
  if (!liveEnabled || liveEvents) return;
  closeLiveStream();
  const session = liveSessionId();
  const events = new EventSource(`./control/events?session=${session}`);
  liveEvents = events;
  showLiveStatus(liveDelay === 250 ? "正在連接 CLI…" : "正在重新連接 CLI…");
  events.addEventListener("ready", () => {
    if (events !== liveEvents) return;
    liveDelay = 250;
    showLiveStatus("CLI 已連線", true);
  });
  events.addEventListener("duplicate-session", () => {
    if (events !== liveEvents) return;
    closeLiveStream();
    liveSession = crypto.randomUUID();
    try { sessionStorage.setItem(LIVE_SESSION_KEY, liveSession); } catch { /* Retain the current ID in memory. */ }
    connectLiveStream();
  });
  events.onerror = () => {
    if (events !== liveEvents) return;
    closeLiveStream();
    showLiveStatus("正在重新連接 CLI…");
    if (!liveEnabled) return;
    liveRetry = setTimeout(connectLiveStream, liveDelay);
    liveDelay = Math.min(2000, liveDelay * 2);
  };
  events.addEventListener("command", async (event) => {
    if (events !== liveEvents) return;
    const command = JSON.parse(event.data);
    let answer;
    if (liveCommand) answer = { error: "分頁仍在執行前一個指令。" };
    else {
      liveCommand = true;
      try { answer = { result: await livePhotoCommand(command) }; }
      catch (error) { answer = { error: error.message }; }
      finally { liveCommand = false; }
    }
    if (command.action === "export" && !answer.error) return;
    await fetch(`./control/result?session=${session}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: command.id, ...answer }),
    }).catch(() => {});
  });
}

function connectWhenAvailable() {
  if (!liveEnabled || (liveEvents && liveEvents.readyState !== EventSource.CLOSED)) return;
  closeLiveStream();
  connectLiveStream();
}

liveConnect.onclick = () => {
  if (liveCommand) return;
  liveEnabled = !liveEnabled;
  try { sessionStorage.setItem(LIVE_SETTING_KEY, liveEnabled ? "on" : "off"); } catch { /* Use the current tab state. */ }
  if (liveEnabled) connectLiveStream();
  else {
    closeLiveStream();
    showLiveStatus("連接 CLI");
  }
};

window.addEventListener("online", connectWhenAvailable);
window.addEventListener("pagehide", closeLiveStream);
window.addEventListener("pageshow", ({ persisted }) => {
  if (persisted && !liveCommand) closeLiveStream();
  connectWhenAvailable();
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) connectWhenAvailable();
});

if (location.protocol !== "file:") {
  fetch("./control/available").then((response) => {
    if (!response.ok) return;
    liveConnect.hidden = false;
    let preference;
    try { preference = sessionStorage.getItem(LIVE_SETTING_KEY); } catch { /* Use the URL default. */ }
    liveEnabled = preference ? preference === "on" : new URLSearchParams(location.search).get("live") === "1";
    connectWhenAvailable();
  }).catch(() => {});
}
