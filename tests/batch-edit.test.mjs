import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";

const cli = fileURLToPath(new URL("../outputs/青調工作台/cli.mjs", import.meta.url));
const card = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAKAAAABkCAIAAACO1KzYAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAA/UlEQVR4nO3RAQkAMAzAsMmf7KsYh5IoKHSWtPkdwC2D4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wzetgejiqHO83xL3gAAAABJRU5ErkJggg==", "base64");
const exec = promisify(execFile);
async function fixture(t) {
  const root=resolve(tmpdir()), dir=await mkdtemp(join(root,"studio-batch-"));
  t.after(async()=>{if(dirname(dir)===root&&basename(dir).startsWith("studio-batch-"))await rm(dir,{recursive:true,force:true});});
  const json=(name,data)=>writeFile(join(dir,name),JSON.stringify(data));
  await writeFile(join(dir,"one.png"),card);
  await writeFile(join(dir,"two.png"),card);
  await json("global.json",{global:{exposure:.2}});
  await json("mask.json",{layers:[{name:"test",mask:{source:"rect",box:[0,0,.5,1]},adjustments:{exposure:.4}}]});
  const batch=(name,flags=[])=>exec(process.execPath,[cli,"batch-edit","--plan","batch.json","--output-dir",name,...flags],{cwd:dir,windowsHide:true,timeout:120000});
  const row=(input,plan)=>({input,plan});
  return {dir,json,batch,row};
}

test("batch dry-run validates explicit order, shared global recipe and no output writes",async t=>{
  const {dir,json,batch,row}=await fixture(t);
  await json("batch.json",[row("two.png","global.json"),row("one.png","global.json")]);
  const result=JSON.parse((await batch("dry",["--dry-run"])).stdout);
  assert.ok(result.dryRun);
  assert.deepEqual(result.jobs.map(j=>basename(j.input)),["two.png","one.png"]);
  assert.equal(existsSync(join(dir,"dry")),false);
  await json("batch.json",[row("one.png","global.json"),row("one.png","global.json")]);
  await assert.rejects(batch("duplicate",["--dry-run"]),/來源照片重複/);
  assert.equal(existsSync(join(dir,"duplicate")),false);
  await json("batch.json",[row("one.png","mask.json"),row("two.png","mask.json")]);
  await assert.rejects(batch("shared",["--dry-run"]),/共用計畫/);
  assert.equal(existsSync(join(dir,"shared")),false);
});

test("batch produces native PNG and editable masks, reports a failed image without losing other results",async t=>{
  const {dir,json,batch,row}=await fixture(t);
  await writeFile(join(dir,"bad.png"),"not a PNG");
  await json("batch.json",[row("one.png","global.json"),row("bad.png","global.json"),row("two.png","mask.json")]);
  const error=await batch("result").then(()=>null,e=>e);
  assert.equal(error.code,1);
  const report=JSON.parse(await readFile(join(dir,"result","report.json"),"utf8"));
  assert.deepEqual(report.jobs.map(j=>j.status),["complete","failed","complete"]);
  assert.equal(report.completed,2);
  assert.equal(report.failed,1);
  assert.deepEqual(report.jobs[0].dimensions,{width:160,height:100});
  assert.deepEqual(report.jobs[2].dimensions,{width:160,height:100});
  const first=JSON.parse(await readFile(join(dir,"result","001","report.json"),"utf8"));
  const third=JSON.parse(await readFile(join(dir,"result","003","report.json"),"utf8"));
  assert.equal(first.develop.values.exposure,.2);
  assert.equal(third.layers[0].coverage,.5);
  assert.ok(existsSync(join(dir,"result","003","edit.qingtone")));
  assert.deepEqual(await readFile(join(dir,"one.png")),card);
  assert.deepEqual(await readFile(join(dir,"two.png")),card);
  await assert.rejects(batch("result"),/已存在/);
  await json("batch.json",[row("one.png","global.json")]);
  const preview=JSON.parse((await batch("preview",["--preview-only"])).stdout);
  assert.equal(preview.completed,1);
  assert.ok(existsSync(join(dir,"preview","001","preview.jpg")));
  assert.equal(existsSync(join(dir,"preview","001","result.png")),false);
  assert.equal(existsSync(join(dir,"preview","001","edit.qingtone")),false);
});

