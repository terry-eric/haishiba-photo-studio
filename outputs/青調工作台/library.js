"use strict";

const libraryDialog = $("library");
const PAGE_SIZE = 24;
const photoSuffix = /\.(avif|jpe?g|png|webp)$/i;
const projectSuffix = /\.qingtone$/i;
const openedPhotoPrefix = "qingtone.opened-photo.v1:";
const openedThisTab = new Set();
const libraryFileKeys = new WeakMap();
const album = {
  title: "", items: [], page: 0, selected: new Set(), known: null,
  objectUrls: [], matches: [], pageItems: [], loading: false, batch: null, archive: null,
  plans: new Map(),
};

function setLibraryStatus(text) {
  $("library-status").textContent = text;
}

function localPhotoKey(file) {
  return JSON.stringify(["file", file.webkitRelativePath || file.name, file.size, file.lastModified]);
}

function libraryPhotoKey(folder, photo) {
  const file = photo.file ?? photo.project;
  return file ? localPhotoKey(file) : JSON.stringify(["library", folder, photo.id]);
}

function hasOpenedPhoto(folder, photo) {
  const key = openedPhotoPrefix + libraryPhotoKey(folder, photo);
  try { return openedThisTab.has(key) || localStorage.getItem(key) === "1"; }
  catch { return openedThisTab.has(key); }
}

function recordOpenedPhoto(file) {
  const key = openedPhotoPrefix + (libraryFileKeys.get(file) ?? localPhotoKey(file));
  openedThisTab.add(key);
  try { localStorage.setItem(key, "1"); }
  catch { /* Keep the record in this tab if browser storage is unavailable. */ }
}

async function readLibraryManifest() {
  const response = await fetch("./library/manifest");
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "無法讀取資料夾。");
  return result;
}

function syncBatchControls() {
  const busy = Boolean(album.batch);
  const count = album.selected.size;
  const mode = $("library-preset").value;
  const smart = mode === "smart-raw";
  const square = mode === "crop-square";
  $("library-selected").textContent = `已選 ${count} 張`;
  $("library-clear").disabled = busy || !count;
  $("library-preview").disabled = busy || album.loading || !count;
  $("library-preview").textContent = smart ? "分析 AI 建議" : square ? "預覽第一張" : "預覽預設";
  $("library-export").disabled = busy || album.loading || !count || (smart && !reviewedBatchReady());
  $("library-export").textContent = smart ? "套用 AI 建議並匯出" : square ? "裁切並匯出 1:1" : "批次匯出";
  $("library-browse").disabled = busy || album.loading;
  $("library-known").disabled = busy || album.loading;
  $("library-check-page").disabled = busy || !album.pageItems.some((photo) => !photo.projectOnly);
  $("library-check-results").disabled = busy || !album.matches.some(({ id, projectOnly }) => !projectOnly && !album.selected.has(id));
  $("library-preset").disabled = busy;
  $("library-format").disabled = busy;
  $("library-stop").hidden = !busy;
  $("library-stop").disabled = busy && album.batch.stop;
  $("library-close").disabled = busy;
  $("library-download-partial").hidden = !album.archive;
  $("library-download-partial").textContent = album.archive?.partial ? "下載已完成" : "下載 ZIP";
  for (const control of $("library-grid").querySelectorAll("button,input")) control.disabled = busy || album.loading;
  syncLibraryPlans();
}

function resetThumbs() {
  for (const url of album.objectUrls) URL.revokeObjectURL(url);
  album.objectUrls = [];
}

