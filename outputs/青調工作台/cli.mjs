import { parseArgs } from "node:util";
import { localControlToken } from "./control-auth.mjs";

const help = `灰柴照片工作室 CLI
用法：node cli.mjs [--port 4177] [--session ID] <指令>
  sessions              列出已連線分頁
  list [檔名]            列出本機照片庫的照片 ID
  open ID               在目前分頁開啟照片
  status                查看目前照片與建議
  analyze               依序分析主體、構圖、調色與遮色片
  preview               在同一分頁開啟分割預覽
  apply [all|grade]     手動套用全部建議，或只套用調色
  disable               關閉已套用的 AI 調色
`;

try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    port: { type: "string" }, session: { type: "string" }, help: { type: "boolean" },
  } });
  const [action, argument] = positionals;
  const port = Number(values.port ?? process.env.PHOTO_STUDIO_PORT ?? 4177);
  if (values.help || !action) console.log(help);
  else {
    if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("連接埠無效。");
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
      options.body = JSON.stringify({ action, photo: argument, mode: action === "apply" ? argument ?? "all" : undefined });
    }
    const response = await fetch(base + path, options);
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `工作室回應 ${response.status}`);
    const filter = argument?.toLowerCase() ?? "";
    console.log(JSON.stringify(action === "list" ? result.items.filter(({ relativePath }) =>
      relativePath.toLowerCase().includes(filter)) : result.result ?? result, null, 2));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
