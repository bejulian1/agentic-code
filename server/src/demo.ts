import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import type { TimelineItem } from "../../shared/protocol.ts";

/** Yields successive versions of one timeline item, in the same form as WS upserts. */
export async function* runDemoTurn(threadId: string, turnId: string, prompt: string, signal?: AbortSignal): AsyncGenerator<TimelineItem> {
  signal?.throwIfAborted();
  const item = { id: randomUUID(), threadId, turnId, createdAt: Date.now(), type: "assistant" } as const;
  const first = "Den lokale demoen mottok meldingen din.";
  yield { ...item, text: first, streaming: true };
  await setTimeout(60, undefined, { signal });
  yield { ...item, text: `${first}\n\n${prompt}`, streaming: false };
}

if (import.meta.main) {
  for await (const item of runDemoTurn("demo", randomUUID(), process.argv.slice(2).join(" ") || "Hei, Agentic Code!")) {
    if (item.type === "assistant" && !item.streaming) console.log(item.text);
  }
}