function cardFor(photo) {
  const card = document.createElement("article");
  card.className = "library-card";
  const label = document.createElement("label");
  const thumb = document.createElement("span");
  thumb.className = "library-thumb";
  const fallback = document.createElement("span");
  fallback.textContent = photo.projectOnly ? "編輯檔" : photo.raw ? "RAW" : photo.name.split(".").at(-1).toUpperCase();
  thumb.append(fallback);
  if (!photo.projectOnly && (!photo.file || !photo.raw)) {
    const image = document.createElement("img");
    image.alt = "";
    image.loading = "lazy";
    image.decoding = "async";
    image.setAttribute("aria-hidden", "true");
    image.onload = () => image.removeAttribute("aria-hidden");
    image.onerror = () => image.remove();
    if (photo.file) {
      image.src = URL.createObjectURL(photo.file);
      album.objectUrls.push(image.src);
    } else {
      image.src = `./library/thumbnail/${photo.id}`;
    }
    thumb.append(image);
  }
  if (!photo.projectOnly) {
    const check = document.createElement("input");
    check.type = "checkbox";
    check.checked = album.selected.has(photo.id);
    check.setAttribute("aria-label", `選取 ${photo.relativePath}`);
    check.onchange = () => {
      if (check.checked) album.selected.add(photo.id);
      else album.selected.delete(photo.id);
      syncBatchControls();
    };
    thumb.append(check);
  }
  const bottom = document.createElement("span");
  bottom.className = "library-card-bottom";
  const name = document.createElement("strong");
  name.textContent = photo.name;
  name.title = photo.relativePath;
  const opened = hasOpenedPhoto(album.title, photo);
  const action = photo.project ? "開專案" : opened ? "再開啟" : "開啟";
  const open = button(action, () => openLibraryPhoto(photo), `${action} ${photo.relativePath}`);
  if (photo.project) open.title = "開啟原圖、裁切、調色及遮色片";
  else if (opened) open.title = "這張照片已開啟過";
  bottom.append(name, open);
  label.append(thumb);
  card.append(label, bottom);
  return card;
}

function renderLibrary() {
  resetThumbs();
  const term = $("library-search").value.trim().toLocaleLowerCase();
  const type = $("library-filter").value;
  const unopened = $("library-unopened").checked;
  const matches = album.items.filter((photo) => {
    if ((type === "raw" && !photo.raw) || (type === "image" && photo.raw)) return false;
    if (unopened && hasOpenedPhoto(album.title, photo)) return false;
    return !term || photo.relativePath.toLocaleLowerCase().includes(term);
  });
  album.matches = matches;
  const pages = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
  album.page = Math.min(album.page, pages - 1);
  album.pageItems = matches.slice(album.page * PAGE_SIZE, (album.page + 1) * PAGE_SIZE);
  $("library-grid").replaceChildren(...album.pageItems.map(cardFor));
  $("library-empty").hidden = matches.length > 0;
  $("library-empty").textContent = album.title ? "這個篩選條件沒有照片。" : "開啟資料夾後即可選取照片。";
  $("library-page").textContent = matches.length ?
    `${matches.length} 張 · ${album.page + 1}/${pages} 頁` : "0 張";
  $("library-prev").disabled = album.page === 0;
  $("library-next").disabled = album.page + 1 >= pages;
  $("library-folder").textContent = album.title ? `${album.title} · ${album.items.length} 張照片` : "選擇照片資料夾";
  syncBatchControls();
}

function setAlbum(title, items) {
  album.title = title;
  album.items = items.sort((a, b) => a.relativePath.localeCompare(b.relativePath, "zh-Hant", { numeric: true, sensitivity: "base" }));
  album.selected.clear();
  album.page = 0;
  album.archive = null;
  album.plans.clear();
  $("library-progress").hidden = true;
  $("library-search").value = "";
  $("library-filter").value = album.items.some((photo) => photo.raw) && !album.items.some((photo) => photo.project) ? "raw" : "all";
  $("library-errors").hidden = true;
  $("library-styles").hidden = true;
  setLibraryStatus(album.items.some((photo) => photo.project) ? "按「開專案」可以繼續調整原色、裁切與遮色片。" :
    album.items.length ? "勾選照片後即可套用預設並批次匯出。" : "資料夾內沒有支援的照片格式。");
  renderLibrary();
}

async function openKnownAlbum() {
  if (album.loading || album.batch) return;
  album.loading = true;
  syncBatchControls();
  setLibraryStatus("正在讀取資料夾…");
  try {
    const result = await readLibraryManifest();
    setAlbum(result.name, result.items);
  } catch (error) {
    setLibraryStatus(error.message);
  } finally {
    album.loading = false;
    syncBatchControls();
  }
}

