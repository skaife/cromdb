// Unsaved work kept in the tab's own storage (sessionStorage), so a refresh,
// a session that ended, or a trip to the login page loses nothing. Each tab
// has its own storage, so tabs never overwrite each other's drafts.
//
// A key names the server, the person, the database and the document (or
// "new" and a name for a document not made yet). The document's version is
// in the value, not the key, so a draft is found after the document moved
// on. Every access is guarded: without storage (private modes, a full
// quota) the page works as before and draftKept says nothing is kept.

import { joinPointer, parsePointer } from "@cromdb/client";
import { onScopeDispose, watch, type Ref } from "vue";
import { isPlainObject } from "./fields.js";
import { sharedState, type CromDBContext } from "./plugin.js";
import { onEnd } from "./util.js";

export const DRAFT_PREFIX = "cromdb.draft.v1|";

/** Above this many characters a draft isn't kept whole: twice the server's 1 MiB body limit. */
export const DRAFT_MAX_CHARS = 2 * 1024 * 1024;

/** The tab's storage, or null when there is none or it refuses to be used. */
function tabStorage(): Storage | null {
  try {
    const storage = globalThis.sessionStorage;
    if (storage === undefined) return null;
    const probe = `${DRAFT_PREFIX}probe`;
    storage.setItem(probe, "1");
    storage.removeItem(probe);
    return storage;
  } catch {
    return null;
  }
}

/** A value as JSON text, with its Dates listed by pointer so they come back as Dates. */
export function encodeDraft(value: unknown): string {
  const dates: string[] = [];
  const walk = (here: unknown, keys: string[]): unknown => {
    if (here instanceof Date) {
      dates.push(joinPointer(keys));
      return here.toISOString();
    }
    if (Array.isArray(here)) return here.map((item: unknown, index) => walk(item, [...keys, String(index)]));
    if (isPlainObject(here)) {
      const copy: Record<string, unknown> = {};
      for (const key of Object.keys(here)) Object.defineProperty(copy, key, { value: walk(here[key], [...keys, key]), enumerable: true, writable: true, configurable: true });
      return copy;
    }
    return here;
  };
  return JSON.stringify({ value: walk(value, []), dates });
}

/** The value encodeDraft wrote, Dates and all; undefined when the text isn't one. */
export function decodeDraft(text: string): unknown {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isPlainObject(parsed) || !Array.isArray(parsed["dates"]) || !Object.hasOwn(parsed, "value")) return undefined;
  const holder: Record<string, unknown> = { value: parsed["value"] };
  for (const pointer of parsed["dates"] as unknown[]) {
    if (typeof pointer !== "string") return undefined;
    const keys = ["value", ...parsePointer(pointer)];
    const last = keys.pop() as string;
    let here: unknown = holder;
    for (const key of keys) here = isPlainObject(here) || Array.isArray(here) ? (here as Record<string, unknown>)[key] : undefined;
    if (!(isPlainObject(here) || Array.isArray(here))) return undefined;
    const text = (here as Record<string, unknown>)[last];
    if (typeof text !== "string") return undefined;
    (here as Record<string, unknown>)[last] = new Date(text);
  }
  return holder["value"];
}

/** Why the page is being left, when the app is the one leaving it. */
type Leaving = "login" | "logout" | null;

/** What every draft in an app shares. */
export interface DraftRoom {
  /** The tab's storage, if it can be used and the app keeps drafts. */
  readonly storage: Storage | null;
  /** The server, as it appears in keys. */
  readonly server: string;
  /** Writes each open draft now (pagehide, tab hidden, a 401). */
  flushAll(): void;
  /** Called by each draft: flush is run by flushAll; the result stops it. */
  addFlusher(flush: () => void): () => void;
  /** Called by each draft: forget is run when a different person signs in. */
  addPersonSwitch(forget: () => void): () => void;
  /** A different person is signed in now: their drafts stay, every other person's go. */
  personIs(personId: string, before: string | null): void;
  /** Removes every draft in the tab, and keeps any more from being written (logout). */
  clearAll(): void;
  /** No more drafts are written: the page is being left after logout. */
  readonly closed: boolean;
  leaving: Leaving;
}

/** The key of a document's draft, or of a new document's ("new" and a name). */
export function draftKey(room: DraftRoom, personId: string, databaseId: string, document: { readonly id: string } | { readonly newName: string }): string {
  const part = (text: string) => encodeURIComponent(text);
  const tail = "id" in document ? part(document.id) : `new|${part(document.newName)}`;
  return `${DRAFT_PREFIX}${part(room.server)}|${part(personId)}|${part(databaseId)}|${tail}`;
}

