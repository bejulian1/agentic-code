/**
 * `project.icon` values. Stored as one string in the existing column (no schema change):
 * - `react`, `rust`, … — a stack icon (svgl.app marks)
 * - `lucide:rocket`    — a Lucide icon from the curated set, tinted with `project.color`
 * - `emoji:🚀`         — one emoji (with skin tones, ZWJ sequences, flags)
 * - `mono`             — the monogram, chosen explicitly (automatic detection leaves it alone)
 * - null               — the monogram, nothing chosen yet
 */
export type ProjectIconValue =
  | { kind: "stack"; name: string }
  | { kind: "lucide"; name: string }
  | { kind: "emoji"; value: string }
  | { kind: "mono" };

const STACK = /^[a-z0-9-]{1,64}$/;
const LUCIDE = /^lucide:([a-z0-9-]{1,48})$/;
// One emoji: pictographs with variation selectors, skin tones and ZWJ joins, keycaps, or a regional-indicator flag.
const EMOJI = /^emoji:((?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|[#*0-9]️?⃣|‍|️){1,16})$/u;

export function parseProjectIcon(icon: string | null | undefined): ProjectIconValue {
  if (!icon || icon === "mono") return { kind: "mono" };
  const lucide = LUCIDE.exec(icon);
  if (lucide) return { kind: "lucide", name: lucide[1] };
  const emoji = EMOJI.exec(icon);
  if (emoji) return { kind: "emoji", value: emoji[1] };
  if (STACK.test(icon)) return { kind: "stack", name: icon };
  return { kind: "mono" };
}

/** Whether the server should accept this value for `project.icon` (null clears it). */
export function isValidProjectIcon(icon: unknown): boolean {
  if (icon === null) return true;
  if (typeof icon !== "string" || icon.length > 72) return false;
  return icon === "mono" || STACK.test(icon) || LUCIDE.test(icon) || EMOJI.test(icon);
}

export function formatProjectIcon(value: ProjectIconValue): string {
  switch (value.kind) {
    case "stack": return value.name;
    case "lucide": return `lucide:${value.name}`;
    case "emoji": return `emoji:${value.value}`;
    case "mono": return "mono";
  }
}

/** The first emoji in free text (the custom emoji field), or null. */
export function firstEmoji(text: string): string | null {
  const segments = typeof Intl !== "undefined" && "Segmenter" in Intl
    ? [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text.trim())].map((part) => part.segment)
    : [...text.trim()];
  for (const segment of segments) if (EMOJI.test(`emoji:${segment}`)) return segment;
  return null;
}
