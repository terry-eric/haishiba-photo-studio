import {finishRequest} from './engine.mjs';
import {qualityRequest} from './quality.mjs';
import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { estimateDepth, segmentGrade, segmentPhoto, segmentationStatus } from "./segmentation.mjs";
import { classifySceneStyle, sceneStyleReady } from "./scene-style.mjs";
import { handleRaw } from "./raw-decode.mjs";
import { handlePhotoLibrary } from "./photo-library.mjs";
import { createLiveControl } from "./control-server.mjs";


const host = "127.0.0.1";

const MAX_PHOTO_BYTES = 48 * 1024 * 1024;
const knownScenes = new Set(["snow", "water", "portrait", "garden", "warm", "neutral"]);
let segmenting = false;
const assets = new Map([
  ["/quality.css", ["quality.css","text/css; charset=utf-8"]],
  ["/quality.js", ["quality.js","text/javascript; charset=utf-8"]],
  ["/finish.css", ["finish.css","text/css; charset=utf-8"]],
  ["/focus.css", ["focus.css","text/css; charset=utf-8"]],
  ["/focus.js", ["focus.js","text/javascript; charset=utf-8"]],
  ["/panel.js", ["panel.js","text/javascript; charset=utf-8"]],
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/studio.css", ["studio.css", "text/css; charset=utf-8"]],
  ["/library.css", ["library.css", "text/css; charset=utf-8"]],
  ["/develop.js", ["develop.js", "text/javascript; charset=utf-8"]],
  ["/render.js", ["render.js", "text/javascript; charset=utf-8"]],
  ["/studio.js", ["studio.js", "text/javascript; charset=utf-8"]],
  ["/workspace-controls.js", ["workspace-controls.js", "text/javascript; charset=utf-8"]],
  ["/selection-workflow.js", ["selection-workflow.js", "text/javascript; charset=utf-8"]],
  ["/crop-suggestion.js", ["crop-suggestion.js", "text/javascript; charset=utf-8"]],
  ["/ai-controls.js", ["ai-controls.js", "text/javascript; charset=utf-8"]],
  ["/SegFormer-LICENSE.txt", ["SegFormer-LICENSE.txt", "text/plain; charset=utf-8"]],
  ["/raw-photo.js", ["raw-photo.js", "text/javascript; charset=utf-8"]],
  ["/library.js", ["library.js", "text/javascript; charset=utf-8"]],
  ["/edit-plan.js", ["edit-plan.js", "text/javascript; charset=utf-8"]],
  ["/range-engine.js", ["range-engine.js", "text/javascript; charset=utf-8"]],
  ["/range-panel.js", ["range-panel.js", "text/javascript; charset=utf-8"]],
  ["/range-panel.css", ["range-panel.css", "text/css; charset=utf-8"]],
  ["/live-control.js", ["live-control.js", "text/javascript; charset=utf-8"]],
  ["/zip.js", ["zip.js", "text/javascript; charset=utf-8"]],
]);
for (const file of ["SKILL.md", "LICENSE", "references/composition-theory.md", "references/color-theory.md",
  "references/ml-models.md", "references/analysis-scripts.md"]) {
  const path = `third_party/photo-composition-critic/${file}`;
  assets.set(`/${path}`, [path, "text/plain; charset=utf-8"]);
}


function json(response, status, body) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Cross-Origin-Resource-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
  }).end(JSON.stringify(body));
}