/** The app's draft room, made once. */
export function draftRoom(context: CromDBContext): DraftRoom {
  return sharedState(context, "drafts", () => {
    const storage = context.drafts ? tabStorage() : null;
    const flushers = new Set<() => void>();
    const switches = new Set<() => void>();
    let closed = false;
    const ownKeys = (): string[] => {
      const found: string[] = [];
      try {
        const tab = tabStorage();
        if (tab === null) return found;
        for (let index = 0; index < tab.length; index++) {
          const key = tab.key(index);
          if (key?.startsWith(DRAFT_PREFIX) === true) found.push(key);
        }
      } catch {
        // Nothing to find.
      }
      return found;
    };
    const remove = (keys: string[]) => {
      try {
        for (const key of keys) globalThis.sessionStorage.removeItem(key);
      } catch {
        // Gone already, or no storage.
      }
    };
    const room: DraftRoom = {
      storage,
      server: context.server,
      flushAll() {
        for (const flush of [...flushers]) flush();
      },
      addFlusher(flush) {
        flushers.add(flush);
        return () => flushers.delete(flush);
      },
      addPersonSwitch(forget) {
        switches.add(forget);
        return () => switches.delete(forget);
      },
      personIs(personId, before) {
        // Drafts in the tab from another person (a shared computer) are never shown: they go.
        const mine = `${DRAFT_PREFIX}${encodeURIComponent(context.server)}|${encodeURIComponent(personId)}|`;
        const server = `${DRAFT_PREFIX}${encodeURIComponent(context.server)}|`;
        remove(ownKeys().filter((key) => key.startsWith(server) && !key.startsWith(mine)));
        if (before !== null && before !== personId) for (const forget of [...switches]) forget();
      },
      clearAll() {
        closed = true;
        remove(ownKeys());
      },
      get closed() {
        return closed;
      },
      leaving: null,
    };
    if (typeof window !== "undefined" && typeof document !== "undefined") {
      const hidden = () => {
        if (document.visibilityState === "hidden") room.flushAll();
      };
      const pagehide = () => room.flushAll();
      window.addEventListener("pagehide", pagehide);
      document.addEventListener("visibilitychange", hidden);
      // Shared state is made in the app's scope: this runs when the app stops.
      onScopeDispose(() => {
        window.removeEventListener("pagehide", pagehide);
        document.removeEventListener("visibilitychange", hidden);
      });
    }
    return room;
  });
}

/**
 * Writes value under key. If it won't fit (the quota, or over
 * DRAFT_MAX_CHARS), smaller() is tried, once; if that won't fit either the
 * key is removed. True when something was kept.
 */
export function writeDraft(room: DraftRoom, key: string, value: unknown, smaller: () => unknown = () => value): boolean {
  if (room.storage === null || room.closed) return false;
  for (const attempt of [() => value, smaller]) {
    const text = encodeDraft(attempt());
    if (text.length > DRAFT_MAX_CHARS) continue;
    try {
      room.storage.setItem(key, text);
      return true;
    } catch {
      // Over the quota: try smaller, then give up. Never makes room by removing other drafts.
    }
  }
  removeDraft(room, key);
  return false;
}

/** The draft under key, or undefined. */
export function readDraft(room: DraftRoom, key: string): unknown {
  if (room.storage === null) return undefined;
  try {
    const text = room.storage.getItem(key);
    return text === null ? undefined : decodeDraft(text);
  } catch {
    return undefined;
  }
}

export function removeDraft(room: DraftRoom, key: string): void {
  try {
    room.storage?.removeItem(key);
  } catch {
    // Nothing to remove.
  }
}

/**
 * Asks before the page is left while there is unsaved work (beforeunload).
 * Not when the app itself leaves: for logout, or for login when the draft
 * is kept for the way back. Hooked only while there is unsaved work, as a
 * page with a beforeunload listener can't go into the back/forward cache.
 */
export function warnBeforeLeaving(room: DraftRoom, unsavedWork: Readonly<Ref<boolean>>, draftKept: Readonly<Ref<boolean>>): void {
  if (typeof window === "undefined") return;
  const listener = (event: BeforeUnloadEvent) => {
    if (room.leaving === "logout" || (room.leaving === "login" && draftKept.value)) return;
    event.preventDefault();
    // Older browsers ask only when returnValue is set.
    event.returnValue = true;
  };
  let hooked = false;
  const hook = (on: boolean) => {
    if (on === hooked) return;
    hooked = on;
    if (on) window.addEventListener("beforeunload", listener);
    else window.removeEventListener("beforeunload", listener);
  };
  watch(unsavedWork, hook, { immediate: true });
  onEnd(() => hook(false));
}
