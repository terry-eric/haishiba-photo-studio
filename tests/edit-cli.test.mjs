import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { join, resolve, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";

// Synthetic 160 x 100 gray card. No library, user profile, photos or ONNX models required.
const card = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAKAAAABkCAIAAACO1KzYAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAA/UlEQVR4nO3RAQkAMAzAsMmf7KsYh5IoKHSWtPkdwC2D4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wzetgejiqHO83xL3gAAAABJRU5ErkJggg==", "base64");
const cli = fileURLToPath(new URL("../outputs/青調工作台/cli.mjs", import.meta.url));

test("custom masks, native output, project round trip and rejection of invalid edits", async t => {
  const root = resolve(tmpdir());
  const dir = await mkdtemp(join(root, "studio-qa-"));
  t.after(async () => {
    if (dirname(dir) === root && basename(dir).startsWith("studio-qa-")) await rm(dir, { recursive: true, force: true });
  });
  await writeFile(join(dir, "card.png"), card);
  const run = async (input, plan, out) => {
    await writeFile(join(dir,"plan.json"), JSON.stringify(plan));
    const { stdout } = await promisify(execFile)(process.execPath,
      [cli, "edit", input, "--plan", "plan.json", "--output-dir", out], { cwd: dir, windowsHide: true });
    return JSON.parse(stdout);
  };
  const mask = { source: "card.png", combine: [
    { op: "intersect", source: "rect", box: [0,0,.5,1] },
    { op: "subtract", source: "rect", box: [0,.5,1,1] },
    { op: "add", source: "rect", box: [.75,0,1,1] },
  ] };
  const first = await run("card.png", { name: "mixed", mask, adjustments: { exposure: .4 } }, "a");
  assert.deepEqual(first.output, { width: 160, height: 100 });
  assert.equal(first.layers.length,1);
  assert.ok(Math.abs(first.layers[0].coverage - (.25+.25*136/255)) < .001);
  const second = await run("a/edit.qingtone", {}, "b");
  assert.deepEqual(second.layers,first.layers);
  const png = name => readFile(join(dir,name,"result.png"));
  assert.deepEqual(await png("a"),await png("b"));
  const range = await run("card.png", {
    depthMap:"card.png", probes:[[1,1]],
    layers:[
      {name:"depth",mask:{source:"depth",depth:[0,.1,.49,.5]}},
      {name:"luma",mask:{luminance:[.1,.5,.55,.66]}},
      {name:"color",mask:{source:"color",samples:[[.1,.2],[1,1]]}},
      {name:"combined",mask:{source:"color",colors:[[255,0,0],[136,136,136]],depth:[0,.1,.49,.5],
        combine:[{op:"subtract",source:"rect",box:[0,0,.5,1]}]}}
    ]
  }, "ranges");
  assert.equal(range.depthSource,"png");
  assert.ok(Math.abs(range.probes[0].depth-(1-136/255))<.001);
  assert.deepEqual(range.layers.map(m=>m.coverage),[1,1,1,.5]);
  assert.deepEqual(range.layers[1].range.luminance,[.1,.5,.55,.66]);
  const reopened=await run("ranges/edit.qingtone",{},"reopened");
  assert.deepEqual(reopened.layers,range.layers);
  await assert.rejects(run("card.png",{name:"bad",mask:{depth:[0,.8,.6,1]}},"order"),/由小到大/);
  await assert.rejects(run("card.png",{depthMap:"../bad.png"},"path"),/同一資料夾/);
  await assert.rejects(run("card.png",{name:"bad",mask:{source:"color",samples:Array(6).fill([0,0])}},"size"),/色樣/);
  await assert.rejects(run("card.png", {}, "a"), /已存在|尚不存在/);
  await assert.rejects(run("card.png", { global:{ exposure:4 } }, "invalid"), /超出範圍/);
  await assert.rejects(run("card.png", { name:"bad", mask:{ source:"../outside.png" } }, "bad"), /同一資料夾/);
  assert.deepEqual(await readFile(join(dir,"card.png")),card);
});

test("FastLoop reopens a large project, preserves layers after stale changes and emits a full-size result", async t => {
  const root = resolve(tmpdir());
  const dir = await mkdtemp(join(root,"studio-loop-"));
  t.after(async () => {
    if (dirname(dir) === root && basename(dir).startsWith("studio-loop-")) await rm(dir,{recursive:true,force:true});
  });
  await writeFile(join(dir,"card.png"),card);
  await writeFile(join(dir,"plan.json"),"{}");
  const run = promisify(execFile);
  const options = {cwd:dir,windowsHide:true,timeout:60000};
  await run(process.execPath,[cli,"edit","card.png","--plan","plan.json","--output-dir","first"],options);
  const project=await readFile(join(dir,"first","edit.qingtone"));
  // JSON whitespace reproduces a large local transfer without a personal RAW.
  await writeFile(join(dir,"large.qingtone"),Buffer.concat([project,Buffer.alloc(40*1024*1024,32)]));
  const child=run(process.execPath,[cli,"edit","large.qingtone","--loop","--output-dir","loop"],options);
  child.child.stdin.end([
    {op:"patch",rev:1,layers:[{name:"soft",mask:{source:"ellipse",box:[.25,.2,.5,.6],feather:20},adjustments:{exposure:.2}}]},
    {op:"patch",rev:1,layers:[{id:1,adjustments:{exposure:1}}]},
    {op:"patch",rev:2,layers:[{id:1,adjustments:{exposure:.35}}]},
    {op:"finish",rev:3}
  ].map(x=>JSON.stringify(x)+"\n").join(""));
  const {stdout}=await child;
  const events=stdout.trim().split(/\r?\n/).map(x=>JSON.parse(x));
  assert.deepEqual(events.map(x=>x.rev),[1,2,2,3,3]);
  assert.ok(events[2].error);
  assert.ok(events[4].done);
  const report=JSON.parse(await readFile(join(dir,"loop","report.json")));
  assert.equal(report.layers[0].adjustments.exposure,.35);
  assert.deepEqual(report.output,{width:160,height:100});
  assert.deepEqual(await readFile(join(dir,"loop","p3.jpg")),await readFile(join(dir,"loop","preview.jpg")));
});
