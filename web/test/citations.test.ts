import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { citableEnds, citableText, citeButtonPosition, MESSAGE_SELECTOR } from "../src/lib/cite-selection.ts";
import { COMPOSER_CITE_EVENT, requestCitation } from "../src/lib/composer-commands.ts";
import { addCitation, cleanCitation, formatMessageWithCitations, MAX_CITATION_LENGTH } from "../src/lib/composer-suggest.ts";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("formatMessageWithCitations quotes every line and separates the reply", () => {
  assert.equal(formatMessageWithCitations([], "  Hei  "), "Hei");
  assert.equal(formatMessageWithCitations(["Én linje"], "Svar"), "> Én linje\n\nSvar");
  assert.equal(formatMessageWithCitations(["Linje 1\nLinje 2\n\nAvsnitt 2"], "Hva betyr dette?"),
    "> Linje 1\n> Linje 2\n>\n> Avsnitt 2\n\nHva betyr dette?");
  assert.equal(formatMessageWithCitations(["Første", "Andre\nlinje"], "Sammenlign"), "> Første\n\n> Andre\n> linje\n\nSammenlign");
  // Without a reply only the quotes are sent; empty citations are dropped.
  assert.equal(formatMessageWithCitations(["Bare sitatet", "  "], "   "), "> Bare sitatet");
});

test("cleanCitation keeps paragraphs and trims noise; addCitation deduplicates", () => {
  assert.equal(cleanCitation("  Hei der  \r\n\r\n\r\n\r\nNeste   \n"), "Hei der\n\nNeste");
  assert.equal(cleanCitation(" \n \n"), "");
  const long = cleanCitation("x".repeat(MAX_CITATION_LENGTH + 50));
  assert.equal(long.length, MAX_CITATION_LENGTH);
  assert.ok(long.endsWith("…"));
  const once = addCitation([], " Sitat ");
  assert.deepEqual(once, ["Sitat"]);
  assert.deepEqual(addCitation(once, "Sitat\n"), ["Sitat"]);
  assert.deepEqual(addCitation(once, "   "), ["Sitat"]);
  assert.deepEqual(addCitation(once, "Nytt"), ["Sitat", "Nytt"]);
});

/** A tiny DOM stand-in: elements know their ancestors' selectors. */
function element(matches: string[], inside = true) {
  return { closest: (selector: string) => selector.split(", ").some(part => matches.includes(part)) ? {} : null, inside };
}
const container = { contains: (node: unknown) => !!(node as { inside?: boolean })?.inside };

test("only selections inside chat messages, outside controls, are citable", () => {
  const message = element([MESSAGE_SELECTOR]);
  assert.equal(citableEnds(message, message, container), true);
  // A text node resolves through its parent element.
  assert.equal(citableEnds({ nodeType: 3, parentElement: message }, message, container), true);
  assert.equal(citableEnds(message, element([MESSAGE_SELECTOR, "textarea"]), container), false);
  assert.equal(citableEnds(message, element([MESSAGE_SELECTOR, "button"]), container), false);
  assert.equal(citableEnds(message, element(["input"]), container), false);
  assert.equal(citableEnds(message, element([]), container), false, "outside a message");
  assert.equal(citableEnds(message, element([MESSAGE_SELECTOR], false), container), false, "outside the timeline");
  assert.equal(citableEnds(message, message, null), false);

  const selection = (text: string, extra: Partial<Selection> = {}) => ({
    isCollapsed: false, rangeCount: 1, anchorNode: message, focusNode: message, toString: () => text, ...extra,
  }) as unknown as Selection;
  assert.equal(citableText(selection("  Markert\n\n\ntekst "), container), "Markert\n\ntekst");
  assert.equal(citableText(selection("   "), container), null);
  assert.equal(citableText(selection("x", { isCollapsed: true }), container), null);
  assert.equal(citableText(selection("x", { anchorNode: element(["textarea"]) as unknown as Node }), container), null);
  assert.equal(citableText(null, container), null);
});

test("the floating button sits above the selection, flips below near the top and hides off-screen", () => {
  const bounds = { top: 50, bottom: 650, left: 0, right: 800 };
  const button = { width: 76, height: 28 };
  assert.deepEqual(citeButtonPosition({ top: 300, bottom: 320, left: 100, right: 300 }, bounds, button), { top: 264, left: 162, placement: "above" });
  assert.deepEqual(citeButtonPosition({ top: 60, bottom: 80, left: 100, right: 300 }, bounds, button), { top: 88, left: 162, placement: "below" });
  // Clamped inside the timeline horizontally.
  assert.equal(citeButtonPosition({ top: 300, bottom: 320, left: 780, right: 800 }, bounds, button)?.left, 800 - 76 - 8);
  assert.equal(citeButtonPosition({ top: 300, bottom: 320, left: -40, right: 4 }, bounds, button)?.left, 8);
  // Scrolled out of view.
  assert.equal(citeButtonPosition({ top: 0, bottom: 40, left: 0, right: 10 }, bounds, button), null);
  assert.equal(citeButtonPosition({ top: 700, bottom: 720, left: 0, right: 10 }, bounds, button), null);
  // Taller than the view: pinned inside the top edge.
  assert.deepEqual(citeButtonPosition({ top: 0, bottom: 900, left: 0, right: 800 }, bounds, button), { top: 58, left: 362, placement: "below" });
});

test("«Siter» hands the text to the composer through a window event", () => {
  const target = new EventTarget();
  let received = "";
  target.addEventListener(COMPOSER_CITE_EVENT, (event) => { received = (event as CustomEvent<{ text: string }>).detail.text; });
  requestCitation("Sitert tekst", target);
  assert.equal(received, "Sitert tekst");
});

test("Timeline and Composer wire citations end to end", () => {
  const timeline = source("../src/components/Timeline.tsx");
  assert.match(timeline, /\{!source && <CiteSelectionButton container=\{scroller\} \/>\}/);
  const button = source("../src/components/CiteSelectionButton.tsx");
  assert.match(button, /onMouseDown=\{\(event\) => event\.preventDefault\(\)\}/);
  assert.match(button, /data-shortcut-scope=""/);
  assert.match(button, /<Quote size=\{13\} aria-hidden="true" \/>Siter/);
  assert.match(button, /removeAllRanges\(\)/);
  assert.match(button, /event\.key !== "Escape"/);
  const composer = source("../src/components/Composer.tsx");
  assert.match(composer, /window\.addEventListener\(COMPOSER_CITE_EVENT, onCite\)/);
  assert.match(composer, /addCitation\(current, text\)/);
  assert.match(composer, /editor\.current\?\.focus\(\{ preventScroll: true \}\);\n  \};/);
  assert.match(composer, /aria-label="Fjern sitat"/);
  assert.match(composer, /draftText\.trim\(\) \|\| ready\.length \|\| citations\.length/);
  assert.match(composer, /formatMessageWithCitations\(quoted, draftText\)/);
  // Cleared only after a successful send; a failed send keeps them like attachments.
  assert.match(composer, /if \(id && quoted\.length\) updateCitations\(target/);
});
