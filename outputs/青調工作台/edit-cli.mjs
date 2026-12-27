import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { once } from "node:events";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { localControlToken } from "./control-auth.mjs";

export async function readPlan(path) {
  if (!path || (await stat(path)).size > 1_000_000) throw Error("請指定 --plan JSON 檔（最多 1 MB）。");
  const config = JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, ""));
  const plan = config?.mask ? { layers: [config] } : config;
  const directory = dirname(await realpath(path));
  const images = Object.create(null);
  let remaining = 16 * 1024 * 1024;
  async function include(part) {
    if (part?.source && /\.png$/i.test(part.source)) {
      const file = part.source;
      if (typeof file !== "string" || /[\\/:\0]/.test(file)) throw Error("灰階 PNG 必須與計畫同一資料夾，只填檔名。");
      if (Object.hasOwn(images, file)) return;
      const candidate = await realpath(join(directory, file));
      const info = await stat(candidate);
      if (dirname(candidate) !== directory || !info.isFile() || info.size > remaining) throw Error("遮罩必須位於計畫資料夾，總共最多 16 MB。");
      const bytes = await readFile(candidate);
      if (bytes.length < 24 || bytes.toString("hex", 0, 8) !== "89504e470d0a1a0a" ||
          bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 64000000) throw Error("遮罩 PNG 無效或過大。");
      remaining -= bytes.length;
      images[file] = bytes.toString("base64");
    }
    for (const op of part?.combine ?? []) await include(op);
  }
  if (plan.depthMap) await include({source:plan.depthMap});
  for (const layer of plan.layers ?? []) await include(layer.mask);
  return { plan, images };
}

function client(base, token, session, liveRequest) {
  const auth = { Authorization: "Bearer " + token };
  const url = base + "/control/command" + (session ? "?session=" + encodeURIComponent(session) : "");
  const options = (action, mode) => ({ method: "POST", headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ action, mode }), signal: AbortSignal.timeout(155000) });
  return {
    async ready() {
      const { sessions } = await liveRequest(base + "/control/sessions", { headers: auth, signal: AbortSignal.timeout(3000) });
      return sessions.includes(session);
    },
    async command(action, mode) {
      const reply = await liveRequest(url, options(action, mode), Boolean(session));
      if (reply.result?.interface !== 1) throw Error("請重開新版工作室和分頁，或使用獨立 edit。");
      return reply.result;
    },
    async save(file, mask, depth=false) {
      const type = { ".jpg": "preview", ".png": "png", ".qingtone": "project" }[extname(file).toLowerCase()];
      if (!type) throw Error("輸出副檔名限 .jpg、.png、.qingtone。");
      if (existsSync(file)) throw Error("檔案已存在，請使用新檔名。");
      if (mask !== undefined && (type !== "png" || !/^[1-9][0-9]*$/.test(mask))) throw Error("遮罩需指定 ID 與 .png 路徑。");
      if (depth && (type!=="png" || mask)) throw Error("景深圖需單獨輸出為 PNG。");
      const r = await fetch(url, options("export", depth ? "depth" : mask ? { mask: Number(mask) } : type));
      if (!r.ok || r.headers.get("content-type") !== "application/octet-stream") {
        throw Error((await r.json()).error ?? "請重新載入支援精修的工作室分頁。");
      }
      const output = createWriteStream(file, { flags: "wx" });
      await pipeline(r.body, output);
      if (output.bytesWritten !== Number(r.headers.get("content-length"))) throw Error("輸出大小不符。");
      return { file: resolve(file), bytes: output.bytesWritten };
    },
  };
}

function browserPath() {
  const roots = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA].filter(Boolean);
  const paths = roots.flatMap(root => ["Google/Chrome/Application/chrome.exe", "Microsoft/Edge/Application/msedge.exe"].map(f => join(root, f)));
  const executable = [...paths, "/usr/bin/chromium", "/usr/bin/google-chrome",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find(p => existsSync(p));
  if (!executable) throw Error("獨立 edit 需要 Chrome 或 Edge。已開啟工作室可改用 draft。");
  return executable;
}

