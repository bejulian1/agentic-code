import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";

const desktopFile = (name: string) => fileURLToPath(new URL(`../../desktop/src/${name}`, import.meta.url));
const source = (name: string) => readFileSync(desktopFile(name), "utf8");
const policy = createRequire(import.meta.url)(desktopFile("desktop-policy.cjs")) as typeof import("../../desktop/src/desktop-policy.cjs");

test("main, preload and policy scripts are valid CommonJS", () => {
  for (const name of ["main.cjs", "preload.cjs", "desktop-policy.cjs"]) {
    const result = spawnSync(process.execPath, ["--check", desktopFile(name)], { encoding: "utf8" });
    assert.equal(result.status, 0, `${name}: ${result.stderr}`);
  }
});

test("openExternal allows web and editor links only", () => {
  const allowed = [
    ["https://github.com/o/r/pull/1", "https://github.com/o/r/pull/1"],
    ["http://localhost:5173/", "http://localhost:5173/"],
    ["vscode://file/home/me/repo/src/a.ts:12:3", "vscode://file/home/me/repo/src/a.ts:12:3"],
    ["cursor://file/home/me/repo/a.ts:4", "cursor://file/home/me/repo/a.ts:4"],
    ["zed://file/home/me/repo/a.ts", "zed://file/home/me/repo/a.ts"],
    ["antigravity://file/home/me/repo/a.ts:7", "antigravity://file/home/me/repo/a.ts:7"],
    ["HTTPS://Example.com/x", "https://example.com/x"],
  ];
  for (const [input, expected] of allowed) assert.equal(policy.safeExternalUrl(input), expected, input);
  for (const input of [
    "file:///etc/passwd", "javascript:alert(1)", "JAVASCRIPT:alert(1)", "data:text/html,<script>1</script>", "vbscript:x",
    "ssh://host", "smb://share/x", "ms-settings:privacy", "https://user:pass@example.com", "https://exa mple.com", "https://a.com/\\x",
    "https://a.com/\u0000", " https://a.com", "https://", "vscode:file/x", "about:blank", "chrome://settings", "", 42, null,
    `https://a.com/${"x".repeat(9000)}`,
  ]) {
    assert.equal(policy.safeExternalUrl(input), null, String(input).slice(0, 60));
  }
  assert.deepEqual([...policy.EXTERNAL_PROTOCOLS], ["https:", "http:", "vscode:", "cursor:", "zed:", "antigravity:", "mailto:"]);
  assert.equal(policy.webUrl("vscode://file/x"), null, "navigation checks stay web-only");
  assert.equal(policy.webUrl("http://127.0.0.1:4321/")?.origin, "http://127.0.0.1:4321");
});

test("window state is restored only where it is visible and clamped to the displays", () => {
  const primary = { x: 0, y: 0, width: 1920, height: 1040 };
  const left = { x: -1280, y: 0, width: 1280, height: 1000 };
  assert.deepEqual(policy.sanitizeWindowState(null, [primary]), { width: 1280, height: 840, isMaximized: false });
  assert.deepEqual(policy.sanitizeWindowState("garbage", []), { width: 1280, height: 840, isMaximized: false });
  assert.deepEqual(policy.sanitizeWindowState({ width: 1400, height: 900, x: 100, y: 50, isMaximized: true }, [primary]),
    { width: 1400, height: 900, x: 100, y: 50, isMaximized: true });
  // Too large for the only display: clamped to its work area.
  assert.deepEqual(policy.sanitizeWindowState({ width: 5000, height: 3000, x: 0, y: 0 }, [primary]),
    { width: 1920, height: 1040, x: 0, y: 0, isMaximized: false });
  // Too small: raised to the minimum.
  assert.deepEqual(policy.sanitizeWindowState({ width: 10, height: 10 }, [primary]), { width: 720, height: 480, isMaximized: false });
  // Saved on a monitor that is gone: size kept, position dropped so the window opens centred.
  assert.deepEqual(policy.sanitizeWindowState({ width: 1200, height: 800, x: 4000, y: 200 }, [primary]),
    { width: 1200, height: 800, isMaximized: false });
  // Title bar above the top edge would be unreachable.
  assert.equal(policy.sanitizeWindowState({ width: 1200, height: 800, x: 100, y: -300 }, [primary]).x, undefined);
  // A secondary display at negative coordinates is fine.
  assert.deepEqual(policy.sanitizeWindowState({ width: 1000, height: 700, x: -1200, y: 40 }, [left, primary]),
    { width: 1000, height: 700, x: -1200, y: 40, isMaximized: false });
  // Mostly off-screen but enough of the title bar is still on a display.
  assert.equal(policy.sanitizeWindowState({ width: 1000, height: 700, x: 1700, y: 100 }, [primary]).x, 1700);
  assert.equal(policy.sanitizeWindowState({ width: NaN, height: "800", x: Infinity, y: 0 }, [primary]).width, 1280);
  const saved = JSON.parse(policy.serializeWindowState({ bounds: { x: 10.4, y: 20.6, width: 1300, height: 860 }, isMaximized: false }));
  assert.deepEqual(saved, { width: 1300, height: 860, x: 10, y: 21, isMaximized: false });
});

