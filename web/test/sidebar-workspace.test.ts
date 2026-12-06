import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import type { AgentStatus, Project, Thread } from "../../shared/protocol.ts";
import {
  childCounts, compactCount, formatDiffDelta, hoverCardModel, hoverCardPosition, HOVER_CARD_DELAY_MS, machineLabel, prStack, rowItems,
  showMoreLabel, sidebarRowLayout, threadCopyTargets, threadDeepLink, visibleProjectThreads,
} from "../src/lib/sidebar-model.ts";
import { DEFAULT_SIDEBAR_ROW } from "../src/components/settings/appearance-v2-model.ts";
import { closeSsr, loadModule, render } from "./ssr-render.ts";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
after(closeSsr);

const thread = (id: string, extra: Partial<Thread> = {}): Thread => ({
  id, projectId: "p1", title: `Tråd ${id}`, tags: [], agentId: "acp:claude", modelId: "opus", permissionMode: "ask", planMode: false,
  goalMode: false, pinned: false, archived: false, unread: false, running: false, awaitingApproval: false, createdAt: 1, updatedAt: 1, ...extra,
});
const review = (number: number) => ({
  hostId: "github" as const, instance: "github.com", repo: "bejulian1/agentic-code", number, url: `https://github.com/x/y/pull/${number}`, label: "PR",
});
const project = { id: "p1", name: "agentic-code", path: "/repo", pinned: false, archived: false, permissionMode: "ask",
  defaultAgentId: null, defaultModelId: null, fallbackAgentId: null, defaultWorkspaceMode: "local", actions: [], createdAt: 1, updatedAt: 1 } as Project;
const agent = { id: "acp:claude", name: "Claude", brand: "claude", models: [{ id: "opus", name: "Opus 5.5" }] } as unknown as AgentStatus;

test("project folders show five threads, keep the selected one and count the rest for «Vis N flere»", () => {
  const rows = Array.from({ length: 8 }, (_, index) => ({ id: `t${index}` }));
  assert.deepEqual(visibleProjectThreads(rows.slice(0, 5), false, null), { shown: rows.slice(0, 5), hidden: 0 });
  const collapsed = visibleProjectThreads(rows, false, null);
  assert.deepEqual(collapsed.shown.map(({ id }) => id), ["t0", "t1", "t2", "t3", "t4"]);
  assert.equal(collapsed.hidden, 3);
  const selected = visibleProjectThreads(rows, false, "t7");
  assert.deepEqual(selected.shown.map(({ id }) => id), ["t0", "t1", "t2", "t3", "t4", "t7"]);
  assert.equal(selected.hidden, 2);
  assert.deepEqual(visibleProjectThreads(rows, true, null), { shown: rows, hidden: 0 });
  assert.equal(visibleProjectThreads(rows, false, null, 2).hidden, 6);
  assert.equal(showMoreLabel(3, false), "Vis 3 flere");
  assert.equal(showMoreLabel(0, true), "Vis færre");
});

test("diff delta badges are compact, tabular and hidden at 0/0", () => {
  assert.equal(formatDiffDelta(undefined), null);
  assert.equal(formatDiffDelta({ additions: 0, deletions: 0 }), null);
  assert.deepEqual(formatDiffDelta({ additions: 30, deletions: 4 }), { added: "+30", removed: "−4", label: "30 linjer lagt til, 4 fjernet" });
  assert.equal(formatDiffDelta({ additions: 3630, deletions: 3 })?.added, "+3,6k");
  assert.equal(formatDiffDelta({ additions: 0, deletions: 58 })?.added, "+0");
  assert.equal(compactCount(999), "999");
  assert.equal(compactCount(1000), "1k");
  assert.equal(compactCount(1234), "1,2k");
  assert.equal(compactCount(12_345), "12k");
  assert.equal(compactCount(2_400_000), "2,4M");
  assert.equal(compactCount(Number.NaN), "0");
});

