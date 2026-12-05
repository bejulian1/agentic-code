import { createInterface } from "node:readline";

const url = process.env.AGENTIC_CODE_MCP_URL;
const token = process.env.AGENTIC_CODE_MCP_TOKEN;
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
const controller = new AbortController();
input.on("close", () => controller.abort());

input.on("line", async line => {
  let request;
  try { request = JSON.parse(line); }
  catch { return; }

  try {
    const response = await fetch(url, {
      method: "POST", redirect: "error", signal: controller.signal,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: line,
    });
    if (response.status === 202) return;
    if (!response.ok) throw new Error();
    process.stdout.write(JSON.stringify(await response.json()) + "\n");
  } catch {
    if (!controller.signal.aborted && Object.hasOwn(request ?? {}, "id")) {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id,
        error: { code: -32603, message: "Trådbroen kunne ikke fullføre forespørselen." } }) + "\n");
    }
  }
});
