import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import type { AgentStatus, TimelineItem } from "../../shared/protocol.ts";
import {
  activeMinimapIndex, clusterSubagents, filterToolCalls, fisheyeFactor, fisheyeWidths, MINIMAP_MIN_TURNS, minimapEntries, plainPreview,
  subagentClusterSummary, subagentOpenTarget, type SubagentItem,
} from "../src/lib/timeline-minimap.ts";
import { closeSsr, loadModule, render } from "./ssr-render.ts";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
after(closeSsr);

let clock = 0;
const base = (id: string, turnId: string | null) => ({ id, threadId: "t1", turnId, createdAt: ++clock * 1000 });
const user = (id: string, text: string, turnId: string | null = id): TimelineItem => ({ ...base(id, turnId), type: "user", text });
const assistant = (id: string, text: string, turnId: string): TimelineItem => ({ ...base(id, turnId), type: "assistant", text, streaming: false });
const tool = (id: string, status: "running" | "done" | "error"): TimelineItem => ({ ...base(id, "x"), type: "tool", name: id, status });
const thinking = (id: string, streaming: boolean): TimelineItem => ({ ...base(id, "x"), type: "thinking", text: "hm", streaming });
const subagent = (id: string, status: SubagentItem["status"], createdAt: number, agentId = "acp:codex"): SubagentItem => ({
  id, threadId: "t1", turnId: "x", createdAt, type: "subagent", taskId: `task-${id}`, childThreadId: `child-${id}`, title: `Oppgave ${id}`,
  isolation: "shared", agentId, modelId: null, worktreePath: null, branch: null, status,
});

test("minimap entries pair every prompt with the final answer of its turn", () => {
  const entries = minimapEntries([
    user("u1", "  Første\n  spørsmål "), assistant("a1", "Mellomsvar", "u1"), assistant("a2", "## Endelig\n**svar** med `kode`", "u1"),
    user("u2", "Andre"),
    user("u3", "Tredje"), assistant("a3", "Se [lenken](https://example.com) og\n\n- punkt", "u3"),
  ]);
  assert.deepEqual(entries.map(({ id }) => id), ["u1", "u2", "u3"]);
  assert.equal(entries[0].prompt, "Første spørsmål");
  assert.equal(entries[0].preview, "Endelig svar med kode");
  assert.equal(entries[1].preview, "");
  assert.equal(entries[2].preview, "Se lenken og punkt");
  assert.equal(MINIMAP_MIN_TURNS, 4);
  const long = plainPreview("ord ".repeat(200), 50);
  assert.ok(long.length <= 50 && long.endsWith("…"));
  assert.equal(plainPreview("```ts\nconst a = 1;\n```\nEtter koden"), "Etter koden");
});

test("the fisheye wave peaks at the hovered dash and falls off smoothly on both sides", () => {
  assert.equal(fisheyeFactor(0), 1);
  assert.ok(fisheyeFactor(1) > fisheyeFactor(2) && fisheyeFactor(2) > fisheyeFactor(4));
  assert.ok(fisheyeFactor(6) < 0.01);
  assert.deepEqual(fisheyeWidths(4, null), [8, 8, 8, 8]);
  const widths = fisheyeWidths(9, 4, { base: 8, boost: 12, sigma: 1.6 });
  assert.equal(widths[4], 20);
  assert.equal(widths[3], widths[5]);
  assert.ok(widths[4] > widths[3] && widths[3] > widths[2] && widths[2] > widths[0]);
  assert.ok(widths[0] >= 8 && widths[0] < 9);
  assert.deepEqual(fisheyeWidths(0, 0), []);
});

test("the active minimap turn is the last prompt above the reading line", () => {
  assert.equal(activeMinimapIndex([-900, -400, 120, 800], 600), 2);
  assert.equal(activeMinimapIndex([-900, -400, 500, 800], 600), 1);
  assert.equal(activeMinimapIndex([300, 800], 600), 0);
  assert.equal(activeMinimapIndex([null, null], 600), -1);
});

test("two or more subagents in a turn collapse into one cluster at the first one's place", () => {
  type Entry = { kind: "text"; id: string } | { kind: "sub"; item: SubagentItem };
  const pick = (entry: Entry) => entry.kind === "sub" ? entry.item : undefined;
  const a = subagent("a", "running", 1000);
  const b = subagent("b", "done", 2000);
  const rows: Entry[] = [{ kind: "text", id: "intro" }, { kind: "sub", item: a }, { kind: "text", id: "mid" }, { kind: "sub", item: b }];
  const clustered = clusterSubagents(rows, pick);
  assert.equal(clustered.length, 3);
  assert.deepEqual(clustered[1], { cluster: [a, b] });
  assert.deepEqual(clustered[2], { kind: "text", id: "mid" });
  const single: Entry[] = [{ kind: "sub", item: a }, { kind: "text", id: "x" }];
  assert.deepEqual(clusterSubagents(single, pick), single);
});

