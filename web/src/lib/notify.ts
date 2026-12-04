import { useEffect, useRef } from "react";
import type { Thread } from "../../../shared/protocol.ts";

type ThreadRunState = Pick<Thread, "id" | "title" | "running" | "lastStatus" | "archived">;

/** Threads that just went from running to a finished state in this update. */
export function finishedThreads(previous: ReadonlyMap<string, boolean>, threads: readonly ThreadRunState[]) {
  return threads.filter((thread) => previous.get(thread.id) === true && !thread.running &&
    !thread.archived && (thread.lastStatus === "done" || thread.lastStatus === "error"));
}

let audio: AudioContext | null = null;

/** A soft two-note chime. Returns false when the browser has no Web Audio or blocks playback. */
export function playChime(): boolean {
  try {
    const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) return false;
    audio ??= new Context();
    const context = audio;
    if (context.state === "suspended") void context.resume();
    const start = context.currentTime + 0.02;
    for (const [index, frequency] of [659.25, 987.77].entries()) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const at = start + index * 0.14;
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.08, at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.45);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(at);
      oscillator.stop(at + 0.5);
    }
    return true;
  } catch {
    return false;
  }
}

/** Asks for notification permission from a user gesture. Resolves to whether notifications can be shown. */
export async function requestNotificationPermission(): Promise<boolean> {
  if (typeof Notification === "undefined") return false;
  if (Notification.permission === "granted") return true;
  if (Notification.permission === "denied") return false;
  try { return await Notification.requestPermission() === "granted"; } catch { return false; }
}

function showNotification(thread: ThreadRunState) {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  try {
    new Notification(thread.lastStatus === "error" ? "Svaret stoppet med en feil" : "Svaret er ferdig", {
      body: thread.title, tag: `agentic-code-${thread.id}`, silent: true,
    });
  } catch { /* Some browsers only allow notifications from a service worker. */ }
}

/**
 * Chimes, and shows a system notification when permitted, when a turn finishes in the background:
 * in another thread than the one on screen, or while the window is hidden.
 */
export function useCompletionNotifier(threads: readonly ThreadRunState[], selectedThreadId: string | null, enabled: boolean) {
  const previous = useRef(new Map<string, boolean>());
  useEffect(() => {
    const done = finishedThreads(previous.current, threads);
    previous.current = new Map(threads.map((thread) => [thread.id, thread.running]));
    if (!enabled) return;
    const background = done.filter((thread) => thread.id !== selectedThreadId || document.hidden || !document.hasFocus());
    if (!background.length) return;
    playChime();
    background.slice(0, 3).forEach(showNotification);
  }, [threads, selectedThreadId, enabled]);
}
