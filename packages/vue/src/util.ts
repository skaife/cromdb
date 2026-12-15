// Small things the composables share.

import { CromDBError } from "@cromdb/client";
import { getCurrentScope, onScopeDispose } from "vue";

/** What an error becomes in a composable's error: a CromDBError, or the error itself. */
export type ComposableError = CromDBError | Error;

export function asError(thrown: unknown): ComposableError {
  return thrown instanceof Error ? thrown : new Error(String(thrown));
}

/** Runs cleanup when the current scope (a component, or effectScope) ends, if there is one. */
export function onEnd(cleanup: () => void): void {
  if (getCurrentScope() !== undefined) onScopeDispose(cleanup);
}

/**
 * One request at a time: start() stops the one before and gives the new one
 * its signal; current(signal) says whether an answer is still wanted. All
 * stop when the scope ends.
 */
export function latestOnly(): { start: () => AbortSignal; current: (signal: AbortSignal) => boolean; stop: () => void } {
  let controller: AbortController | undefined;
  const stop = () => {
    controller?.abort();
    controller = undefined;
  };
  onEnd(stop);
  return {
    start() {
      controller?.abort();
      controller = new AbortController();
      return controller.signal;
    },
    current: (signal) => controller?.signal === signal && !signal.aborted,
    stop,
  };
}

/** Whether there is a page: the browser listeners need one. */
const inPage = () => typeof window !== "undefined" && typeof document !== "undefined";

/** Calls back when the tab comes back into view or the window gets focus. Returns what stops it. */
export function onTabReturn(callback: () => void): () => void {
  if (!inPage()) return () => undefined;
  const visible = () => {
    if (document.visibilityState === "visible") callback();
  };
  window.addEventListener("focus", callback);
  document.addEventListener("visibilitychange", visible);
  return () => {
    window.removeEventListener("focus", callback);
    document.removeEventListener("visibilitychange", visible);
  };
}

/** Whether the tab is hidden (a background tab, a minimized window). */
export function tabHidden(): boolean {
  return inPage() && document.visibilityState === "hidden";
}
