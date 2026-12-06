"use strict";

const liveConnect = $("live-connect");
let liveEvents = null;
let liveCommand = false;

function livePhotoStatus() {
  const suggestion = currentPhotoSuggestion();
  return {
    photo: state.source ? state.name : null,
    crop: state.crop, view: state.workflowPreview ? "建議預覽" : ["原圖", "調色", "分割"][state.view],
    aiApplied: state.aiStyleEnabled, suggestionReady: Boolean(state.aiPending),
    suggestion: suggestion ? {
      subject: suggestion.subjectName, composition: suggestion.composition?.note, style: suggestion.styleName,
      masks: suggestion.regions.map(({ name, reason }) => ({ name, reason })),
    } : null,
  };
}

async function livePhotoCommand({ action, photo, mode }) {
  if (action === "status") return livePhotoStatus();
  if (state.busy || state.pointer || gradeRequest?.source === state.source || $("library").open) {
    throw new Error("工作室正在操作照片，請完成目前操作後再試。");
  }
  if (action === "open") {
    const response = await fetch("./library/manifest");
    const manifest = await response.json();
    const asset = manifest.items?.find(({ id }) => id === photo);
    if (!asset) throw new Error("照片庫找不到此照片。");
    if (!await openPhoto(await libraryPhotoFile(asset))) throw new Error($("status").textContent);
    return livePhotoStatus();
  }
  if (!state.source) throw new Error("請先開啟照片。");
  if (action === "analyze") {
    const source = state.source;
    const previous = state.aiPending;
    await $("ai-grade-analyze").onclick();
    if (state.source !== source || !state.aiPending || state.aiPending === previous) {
      throw new Error($("status").textContent || "分析未完成。");
    }
  }
  if (action === "preview") {
    if (!currentPhotoSuggestion()?.composition) throw new Error("請先分析照片。");
    if (!state.workflowPreview) $("ai-result-preview").onclick();
  }
  if (action === "apply") {
    const suggestion = currentPhotoSuggestion();
    if (!suggestion) throw new Error("請先分析照片。");
    if (!state.aiStyleEnabled || state.aiPending || (mode === "all" && suggestedPhotoCrop(suggestion))) {
      applyPhotoSuggestion(mode === "all" && Boolean(suggestedPhotoCrop(suggestion)));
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

liveConnect.onclick = () => {
  if (liveCommand) return;
  if (liveEvents) {
    liveEvents.close();
    liveEvents = null;
    liveConnect.textContent = "連接 CLI";
    liveConnect.setAttribute("aria-pressed", "false");
    return;
  }
  const session = crypto.randomUUID();
  const events = new EventSource(`./control/events?session=${session}`);
  liveEvents = events;
  liveConnect.textContent = "正在連接 CLI…";
  events.addEventListener("ready", () => {
    liveConnect.textContent = "CLI 已連線";
    liveConnect.setAttribute("aria-pressed", "true");
  });
  events.onerror = () => {
    liveConnect.textContent = "正在重新連接 CLI…";
    liveConnect.setAttribute("aria-pressed", "false");
  };
  events.addEventListener("command", async (event) => {
    const command = JSON.parse(event.data);
    let answer;
    if (liveCommand) answer = { error: "分頁仍在執行前一個指令。" };
    else {
      liveCommand = true;
      try { answer = { result: await livePhotoCommand(command) }; }
      catch (error) { answer = { error: error.message }; }
      finally { liveCommand = false; }
    }
    await fetch(`./control/result?session=${session}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: command.id, ...answer }),
    }).catch(() => {});
  });
};

if (location.protocol !== "file:") {
  fetch("./control/available").then((response) => {
    if (!response.ok) return;
    liveConnect.hidden = false;
    if (new URLSearchParams(location.search).get("live") === "1") liveConnect.click();
  }).catch(() => {});
}
