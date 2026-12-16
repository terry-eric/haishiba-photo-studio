import { createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { localControlToken } from "./control-auth.mjs";

async function readCommand(request, limit = 65_536) {
  if (request.headers["content-type"] !== "application/json") throw new Error("需要 JSON 指令。");
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new Error("指令過長。");
    chunks.push(chunk);
  }
  const value = JSON.parse(Buffer.concat(chunks));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("無效指令。");
  return value;
}

const uuid = /^[0-9a-f-]{36}$/;
const actions = new Set(["status", "open", "analyze", "preview", "apply", "disable", "inspect", "draft", "commit", "discard", "export"]);

export async function createLiveControl(port, json, privateJob = null) {
  const secret = Buffer.from(`Bearer ${privateJob?.token ?? await localControlToken(port, true)}`);
  const tabs = new Map();
  return async function control(request, response, url) {
    const session = url.searchParams.get("session");
    const sameOrigin = request.headers["sec-fetch-site"] === "same-origin" &&
      (!request.headers.origin || request.headers.origin === `http://${request.headers.host}`);
    const route = `${request.method} ${url.pathname}`;
    if (route === "GET /control/available") {
      return json(response, sameOrigin ? 200 : 403, { enabled: sameOrigin });
    }
    if (route === "GET /control/events" && sameOrigin && uuid.test(session ?? "")) {
      if (privateJob && privateJob.session !== session) return json(response, 403, {});
      const duplicate = tabs.has(session);
      if (!duplicate && tabs.size >= 8) return json(response, 409, { error: "已連線的工作室分頁過多。" });
      response.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
        "Cross-Origin-Resource-Policy": "same-origin",
      });
      if (duplicate) {
        response.end("event: duplicate-session\ndata: {}\n\n");
        return;
      }
      response.flushHeaders();
      const tab = { response, pending: null };
      tabs.set(session, tab);
      response.write("event: ready\ndata: {}\n\n");
      const keepAlive = setInterval(() => response.write(": keepalive\n\n"), 20_000);
      response.on("close", () => {
        clearInterval(keepAlive);
        tabs.delete(session);
        tab.pending?.complete(409, { error: "工作室分頁已關閉。" });
      });
      return;
    }
    if (route === "GET /control/input" && sameOrigin && privateJob && session === privateJob.session) {
      response.writeHead(200, { "Content-Type": "application/octet-stream", "Cache-Control": "no-store" });
      await pipeline(createReadStream(privateJob.input), response).catch(() => response.destroy());
      return;
    }
    // Relay only the requested export to the waiting authenticated CLI. The tab never selects a filesystem path.
    if (route === "POST /control/output" && sameOrigin) {
      const pending = tabs.get(session)?.pending;
      if (!pending?.send || pending.id !== url.searchParams.get("id")) return json(response, 404, {});
      const size = Number(request.headers["content-length"]);
      if (!Number.isSafeInteger(size) || size <= 0 || size > 300_000_000) return json(response, 413, {});
      const send = pending.send;
      pending.send = null;
      try { await send(request, size); return json(response, 200, { ok: true }); }
      catch { return json(response, 409, { error: "傳輸中斷。" }); }
    }
    if (route === "POST /control/result" && sameOrigin && uuid.test(session ?? "")) {
      try {
        const { id, result, error } = await readCommand(request);
        const job = tabs.get(session)?.pending;
        if (!job || job.id !== id) return json(response, 404, { error: "指令已結束。" });
        job.complete(error ? 409 : 200, error ? { error: String(error).slice(0, 250) } : { result });
        return json(response, 200, { ok: true });
      } catch (error) {
        return json(response, 400, { error: error.message });
      }
    }

    const supplied = Buffer.from(request.headers.authorization ?? "");
    if (supplied.length !== secret.length || !timingSafeEqual(supplied, secret)) {
      return json(response, 403, { error: "CLI 驗證失敗。" });
    }
    if (route === "GET /control/sessions") return json(response, 200, { sessions: [...tabs.keys()] });
    if (route !== "POST /control/command") return json(response, 404, { error: "找不到 CLI 指令。" });
    try {
      const { action, photo, mode } = await readCommand(request, 24 * 1024 * 1024);
      if (action === "job-open" && !privateJob) return json(response, 403, {});
      if ((!actions.has(action) && action !== "job-open") || (action === "open" && !/^[0-9a-f]{24}$/.test(photo ?? "")) ||
        (action === "apply" && !["all", "grade"].includes(mode))) {
        return json(response, 400, { error: "無效指令或參數。" });
      }
      const tab = session ? tabs.get(session) : tabs.size === 1 ? tabs.values().next().value : null;
      if (!tab) return json(response, 409, { error: tabs.size ?
        "有多個工作室分頁，請指定 --session。" : "請先開啟工作室並啟用即時 CLI。" });
      if (tab.pending) return json(response, 409, { error: "該分頁正在執行另一個 CLI 指令。" });
      const id = randomUUID();
      const complete = (status, result) => {
        clearTimeout(timer);
        tab.pending = null;
        if (!response.destroyed && !response.headersSent) json(response, status, result);
      };
      const timer = setTimeout(() => complete(504, { error: "等待工作室分頁回覆逾時。" }), 150_000);
      tab.pending = { id, complete };
      if (action === "export") tab.pending.send = async (input, size) => {
        clearTimeout(timer);
        response.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": size, "Cache-Control": "no-store" });
        try { await pipeline(input, response); }
        finally { if (tab.pending?.id === id) tab.pending = null; }
      };
      tab.response.write(`event: command\ndata: ${JSON.stringify({ id, action, photo, mode })}\n\n`);
    } catch (error) {
      json(response, 400, { error: error.message });
    }
  };
}
