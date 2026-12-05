export default function connectAgenticCode(pi) {
  const config = process.env.AGENTIC_CODE_PI_MCP_SERVERS;
  delete process.env.AGENTIC_CODE_PI_MCP_SERVERS;
  if (!pi.registerMcpServer) return;
  const servers = JSON.parse(config ?? "[]");
  const used = new Set();
  for (const server of servers) {
    const name = server.name.replace(/[^a-z0-9_-]/gi, "_");
    const key = name.toLowerCase().replaceAll("-", "_");
    if (used.has(key) || server.type === "sse") continue;
    used.add(key);
    const pairs = entries => Object.fromEntries(entries.map(({ name, value }) => [name, value]));
    const config = server.type === "http" ? { url: server.url, headers: pairs(server.headers) }
      : { command: server.command, args: server.args, env: pairs(server.env) };
    pi.registerMcpServer(name, { ...config, exposure: "direct" });
  }
}