function selectedPhotos() {
  return album.items.filter(({ id }) => album.selected.has(id));
}

async function libraryPhotoFile(photo, folder = album.title) {
  if (photo.file) return photo.file;
  const response = await fetch(`./library/file/${photo.id}`);
  if (!response.ok) throw new Error("照片無法讀取，可能已移動。");
  const data = await response.arrayBuffer();
  const file = new File([data], photo.name, { type: response.headers.get("Content-Type") || "" });
  libraryFileKeys.set(file, libraryPhotoKey(folder, photo));
  return file;
}

function reloadLibraryPresets() {
  const select = $("library-preset");
  const value = select.value;
  const entries = [
    ["neutral", "標準"], ["smart-raw", "AI 智慧選風格"],
    ["crop-square", "只裁切 1:1（置中）"],
    ["current", "目前的全圖調整"],
    ...Object.entries(DEVELOP_PRESETS).map(([key, preset]) => [key, preset.name]),
    ...savedPresets.map((preset, index) => [`custom-${index}`, preset.name]),
  ];
  select.replaceChildren(...entries.map(([key, name]) => new Option(name, key)));
  if (entries.some(([key]) => key === value)) select.value = value;
}

function selectedPreset() {
  const select = $("library-preset");
  const value = select.value;
  let develop = freshDevelop();
  if (value === "current") develop = structuredClone(activeDevelop());
  if (Object.hasOwn(DEVELOP_PRESETS, value)) develop = readDevelop(DEVELOP_PRESETS[value]);
  if (value.startsWith("custom-")) develop = readDevelop(savedPresets[Number(value.slice(7))]?.develop);
  return { name: select.selectedOptions[0]?.textContent || "標準", develop, mode: value };
}

function centeredSquareCrop(source) {
  const { width, height } = source;
  const size = Math.min(width, height);
  const left = Math.floor((width - size) / 2);
  const top = Math.floor((height - size) / 2);
  return [left / width, top / height, (left + size) / width, (top + size) / height];
}

async function openLibraryPhoto(photo, preset = null) {
  if (album.loading || album.batch) return;
  album.loading = true;
  syncBatchControls();
  setLibraryStatus(`正在開啟 ${photo.name}…`);
  try {
    const opened = photo.project && !preset ? await openProject(photo.project, libraryPhotoKey(album.title, photo)) :
      await openPhoto(await libraryPhotoFile(photo));
    if (!opened) throw new Error($("status").textContent);
    if (preset?.suggestion) {
      libraryDialog.close();
      showPhotoSuggestion(preset.suggestion);
    } else if (preset?.mode === "crop-square") {
      libraryDialog.close();
      changePanel("crop");
      $("crop-ratio").value = "1";
      state.cropDraft = centeredSquareCrop(state.source);
      setCropView("after");
      setStatus("置中裁切預覽 · 批次匯出會對所有選取照片套用相同規則。");
    } else if (preset) {
      editImage(() => { state.global = preset.develop; }, `已預覽「${preset.name}」預設。`);
    } else if (!photo.project && !photo.raw) {
      setStatus("已開啟圖片。若要查看先前的調色與遮色片，請開啟對應的 .qingtone 編輯檔。");
    }
    setLibraryStatus("");
    if (libraryDialog.open) libraryDialog.close();
  } catch (error) {
    setLibraryStatus(error.message);
  } finally {
    album.loading = false;
    syncBatchControls();
  }
}