test("row layout follows «Sidepanelrad» with safe defaults", () => {
  assert.deepEqual(sidebarRowLayout(null), DEFAULT_SIDEBAR_ROW);
  const layout = sidebarRowLayout({ sidebarThreadRow: { diff: "bottom", goal: "top", agent: "nonsense" } });
  assert.equal(layout.diff, "bottom");
  assert.equal(layout.goal, "top");
  assert.equal(layout.agent, DEFAULT_SIDEBAR_ROW.agent);
  assert.deepEqual(rowItems(layout, "top"), ["elapsed", "agent", "goal"]);
  assert.deepEqual(rowItems(DEFAULT_SIDEBAR_ROW, "bottom"), ["project", "pr", "goal"]);
  const counts = childCounts([thread("a"), thread("b", { parentThreadId: "a" }), thread("c", { parentThreadId: "a" })]);
  assert.equal(counts.get("a"), 2);
  assert.equal(counts.get("b"), undefined);
});

test("machine label hides loopback hosts", () => {
  assert.equal(machineLabel("localhost"), "denne maskinen");
  assert.equal(machineLabel("127.0.0.1"), "denne maskinen");
  assert.equal(machineLabel(""), "denne maskinen");
  assert.equal(machineLabel("ubuntu-desktop"), "ubuntu-desktop");
});

test("the hover card shows title, project, machine, branch, model, goal and the PR stack", () => {
  const root = thread("root", { linkedReview: review(1), title: "Gjør Antigravity primær" });
  const a = thread("a", { parentThreadId: "root", linkedReview: review(3), title: "PR #3" });
  const b = thread("b", { parentThreadId: "root", linkedReview: review(2), title: "Delegering" });
  const c = thread("c", { parentThreadId: "a", linkedReview: review(4), title: "PTY", branch: "feat/pty", goalMode: true, goalSummary: "Grønn CI" });
  const all = [root, a, b, c, thread("other", { linkedReview: review(9) })];
  const stack = prStack(c, all);
  assert.deepEqual(stack.map(({ number }) => number), [1, 2, 3, 4]);
  assert.deepEqual(stack.map(({ depth }) => depth), [0, 1, 2, 3]);
  assert.equal(stack.find(({ current }) => current)?.threadId, "c");
  assert.deepEqual(prStack(thread("solo", { linkedReview: review(5) }), all), [], "one PR is not a stack");
  // A cycle in parent links never loops forever.
  assert.deepEqual(prStack(thread("x", { parentThreadId: "y" }), [thread("x", { parentThreadId: "y" }), thread("y", { parentThreadId: "x" })]), []);

  const model = hoverCardModel(c, { threads: all, projects: [project], agents: [agent], hostname: "ubuntu-desktop" });
  assert.equal(model.title, "PTY");
  assert.equal(model.projectName, "agentic-code");
  assert.equal(model.machine, "ubuntu-desktop");
  assert.equal(model.branch, "feat/pty");
  assert.equal(model.modelLabel, "Opus 5.5");
  assert.equal(model.agent?.brand, "claude");
  assert.equal(model.goal, "Grønn CI");
  assert.equal(model.review?.text, "#4");
  assert.equal(model.stack.length, 3);
  assert.equal(model.hiddenStack, 1);
  assert.equal(hoverCardModel(c, { threads: all, projects: [project], agents: [agent], expandStack: true }).stack.length, 4);
  const bare = hoverCardModel(thread("z", { agentId: "missing", modelId: null }), { threads: [], projects: [], agents: [] });
  assert.equal(bare.projectName, "Uten prosjekt");
  assert.equal(bare.modelLabel, "missing");
  assert.equal(bare.branch, null);
  assert.equal(bare.goal, null);
});

test("the hover card sits right of the sidebar and stays inside the viewport", () => {
  assert.equal(HOVER_CARD_DELAY_MS, 280);
  const viewport = { width: 1280, height: 800 };
  assert.deepEqual(hoverCardPosition({ top: 120, bottom: 160 }, 262, { width: 330, height: 200 }, viewport), { left: 270, top: 120 });
  assert.deepEqual(hoverCardPosition({ top: 760, bottom: 790 }, 262, { width: 330, height: 200 }, viewport), { left: 270, top: 592 });
  assert.deepEqual(hoverCardPosition({ top: 10, bottom: 40 }, 1200, { width: 330, height: 200 }, viewport), { left: 942, top: 10 });
});

