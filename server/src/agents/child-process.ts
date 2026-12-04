import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

export async function terminateProcess(child: ChildProcessWithoutNullStreams, closed: Promise<unknown>): Promise<void> {
  child.stdin.end();
  const pid = child.pid;
  if (!pid) {
    await closed;
    return;
  }
  const signal = (value: NodeJS.Signals | 0) => {
    try {
      if (process.platform === "win32") return child.kill(value);
      process.kill(-pid, value);
      return true;
    } catch {
      return false;
    }
  };
  if (signal("SIGTERM")) {
    await Promise.race([closed, delay(150, undefined, { ref: false })]);
    if (signal(0)) signal("SIGKILL");
  }
  await closed;
}
