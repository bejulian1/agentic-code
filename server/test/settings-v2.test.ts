import assert from "node:assert/strict";
import test from "node:test";
import type { AppSettings } from "../../shared/protocol.ts";
import { fixture } from "./platform-fixture.ts";

test("Settings V2 values persist through PATCH and a fresh GET", async t => {
  const { json } = await fixture(t);
  const patch = {
    contrast: 119, glassOpacity: 51, htmlPreviewWidth: "wide", chatWidth: "narrow", narrowChat: true,
    threadDetails: ["changes", "branch"], sidebarThreadRow: { agent: "off", diff: "bottom" }, effortDisplay: "bars",
    uiFontSizePx: 20, monoFontSizePx: 10, customThemeId: "example",
    customThemes: [{ id: "example", name: "Example", scheme: "dark", background: "#000", surface: "#123456", accent: "#abcdef" }],
    richTextComposer: false, showSkillsInSlashMenu: false, followUpBehavior: "queue", subagentOpenTarget: "main-view",
    toolCallVisibility: "zen", screenReaderAnnouncements: "everything", screenReaderWindowTitle: true,
    diffIgnoreWhitespace: false, diffDefaultFileState: "expanded", diffColorScheme: "blue-orange", prAutoOpenPanels: true, prOpenInApp: false,
    addProjectBaseDirectory: "~/projects", cloneIntoHostFolders: true, defaultModelId: "demo-fast", fallbackModelId: "demo-pro",
    fallbackReasoningEffort: "high", defaultWorkspaceMode: "worktree", resumeAfterUsageLimits: true, snoozeUntilUsageReset: true,
    textGenerationAgentId: "demo", textGenerationModelId: "demo-fast", textGenerationReasoningEffort: "low",
    snoozeOptions: [{ id: "weekend", kind: "weekday", time: "18:00", weekday: 7 }, { id: "short", kind: "relative", amount: 5, unit: "minutes" }],
    autoPull: true, stripAgentCredits: true, mergeMethodPreference: "rebase", gitEnabled: false, sourceControlProviders: { github: false },
    issueTrackers: { linear: true }, commitWritingStyle: "conventional", reviewGuides: true, followPrTemplates: false,
    sourceControlWriterModelEnabled: true, sourceControlWriterModel: "demo-fast",
    worktreeLocation: "~/trees", worktreeStartFromRemote: false, worktreeBranchNaming: "template", worktreeCleanupDeletedThreads: true,
    worktreeCleanupMerged: true, worktreeCleanupUnchanged: true, worktreeCleanupInactiveDays: 4, worktreeCleanupSettledDays: 0,
    worktreeKeepLocalChanges: "all", providerUpdateChecks: false, resumeThreadsAfterRestart: false, keepAwakeWhileWorking: false,
    backgroundActivity: "low", browserArtifactRetentionDays: 6, rotatedLogRetentionDays: 7,
    maintenanceLastRun: { at: 123, removed: 1, kept: 2, items: ["app-owned"] },
    scheduledTasks: [{ id: "review", name: "Review", schedule: "@daily", projectId: null, prompt: "Review this",
      enabled: true, createdAt: 1, updatedAt: 2, lastRunAt: null }],
    agentConfigs: { "acp:codex": { accentColor: "#09a", usageAccess: true }, pi: { accentColor: null, usageAccess: false } },
  } satisfies Partial<AppSettings>;
  for (const saved of [await json<AppSettings>("/settings", "PATCH", patch), await json<AppSettings>("/settings")]) {
    for (const key of Object.keys(patch) as (keyof typeof patch)[]) assert.deepEqual(saved[key], patch[key], key);
  }
  for (const value of [{ contrast: 121 }, { glassOpacity: 49 }, { threadDetails: Array(31).fill("x") },
    { customThemes: Array(21).fill(patch.customThemes[0]) }, { customThemes: [{ ...patch.customThemes[0], accent: "red" }] },
    { snoozeOptions: Array(21).fill(patch.snoozeOptions[0]) }, { snoozeOptions: [{ id: "bad", kind: "today", time: "29:00" }] },
    { scheduledTasks: Array(51).fill(patch.scheduledTasks[0]) }, { screenReaderAnnouncements: false },
    { sourceControlProviders: { github: "yes" } }, { worktreeCleanupInactiveDays: -1 }]) {
    await json("/settings", "PATCH", value, 400);
  }
  const timestamp = "2026-09-21T12:00:00.000Z";
  const palette = { background: "#000000", surface: "#111111" };
  const compatible = await json<AppSettings>("/settings", "PATCH", {
    scheduledTasks: [{ ...patch.scheduledTasks[0], createdAt: timestamp }],
    customThemes: [{ id: "dual", name: "Both", dark: palette, light: palette, accent: "#ffeedd" }],
  });
  assert.equal(compatible.scheduledTasks?.[0].createdAt, Date.parse(timestamp));
  assert.deepEqual(compatible.customThemes?.[0].light, palette);
  const edited = await json<AppSettings>("/settings", "PATCH", {
    scheduledTasks: [{ ...patch.scheduledTasks[0], createdAt: "", name: "Updated" }],
  });
  assert.equal(edited.scheduledTasks?.[0].createdAt, Date.parse(timestamp));
});
