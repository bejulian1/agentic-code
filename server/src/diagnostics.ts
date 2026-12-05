import { arch, platform, release } from "node:os";
import type { Diagnostics } from "../../shared/protocol.ts";
import type { AgentRegistry } from "./agents.ts";
import type { AppStore } from "./db.ts";
import { cliVersion } from "./git.ts";

export async function diagnostics(
  version: string, store: AppStore, registry: AgentRegistry,
  counts: Pick<Diagnostics, "wsClients" | "runningTurns" | "terminalSessions">,
): Promise<Diagnostics> {
  const [gitVersion, ghVersion, antigravity] = await Promise.all([
    cliVersion("git"), cliVersion("gh"), registry.antigravityStatus(false),
  ]);
  return {
    appVersion: version, nodeVersion: process.version, os: `${platform()} ${release()}`, arch: arch(),
    sqliteVersion: store.sqliteVersion(), storage: store.getStorageStats(version), ...counts,
    gitVersion, gh: { available: Boolean(ghVersion), version: ghVersion }, antigravity,
    agents: registry.listAgents(store.getSettings().enabledAgents).map(({ id, enabled, installed, authenticated, ready, version, error }) =>
      ({ id, enabled, installed, authenticated, ready, version, error })),
  };
}
