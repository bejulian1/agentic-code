import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import type { QueuedTurnItem } from "../../shared/protocol.ts";
import { SLASH_COMMANDS } from "../src/lib/composer-suggest.ts";
import {
  followUpLabel, isFollowUpInvert, orderedQueue, parseSlashCommand, queuePreview, resolveFollowUpDelivery, SLASH_COMMANDS_V2,
} from "../src/lib/follow-up.ts";
import { closeSsr, loadModule, render } from "./ssr-render.ts";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
after(closeSsr);

const item = (id: string, text: string, createdAt: number, extra: Partial<QueuedTurnItem> = {}): QueuedTurnItem => ({
  id, requestId: `req-${id}`, threadId: "t1", text, mode: "queue", createdAt, ...extra,
});

test("Ctrl/Cmd+Enter flips the follow-up delivery for one message", () => {
  assert.equal(resolveFollowUpDelivery("steer", false), "steer");
  assert.equal(resolveFollowUpDelivery("steer", true), "queue");
  assert.equal(resolveFollowUpDelivery("queue", false), "queue");
  assert.equal(resolveFollowUpDelivery("queue", true), "steer");
  // An unknown persisted value behaves like the default (steer).
  assert.equal(resolveFollowUpDelivery("bogus" as "steer", false), "steer");
  assert.equal(isFollowUpInvert({ ctrlKey: true, metaKey: false }, false), true);
  assert.equal(isFollowUpInvert({ ctrlKey: true, metaKey: false }, true), false);
  assert.equal(isFollowUpInvert({ ctrlKey: false, metaKey: true }, true), true);
  assert.equal(followUpLabel("steer").short, "Styr");
  assert.equal(followUpLabel("queue").short, "Kø");
});

test("SLASH_COMMANDS_V2 keeps the existing commands and adds /goal, /compact, /steer and /find", () => {
  const ids = SLASH_COMMANDS_V2.map((command) => command.id);
  for (const id of ["plan", "model", "diff", "files", "terminal", "fork", "clear", "goal", "compact", "steer", "find"]) {
    assert.ok(ids.includes(id as never), id);
  }
  assert.equal(new Set(ids).size, ids.length, "no duplicates");
  assert.deepEqual(ids.slice(0, SLASH_COMMANDS.length), SLASH_COMMANDS.map((command) => command.id), "existing order first");
  for (const command of SLASH_COMMANDS_V2) assert.equal(command.label, `/${command.id}`);
  assert.equal(SLASH_COMMANDS_V2.find((command) => command.id === "steer")?.running, true);
});

test("slash commands parse with their argument", () => {
  assert.deepEqual(parseSlashCommand("/goal  Ship the release ")?.argument, "Ship the release");
  assert.equal(parseSlashCommand("/GOAL x")?.command.id, "goal");
  assert.equal(parseSlashCommand("/compact")?.argument, "");
  assert.equal(parseSlashCommand("/nope"), null);
  assert.equal(parseSlashCommand("not a command"), null);
  assert.equal(parseSlashCommand("src/app.ts"), null);
});

test("queue previews collapse whitespace and cut on a word boundary", () => {
  assert.equal(queuePreview("  fix\n\nthe   tests  "), "fix the tests");
  const long = "word ".repeat(40);
  const preview = queuePreview(long, 50);
  assert.ok(preview.length <= 50);
  assert.ok(preview.endsWith("…"));
  assert.doesNotMatch(preview, /wor…$/, "cut lands between words");
  assert.equal(queuePreview("x".repeat(60), 20), `${"x".repeat(19)}…`);
});

test("queue order is oldest first with 1-based positions", () => {
  const ordered = orderedQueue([item("b", "second", 20), item("a", "first", 10), item("c", "third", 30)]);
  assert.deepEqual(ordered.map(({ item: entry, position }) => [entry.id, position]), [["a", 1], ["b", 2], ["c", 3]]);
});

test("QueueSteerBar renders positions, previews, attachments and the steer action while running", async () => {
  const { QueueSteerBar } = await loadModule<typeof import("../src/components/QueueSteerBar.tsx")>("/src/components/QueueSteerBar.tsx");
  const items = [
    item("b", "Then update the docs", 20, { attachmentIds: ["x", "y"] }),
    item("a", "Run   the\nfull test suite", 10),
    item("s", "Use the new API", 30, { mode: "steer" }),
  ];
  const noop = () => {};
  const html = render(QueueSteerBar, { items, running: true, onSteer: noop, onRemove: noop, onEdit: noop });
  assert.match(html, /aria-label="Meldinger i kø"/);
  assert.match(html, /3 meldinger i kø/);
  assert.match(html, /Ctrl\+Enter bytter mellom Styr og Kø/);
  const positions = [...html.matchAll(/class="t3-queue-pos"[^>]*>(\d+)</g)].map((match) => match[1]);
  assert.deepEqual(positions, ["1", "2", "3"]);
  assert.ok(html.indexOf("Run the full test suite") < html.indexOf("Then update the docs"), "oldest first, whitespace collapsed");
  assert.match(html, /title="2 vedlegg"/);
  assert.equal(html.match(/Styr nå/g)?.length, 2, "items already steering have no steer button");
  assert.match(html, /Styring/);
  assert.match(html, /aria-label="Fjern melding 1 fra køen"/);
  assert.match(html, /aria-label="Rediger melding 2"/);
});

test("QueueSteerBar hides steering when idle, editing without onEdit, and itself when empty", async () => {
  const { QueueSteerBar } = await loadModule<typeof import("../src/components/QueueSteerBar.tsx")>("/src/components/QueueSteerBar.tsx");
  const noop = () => {};
  const idle = render(QueueSteerBar, { items: [item("a", "hello", 1)], onSteer: noop, onRemove: noop });
  assert.doesNotMatch(idle, /Styr nå/);
  assert.doesNotMatch(idle, /Rediger/);
  assert.match(idle, /1 melding i kø/);
  assert.match(idle, /Sendes når agenten er klar/);
  assert.equal(render(QueueSteerBar, { items: [], onSteer: noop, onRemove: noop }), "");
});

test("inline editing saves with Lagre/Enter, cancels with Avbryt/Escape and stays inside its shortcut scope", () => {
  const bar = source("../src/components/QueueSteerBar.tsx");
  assert.match(bar, />Lagre</);
  assert.match(bar, />Avbryt</);
  assert.match(bar, /t3-queue-edit" data-shortcut-scope=""/);
  assert.match(bar, /event\.key === "Escape"/);
  assert.match(bar, /event\.key === "Enter" && !event\.shiftKey && !event\.nativeEvent\.isComposing/);
  assert.match(bar, /onSteer\(item\.id\)/);
});
