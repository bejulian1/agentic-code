import { useSyncExternalStore } from "react";

/** Preferences that belong to this browser rather than to the server, such as starting in plan mode. */
const PLAN_MODE_KEY = "agentic-code.default-plan-mode";
const EVENT = "agentic-code:device-prefs";

export function readDefaultPlanMode(): boolean {
  if (typeof window === "undefined") return false;
  try { return window.localStorage.getItem(PLAN_MODE_KEY) === "true"; } catch { return false; }
}

export function writeDefaultPlanMode(value: boolean) {
  try {
    if (value) window.localStorage.setItem(PLAN_MODE_KEY, "true");
    else window.localStorage.removeItem(PLAN_MODE_KEY);
  } catch {
    throw new Error("Nettleseren tillater ikke lagring på denne enheten.");
  }
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(onChange: () => void) {
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

export function useDefaultPlanMode() {
  return useSyncExternalStore(subscribe, readDefaultPlanMode, () => false);
}
