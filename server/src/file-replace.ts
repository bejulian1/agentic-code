// Started with its working directory set to the file's parent. Relative syscalls
// stay anchored to that directory even when an ancestor is replaced by a symlink.
import { randomUUID } from "node:crypto";
import { lstat, open, realpath, rename, unlink } from "node:fs/promises";
import { basename } from "node:path";

interface Replacement {
  parent: string; name: string; content: string; mode: number; dev: number; ino: number; mtimeMs: number;
}

async function replace(input: Replacement) {
  if (basename(input.name) !== input.name || await realpath(".") !== input.parent) return { missing: true };
  const temp = ".agentic-edit-" + randomUUID();
  const file = await open(temp, "wx", 0o600);
  try {
    await file.writeFile(input.content);
    await file.chmod(input.mode & 0o777);
    const { size, mtimeMs } = await file.stat();
    const latest = await lstat(input.name);
    if (!latest.isFile() || await realpath(".") !== input.parent) return { missing: true };
    if (latest.dev !== input.dev || latest.ino !== input.ino || latest.mtimeMs !== input.mtimeMs) {
      return { conflict: latest.mtimeMs };
    }
    await rename(temp, input.name);
    return { size, mtimeMs };
  } finally {
    await file.close();
    await unlink(temp).catch(error => { if (error.code !== "ENOENT") throw error; });
  }
}

process.once("message", async (input: Replacement) => {
  try { process.send!(await replace(input)); }
  catch (error) { process.send!((error as NodeJS.ErrnoException).code === "ENOENT" ? { missing: true } : { failed: true }); }
  finally { process.disconnect(); }
});
