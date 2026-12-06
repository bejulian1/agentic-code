# Credits

## Author

**[bejulian1](https://github.com/bejulian1)** created Agentic Code, set its direction and product requirements, and decides what ships.

## AI-assisted development

Agentic Code was built with AI coding agents working under the author's direction. Each model's contribution is listed below as it happened. Most commits that a model helped write carry a matching `Co-authored-by` trailer in the development history, but not all of them: some coordinated multi-model waves were merged or committed without one, so the tables below are the complete record. The public repository is published as clean import commits without test suites.

### 0.1.0: first public release

| Model | Contribution |
|---|---|
| **GPT 6.2 Astra** (OpenAI Codex) | Standalone foundation: package layout, shared wire contracts and route table, agent catalog, Git host detection, Tailwind theme and the first tests. |
| **GPT 6.2 Sol** (OpenAI Codex) | SQLite persistence and project Git routes, the core web shell, the ACP agent runner, MCP thread bridge and WebSocket events, secondary views and the Electron preview, and the server and web fixes from both review rounds. |
| **Claude Opus 5.5** (Anthropic) | Two independent hands-on UX and code reviews in a headless browser (Wave 4 and the Wave 6 re-review), the final polish (one-line sidebar footer, auto-enabling newly detected agents, plan step state, short action timings), the screenshots, this documentation and the public release. |
| **Gemini 4 Neon** (Google) | Planning and coordination of the build waves, the Wave 3 integration of server, web shell and overlays, merging, and verification between waves. |

### Inbox, model picker, native CLIs and complete settings

| Model | Contribution |
|---|---|
| **GPT 6.2 Sol** (OpenAI Codex) | The redesigned usage, settings and Git panels. The hybrid runtime: native `codex` and `claude` CLI drivers, ChatGPT, Claude and Google sign-in sessions with code paste, `CODEX_HOME` and shadow home, per-provider binary path, start arguments and environment variables, custom local ACP commands stored in SQLite, and the storage stats and export API. |
| **Claude Opus 5.5** (Anthropic) | The inbox sidebar with the *Arbeider* and *Ferdig* docks, the two-column model picker and the calm dark and light theme. The Wave 2 polish: rolling 5-hour to 90-day usage windows, the thread context menu and the floating workspace card. The grouped, searchable 11-section settings, the three-step setup wizard with in-app sign-in and live preferences. The demo setup and the four screenshots, this documentation and the public update. |
| **Claude Fable 5.2** (Anthropic) | Final Playwright QA before the public update: 204 settings checks across all 11 sections, the setup wizard and both themes in headless Chrome. Found the prompt idle timer that did not reset while an ACP or Pi agent was streaming, and the missing remove action for custom ACP agents. |
| **Gemini 4 Neon** (Google) | Planning and coordination of the waves, merging the parallel branches, verification between waves, and the fixes from the final QA (idle timer reset on agent updates, removing custom agents and the `!` prefix for merge requests). |

### Official icons and the T3 prompt box

| Model | Contribution |
|---|---|
| **Claude Opus 5.5** (Anthropic) | Replaced the hand-drawn agent and Git host marks with official SVGs bundled offline, rebuilt the prompt box, model picker footer and the compact four-icon *Tillatelser* popover (wired to permission and plan mode), and checked both themes in headless Chrome. |

### Rich Markdown and the last brand marks

| Model | Contribution |
|---|---|
| **Claude Opus 5.5** (Anthropic) | The rich Markdown renderer: GFM tables, task lists, GitHub-style callouts, KaTeX maths, host-aware links and Git reference pills, a dependency-free syntax highlighter, copy buttons and the sandboxed HTML/SVG preview. Official marks in the ACP registry list (including Amp) and the quiet agent mark on finished turns. Tests and a dark and light check in headless Chrome. |

### Mermaid, file-type icons and the surface launcher

| Model | Contribution |
|---|---|
| **Claude Opus 5.5** (Anthropic) | Mermaid diagrams loaded on first use with a *Diagram \| Kode* toggle and a calm fallback for invalid syntax, block-level memoisation for streaming answers, the *Vis matematikk (LaTeX)* setting, theme variables in the sandboxed preview, local file-type icons for code blocks, file chips and diffs, the calmer sidebar top and the *Åpne en flate* launcher in the right panel. Tests and a dark and light check in headless Chrome. |

### T3 Code parity, Antigravity primary setup and cross-harness orchestration

| Model | Contribution |
|---|---|
| **GPT 6.2 Sol** (OpenAI Codex) | The Antigravity-first backend platform: runtime download and verification, the isolated Antigravity profile with file-based token storage, attachments, turn checkpoints, the terminal, file and Git routes, and the hardening of checkpoints, sessions and provider permissions. |
| **GPT 6.2 Astra** (OpenAI Codex) | Cross-harness delegation between agents (shared workspace or own worktree, depth limit and rollback), the desktop settings, the 16-section searchable settings with 10 themes and editable keybindings, and the setup wizard with Antigravity as the primary provider. |
| **Claude Opus 5.5** (Anthropic) | The T3-style workspace: the tabbed right panel with Diff (stacked and split, turn checkpoints), Filer, Terminal, Arbeidsområde og Git, Prosjektskript, PR-er og saker and the subagent inspector, the floating *Tråddetaljer* card with lineage, find, rewind and fork, project stack icons and offline link marks. The hardening pass after the audits: static-by-default HTML previews with an opt-in *Kjør skript*, keyboard-shortcut isolation, separate destructive confirm strips, per-thread panel state, the incremental terminal, diff parser fixes, attachment validation, stale-response guards, `gh -R`, theme-aware brand marks, tests and this documentation. |
| **Claude Fable 5.2** (Anthropic) | The high-effort audit of the workspace surfaces that found the script-running HTML previews, Enter and Escape leaking from the right panel and terminal to approvals and *Stopp*, double-click deletes, panel state leaking between threads, the dropped terminal tab, the diff parser gaps and the stale async responses. The Playwright visual QA of 15 screenshots in dark and light themes that found the low-contrast monochrome marks, the overflowing tab strip, the sidebar hover actions over thread titles, the clipped HTML preview toolbar at 430 px and the dark *Lyst* and *Papir* previews. |
| **Gemini 4 Neon** (Google) | Planning and coordination of the parity waves, merging the stacked branches and verification between waves. |

### Interactive terminal, steer and queue, in-app merge, file editing and Settings V2

This milestone spans pull requests #1 to #6 and the three Gauntlet review rounds.

| Model | Contribution |
|---|---|
| **GPT 6.2 Astra** (OpenAI Codex) | Hardening of PR #1 and PR #2. The PR #4 backend engine (terminal sessions, workspace write APIs, Settings V2 persistence and provider instances) and its hardening, and the hardening of PR #5. |
| **GPT 6.2 Sol** (OpenAI Codex) | PR #1: the Antigravity setup and the backend platform. PR #2: the cross-harness orchestrator and the settings foundation. |
| **Claude Opus 5.5** (Anthropic) | PR #3: the T3-style workspace. All nine Settings V2 modules. The PR #5 integration. PR #6: the xterm.js view and bottom drawer, the Steer/Queue bar, the PR detail pane with CI checks and in-app merge, the editable file explorer, the fisheye minimap, the T3 sidebar and the Electron polish. Gauntlet rounds 2 and 3: the composer owning every send, no silent loss of unsaved edits (also across remounts), one shared terminal coordinator with an ordered, chunked input queue, the terminal crash fix, native unsaved-edits confirm and single-instance lock in Electron, `antigravity://` editor links, Google credential isolation, the calm draft hero, the searchable project popover and the keyboard project picker, the live diff, slash-menu, sidebar-sort, worktree and merge-credit settings, honest *Forhåndsvisning* badges, the regression tests and this documentation. |
| **Claude Fable 5.2** (Anthropic) | Independent security and correctness audits of PR #1 to PR #6, and the Gauntlet round 3 gap audit that found the large-paste WebSocket close, the editor baseline lost on a second remount, the Electron unload and Ctrl+W lifecycle, the dead *Åpne i Antigravity* link and the isolation gaps. |
| **Gemini 4 Neon** (Google) | Architecture, coordination of the models across the pull requests, Playwright visual QA (which caught the terminal crash live in Chromium) and verification between rounds. |

## Upstream

- The Git host parser is adapted from [Agentic Desktop](https://github.com/bejulian1/agentic-desktop), the author's MIT-licensed desktop app.
- Agent marks come from [@lobehub/icons](https://github.com/lobehub/lobe-icons) (MIT, © LobeHub) and the official Augment Code favicon. Git host marks come from [Simple Icons](https://simpleicons.org) (CC0-1.0) and the official [Forgejo logo](https://codeberg.org/forgejo/meta/src/branch/readme/branding) (CC BY-SA 4.0). All are bundled locally in `web/src/components/brand-marks.ts`. The app makes no CDN requests for them.
- Maths is rendered with [KaTeX](https://katex.org) (MIT, © Khan Academy and contributors). Its stylesheet and fonts are bundled locally, so rendering makes no CDN requests. The Amp mark also comes from @lobehub/icons.
- Diagrams are drawn with [Mermaid](https://mermaid.js.org) (MIT), bundled locally and loaded on first use. File-type icons are drawn locally in `web/src/components/FileTypeIcon.tsx`, with colours inspired by [Catppuccin](https://catppuccin.com) and [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme). No icon files are copied from them.
- Built with [React](https://react.dev), [Vite](https://vite.dev), [Tailwind CSS](https://tailwindcss.com), [Lucide](https://lucide.dev) (also the project icons, ISC), [xterm.js](https://xtermjs.org) (MIT), [ws](https://github.com/websockets/ws) and the [Agent Client Protocol](https://agentclientprotocol.com).

Agent and Git host names and logos are trademarks of their respective owners. They are used only to identify compatible tools.

### Offline editor, MCP, project and site marks

All marks below are sourced from [SVGL](https://svgl.app/) and bundled locally in `web/src/components/brand-marks.ts`. The existing Cursor mark is shared with the provider catalog. Monochrome marks (Rust, Vercel, OpenAI, Anthropic, Notion and Next.js) are drawn with `currentColor`, and Go, Docker and SQLite use brand colours that stay readable on dark and light themes.

- [Google Antigravity](https://svgl.app/library/antigravity.svg)
- [Visual Studio Code](https://svgl.app/library/vscode.svg)
- [Zed](https://svgl.app/library/zed-logo.svg)
- [Neovim](https://svgl.app/library/neovim.svg)
- [Model Context Protocol](https://svgl.app/library/model-context-protocol-light.svg)
- [TypeScript](https://svgl.app/library/typescript.svg)
- [Vite](https://svgl.app/library/vite.svg)
- [Python](https://svgl.app/library/python.svg)
- [Rust](https://svgl.app/library/rust_dark.svg)
- [Docker](https://svgl.app/library/docker.svg)
- [Vue](https://svgl.app/library/vue.svg)
- [Svelte](https://svgl.app/library/svelte.svg)
- [Electron](https://svgl.app/library/electron.svg)
- [PostgreSQL](https://svgl.app/library/postgresql.svg)
- [SQLite](https://svgl.app/library/sqlite.svg)
- [Linear](https://svgl.app/library/linear.svg)
- [Notion](https://svgl.app/library/notion.svg)
- [Figma](https://svgl.app/library/figma.svg)
- [Vercel](https://svgl.app/library/vercel_dark.svg)
- [Cloudflare](https://svgl.app/library/cloudflare.svg)
- [Supabase](https://svgl.app/library/supabase.svg)
- [NPM](https://svgl.app/library/npm.svg)
- [YouTube](https://svgl.app/library/youtube.svg)
- [Discord](https://svgl.app/library/discord.svg)
- [Stripe](https://svgl.app/library/stripe.svg)
- [OpenAI](https://svgl.app/library/openai_dark.svg)
- [Anthropic](https://svgl.app/library/anthropic_white.svg)
- [Next.js](https://svgl.app/library/nextjs_icon_dark.svg)
- [Tailwind CSS](https://svgl.app/library/tailwindcss.svg)
- [Node.js](https://svgl.app/library/nodejs.svg)
- [Go](https://svgl.app/library/golang.svg)
