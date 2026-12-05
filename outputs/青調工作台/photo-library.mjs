import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, extname, isAbsolute, join, relative, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = process.env.PHOTO_STUDIO_LIBRARY;
const python = process.env.PHOTO_STUDIO_PYTHON || "python";
const run = promisify(execFile);
const rawWorker = fileURLToPath(new URL("./thumbnail_raw.py", import.meta.url));
const aiRequire = createRequire(new URL("../../work/qingtone-ai/package.json", import.meta.url));
const rawExtensions = new Set("3fr arw cr2 cr3 crw dng erf iiq kdc mef mos mrw nef nrw orf pef raf raw rw2 rwl sr2 srf srw x3f".split(" "));
const images = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", avif: "image/avif" };
let catalog = null;
const cachedThumbnails = new Map();
const thumbQueue = [];
let activeThumbnails = 0;

function json(response, status, value) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
    "Cross-Origin-Resource-Policy": "same-origin", "X-Content-Type-Options": "nosniff",
  }).end(JSON.stringify(value));
}

function inside(directory, path) {
  const rel = relative(directory, path);
  return rel && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

async function scanCatalog() {
  const folder = await realpath(root);
  const map = new Map();
  async function scan(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        const actual = await realpath(path);
        if (inside(folder, actual)) await scan(actual);
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = extname(entry.name).slice(1).toLowerCase();
      const raw = rawExtensions.has(ext);
      if (!raw && !images[ext]) continue;
      const relativePath = relative(folder, path).split(sep).join("/");
      const id = createHash("sha256").update(relativePath).digest("hex").slice(0, 24);
      map.set(id, { id, name: entry.name, relativePath, raw, ext, path });
    }
  }
  await scan(folder);
  return { folder, map };
}

function getCatalog(refresh = false) {
  if (!catalog || refresh) {
    const pending = scanCatalog();
    catalog = pending;
    pending.catch(() => { if (catalog === pending) catalog = null; });
  }
  return catalog;
}

function dispatchThumbnails() {
  while (activeThumbnails < 3 && thumbQueue.length) {
    const next = thumbQueue.shift();
    activeThumbnails++;
    next.run().then(next.resolve, next.reject).finally(() => {
      activeThumbnails--;
      dispatchThumbnails();
    });
  }
}

function getThumbnail(photo, path, info) {
  const key = `${photo.id}:${info.mtimeMs}:${info.size}`;
  if (cachedThumbnails.has(key)) return cachedThumbnails.get(key);
  const thumbnail = new Promise((resolve, reject) => {
    thumbQueue.push({
      resolve, reject,
      run: async () => {
        if (photo.raw) {
          const result = await run(python, [rawWorker, path], {
            windowsHide: true, timeout: 12_000, encoding: "buffer", maxBuffer: 800_000,
          });
          return result.stdout;
        }
        const sharp = aiRequire("sharp");
        return sharp(path, { limitInputPixels: 90_000_000 }).autoOrient()
          .resize(320, 320, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
      },
    });
    dispatchThumbnails();
  });
  cachedThumbnails.set(key, thumbnail);
  if (cachedThumbnails.size > 128) cachedThumbnails.delete(cachedThumbnails.keys().next().value);
  thumbnail.catch(() => cachedThumbnails.delete(key));
  return thumbnail;
}

export async function handlePhotoLibrary(request, response, url) {
  if (request.method !== "GET" || (request.headers["sec-fetch-site"] &&
    !["same-origin", "none"].includes(request.headers["sec-fetch-site"]))) {
    json(response, 403, { error: "請從本機工作台開啟照片庫。" });
    return;
  }
  if (url.pathname === "/library/status") {
    json(response, 200, { ready: Boolean(root), name: root ? basename(root) : "" });
    return;
  }
  if (!root) { json(response, 404, { error: "這個工作台未指定常用資料夾。" }); return; }
  try {
    const current = await getCatalog(url.pathname === "/library/manifest");
    if (url.pathname === "/library/manifest") {
      json(response, 200, {
        name: basename(current.folder),
        items: Array.from(current.map.values(), ({ id, name, relativePath, raw }) => ({ id, name, relativePath, raw })),
      });
      return;
    }
    const match = /^\/library\/(file|thumbnail)\/([a-f0-9]{24})$/.exec(url.pathname);
    const photo = match && current.map.get(match[2]);
    if (!photo) { json(response, 404, { error: "找不到這張照片。" }); return; }
    const path = await realpath(photo.path);
    if (!inside(current.folder, path)) { json(response, 403, { error: "照片已移出資料夾。" }); return; }
    const info = await stat(path);
    if (!info.isFile()) { json(response, 404, { error: "找不到照片檔案。" }); return; }
    if (match[1] === "thumbnail") {
      const image = await getThumbnail(photo, path, info);
      response.writeHead(200, {
        "Content-Type": "image/jpeg", "Content-Length": image.length,
        "Cache-Control": "private, max-age=60", "Cross-Origin-Resource-Policy": "same-origin",
      }).end(image);
      return;
    }
    response.writeHead(200, {
      "Content-Type": photo.raw ? "application/octet-stream" : images[photo.ext],
      "Content-Length": info.size, "Cache-Control": "no-store", "Cross-Origin-Resource-Policy": "same-origin",
    });
    await pipeline(createReadStream(path), response);
  } catch {
    if (!response.headersSent && !response.destroyed) json(response, 404, { error: "無法讀取這個資料夾或照片。" });
  }
}