test("ThreadHoverCardView renders the T3 card with the PR chain", async () => {
  const { ThreadHoverCardView } = await loadModule<typeof import("../src/components/ThreadHoverCard.tsx")>("/src/components/ThreadHoverCard.tsx");
  const root = thread("root", { linkedReview: review(1), title: "Første" });
  const child = thread("child", { parentThreadId: "root", linkedReview: review(2), title: "Andre", branch: "main" });
  const html = render(ThreadHoverCardView, { thread: child, threads: [root, child], projects: [project], agents: [agent], hostname: "ubuntu-desktop" });
  assert.match(html, /role="tooltip"/);
  assert.match(html, /class="t3-hovercard-title">Andre</);
  assert.match(html, /ubuntu-desktop/);
  assert.match(html, /Opus 5\.5/);
  assert.match(html, /kjede · 2/);
  assert.match(html, /#1/);
  assert.doesNotMatch(html, /Vis \d+ flere/);
});

test("Sidebar wires grouped rows, «Vis N flere», badges and the hover card", async () => {
  const sidebar = source("../src/components/Sidebar.tsx");
  assert.match(sidebar, /visibleProjectThreads\(rows/);
  assert.match(sidebar, /diff=\{diffStats\[thread\.id\]\}/);
  assert.match(sidebar, /resolveLabs\(settings\)\.twoLineFolderRows/);
  assert.match(sidebar, /useThreadHoverCard\(!narrow && open\)/);
  assert.match(sidebar, /<ThreadHoverCard thread=\{hoveredThread\}/);
  const { ThreadCard } = await loadModule<typeof import("../src/components/Sidebar.tsx")>("/src/components/Sidebar.tsx");
  const base = { project, agent, selected: false, status: { kind: "age", age: 60_000 } as const, onSelect: () => {} };
  const goal = thread("g", { goalMode: true, goalSummary: "Ship", linkedReview: review(7) });
  const classic = render(ThreadCard, { ...base, thread: goal, diff: { additions: 30, deletions: 4, files: 2 }, subagents: 3 });
  assert.match(classic, /\+30/);
  assert.match(classic, /−4/);
  assert.match(classic, /Mål/);
  assert.match(classic, /3 underagenter/);
  const twoLine = render(ThreadCard, { ...base, thread: goal, hideProject: true, twoLine: true, machine: "ubuntu-desktop",
    diff: { additions: 58, deletions: 0, files: 1 }, rowLayout: { ...DEFAULT_SIDEBAR_ROW, goal: "bottom" } });
  assert.match(twoLine, /ubuntu-desktop/);
  assert.match(twoLine, /\+58/);
  assert.match(twoLine, /#7/);
  assert.match(twoLine, /Mål/);
  const quiet = render(ThreadCard, { ...base, thread: thread("q"), twoLine: true, diff: { additions: 0, deletions: 0, files: 0 } });
  assert.doesNotMatch(quiet, /t3-diff-delta/);
});

test("threadCopyTargets and Sidebar right-click menu expose path, branch, thread link, title, ID and snooze actions", () => {
  const worktreeThread = thread("t-42", { title: "Fiks innlogging", branch: "feat/auth", worktreePath: "/wt/auth" });
  assert.deepEqual(threadCopyTargets(worktreeThread, { projectPath: "/repo/app", origin: "http://127.0.0.1:4321" }), {
    path: "/wt/auth",
    branch: "feat/auth",
    thread: "http://127.0.0.1:4321/?thread=t-42",
    title: "Fiks innlogging",
    id: "t-42",
  });
  // Falls back to project path and active branch when worktreePath / thread.branch are absent.
  assert.deepEqual(threadCopyTargets(thread("t-43", { title: "", branch: null }), { projectPath: "/repo/app", branch: "main", origin: "" }), {
    path: "/repo/app",
    branch: "main",
    thread: "thread:t-43",
    title: "Ny tråd",
    id: "t-43",
  });
  assert.equal(threadDeepLink("a/b", "http://localhost:4321/"), "http://localhost:4321/?thread=a%2Fb");

  const sidebar = source("../src/components/Sidebar.tsx");
  for (const label of [
    "Kopier sti", "Kopier gren", "Kopier trådlenke", "Kopier trådtittel", "Kopier tråd-ID",
    "Slumre · Velg tidspunkt …", "Rediger slumrealternativer",
  ]) {
    assert.ok(sidebar.includes(label), `Sidebar mangler kontekstmenyvalg: ${label}`);
  }
});
