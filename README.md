# Agentic Code

**A local-first coding workspace for official ACP agents, Git worktrees and multi-host code reviews.**

[![License: MIT](https://img.shields.io/badge/license-MIT-6366f1.svg)](LICENSE)
![Node.js 22.18+](https://img.shields.io/badge/node-%E2%89%A522.18-3c873a.svg)
![React 19](https://img.shields.io/badge/react-19-149eca.svg)
![Status: preview](https://img.shields.io/badge/status-preview-f59e0b.svg)

Agentic Code runs the coding agents you already have installed — Claude Code, Codex, Gemini CLI, OpenCode, Cursor, GitHub Copilot and more — behind one calm interface. Each agent runs as a local process on your machine and speaks the [Agent Client Protocol](https://agentclientprotocol.com) (ACP). A small Node.js server binds to loopback, keeps your threads in a local SQLite file and streams every turn to a React UI in the browser or an optional Electron window.

> The interface is in Norwegian Bokmål. The code, protocol and documentation are in English.

![Agentic Code workspace in dark mode with a streaming thread, a pending approval and the Git panel showing GitLab merge request #42](docs/screenshots/workspace-dark.png)

## Highlights

- **17 official agents, one workspace.** 16 ACP adapters plus Pi. The six most common (Claude Code, Codex, Gemini CLI, OpenCode, Cursor, GitHub Copilot) come first, and *Flere agenter (11)* holds the rest. A built-in demo agent works without installing or signing in.
- **Ready on first launch.** Installed CLIs are detected in the background at startup. A newly detected agent that answers a session handshake is enabled automatically. If you turn it off later, it stays off.
- **1-click favorite models.** Star models from any agent and switch between them from the composer. Global model search covers every agent.
- **Automatic fallback.** When a provider hits a rate or usage limit before it has produced any output, the turn retries on your fallback agent. The thread then stays on that agent.
- **Approvals that stay out of the way.** Tool and command permissions appear inline. Press `Enter` to allow or `Esc` to deny. Permission modes and plan mode are set per project or per thread.
- **Local Git built in.** Stage, unstage, review diffs and commit from the Git panel. Threads can run in their own Git worktree and branch.
- **9 Git hosts.** GitHub, GitLab, Bitbucket, Codeberg, Azure DevOps and Gitea/Forgejo, plus GitHub Enterprise, GitLab Self-Managed and Gerrit for self-hosted setups. Link a pull request, merge request or change to a thread and open the compare view in one click.
- **Built-in MCP thread bridge.** Each turn gets a short-lived, token-protected MCP endpoint, so an agent can list, search, read and message other threads in the same project.
- **Project actions.** Save commands such as `npm test` per project and run them from the Git panel. Each run has a time limit.
- **Usage view.** Token use per agent in rolling 5-hour and 7-day windows.
- **Electron shell preview.** The same UI in a sandboxed desktop window, with no extra server to manage.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/draft-light.png" alt="Light mode draft view with project, workspace and agent pickers and a favorite model bar"></td>
    <td width="50%"><img src="docs/screenshots/settings-agents.png" alt="Settings with six primary agents and a collapsed list of eleven more"></td>
  </tr>
  <tr>
    <td align="center"><sub>Calm draft view in light mode, with 1-click favorites</sub></td>
    <td align="center"><sub>Four-tab Settings with 6 primary agents + <i>Flere agenter (11)</i></sub></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/screenshots/setup-wizard.png" alt="Three-step setup wizard listing detected agents and install commands"></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><sub>Three-step setup: detect and install, sign in and verify, enable and start</sub></td>
  </tr>
</table>

## Quick start

You need **Node.js 22.18 or later** and Git. No native build step is required: the server runs TypeScript directly with Node's type stripping and uses the built-in `node:sqlite` module.

```bash
git clone https://github.com/bejulian1/agentic-code.git
cd agentic-code
npm install
npm run build
npm start
```

Open **http://127.0.0.1:4321**. Add a project folder, pick an agent and start a thread. The built-in *Lokal demo* agent is enabled by default, so you can try the app before you install a real agent.

| Command | What it does |
|---|---|
| `npm run dev` | API server plus Vite dev server with hot reload on http://127.0.0.1:5173 |
| `npm run build` | Type-checks every package, then builds the web UI into `web/dist` |
| `npm start` | Serves the built UI and API on http://127.0.0.1:4321 |
| `npm run demo -- "Hello"` | Runs one turn through the built-in demo driver in the terminal |
| `npm run typecheck` | Runs `tsc` for shared, server, web and desktop |

**Configuration.** Set `PORT` to change the port. Data is stored in `~/.local/share/agentic-code/agentic-code.db`. Set `AGENTIC_CODE_DATA_DIR` to store it somewhere else.

**Desktop window (preview).** Electron is not a dependency. After `npm run build`, run `npx electron desktop/src/main.cjs`. The window starts its own loopback server on a free port.

### Connecting agents

Install any supported CLI, sign in with that CLI's own login command, then click *Finn installerte agenter* in the setup wizard. Each agent card shows its install command and current status. Agent processes run with a filtered environment, and Agentic Code never stores provider API keys.

## Architecture

```
agentic-code/
├── shared/    Agent catalog, Git host detection, review links and wire types (protocol.ts)
├── server/    Loopback HTTP + WebSocket server, SQLite store, ACP client, turn runner, MCP bridge
├── web/       React 19 + Tailwind CSS v4 UI built with Vite
└── desktop/   Electron main process and preload (optional)
```

- **Server** (`server/src`): `index.ts` serves the API and static UI on `127.0.0.1` and rejects API requests whose `Host` is not loopback. `runner.ts` drives one ACP session per turn and handles fallback and approvals. `acp-client.ts` speaks JSON-RPC over the agent's stdio. `git.ts` wraps the Git CLI. `mcp-bridge.ts` exposes the thread tools.
- **Protocol** (`shared/protocol.ts`): the REST route table and the WebSocket event contract shared by server and UI.
- **UI** (`web/src`): a single store (`state/store.tsx`) follows server events and keeps the timeline, composer, Git panel and overlays in sync.

## Status

Agentic Code is an early preview. It is developed and tested on Linux. macOS and Windows have had little testing. The UI language is Norwegian Bokmål. Packaged installers come later, and APIs and storage may change between versions.

## License and credits

Released under the [MIT License](LICENSE). See [CREDITS.md](CREDITS.md) for the people and AI models behind the project. Agentic Code is a spin-off of the open-source [Agentic Desktop](https://github.com/bejulian1/agentic-desktop) project, which its Git host parser is adapted from.

Agent names and logos belong to their respective owners. Agentic Code is an independent project and is not affiliated with or endorsed by any agent or Git hosting provider.