function safeArchiveName(value) {
  return value.replace(/[<>:"/\\|?*\u0000-\u001F]/g, "-").replace(/[. ]+$/g, "").slice(0, 90) || "照片";
}

function albumPlan(photo) {
  const result = album.plans.get(photo.id);
  return result?.prompt === savedGradePrompt ? result : null;
}

function reviewedBatchReady() {
  const plans = selectedPhotos().map(albumPlan);
  return plans.every(Boolean) && plans.some((plan) => plan.suggestion);
}

function syncLibraryPlans() {
  const details = $("library-plans");
  const results = $("library-preset").value === "smart-raw" ?
    selectedPhotos().map((photo) => ({ photo, plan: albumPlan(photo) })).filter(({ plan }) => plan) : [];
  details.hidden = !results.length;
  $("library-plan-summary").textContent = `查看 AI 建議 · ${results.filter(({ plan }) => plan.suggestion).length}/${album.selected.size} 張`;
  $("library-plan-list").replaceChildren(...results.map(({ photo, plan }) => {
    const item = document.createElement("li");
    if (plan.error) {
      item.textContent = `${photo.relativePath} · ${plan.error}`;
    } else {
      const suggestion = plan.suggestion;
      item.append(`${photo.relativePath} · ${suggestion.subjectName} · ${suggestion.styleName} `);
      const open = button("查看建議", () => openLibraryPhoto(photo, { suggestion }), `查看 ${photo.relativePath} 的 AI 建議`);
      open.disabled = Boolean(album.batch) || album.loading;
      item.append(open);
    }
    return item;
  }));
}

async function analyzeLibraryPlans() {
  if (album.batch || album.loading || !album.selected.size) return;
  const photos = selectedPhotos();
  const prompt = savedGradePrompt;
  const batch = { stop: false };
  const progress = $("library-progress");
  album.batch = batch;
  progress.value = 0;
  progress.max = photos.length;
  progress.hidden = false;
  $("library-errors").hidden = true;
  syncBatchControls();
  try {
    for (const [index, photo] of photos.entries()) {
      if (batch.stop) break;
      const label = `${index + 1}/${photos.length} · ${photo.name}`;
      let source;
      try {
        if (albumPlan(photo)?.suggestion) continue;
        setLibraryStatus(`${label} · 正在讀取照片…`);
        source = await decodePhotoSource(await libraryPhotoFile(photo));
        const suggestion = await analyzePhotoWorkflow(source, { prompt,
          onPhase: (phase) => setLibraryStatus(`${label} · ${phase}`),
        });
        album.plans.set(photo.id, { prompt, suggestion });
      } catch (error) {
        album.plans.set(photo.id, { prompt, error: error.message });
      } finally {
        source?.close?.();
        progress.value = index + 1;
      }
    }
    const done = photos.filter((photo) => albumPlan(photo)?.suggestion).length;
    const status = `已完成 ${done}/${photos.length} 張的建議。`;
    setLibraryStatus(reviewedBatchReady() ? `${status} 查看結果後可手動套用及匯出。` : status);
  } finally {
    album.batch = null;
    syncBatchControls();
    $("library-plans").open = true;
  }
}

function uniqueOutput(photo, ext, used) {
  const original = safeArchiveName(photo.name.replace(/\.[^.]+$/, ""));
  let name = `${original}-灰柴.${ext}`;
  let number = 2;
  while (used.has(name.toLowerCase())) name = `${original}-灰柴-${number++}.${ext}`;
  used.add(name.toLowerCase());
  return name;
}

function addBatchError(photo, error) {
  const line = document.createElement("li");
  line.textContent = `${photo.name}：${error.message}`;
  $("library-errors").append(line);
  $("library-errors").hidden = false;
}

function showBatchStyles(results) {
  const count = new Map();
  const lines = results.map(({ photo, sceneName, styleName }) => {
    count.set(styleName, (count.get(styleName) ?? 0) + 1);
    const line = document.createElement("li");
    line.textContent = `${photo.relativePath} · ${sceneName} → ${styleName}`;
    return line;
  });
  $("library-style-list").replaceChildren(...lines);
  $("library-styles-summary").textContent = Array.from(count, ([name, total]) => `${name} ${total} 張`).join(" · ");
  $("library-styles").hidden = !lines.length;
}

async function runLibraryBatch() {
  if (album.batch || album.loading || !album.selected.size) return;
  const files = selectedPhotos();
  const preset = selectedPreset();
  const smart = preset.mode === "smart-raw";
  if (smart && !reviewedBatchReady()) return;
  const reviewed = smart ? new Map(files.map((photo) => [photo.id, albumPlan(photo)])) : null;
  const format = $("library-format").value;
  const ext = format === "png" ? "png" : "jpg";
  const batch = { stop: false };
  album.batch = batch;
  album.archive = null;
  const progress = $("library-progress");
  progress.value = 0;
  progress.max = files.length;
  progress.hidden = false;
  $("library-errors").hidden = true;
  $("library-errors").replaceChildren();
  $("library-styles").hidden = true;
  $("library-styles").open = false;
  syncBatchControls();
  let failed = 0;
  const exports = [];
  const styles = [];
  const names = new Set();
  try {
    for (const [index, photo] of files.entries()) {
      if (batch.stop) break;
      setLibraryStatus(`正在套用「${preset.name}」 · ${index + 1}/${files.length} · ${photo.name}`);
      let source;
      try {
        const plan = reviewed?.get(photo.id);
        if (plan?.error) throw new Error(plan.error);
        source = await decodePhotoSource(await libraryPhotoFile(photo));
        const applied = plan?.suggestion ?? { develop: preset.develop, regions: [] };
        const masks = applied.regions.map((region, index) => gradeMask(region, index + 1));
        const crop = preset.mode === "crop-square" ? centeredSquareCrop(source) : applied.composition?.crop;
        const { blob } = await renderPhotoBlob(source, { global: applied.develop, masks, format, crop });
        exports.push({ filename: uniqueOutput(photo, ext, names), blob });
        if (applied.styleName) styles.push({ photo, sceneName: applied.sceneName, styleName: applied.styleName });
      } catch (error) {
        failed++;
        addBatchError(photo, error);
      } finally {
        source?.close?.();
        progress.value = index + 1;
      }
    }
    if (!exports.length) {
      setLibraryStatus(batch.stop ? "批次已停止，沒有完成的照片。" : "沒有照片成功匯出。");
      return;
    }
    setLibraryStatus(`已處理 ${exports.length} 張，正在建立 ZIP…`);
    const blob = await makePhotoZip(exports);
    const partial = batch.stop || failed > 0;
    album.archive = { blob, partial, name: `${safeArchiveName(album.title)}-${safeArchiveName(preset.name)}-${exports.length}張.zip` };
    if (styles.length) showBatchStyles(styles);
    const note = failed ? `，${failed} 張失敗` : batch.stop ? "，其餘項目已停止" : "";
    setLibraryStatus(`已完成 ${exports.length} 張 ${ext.toUpperCase()}${note}。ZIP 可下載。`);
  } catch (error) {
    setLibraryStatus(`無法建立 ZIP：${error.message}`);
  } finally {
    album.batch = null;
    syncBatchControls();
  }
}

$("open-library").onclick = () => {
  reloadLibraryPresets();
  libraryDialog.showModal();
  renderLibrary();
};
$("library-close").onclick = () => libraryDialog.close();
libraryDialog.addEventListener("cancel", (event) => { if (album.batch) event.preventDefault(); });
$("library-known").onclick = openKnownAlbum;
$("library-browse").onclick = () => $("library-directory").click();

function localEntryPath(relativePath) {
  const parts = relativePath.replaceAll("\\", "/").toLowerCase().split("/");
  const stem = parts.pop().replace(/\.[^.]+$/, "");
  return { folder: parts.join("/"), stem };
}

function localPhotos(files) {
  const photos = [], projects = [];
  for (const [index, file] of Array.from(files).entries()) {
    const raw = isRawName(file.name);
    const entry = { id: `file-${index}`, name: file.name, relativePath: file.webkitRelativePath || file.name };
    if (projectSuffix.test(file.name)) {
      projects.push({ ...entry, project: file, projectOnly: true });
    } else if (raw || photoSuffix.test(file.name)) {
      photos.push({ ...entry, raw, file });
    }
  }
  const pairedProjects = new Set();
  const pair = (photoFolder) => {
    const candidates = new Map();
    for (const photo of photos) {
      if (photo.raw || photo.project) continue;
      const { folder, stem } = localEntryPath(photo.relativePath);
      const key = `${folder}/${stem}`;
      if (!candidates.has(key)) candidates.set(key, []);
      candidates.get(key).push(photo);
    }
    const matches = new Map();
    for (const project of projects) {
      if (pairedProjects.has(project)) continue;
      const { folder, stem } = localEntryPath(project.relativePath);
      const target = photoFolder(folder);
      if (target === null) continue;
      const [photo, second] = candidates.get(`${target}/${stem}`) ?? [];
      if (!photo || second) continue;
      if (!matches.has(photo)) matches.set(photo, []);
      matches.get(photo).push(project);
    }
    for (const [photo, [project, second]] of matches) {
      if (second) continue;
      photo.project = project.project;
      pairedProjects.add(project);
    }
  };
  pair((folder) => folder);
  pair((folder) => /(^|\/)projects$/.test(folder) ? folder.replace(/projects$/, "jpg") : null);
  return [...photos, ...projects.filter((project) => !pairedProjects.has(project))];
}

function openDroppedPhotos(files) {
  const photos = localPhotos(files);
  if (!photos.length || album.loading || album.batch || state.busy) return false;
  if (photos.length === 1 && photos[0].project) {
    const [photo] = photos;
    openProject(photo.project, libraryPhotoKey("", photo));
    return true;
  }
  if (photos.length < 2) return false;
  reloadLibraryPresets();
  const allRaw = photos.every(({ raw }) => raw);
  $("library-preset").value = allRaw ? "smart-raw" : "neutral";
  setAlbum("拖入的照片", photos);
  if (!allRaw) $("library-filter").value = "all";
  for (const { id, projectOnly } of photos) if (!projectOnly) album.selected.add(id);
  renderLibrary();
  if (!libraryDialog.open) libraryDialog.showModal();
  return true;
}

$("library-directory").onchange = (event) => {
  const first = event.target.files[0];
  if (!first) return;
  const title = first.webkitRelativePath?.split("/")[0] || "選取的資料夾";
  const photos = localPhotos(event.target.files);
  event.target.value = "";
  setAlbum(title, photos);
};
$("library-unopened").onchange = $("library-filter").onchange = $("library-search").oninput = () => { album.page = 0; renderLibrary(); };
window.addEventListener("storage", (event) => {
  if (event.key?.startsWith(openedPhotoPrefix) && libraryDialog.open && !album.batch) renderLibrary();
});
$("library-preset").onchange = syncBatchControls;
$("library-prev").onclick = () => { album.page--; renderLibrary(); };
$("library-next").onclick = () => { album.page++; renderLibrary(); };
$("library-check-page").onclick = () => {
  for (const photo of album.pageItems) if (!photo.projectOnly) album.selected.add(photo.id);
  renderLibrary();
};
$("library-check-results").onclick = () => {
  for (const photo of album.matches) if (!photo.projectOnly) album.selected.add(photo.id);
  renderLibrary();
};
$("library-clear").onclick = () => { album.selected.clear(); renderLibrary(); };
$("library-preview").onclick = () => {
  if ($("library-preset").value === "smart-raw") return analyzeLibraryPlans();
  const photo = selectedPhotos()[0];
  if (photo) openLibraryPhoto(photo, selectedPreset());
};
$("library-export").onclick = runLibraryBatch;
$("library-stop").onclick = () => {
  if (!album.batch) return;
  album.batch.stop = true;
  syncBatchControls();
  setLibraryStatus("目前這張完成後停止。");
};
$("library-download-partial").onclick = () => {
  if (album.archive) saveDownload(album.archive.blob, album.archive.name);
};

if (location.protocol !== "file:") {
  fetch("./library/status").then(async (response) => {
    if (!response.ok) return;
    const status = await response.json();
    if (!status.ready) return;
    album.known = status.name;
    $("library-known").textContent = status.name.includes("北海道") ? "開啟北海道" : `開啟 ${status.name}`;
    $("library-known").hidden = false;
  }).catch(() => {});
}
