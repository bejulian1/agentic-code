# Agentic Code

**A local-first coding workspace for official coding agents, Git worktrees and multi-host code reviews.**

[![License: MIT](https://img.shields.io/badge/license-MIT-6366f1.svg)](LICENSE)
![Node.js 22.18+](https://img.shields.io/badge/node-%E2%89%A522.18-3c873a.svg)
![React 19](https://img.shields.io/badge/react-19-149eca.svg)
![Status: preview](https://img.shields.io/badge/status-preview-f59e0b.svg)

Agentic Code runs the coding agents you already have installed (Claude Code, Codex, Gemini CLI, OpenCode, Cursor, GitHub Copilot, Antigravity and more) behind one calm interface. Each agent runs as a local process on your machine. Most agents connect over the [Agent Client Protocol](https://agentclientprotocol.com) (ACP). Codex and Claude Code can also run through their official `codex` and `claude` CLIs. A small Node.js server binds to loopback, keeps your threads in a local SQLite file and streams every turn to a React UI in the browser or an optional Electron window.

> The interface is in Norwegian Bokmål. The code, protocol and documentation are in English.

![Agentic Code in dark mode: the inbox sidebar with Arbeider and Ferdig docks, a finished thread folded under "Jobbet i 3 min 12 s" with a diff summary strip, the floating composer, and the Workspace card linked to GitHub pull request #128](docs/screenshots/workspace-dark.png)

## Highlights

### Inbox sidebar

- **One inbox across projects.** Threads are listed newest first with project, branch, review link and agent. A dot marks unread replies, and finished turns show *Ferdig*.
- **`Arbeider` and `Ferdig` docks.** Running threads move to the docked *Arbeider* (Working) section with a live timer. Settled threads collect in *Ferdig* (Settled). Both docks can be collapsed.
- **Your layout, your choice.** Group threads by project, or keep active threads in place instead of moving them to the dock. Both settings are saved and apply immediately.
- **Thread context menu.** Right-click a thread, or use its `…` button, to pin, settle, mark as unread, snooze, rename, filter by project, open project settings or delete.

### Model picker

![Two-column model picker with a favorites and agent icon rail, model search, numbered shortcuts and a reasoning effort column](docs/screenshots/model-picker-dark.png)

- **Two columns.** The left column has a rail with `★` favorites and one icon per agent, a global model search and the model list. The right column sets the reasoning effort (*Tenkeinnsats*) from *Lav* to *Maks*.
- **Favorites one keystroke away.** Star models from any agent. With the picker open, press `1` to `8` on the favorites rail, or `Alt+1` to `Alt+8` while you search or browse an agent, to pick one of the first eight rows.

### Agents and sign-in

![Light mode settings with a grouped, searchable sidebar and the providers master-detail view showing the Codex runtime fields Binærsti, CODEX_HOME and Skyggemappe](docs/screenshots/settings-providers-light.png)

- **17 agents.** 16 ACP adapters plus Pi. The six most common come first, and the rest are one click away. A built-in demo agent works without installing or signing in.
- **Native Codex and Claude Code.** When the ACP adapter is not installed, turns run through the official `codex` and `claude` CLIs. Sign in with ChatGPT or with your Claude account from the setup wizard. Codex supports a custom `CODEX_HOME` and a separate *Skyggemappe* (shadow home), which keeps `auth.json` per account and shares the rest.
- **Google sign-in for Antigravity and Gemini.** The wizard opens Google's sign-in page and gives you a field to paste the authorization code back in.
- **ACP registry and your own ACP commands.** The setup wizard lists the supported ACP registry agents with search. You can also add any local ACP agent with its command, arguments and environment variables. Built-in providers accept a binary path, start arguments and environment variables too.
- **Ready on first launch.** Installed CLIs are detected in the background at startup. A newly detected agent that answers a session handshake is enabled automatically. If you turn it off later, it stays off.
- **Automatic fallback.** When a provider hits a rate or usage limit before it has produced any output, the turn retries on your fallback agent.
- **Rich answers.** Assistant messages render GFM tables, task lists and GitHub-style callouts (`> [!NOTE]`, `[!TIP]`, `[!WARNING]` …), KaTeX maths (`$…$`, `$$…$$`, `\[…\]`, bundled offline, and `$100` stays money), links with their GitHub, GitLab, MDN, npm or localhost mark (bare PR and MR links become `PR #128` and `!42` pills), code blocks with file-type icons, syntax colours, *Kopier* and a *Forhåndsvis | Kode* toggle that runs HTML and SVG in a sandboxed frame with no network access (the frame gets theme variables such as `--background`, `--card` and `--accent`, so inline charts match the app), and ` ```mermaid ` diagrams drawn as SVG in the active theme with a *Diagram | Kode* toggle. Mermaid loads on first use and runs with `securityLevel: "strict"`. While an answer streams, finished blocks are not parsed or rendered again. *Innstillinger › Utseende › Vis matematikk (LaTeX)* turns maths off.
- **Approvals that stay out of the way.** Tool and command permissions appear inline. Press `Enter` to allow or `Esc` to deny. Permission modes and plan mode are set per project or per thread.

### Settings

- **11 sections in four groups.** *App* (General, Appearance, Chat and timeline, Shortcuts), *Agenter* (Providers, Threads and defaults), *Kode* (Projects, Source control and Git, Worktrees) and *System* (Storage and data, About).
- **Searchable.** Press `/` to search every setting.
- **Preferences that apply live.** Theme, density, font size, composer style, auto-folding of work steps, `Enter` to send, completion notifications, default agent, model, reasoning effort and permission mode, default editor (VS Code, Cursor, Zed or terminal) and the worktree branch prefix.
- **Storage you can see.** *Lagring og data* shows the real database size and thread counts. Export every thread as JSON or Markdown, without API keys or environment variables, and clear out archived threads.

### Git, worktrees and reviews

- **Local Git built in.** Stage, unstage, review diffs and commit from the Git panel. Threads can run in their own Git worktree and branch.
- **Workspace card.** A floating card next to the thread shows the branch, the linked review, changed files, *Commit og push*, worktrees and an *Open in editor* action. One click switches it to a full diff view.
- **Åpne en flate.** The right panel opens on a calm launcher: *Arbeidsområde* (W), *Diff* (D), *Endringer & commit* (C), *Arbeidstrær* (T), *Prosjektskript* (S) and *Knytt til PR/MR* (P). Surfaces that the project or thread cannot use are muted.
- **9 Git hosts.** GitHub, GitLab, Bitbucket, Codeberg, Azure DevOps and Gitea/Forgejo, plus GitHub Enterprise, GitLab Self-Managed and Gerrit for self-hosted setups. Link a pull request (`#128`), merge request (`!42`) or change to a thread and open the compare view in one click.
- **Built-in MCP thread bridge.** Each turn gets a short-lived, token-protected MCP endpoint, so an agent can list, search, read and message other threads in the same project.
- **Project actions.** Save commands such as `npm test` per project and run them from the Git panel. Each run has a time limit.

### Usage

![Usage view in dark mode with Tokens, Kostnad and Grenser tabs, showing hatched session and weekly activity bars per agent](docs/screenshots/usage-limits-dark.png)

- **Three views.** *Tokens* shows processed tokens per agent with a share bar and a breakdown table. *Kostnad* keeps the same breakdown and marks cost as not reported, because local agents do not report it yet. *Grenser* (Limits) shows hatched activity bars for the rolling 5-hour session and 7-day week, with a countdown to each reset.
- **Rolling windows.** Switch between the last 24 hours, 7, 30 and 90 days.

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

Install any supported CLI, then open the setup wizard (*Legg til leverandør*). It has three steps: choose the provider, name it, then set up its runtime and sign in. Each provider shows its install command and current status, and *Finn installerte* scans your `PATH` again. Sign-in happens through each CLI's own login flow, and the credentials stay where that CLI keeps them. Agent processes run with a filtered environment. Environment variables you add to a provider are stored in the local SQLite file and are left out of exports.

## Architecture

```
agentic-code/
├── shared/    Agent catalog, Git host detection, review links and wire types (protocol.ts)
├── server/    Loopback HTTP + WebSocket server, SQLite store, ACP client, native CLI runtimes, turn runner, MCP bridge
├── web/       React 19 + Tailwind CSS v4 UI built with Vite
└── desktop/   Electron main process and preload (optional)
```

- **Server** (`server/src`): `index.ts` serves the API and static UI on `127.0.0.1` and rejects API requests whose `Host` is not loopback. `runner.ts` drives one session per turn and handles fallback and approvals. `acp-client.ts` speaks JSON-RPC over the agent's stdio. `agents/` holds runtime detection, the native `codex` and `claude` drivers and the sign-in sessions. `http/` holds the route handlers, including storage stats and export. `git.ts` wraps the Git CLI. `mcp-bridge.ts` exposes the thread tools.
- **Protocol** (`shared/protocol.ts`): the REST route table and the WebSocket event contract shared by server and UI.
- **UI** (`web/src`): a single store (`state/store.tsx`) follows server events and keeps the sidebar, timeline, composer, workspace card and overlays in sync.

## Status

Agentic Code is an early preview. It is developed and tested on Linux. macOS and Windows have had little testing. The UI language is Norwegian Bokmål. Packaged installers come later, and APIs and storage may change between versions.

The screenshots use a demo setup with example repositories and stand-in agent CLIs, so the names, accounts and numbers in them are made up.

## License and credits

Released under the [MIT License](LICENSE). See [CREDITS.md](CREDITS.md) for the people and AI models behind the project. Agentic Code is a spin-off of the open-source [Agentic Desktop](https://github.com/bejulian1/agentic-desktop) project, which its Git host parser is adapted from.

Agent names and logos belong to their respective owners. Agentic Code is an independent project and is not affiliated with or endorsed by any agent or Git hosting provider.
