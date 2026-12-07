import { randomUUID, timingSafeEqual } from "node:crypto";
import { localControlToken } from "./control-auth.mjs";

async function readCommand(request) {
  if (request.headers["content-type"] !== "application/json") throw new Error("需要 JSON 指令。");
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 8_192) throw new Error("指令過長。");
    chunks.push(chunk);
  }
  const value = JSON.parse(Buffer.concat(chunks));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("無效指令。");
  return value;
}

const uuid = /^[0-9a-f-]{36}$/;
const actions = new Set(["status", "open", "analyze", "preview", "apply", "disable"]);

export async function createLiveControl(port, json) {
  const secret = Buffer.from(`Bearer ${await localControlToken(port, true)}`);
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
      const { action, photo, mode } = await readCommand(request);
      if (!actions.has(action) || (action === "open" && !/^[0-9a-f]{24}$/.test(photo ?? "")) ||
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
        if (!response.destroyed) json(response, status, result);
      };
      const timer = setTimeout(() => complete(504, { error: "等待工作室分頁回覆逾時。" }), 150_000);
      tab.pending = { id, complete };
      tab.response.write(`event: command\ndata: ${JSON.stringify({ id, action, photo, mode })}\n\n`);
    } catch (error) {
      json(response, 400, { error: error.message });
    }
  };
}
