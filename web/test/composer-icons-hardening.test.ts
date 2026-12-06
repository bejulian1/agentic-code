import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  attachmentProblem, classifyAttachmentBytes, MAX_ATTACHMENTS, pasteAsText, unsupportedAttachment,
} from "../src/lib/composer-suggest.ts";
import { STACK_AND_SITE_MARKS } from "../src/components/brand-marks.ts";
import { documentShortcutBlocked } from "../src/lib/shortcut-scope.ts";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const bytes = (...values: Array<number | string>) => new Uint8Array(values.flatMap((value) =>
  typeof value === "string" ? [...value].map((char) => char.charCodeAt(0)) : [value]));

test("attachments are validated at queue time with a message that names the file", () => {
  assert.match(attachmentProblem({ name: "tom.txt", size: 0, type: "text/plain" }, 0)!, /«tom\.txt» er tom/);
  assert.match(attachmentProblem({ name: "stor.pdf", size: 11 * 1024 * 1024, type: "application/pdf" }, 0)!, /«stor\.pdf» er større/);
  assert.match(attachmentProblem({ name: "nr13.png", size: 10, type: "image/png" }, MAX_ATTACHMENTS)!, /«nr13\.png».*12 vedlegg/);
  assert.equal(attachmentProblem({ name: "ok.md", size: 10, type: "text/markdown" }, MAX_ATTACHMENTS - 1), undefined);
  assert.match(unsupportedAttachment("arkiv.zip"), /«arkiv\.zip».*bilde, en PDF eller en UTF-8-tekstfil/);
});

test("attachment bytes are sniffed like the server does", () => {
  assert.equal(classifyAttachmentBytes(bytes(137, 80, 78, 71, 13, 10, 26, 10, 0, 0), "image/png"), "image");
  assert.equal(classifyAttachmentBytes(bytes(0xff, 0xd8, 0xff, 0xe0), ""), "image");
  assert.equal(classifyAttachmentBytes(bytes("GIF89a"), ""), "image");
  assert.equal(classifyAttachmentBytes(bytes("RIFF", 0, 0, 0, 0, "WEBP"), ""), "image");
  assert.equal(classifyAttachmentBytes(bytes("%PDF-1.7"), "application/pdf"), "pdf");
  assert.equal(classifyAttachmentBytes(new TextEncoder().encode("Blåbærsyltetøy ✓\n"), "text/plain"), "text");
  // Invalid UTF-8, NUL bytes, an image or PDF without its signature, and empty files are refused.
  assert.equal(classifyAttachmentBytes(bytes(0xc3, 0x28), "text/plain"), null);
  assert.equal(classifyAttachmentBytes(bytes("PK", 3, 4, 0), "application/zip"), null);
  assert.equal(classifyAttachmentBytes(bytes("not a png"), "image/png"), null);
  assert.equal(classifyAttachmentBytes(bytes("not a pdf"), "application/pdf"), null);
  assert.equal(classifyAttachmentBytes(new Uint8Array(), "text/plain"), null);
});

test("a paste with text next to an image inserts the text unless the clipboard is image-only", () => {
  assert.equal(pasteAsText(["text/plain", "text/html", "Files"], "Rad 1\tRad 2"), true);
  assert.equal(pasteAsText(["Files"], ""), false);
  assert.equal(pasteAsText(["text/plain", "Files"], "  "), false);
});

test("composer keeps attachments per draft or thread and reuses uploaded IDs on retry", () => {
  const composer = source("../src/components/Composer.tsx");
  assert.match(composer, /attachmentsByKey/);
  assert.match(composer, /entry\.uploaded\?\.threadId === threadId/);
  assert.doesNotMatch(composer, /setAttachments\(\[\]\)/, "switching threads must not drop queued attachments");
  // An empty `@` lists project files at once.
  assert.match(composer, /EMPTY_MENTION_LIMIT = 10/);
  assert.match(composer, /query\.trim\(\) \? 140 : 0/);
});

test("Escape only stops a turn through the shared shortcut-scope guard", () => {
  const composer = source("../src/components/Composer.tsx");
  assert.match(composer, /documentShortcutBlocked\(event\.target, root\.current \?\? undefined\)/);
  assert.match(composer, /<div ref=\{root\}/);
  const element = (inside: string[]) => ({ closest: (selector: string) => selector.split(",").some((part) => inside.includes(part.trim())) ? {} : null });
  const noModal = { querySelector: () => null };
  assert.equal(documentShortcutBlocked(element([]), element([]), noModal), false);
  assert.equal(documentShortcutBlocked(element(["[data-shortcut-scope]"]), element([]), noModal), true);
  assert.equal(documentShortcutBlocked(element([]), element(["[hidden]"]), noModal), true, "hidden chat column");
  assert.equal(documentShortcutBlocked(element([]), element([]), { querySelector: () => ({}) }), true, "open modal");
});

test("monochrome stack marks follow the theme and brand marks stay readable on dark", () => {
  for (const name of ["rust", "vercel", "openai", "anthropic", "notion", "nextjs"] as const) {
    assert.match(STACK_AND_SITE_MARKS[name].body, /currentColor/, name);
    // Mask shapes only contribute alpha, so a black mask circle is fine.
    const painted = STACK_AND_SITE_MARKS[name].body.replace(/<mask[\s\S]*?<\/mask>/g, "");
    assert.doesNotMatch(painted, /fill="(?:#fff|#FFF|white|black|#000000)"/, name);
  }
  assert.match(STACK_AND_SITE_MARKS.go.body, /fill="#00ADD8"/);
  assert.match(STACK_AND_SITE_MARKS.docker.body, /^<g fill="#2496ED">/);
  assert.match(STACK_AND_SITE_MARKS.sqlite.body, /light-dark\(#003B57,#56B4E9\)/);
  assert.match(source("../src/components/ProjectIcon.tsx"), /text-foreground/);
});

test("appearance previews use literal light and dark palettes", () => {
  const appearance = source("../src/components/AppearanceSettings.tsx");
  assert.match(appearance, /SWATCH_PALETTES/);
  assert.match(appearance, /light: \{\s*"--bg": "#fbfbfc"/);
});

test("sidebar quick actions sit in the metadata row and resize ends on pointercancel", () => {
  const sidebar = source("../src/components/Sidebar.tsx");
  assert.match(sidebar, /absolute top-1\.5 right-1\.5 flex h-5/);
  assert.match(sidebar, /onPointerCancel=\{endDrag\}/);
  assert.match(sidebar, /onLostPointerCapture=\{endDrag\}/);
});
