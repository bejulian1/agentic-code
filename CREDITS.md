# Credits

## Author

**[bejulian1](https://github.com/bejulian1)** created Agentic Code, set its direction and product requirements, and decides what ships.

## AI-assisted development

Agentic Code was built with AI coding agents working under the author's direction. Each model's contribution is listed below as it happened. Commits that a model helped write carry a matching `Co-authored-by` trailer in the development history. The public repository starts from a single squashed import commit.

| Model | Contribution |
|---|---|
| **GPT 6.2 Astra** (OpenAI Codex) | Standalone foundation: package layout, shared wire contracts and route table, agent catalog, Git host detection, Tailwind theme and the first tests. |
| **GPT 6.2 Sol** (OpenAI Codex) | SQLite persistence and project Git routes, the core web shell, the ACP agent runner, MCP thread bridge and WebSocket events, secondary views and the Electron preview, and the server and web fixes from both review rounds. |
| **Claude Opus 5.5** (Anthropic) | Two independent hands-on UX and code reviews in a headless browser (Wave 4 and the Wave 6 re-review), the final polish (one-line sidebar footer, auto-enabling newly detected agents, plan step state, short action timings), the screenshots, this documentation and the public release. |
| **Gemini 4 Neon** (Google) | Planning and coordination of the build waves, the Wave 3 integration of server, web shell and overlays, merging, and verification between waves. |

## Upstream

- The Git host parser is adapted from [Agentic Desktop](https://github.com/bejulian1/agentic-desktop), the author's MIT-licensed desktop app.
- Built with [React](https://react.dev), [Vite](https://vite.dev), [Tailwind CSS](https://tailwindcss.com), [Lucide](https://lucide.dev), [ws](https://github.com/websockets/ws) and the [Agent Client Protocol](https://agentclientprotocol.com).

Agent and Git host names and logos are trademarks of their respective owners. They are used only to identify compatible tools.
