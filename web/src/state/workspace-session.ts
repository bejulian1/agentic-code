const THREAD_KEY = "ac-active-thread";
const PROJECT_KEY = "ac-active-project";
const DRAFTS_KEY = "ac-drafts";

function read(key: string) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // The workspace remains usable when storage is disabled.
  }
}

export function readActiveThread() {
  if (typeof window === "undefined") return null;
  return new URL(window.location.href).searchParams.get("thread") || read(THREAD_KEY);
}

export function writeActiveThread(id: string | null) {
  const url = new URL(window.location.href);
  if (id) url.searchParams.set("thread", id);
  else url.searchParams.delete("thread");
  if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url);
  write(THREAD_KEY, id);
}

export const readActiveProject = () => read(PROJECT_KEY);
export const writeActiveProject = (id: string | null) => write(PROJECT_KEY, id);

export function readDrafts(): Record<string, string> {
  try {
    const saved: unknown = JSON.parse(read(DRAFTS_KEY) ?? "{}");
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
    return Object.fromEntries(Object.entries(saved).filter(([key, value]) =>
      /^(draft\/.*|thread\/.+)$/.test(key) && typeof value === "string"));
  } catch {
    return {};
  }
}

export function writeDrafts(drafts: Record<string, string>) {
  write(DRAFTS_KEY, JSON.stringify(Object.fromEntries(Object.entries(drafts).filter(([, text]) => text !== ""))));
}

export function moveProjectDraft(drafts: Record<string, string>, projectId: string) {
  const text = drafts["draft/"];
  if (!text?.trim()) return drafts;
  const key = `draft/${projectId}`;
  const existing = drafts[key];
  const next = { ...drafts, [key]: existing?.trim() && existing !== text ? `${text}\n\n${existing}` : text };
  delete next["draft/"];
  return next;
}
