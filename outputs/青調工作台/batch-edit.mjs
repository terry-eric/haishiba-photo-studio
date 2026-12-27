import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { readPlan, runEditCli } from "./edit-cli.mjs";

// Batch source list is explicit; no library scanning, shared browser tab or in-place writes.
export async function runBatchEdit({ values, liveRequest }) {
  const manifest = await realpath(values.plan || "");
  const destination = resolve(values["output-dir"] || "");
  if (existsSync(destination)) throw Error("輸出資料夾已存在，請指定新資料夾。");
  if (!(await stat(manifest)).isFile() || (await stat(manifest)).size > 1_000_000)
    throw Error("批次清單須為不超過 1 MB 的 JSON 檔。");
  const rows = JSON.parse((await readFile(manifest,"utf8")).replace(/^\uFEFF/,""));
  if (!Array.isArray(rows) || !rows.length || rows.length > 100)
    throw Error("批次清單須含 1 至 100 筆。");
  const jobs = [], sources = new Set(), plans = new Map();
  const location = dirname(manifest);
  let imageBudget = 64 * 1024 * 1024;
  for (const [i, row] of rows.entries()) {
    if (!row || typeof row !== "object" || Array.isArray(row) ||
        Object.keys(row).some(key => !["input","plan"].includes(key)) ||
        typeof row.input !== "string" || !row.input || typeof row.plan !== "string" || !row.plan)
      throw Error("第 " + (i+1) + " 筆需要 input 與 plan 路徑。");
    const input = await realpath(resolve(location,row.input));
    const planPath = await realpath(resolve(location,row.plan));
    const info = await stat(input);
    if (!info.isFile() || !info.size || info.size > 250000000)
      throw Error("照片或專案檔無效或過大，第 " + (i+1) + " 筆。");
    const key = process.platform === "win32" ? input.toLowerCase() : input;
    if (sources.has(key)) throw Error("來源照片重複，第 " + (i+1) + " 筆。");
    sources.add(key);
    const planKey = process.platform === "win32" ? planPath.toLowerCase() : planPath;
    let recipe = plans.get(planKey);
    if (!recipe) {
      recipe = await readPlan(planPath);
      if (!recipe.plan || typeof recipe.plan !== "object" || Array.isArray(recipe.plan))
        throw Error("精修計畫無效，第 " + (i+1) + " 筆。");
      imageBudget -= Object.values(recipe.images).reduce((sum,data)=>sum+data.length,0);
      if (imageBudget < 0) throw Error("批次外部遮罩總量過大，請分批處理。");
      plans.set(planKey, recipe);
    } else if (Object.keys(recipe.plan).some(key => !["base","global","curves","hsl"].includes(key))) {
      throw Error("共用計畫只允許全圖調整；各照片的裁切與遮罩須分別使用計畫。");
    }
    jobs.push({ input, planPath, recipe,
      folder: String(i+1).padStart(3,"0") });
  }
  const previewOnly = Boolean(values["preview-only"]);
  const report = { interface: 1, previewOnly, destination, jobs: jobs.map(({input,planPath,folder}) =>
    ({ input, plan:planPath, output:resolve(destination,folder), status:"pending" })) };
  if (values["dry-run"]) return { ...report, dryRun:true };
  await mkdir(dirname(destination),{recursive:true});
  await mkdir(destination);
  const started = performance.now();
  const save = () => writeFile(resolve(destination,"report.json"), JSON.stringify(report,null,2));
  await save();
  for (const [i,{ input, planPath, recipe, folder }] of jobs.entries()) {
    const entry = report.jobs[i];
    try {
      const result = await runEditCli({
        action:"edit", argument:input,
        values:{ plan:planPath, "output-dir":resolve(destination,folder), "preview-only":previewOnly },
        liveRequest, preparedPlan:recipe,
      });
      Object.assign(entry,{ status:"complete", dimensions:result.output, files:result.files, elapsedMs:result.elapsedMs });
    } catch (error) {
      Object.assign(entry,{status:"failed",error:error.message});
    }
    await save();
  }
  report.completed = report.jobs.filter(j=>j.status==="complete").length;
  report.failed = report.jobs.length - report.completed;
  report.elapsedMs = Math.round(performance.now()-started);
  await save();
  return report;
}