async function handleSegmentation(request, response, url) {
  const path = url.pathname;
  if (path === "/ai/status" && request.method === "GET") {
    json(response, 200, { ...await segmentationStatus(), style: await sceneStyleReady() });
    return;
  }
  if (request.method !== "POST" || !["/ai/sky", "/ai/subject", "/ai/style", "/ai/grade", "/ai/depth"].includes(path)) {
    json(response, 404, { error: "找不到指定的 AI 工具。" });
    return;
  }
  if (request.headers.origin !== `http://${request.headers.host}`) {
    json(response, 403, { error: "請從這個本機工作台操作 AI 工具。" });
    return;
  }
  const kind = path.slice(4);
  const previewOnly = kind === "style" || kind === "grade" || kind === "depth";
  const maxBytes = previewOnly ? 8 * 1024 * 1024 : MAX_PHOTO_BYTES;
  const size = Number(request.headers["content-length"]);
  const sizeError = previewOnly ? "照片分析支援 8 MB 以內的預覽圖。" : "AI 遮色片支援 48 MB 以內的照片。";
  if (size > maxBytes) {
    json(response, 413, { error: sizeError });
    return;
  }
  if (segmenting) {
    json(response, 409, { error: "正在分析另一張照片，請稍後再試。" });
    return;
  }
  segmenting = true;
  try {
    const models = previewOnly ? { ...await segmentationStatus(), style: await sceneStyleReady() } : await segmentationStatus();
    const ready = kind === "grade" ? models.sky || models.saliency : models[kind];
    if (!ready) {
      json(response, 503, { error: "本機 AI 模型尚未就緒。" });
      return;
    }
    const chunks = [];
    let bytes = 0;
    for await (const chunk of request) {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        json(response, 413, { error: sizeError });
        return;
      }
      chunks.push(chunk);
    }
    if (!bytes) { json(response, 400, { error: "請先選一張照片。" }); return; }
    const photo = Buffer.concat(chunks, bytes);
    if (kind === "depth") {
      json(response, 200, await estimateDepth(photo));
    } else if (kind === "grade") {
      const hint = url.searchParams.get("scene");
      const { scene } = knownScenes.has(hint) ? { scene: hint } : models.style ? await classifySceneStyle(photo).catch((error) => {
        console.error("Scene classification failed:", error.message);
        return { scene: "unavailable" };
      }) : { scene: "unavailable" };
      json(response, 200, { scene, ...await segmentGrade(photo, scene, models) });
    } else {
      json(response, 200, kind === "style" ? await classifySceneStyle(photo) :
        await segmentPhoto(kind, photo, { ...models, editable:url.searchParams.get("editable")==="1",
          semanticFirst: url.searchParams.get("strategy") === "semantic", target: url.searchParams.get("target") }));
    }
  } catch (error) {
    console.error("Segmentation failed:", error.message);
    if (!response.headersSent) json(response, 500, { error: "本機模型無法完成這張照片的分析。" });
  } finally {
    segmenting = false;
  }
}

export async function createStudioServer({ port, sample = null, job = null }) {
 const liveControl = job || process.env.PHOTO_STUDIO_CONTROL === "1" ? await createLiveControl(port, json, job) : null;
 const server = createServer(async (request, response) => {
  const actual = server.address().port;
  const allowedHosts = [`${host}:${actual}`, `localhost:${actual}`];
  if (!allowedHosts.includes(request.headers.host)) {
    response.writeHead(400).end();
    return;
  }
  const url = new URL(request.url, `http://${host}:${port}`);
  const path = url.pathname;
  if (path === "/quality/check") { await qualityRequest(request,response,url); return; }
  if (path.startsWith("/finish/")) { await finishRequest(request,response,path); return; }
  if (path === "/studio/status" && request.method === "GET") {
    json(response, 200, { app: "haishiba-photo-studio" });
    return;
  }
  if (path.startsWith("/control/")) {
    if (liveControl) await liveControl(request, response, url);
    else json(response, 404, { error: "即時 CLI 未啟用。" });
    return;
  }
  if (path.startsWith("/ai/")) { await handleSegmentation(request, response, url); return; }
  if (path.startsWith("/raw/")) { await handleRaw(request, response, path); return; }
  if (job && path.startsWith("/library/")) return json(response, 404, {});
  if (path.startsWith("/library/")) { await handlePhotoLibrary(request, response, url); return; }
  if (!["GET", "HEAD"].includes(request.method)) { response.writeHead(405).end(); return; }
  const asset = assets.get(path);
  if (!asset && !(path === "/sample.jpg" && sample)) {
    response.writeHead(404).end();
    return;
  }
  const file = asset ? fileURLToPath(new URL(asset[0], import.meta.url)) : sample;
  try {
    const info = await stat(file);
    if (!info.isFile()) throw new Error("Expected a file");
    response.writeHead(200, {
      "Content-Type": asset?.[1] ?? "image/jpeg",
      "Content-Length": info.size,
      "Cache-Control": "no-store",
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'self'; img-src 'self' blob:; style-src 'self' 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    });
    if (request.method === "HEAD") response.end();
    else createReadStream(file).on("error", () => response.destroy()).pipe(response);
  } catch {
    response.writeHead(404).end();
  }
});
 return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[3] ?? process.env.PHOTO_STUDIO_PORT ?? 4177);
  const server = await createStudioServer({ port, sample: process.argv[2] ? resolve(process.argv[2]) : null });
  server.on("error", error => { console.error(error.message); process.exitCode = 1; });
  server.listen(port, host, () => console.log(`Local: http://localhost:${port}/`));
}