// Isolated one-photo session. No user profile, library, persistent control token or shared port.
export async function runEditCli({ action, argument, values, port, liveRequest, preparedPlan }) {
  if (values.mask !== undefined && action !== "export") throw Error("--mask 只適用於 export。");
  if (action !== "edit") {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("連接埠無效。");
    const api = client("http://127.0.0.1:" + port, await localControlToken(port), values.session, liveRequest);
    if (action === "export") return api.save(values.output ?? "", values.mask, values["depth-map"]);
    return api.command(action, action === "draft" ? await readPlan(values.plan) : undefined);
  }
  if (!argument || !values["output-dir"]) throw Error("edit 照片 --plan 計畫.json --output-dir 新資料夾");
  const started = performance.now();
  const input = await realpath(argument);
  const info = await stat(input);
  if (!info.isFile() || !info.size || info.size > 250000000) throw Error("照片或專案檔無效或過大。");
  const automatic=values["auto-light"];
  if(values.insights&&/\.qingtone$/i.test(input))throw Error("--insights 請使用原始照片，避免專案裁切錯位");
  let plan=automatic?null:values.loop&&!values.plan?{plan:{},images:{}}:(preparedPlan ?? await readPlan(values.plan)),targets;
  const destination = resolve(values["output-dir"]);
  if (existsSync(destination)) throw Error("為保留先前成果，請指定尚不存在的輸出資料夾。");
  await mkdir(dirname(destination),{recursive:true});
  const executable = browserPath();
  const { createStudioServer } = await import("./server.mjs");
  const job = { input, token: randomBytes(32).toString("hex"), session: randomUUID() };
  const server = await createStudioServer({ port: 0, job });
  const root = resolve(tmpdir());
  const profile = await mkdtemp(join(root, "haishiba-edit-"));
  let child;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = "http://127.0.0.1:" + server.address().port;
    const api = client(base, job.token, job.session, liveRequest);
    child = spawn(executable, ["--headless=new", "--user-data-dir=" + profile, "--no-first-run",
      "--no-default-browser-check", "--disable-background-networking", base + "/?live=1#edit=" + job.session],
      { stdio: "ignore", windowsHide: true });
    await once(child, "spawn");
    const deadline = performance.now() + 20000;
    while (!await api.ready()) {
      if (child.exitCode !== null || performance.now() > deadline) throw Error("獨立工作室啟動逾時。");
      await delay(160);
    }
    await api.command("job-open", basename(input));
    if(values.loop){
      const {runLoop}=await import('./edit-loop.mjs');
      return await runLoop({api,initial:plan,destination,profile,photo:basename(input),started,values});
    }
    if(automatic){
      const file=join(profile,"haishiba-analysis.png");
      await api.save(file);
      const {autoLight}=await import("./auto-light.mjs");
      const {plan:recipe,images,...analysis}=await autoLight(await readFile(file),basename(input),undefined,values);
      targets=analysis;
      plan={plan:recipe,images};
    }
    let result,checkedFile,variants;
    for(;;){
      try{result=await api.command("draft",plan);break}
      catch(error){
        const empty=automatic&&plan.plan.layers.find(l=>error.message.includes(l.name+" 選區為空"));
        if(!empty)throw error;
        const noFill=empty.name==='自動補光 · 柔光';
        if(noFill){
          const s=targets.lighting;
          Object.assign(s,{apply:false,decision:'empty',candidatePosition:s.position,position:null,reason:'受光範圍內沒有可提亮的像素',review:true});
          Object.assign(s.limits,{cap:0,previewEV:0});
        }
        plan.plan.layers=plan.plan.layers.filter(l=>{
          if(l!==empty&&!(noFill&&l.mask.source==='ellipse'))return true;
          targets.skipped.push(l.name);return false;
        });
      }
    }
    if(automatic){
      const {postcheck}=await import('./postcheck.mjs');
      const reference=join(profile,'haishiba-analysis.png');
      // Each draft starts from the same uncommitted original. Keep the measured PNG
      // and restore the corresponding editable draft if a later attempt lost.
      const checked=await postcheck(reference,targets,plan.plan,async(recipe,i)=>{
        const draft=i?await api.command("draft",{plan:recipe,images:plan.images}):result;
        const path=join(profile,'haishiba-proof-'+i+'.png');
        await api.save(path);
        return {draft,path};
      },values);
      targets.postcheck=checked.report;
      if(values.variants)variants=checked.variants;
      plan.plan=checked.chosen.recipe;
      checkedFile=checked.chosen.path;
      result=checked.restore?await api.command("draft",plan):checked.chosen.draft;
    }
    await mkdir(destination);
    const files = [];
    if(automatic){
      const json=(name,data)=>writeFile(join(destination,name),JSON.stringify(data,null,2),{flag:'wx'});
      await json('objects.json',targets.objects);
      for(const [name,b64] of Object.entries(plan.images))await writeFile(join(destination,name),Buffer.from(b64,'base64'),{flag:'wx'});
      if(variants){
        const {createRequire}=await import('node:module');
        const sharp=createRequire(new URL('../../work/qingtone-ai/package.json',import.meta.url))('sharp');
        const {width:w,height:h}=targets.metrics,[x,y]=targets.selection.position;
        const width=Math.min(640,w),height=Math.min(448,h);
        const left=Math.min(w-width,Math.max(0,x-width/2)),top=Math.min(h-height,Math.max(0,y-height/2));
        for(const {id,recipe,path,index} of variants){
          await json(id+'.json',recipe);
          await sharp(path).resize(1600,1600,{fit:'inside',withoutEnlargement:true}).jpeg({quality:92}).toFile(join(destination,id+'.jpg'));
          await sharp(path).extract({left:Math.floor(left),top:Math.floor(top),width,height}).png().toFile(join(destination,id+'-detail.png'));
          if(!values['preview-only']&&index!==targets.postcheck.winner){
            await api.command('draft',{plan:recipe,images:plan.images});
            files.push(await api.save(join(destination,id+'.qingtone')));
          }
        }
        result=await api.command('draft',plan);
        await json('variants.json',targets.postcheck);
      }
    }
    if (values["depth-map"]) {
      files.push(await api.save(join(destination,"depth.png"),undefined,true));
      result.depthSource ??= "depth-anything-v2-small";
    }
    for (const name of values["preview-only"] ? ["preview.jpg"] : ["preview.jpg","result.png","edit.qingtone"]) {
      if(name==='result.png'&&checkedFile){
        const file=join(destination,name);
        await copyFile(checkedFile,file,1);
        files.push({file,bytes:(await stat(file)).size});
      }else files.push(await api.save(join(destination, name)));
    }
    if(variants&&!values['preview-only'])await copyFile(join(destination,'edit.qingtone'),join(destination,targets.postcheck.selected+'.qingtone'),1);
    if(automatic)await writeFile(join(destination,"plan.json"),JSON.stringify(plan.plan,null,2),{flag:"wx"});
    const report = { ...result, ...targets, files, elapsedMs: Math.round(performance.now() - started) };
    await writeFile(join(destination, "report.json"), JSON.stringify(report, null, 2), { flag: "wx" });
    return report;
  } finally {
    if (child?.pid && child.exitCode === null) {
      const done = once(child, "exit");
      child.kill();
      await Promise.race([done, delay(2000, undefined, { ref: false })]);
    }
    server.close();
    server.closeAllConnections();
    if (dirname(profile) === root && basename(profile).startsWith("haishiba-edit-")) {
      await rm(profile, { recursive: true, force: true, maxRetries: 5 }).catch(() => console.error("暫存瀏覽器目錄仍在使用中。"));
    }
  }
}