test("the cluster summary counts working subagents, lists titles and measures elapsed time", () => {
  const items = [subagent("a", "running", 10_000), subagent("b", "running", 12_000), subagent("c", "done", 11_000), subagent("d", "running", 13_000)];
  const live = subagentClusterSummary(items, 35_000);
  assert.equal(live.label, "4 subagenter");
  assert.equal(live.status, "3 jobber");
  assert.equal(live.waiting, "Venter på 3 subagenter");
  assert.deepEqual(live.titles, ["Oppgave a", "Oppgave b", "Oppgave d"]);
  assert.equal(live.elapsedMs, 25_000);
  const done = subagentClusterSummary(items, 99_000, () => false);
  assert.equal(done.status, "Ferdig");
  assert.equal(done.waiting, "");
  assert.equal(done.elapsedMs, 3_000);
  assert.equal(subagentClusterSummary([subagent("e", "error", 1)], 5, () => false).status, "1 feilet");
  assert.equal(subagentClusterSummary([subagent("e", "running", 1)], 5).waiting, "Venter på 1 subagent");
});

test("«Åpne underagent i» decides plain clicks; Ctrl/⌘- and middle-click always open the main view", () => {
  assert.equal(subagentOpenTarget(undefined), "side-panel");
  assert.equal(subagentOpenTarget("side-panel", { button: 0 }), "side-panel");
  assert.equal(subagentOpenTarget("main-view", { button: 0 }), "main-view");
  assert.equal(subagentOpenTarget("side-panel", { ctrlKey: true }), "main-view");
  assert.equal(subagentOpenTarget("side-panel", { metaKey: true }), "main-view");
  assert.equal(subagentOpenTarget("side-panel", { button: 1 }), "main-view");
});

test("tool-call visibility: all, hide successful, zen", () => {
  const items = [tool("ok", "done"), tool("run", "running"), tool("bad", "error"), thinking("think", false), thinking("live", true),
    assistant("ans", "Svar", "x")];
  const ids = (list: TimelineItem[]) => list.map(({ id }) => id);
  assert.deepEqual(ids(filterToolCalls(items, "all")), ["ok", "run", "bad", "think", "live", "ans"]);
  assert.deepEqual(ids(filterToolCalls(items, undefined)), ids(items));
  assert.deepEqual(ids(filterToolCalls(items, "hide-successful")), ["run", "bad", "think", "live", "ans"]);
  assert.deepEqual(ids(filterToolCalls(items, "zen")), ["run", "live", "ans"]);
});

test("the cluster renders stacked marks, counts, the waiting line and a Stopp button", async () => {
  const { SubagentCluster, SubagentWaitingLine } = await loadModule<typeof import("../src/components/SubagentCluster.tsx")>(
    "/src/components/SubagentCluster.tsx");
  const items = ["a", "b", "c", "d"].map((id, index) => subagent(id, "running", 1000 + index * 1000));
  const agents = [{ id: "acp:codex", brand: "codex", name: "Codex" }] as unknown as AgentStatus[];
  const html = render(SubagentCluster, { items, agents, now: 26_000, renderCard: () => null });
  assert.match(html, /4 subagenter/);
  assert.match(html, /4 jobber/);
  assert.match(html, /25s/);
  assert.match(html, /\+1/);
  assert.match(html, /aria-expanded="false"/);
  const waiting = render(SubagentWaitingLine, { items, now: 26_000, onStop: () => {} });
  assert.match(waiting, /Venter på 4 subagenter/);
  assert.match(waiting, /Oppgave a, Oppgave b, Oppgave c, Oppgave d/);
  assert.match(waiting, />Stopp underagenter</);
  assert.match(waiting, /aria-label="Stopp de 4 underagentene som kjører"/);
  assert.equal(render(SubagentWaitingLine, { items: items.map((item) => ({ ...item, status: "done" as const })), now: 1 }), "");
});

test("the minimap stays out of server render and narrow viewports, and renders dashes when shown", async () => {
  const { TimelineMinimap } = await loadModule<typeof import("../src/components/TimelineMinimap.tsx")>("/src/components/TimelineMinimap.tsx");
  const entries = ["1", "2", "3", "4"].map((id) => ({ id, prompt: `Spørsmål ${id}`, preview: "Svar" }));
  const scroller = { current: null };
  assert.equal(render(TimelineMinimap, { entries, scroller }), "");
  const forced = render(TimelineMinimap, { entries, scroller, force: true });
  assert.match(forced, /aria-label="Meldingsoversikt"/);
  assert.equal(forced.match(/t3-minimap-dash/g)?.length, 4);
  assert.match(forced, /Gå til melding 2: Spørsmål 2/);
  assert.equal(render(TimelineMinimap, { entries: entries.slice(0, 3), scroller, force: true }), "");
});

test("the timeline mounts the minimap in the main view and honours the subagent and tool-call settings", () => {
  const timeline = source("../src/components/Timeline.tsx");
  assert.match(timeline, /\{!source && <TimelineMinimap entries=\{minimap\} scroller=\{scroller\} \/>\}/);
  assert.match(timeline, /filterToolCalls\(turn\.visible, toolVisibility\)/);
  assert.match(timeline, /subagentOpenTarget\(settings\.subagentOpenTarget, event\)/);
  assert.match(timeline, /Promise\.allSettled\(running\.map\(\(id\) => store\.client\.stopThread\(id\)\)\)/, "«Stopp underagenter» stops the children");
  assert.match(timeline, /onAuxClick=/);
  const css = source("../src/components/timeline-minimap.css");
  assert.match(css, /prefers-reduced-motion: no-preference/);
  assert.match(css, /-webkit-line-clamp: 3/);
});
