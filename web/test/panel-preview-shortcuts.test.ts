import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CHAT_MIN_WIDTH, clampPanelWidth, openSurface, emptyPanel, PANEL_WIDTH, sanitizePanel, surfaceId } from "../src/state/right-panel.ts";
import { buildPreviewDocument, previewSandbox, sanitizePreviewMarkup } from "../src/lib/html-preview.ts";
import { documentShortcutBlocked, insideShortcutScope, ownerHidden } from "../src/lib/shortcut-scope.ts";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("the terminal tab survives reload and thread switches as a singleton", () => {
  assert.equal(surfaceId("terminal"), "terminal");
  assert.equal(surfaceId("terminal", "ignored"), "terminal");
  let state = openSurface(emptyPanel, { kind: "terminal" });
  state = openSurface(state, { kind: "diff" });
  const restored = sanitizePanel(JSON.parse(JSON.stringify(state)));
  assert.deepEqual(restored.surfaces.map((surface) => surface.id), ["terminal", "diff"]);
  assert.equal(restored.activeId, "diff");
  // A second terminal request focuses the existing tab instead of duplicating it.
  assert.equal(openSurface(restored, { kind: "terminal" }).surfaces.length, 2);
});

test("panel width leaves room for the chat column in the row beside the sidebar", () => {
  assert.equal(clampPanelWidth(600), 600);
  assert.equal(clampPanelWidth(5000), PANEL_WIDTH.max);
  assert.equal(clampPanelWidth(10), PANEL_WIDTH.min);
  // A 1000 px row (window minus sidebar) keeps 360 px for the chat.
  assert.equal(clampPanelWidth(900, 1000), 1000 - CHAT_MIN_WIDTH);
  // A tiny row lets the chat column win instead of collapsing it.
  assert.equal(clampPanelWidth(460, 500), 140);
  assert.equal(clampPanelWidth(Number.NaN, 2000), PANEL_WIDTH.default);
  const css = source("../src/styles/workspace.css");
  assert.match(css, /\.t3-right-panel:not\(\[data-maximized\]\):not\(\[data-sheet\]\) \{ max-width: calc\(100% - 360px\); \}/);
  const panel = source("../src/components/RightPanel.tsx");
  assert.match(panel, /onPointerCancel=\{endDrag\}/);
  assert.match(panel, /ResizeObserver/);
});

test("HTML previews are static by default and only run scripts after an explicit opt-in", () => {
  const staticDoc = buildPreviewDocument("<p>Hei</p><script>alert(1)</script>", "html", "dark");
  assert.match(staticDoc, /script-src 'none'/);
  assert.doesNotMatch(staticDoc, /agenticPreviewHeight/);
  assert.match(staticDoc, /base-uri 'none'; form-action 'none'/);
  const scripted = buildPreviewDocument("<p>Hei</p>", "html", "light", false);
  assert.match(scripted, /script-src 'unsafe-inline'/);
  assert.match(scripted, /agenticPreviewHeight/);
  assert.equal(previewSandbox(false), "");
  assert.equal(previewSandbox(true), "allow-scripts");
  const component = source("../src/components/RichMarkdown.tsx");
  assert.match(component, /useState\(false\);\n  const frame/);
  assert.match(component, /Kjør skript/);
  assert.match(component, /sandbox=\{sandbox\}/);
  assert.doesNotMatch(component, /sandbox="allow-scripts"/);
});

test("preview markup loses navigation, refresh and embedding in both modes", () => {
  const hostile = [
    '<meta http-equiv="refresh" content="0;url=https://evil.example/?leak">',
    '<base href="https://evil.example/">',
    '<iframe src="https://evil.example"></iframe>',
    '<object data="x.swf"></object><embed src="x.swf">',
    '<a href="https://evil.example" target="_top">Klikk</a>',
    '<form action="https://evil.example"><button formaction="https://evil.example">Send</button></form>',
    '<svg><use href="#icon"/><image href="https://evil.example/pixel.png"/></svg>',
  ].join("");
  const clean = sanitizePreviewMarkup(hostile);
  for (const blocked of ["http-equiv", "<base", "<iframe", "<object", "<embed", "<a ", "<form", "formaction", "evil.example"]) {
    assert.ok(!clean.includes(blocked), `${blocked} should be stripped from ${clean}`);
  }
  assert.match(clean, /Klikk/);
  assert.match(clean, /<button>Send<\/button>/);
  assert.match(clean, /<use href="#icon"\/>/);
  for (const staticPreview of [true, false]) {
    const doc = buildPreviewDocument(hostile, "html", "dark", staticPreview);
    assert.ok(!doc.includes("evil.example"), `mode static=${staticPreview} must not keep remote targets`);
  }
});

test("document shortcuts never fire from isolated scopes, modals or a hidden owner", () => {
  const element = (scopes: string[]) => ({ closest: (selector: string) => scopes.some((scope) => selector.includes(scope)) ? {} : null });
  const noModal = { querySelector: () => null };
  const modal = { querySelector: () => ({}) };
  const plain = element([]);
  const inPanel = element(["[data-shortcut-scope]"]);
  const hiddenMain = element(["[hidden]"]);
  assert.equal(insideShortcutScope(plain), false);
  assert.equal(insideShortcutScope(inPanel), true);
  assert.equal(ownerHidden(plain), false);
  assert.equal(ownerHidden(hiddenMain), true);
  assert.equal(ownerHidden(null), true);
  assert.equal(documentShortcutBlocked(plain, plain, noModal), false);
  assert.equal(documentShortcutBlocked(inPanel, plain, noModal), true);
  assert.equal(documentShortcutBlocked(plain, hiddenMain, noModal), true);
  assert.equal(documentShortcutBlocked(plain, plain, modal), true);
  // Focus on <body> while the panel is maximized: the owner (inside <main hidden>) blocks Enter/Escape.
  assert.equal(documentShortcutBlocked(null, hiddenMain, noModal), true);

  const panel = source("../src/components/RightPanel.tsx");
  assert.match(panel, /className="t3-right-panel" aria-label="Høyrepanel" data-shortcut-scope=""/);
  assert.match(panel, /role=\{narrow \? "dialog" : undefined\} aria-modal=\{narrow \? true : undefined\}/);
  assert.match(panel, /scrollIntoView\?\.\(\{ inline: "nearest", block: "nearest" \}\)/);
  const timeline = source("../src/components/Timeline.tsx");
  assert.match(timeline, /documentShortcutBlocked\(target, root\.current\)/);
  assert.match(timeline, /if \(source\) return;\n    if \(!find\.open\)/);
  assert.match(timeline, /data-modal-initial className=\{outlineButtonClass\} onClick=\{onClose\}>Avbryt/);
  const app = source("../src/App.tsx");
  assert.match(app, /<RightPanel key=\{panelKey\}/);
  assert.match(app, /z-\[70\]/);
  assert.doesNotMatch(app, /panelOpen && target\?\.closest\("\.t3-right-panel"\)/);
});
