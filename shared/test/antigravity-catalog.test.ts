import assert from "node:assert/strict";
import test from "node:test";
import { AGENT_CATALOG, PRIMARY_AGENT_IDS, splitAgentsByTier } from "../agents.ts";
import { ANTIGRAVITY_AUTH_METHODS } from "../protocol.ts";

test("Antigravity is the sole primary Google coding provider", () => {
  const { primary, extra } = splitAgentsByTier(AGENT_CATALOG);
  const agent = primary.find(({ id }) => id === "acp:antigravity");
  assert.ok(agent);
  assert.deepEqual(agent.args, ["acp"]);
  assert.deepEqual(agent.loginCommand, ["agy", "acp", "--login"]);
  assert.equal(agent.brand, "antigravity");
  assert.deepEqual(primary.map(({ id }) => id), [...PRIMARY_AGENT_IDS]);
  assert.ok(![...primary, ...extra].some(({ id, command }) => id === "acp:gemini" || command === "gemini"));
  assert.deepEqual([...ANTIGRAVITY_AUTH_METHODS], ["google-account", "gemini-enterprise", "gemini-api-key", "vertex-ai"]);
});
