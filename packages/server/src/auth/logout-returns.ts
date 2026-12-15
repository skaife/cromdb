// Logouts on their way back to an app on another address, in memory only.
// The login service's logout sends the browser to /auth/logged-out with the
// state it was given; the state names where to go on to. Each lasts 10
// minutes and can be taken once, like a login in progress.

import { hashId, randomId } from "./secrets.js";

export const LOGOUT_RETURN_SECONDS = 10 * 60;
/** At most this many at once; past it the oldest is dropped. */
export const MAX_LOGOUT_RETURNS = 10_000;

interface Entry {
  readonly returnTo: string;
  /** Milliseconds since 1970. */
  readonly expiresAt: number;
}

export class LogoutReturns {
  // A Map keeps insertion order, so the first entry is the oldest.
  readonly #byHash = new Map<string, Entry>();
  readonly #max: number;

  constructor(max = MAX_LOGOUT_RETURNS) {
    this.#max = max;
  }

  /** Stores where to go after the login service's logout; returns the state to send it. */
  add(returnTo: string, now: Date): string {
    this.#prune(now);
    while (this.#byHash.size >= this.#max) {
      const oldest = this.#byHash.keys().next();
      if (oldest.done === true) break;
      this.#byHash.delete(oldest.value);
    }
    const id = randomId();
    this.#byHash.set(hashId(id), { returnTo, expiresAt: now.getTime() + LOGOUT_RETURN_SECONDS * 1000 });
    return id;
  }

  /** Takes it out: a second take of the same state finds nothing. Expired ones are never returned. */
  take(id: string, now: Date): string | undefined {
    const hash = hashId(id);
    const found = this.#byHash.get(hash);
    this.#byHash.delete(hash);
    return found !== undefined && found.expiresAt > now.getTime() ? found.returnTo : undefined;
  }

  #prune(now: Date): void {
    for (const [hash, entry] of this.#byHash) {
      if (entry.expiresAt <= now.getTime()) this.#byHash.delete(hash);
    }
  }

  get size(): number {
    return this.#byHash.size;
  }
}
