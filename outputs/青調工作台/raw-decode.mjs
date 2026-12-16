import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { access, mkdtemp, rmdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const runtime = fileURLToPath(new URL("../../work/qingtone-raw/", import.meta.url));
const worker = fileURLToPath(new URL("./decode_raw.py", import.meta.url));
const python = process.env.PHOTO_STUDIO_PYTHON || "python";
const MAX_RAW_BYTES = 150 * 1024 * 1024;
let decoding = false;

function json(response, status, value) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Cross-Origin-Resource-Policy": "same-origin",
  }).end(JSON.stringify(value));
}

async function available() {
  try {
    await access(join(runtime, "rawpy"));
    return true;
  } catch {
    return false;
  }
}

function runDecoder(bytes, destination, includePreview, protect) {
  return new Promise((resolve, reject) => {
    const args = [worker, destination];
    if (includePreview) args.push("--camera-preview");
    if (protect) args.push("--protect");
    const child = spawn(python, args, {
      stdio: ["pipe", "ignore", "pipe"],
      windowsHide: true,
      env: { ...process.env, PYTHONUTF8: "1", PYTHONNOUSERSITE: "1", OMP_NUM_THREADS: "6" },
    });
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, 90_000);
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-2000); });
    child.stdin.on("error", () => { /* The close handler reports a decoder that exits early. */ });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) { resolve(); return; }
      if (code === 2) { reject(new Error(stderr.trim() || "無法解碼 RAW。")); return; }
      if (timedOut) { reject(new Error("RAW 解碼逾時。")); return; }
      if (stderr) console.error("RAW decoder:", stderr.trim());
      reject(new Error("本機 RAW 解碼器無法完成這張照片。"));
    });
    child.stdin.end(bytes);
  });
}

export async function handleRaw(request, response, path) {
  if (path === "/raw/status" && request.method === "GET") {
    json(response, 200, { ready: await available() });
    return;
  }
  if (path !== "/raw/decode" || request.method !== "POST") {
    json(response, 404, { error: "找不到 RAW 解碼工具。" });
    return;
  }
  if (request.headers.origin !== `http://${request.headers.host}`) {
    json(response, 403, { error: "請在本機工作台開啟 RAW 檔。" });
    return;
  }
  if (Number(request.headers["content-length"]) > MAX_RAW_BYTES) {
    json(response, 413, { error: "目前可開啟 150 MB 以內的 RAW 檔。" });
    return;
  }
  if (decoding) { json(response, 409, { error: "正在解碼另一張 RAW 照片。" }); return; }
  decoding = true;
  let scratch;
  let pixels;
  try {
    if (!(await available())) { json(response, 503, { error: "本機 RAW 解碼器尚未就緒。" }); return; }
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > MAX_RAW_BYTES) { json(response, 413, { error: "RAW 檔超過 150 MB。" }); return; }
      chunks.push(chunk);
    }
    if (!size) { json(response, 400, { error: "照片檔案是空的。" }); return; }
    scratch = await mkdtemp(join(runtime, "decode-"));
    pixels = join(scratch, "linear.rgb");
    await runDecoder(Buffer.concat(chunks, size), pixels, request.headers["x-qingtone-raw-preview"] === "1", request.headers["x-raw-protect"] === "1");
    const info = await stat(pixels);
    response.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Length": info.size,
      "Cache-Control": "no-store",
      "Cross-Origin-Resource-Policy": "same-origin",
    });
    await pipeline(createReadStream(pixels), response);
  } catch (error) {
    if (!response.headersSent && !response.destroyed) json(response, 422, { error: error.message });
  } finally {
    if (pixels) await unlink(pixels).catch(() => {});
    if (scratch) await rmdir(scratch).catch(() => {});
    decoding = false;
  }
}
