import { parseArgs } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { localControlToken } from "./control-auth.mjs";

const help = `灰柴照片工作室 CLI
用法：node cli.mjs [--port 4177] [--session ID] <指令>
  sessions              列出已連線分頁
  list [檔名]            列出本機照片庫的照片 ID
  open ID               在目前分頁開啟照片
  status                查看目前照片與建議
  analyze               依序分析主體、構圖、調色與遮色片
  preview               在同一分頁開啟分割預覽
  review --ratio 16:9   一次分析、裁切和分割預覽。可選 --photo ID 先開啟照片
  review --next-raw --ratio 16:9
                        從本機照片庫開啟一張未開啟的 RAW 再預覽
  apply [all|grade]     手動套用全部建議，或只套用調色
  disable               關閉已套用的 AI 調色
`;

async function liveRequest(url, options, waitForSession) {
  const deadline = performance.now() + 2200;
  while (true) {
    const response = await fetch(url, options);
    const result = await response.json();
    const unattached = result.error === "請先開啟工作室並啟用即時 CLI。" ||
      (waitForSession && result.error === "有多個工作室分頁，請指定 --session。");
    // These responses mean no tab received the command. A lost reply must not run it a second time.
    if (options.method === "POST" && response.status === 409 && unattached && performance.now() < deadline) {
      await delay(180);
      continue;
    }
    if (!response.ok) throw new Error(result.error || `工作室回應 ${response.status}`);
    return result;
  }
}

try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    port: { type: "string" }, session: { type: "string" }, ratio: { type: "string" },
    photo: { type: "string" }, "next-raw": { type: "boolean" }, help: { type: "boolean" },
  } });
  const [action, argument] = positionals;
  const port = Number(values.port ?? process.env.PHOTO_STUDIO_PORT ?? 4177);
  if (values.help || !action) console.log(help);
  else {
    const started = performance.now();
    if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("連接埠無效。");
    if (action === "review" && (!values.ratio || (values.photo && !/^[0-9a-f]{24}$/.test(values.photo)))) {
      throw new Error("請指定裁切比例，例如 review --ratio 16:9。照片 ID 可用 list 查詢。");
    }
    if (values["next-raw"] && (action !== "review" || values.photo)) {
      throw new Error("只有 review 可使用 --next-raw，且不能同時指定 --photo。");
    }
    const token = await localControlToken(port).catch((error) => {
      if (error.code === "ENOENT") throw new Error("請先以 PHOTO_STUDIO_CONTROL=1 啟動工作室。");
      throw error;
    });
    const base = `http://127.0.0.1:${port}`;
    const headers = { Authorization: `Bearer ${token}` };
    const query = values.session ? "?" + new URLSearchParams({ session: values.session }) : "";
    const path = action === "list" ? "/library/manifest" : action === "sessions" ? "/control/sessions" : `/control/command${query}`;
    const options = { headers, signal: AbortSignal.timeout(155_000) };
    if (!["list", "sessions"].includes(action)) {
      options.method = "POST";
      headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(action === "review" ?
        { action: "preview", photo: values["next-raw"] ? "next-unopened-raw" : values.photo, mode: `review:${values.ratio}` } :
        { action, photo: argument, mode: action === "apply" ? argument ?? "all" : undefined });
    }
    const result = await liveRequest(base + path, options, Boolean(values.session));
    if (action === "review" && !result.result?.review) throw new Error("請重新整理工作室分頁以載入新版 review 指令。");
    const filter = argument?.toLowerCase() ?? "";
    console.log(JSON.stringify(action === "list" ? result.items.filter(({ relativePath }) =>
      relativePath.toLowerCase().includes(filter)) : action === "review" ?
      { ...result.result, elapsedMs: Math.round(performance.now() - started) } : result.result ?? result, null, 2));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
