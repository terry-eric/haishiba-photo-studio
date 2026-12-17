import {createHash} from 'node:crypto';
import {lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {isAbsolute, join, relative, resolve, sep} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const name = 'haishiba-photo-studio';
const home = process.env.CODEX_HOME || join(homedir(), '.codex');
const parent = join(home, 'skills');
const destination = join(parent, name);
const batch = process.argv.includes('--batch');
const files = ['SKILL.md', 'references/edit-decisions.md', 'references/precision.md', 'references/relighting.md'];

async function metadata(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function loadBundle() {
  const manifest = JSON.parse(await readFile(join(root, 'checksums.json'), 'utf8'));
  const bundle = new Map();
  for (const file of [...files, 'HaishibaCli.cmd']) {
    const key = file === 'HaishibaCli.cmd' ? file : 'skills/' + name + '/' + file;
    const data = await readFile(join(root, key));
    if (createHash('sha256').update(data).digest('hex') !== manifest[key]) {
      throw Error('檔案校驗失敗，請重新解壓縮。' + key);
    }
    if (file !== 'HaishibaCli.cmd') bundle.set(file, data);
  }
  // This path is local to the recipient. Never include it in the distributed skill.
  bundle.set('studio-path.txt', Buffer.from(resolve(root) + '\n'));
  return bundle;
}

async function matches(folder, bundle) {
  const entries = await readdir(folder, {withFileTypes:true, recursive:true});
  if (entries.length !== bundle.size + 1 || entries.some(e => e.isSymbolicLink())) return false;
  for (const [file, content] of bundle) {
    const path = join(folder, file);
    const stat = await metadata(path);
    if (!stat?.isFile() || stat.size !== content.length || !content.equals(await readFile(path))) return false;
  }
  return true;
}

async function confirmBackup() {
  console.log('同名 Skill 的內容或工作室位置不同。原資料夾會先完整備份至 ' + join(home, 'skill-backups'));
  if (batch) return false;
  const rl = createInterface({input:process.stdin, output:process.stdout});
  try { return /^y(es)?$/i.test((await rl.question('備份後改用這份公開版嗎？輸入 Y 確認，直接按 Enter 保留原版 [y/N] ')).trim()); }
  finally { rl.close(); }
}

async function install() {
  if (!isAbsolute(home)) throw Error('請將 CODEX_HOME 設為絕對路徑。');
  const location = relative(destination, root);
  if (!isAbsolute(location) && location !== '..' && !location.startsWith('..' + sep)) {
    throw Error('請先將免安裝版移到 Skill 安裝目錄之外。');
  }
  const bundle = await loadBundle();
  console.log('灰柴照片工作室 · Codex 修圖 Skill\n安裝位置：' + destination);
  const previous = await metadata(destination);
  if (previous) {
    if (!previous.isDirectory() || previous.isSymbolicLink()) throw Error('同名位置是檔案或連結，已保留原狀。');
    if (await matches(destination, bundle)) {
      console.log('已安裝相同版本，無需更新。');
      return;
    }
    if (!await confirmBackup()) {
      console.log('已保留原版，未變更任何檔案。');
      if (batch) process.exitCode = 2;
      return;
    }
  }

  await mkdir(parent, {recursive:true});
  const stage = await mkdtemp(join(home, '.haishiba-install-'));
  let backup;
  try {
    await mkdir(join(stage, 'references'));
    for (const [file, content] of bundle) await writeFile(join(stage, file), content, {flag:'wx'});
    if (!await matches(stage, bundle)) throw Error('暫存檔案校驗失敗。');
    if (previous) {
      const backups = join(home, 'skill-backups');
      await mkdir(backups, {recursive:true});
      const dir = await mkdtemp(join(backups, name + '-' + Date.now() + '-'));
      backup = join(dir, name);
      await rename(destination, backup);
      console.log('原版備份：' + backup);
    }
    try { await rename(stage, destination); }
    catch (error) {
      if (backup && !await metadata(destination)) await rename(backup, destination);
      throw error;
    }
  } finally {
    await rm(stage, {recursive:true, force:true});
  }
  console.log('安裝完成。請重新啟動 Codex，開新對話試試「用灰柴幫我修圖」。');
}

try { await install(); }
catch (error) {
  console.error('安裝未完成。' + error.message);
  process.exitCode = 1;
}
