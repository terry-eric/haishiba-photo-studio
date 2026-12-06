import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export async function localControlToken(port, create = false) {
  const directory = join(process.env.LOCALAPPDATA ?? join(homedir(), ".local", "state"), "HaishibaPhotoStudio");
  const path = join(directory, `control-${port}.token`);
  if (create) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(path, randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 })
      .catch((error) => { if (error.code !== "EEXIST") throw error; });
  }
  const value = (await readFile(path, "utf8")).trim();
  if (!/^[0-9a-f]{64}$/.test(value)) throw new Error("CLI 金鑰檔案格式錯誤。");
  return value;
}
