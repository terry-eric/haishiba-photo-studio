import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtemp, mkdir, cp, readFile, writeFile, readdir, rm, symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';

const name = 'haishiba-photo-studio';
const repo = fileURLToPath(new URL('../', import.meta.url));

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), '灰柴 skill-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const home = join(root, 'test user');
  const dest = join(home, 'skills', name);
  const app = join(root, '免安裝 版');
  const script = join(app, 'runtime', 'install-skill.mjs');
  const skill = join('skills', name);
  await cp(join(repo, 'packaging/windows/install-skill.mjs'), script);
  await cp(join(repo, 'packaging/windows/HaishibaCli.cmd'), join(app, 'HaishibaCli.cmd'));
  await cp(join(repo, skill), join(app, skill), {recursive:true});
  const hashes = {};
  for (const path of ['HaishibaCli.cmd', ...(await readdir(join(app, skill), {recursive:true, withFileTypes:true}))
    .filter(e => e.isFile()).map(e => join(e.parentPath,e.name).slice(app.length+1))]) {
    hashes[path.replaceAll('\\','/')] = createHash('sha256').update(await readFile(join(app,path))).digest('hex');
  }
  await writeFile(join(app, 'checksums.json'), JSON.stringify(hashes));
  const run = input => spawnSync(process.execPath, [script, ...(input === undefined ? ['--batch'] : [])],
    {encoding:'utf8', input, env:{...process.env,CODEX_HOME:home}, windowsHide:true,timeout:10000});
  return {app,home,dest,run};
}

test('fresh offline install records the portable location and a repeat is a no-op', async t => {
  const {app,home,dest,run} = await fixture(t);
  const first = run();
  assert.equal(first.status,0,first.stderr);
  assert.equal((await readFile(join(dest,'studio-path.txt'),'utf8')).trim(),app);
  assert.deepEqual(await readFile(join(dest,'SKILL.md')),await readFile(join(app,'skills',name,'SKILL.md')));
  assert.equal((await readdir(join(dest,'references'))).length,3);
  assert.equal(run().status,0);
  assert.deepEqual(await readdir(home),['skills']);
});

test('personal files survive both decline and confirmed upgrade', async t => {
  const {home,dest,run} = await fixture(t);
  await mkdir(dest,{recursive:true});
  await writeFile(join(dest,'mine.txt'),'private');
  assert.equal(run().status,2);
  assert.equal(run('\n').status,0);
  assert.deepEqual(await readdir(dest),['mine.txt']);
  const result=run('Y\n');
  assert.equal(result.status,0,result.stderr);
  const backups=join(home,'skill-backups');
  const folders=await readdir(backups);
  assert.equal(folders.length,1);
  assert.equal(await readFile(join(backups,folders[0],name,'mine.txt'),'utf8'),'private');
  assert.ok((await readFile(join(dest,'SKILL.md'))).length);
});

test('corrupt skill is rejected before touching Codex', async t => {
  const {app,home,run}=await fixture(t);
  await writeFile(join(app,'skills',name,'references','relighting.md'),'changed');
  assert.equal(run().status,1);
  await assert.rejects(readdir(home),{code:'ENOENT'});
});

test('an existing linked skill is left alone', async t => {
  const {app,home,dest,run}=await fixture(t);
  await mkdir(join(home,'skills'),{recursive:true});
  await symlink(app,dest,'junction');
  assert.equal(run('Y\n').status,1);
  assert.deepEqual(await readdir(home),['skills']);
  assert.ok((await readFile(join(dest,'checksums.json'))).length);
});