test("the main process keeps the window sandboxed and routes every external link through the allowlist", () => {
  const main = source("main.cjs");
  assert.match(main, /const securePreferences = \{ sandbox: true, contextIsolation: true, nodeIntegration: false \}/);
  assert.match(main, /require\("\.\/desktop-policy\.cjs"\)/);
  assert.doesNotMatch(main, /function webUrl/, "one shared implementation");
  assert.match(main, /setWindowOpenHandler\(\(\{ url \}\) => \{\s*\/\/[^\n]*\n\s*const target = safeExternalUrl\(url\);/);
  assert.match(main, /ipcMain\.handle\("shell:openExternal", async \(event, url\) => \{\s*assertAppFrame\(event\);\s*const target = safeExternalUrl\(url\);/);
  assert.match(main, /"shell:openExternal"\];/, "the handler is removed with the window");
  const opens = [...main.matchAll(/shell\.openExternal\(([^)]*)\)/g)].map((match) => match[1]);
  assert.deepEqual(opens, ["target", "target", "target"], "openExternal only ever receives an allowlisted URL");
});

test("window bounds persist in the data directory and the server shuts down gracefully", () => {
  const main = source("main.cjs");
  assert.match(main, /process\.env\.AGENTIC_CODE_DATA_DIR \|\| join\(homedir\(\), "\.local", "share", "agentic-code"\)/);
  assert.match(main, /join\(dataDir, "window-state\.json"\)/);
  assert.match(main, /const primary = screen\.getPrimaryDisplay\(\)\.workArea;/);
  assert.match(main, /sanitizeWindowState\(raw, \[primary, \.\.\.others\]\)/, "the primary display is the fallback target");
  assert.match(main, /renameSync\(temporary, windowStateFile\)/, "written atomically");
  assert.match(main, /win\.on\("close", \(\) => \{/);
  assert.match(main, /if \(saved\.isMaximized\) win\.maximize\(\)/);
  assert.doesNotMatch(main, /app\.on\("before-quit"/, "the server is never stopped before the windows have actually closed");
  assert.match(main, /app\.on\("window-all-closed", \(\) => app\.quit\(\)\)/);
  assert.match(main, /\["SIGINT", "SIGTERM"\]/);
  assert.match(main, /app\.on\("will-quit"/);
});

test("the preload exposes a minimal, frozen agenticDesktop bridge", () => {
  const preload = source("preload.cjs");
  assert.match(preload, /contextBridge\.exposeInMainWorld\("agenticDesktop", desktop\)/);
  assert.match(preload, /contextBridge\.exposeInMainWorld\("agenticDesktopBridge", bridge\)/, "existing callers keep working");
  for (const member of ["platform: process.platform", "version,", "pickDirectory:", "openExternal:"]) assert.ok(preload.includes(member), member);
  assert.match(preload, /Object\.freeze\(desktop\)/);
  assert.doesNotMatch(preload, /exposeInMainWorld\([^)]*ipcRenderer\b/, "ipcRenderer itself never crosses the bridge");
  const types = readFileSync(new URL("../../shared/desktop-bridge.d.ts", import.meta.url), "utf8");
  assert.match(types, /agenticDesktop\?: AgenticDesktop/);
});
