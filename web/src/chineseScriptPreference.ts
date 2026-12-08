/** @file The Chinese script this browser offers to convert lyrics to. */

import { useSyncExternalStore } from "react";

export type ChineseScript = "simplified" | "traditional";
export type ChineseScriptPreference = "default" | ChineseScript;

const KEY = "medleyplay.chinese-script.v1";
const listeners = new Set<() => void>();
let forThisVisit: ChineseScriptPreference | undefined;

function read(): ChineseScriptPreference {
  if (forThisVisit !== undefined) return forThisVisit;
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "simplified" || saved === "traditional") return saved;
  } catch {
    return "default";
  }
  return "default";
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setChineseScriptPreference(preference: ChineseScriptPreference): void {
  try {
    if (preference === "default") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, preference);
    forThisVisit = undefined;
  } catch {
    forThisVisit = preference;
  }
  for (const listener of listeners) listener();
}

export function useChineseScriptPreference(): ChineseScriptPreference {
  return useSyncExternalStore(subscribe, read, () => "default");
}
