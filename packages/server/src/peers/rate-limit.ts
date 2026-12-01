// Counts events per address in the last minute: failed link-token checks, and
// join requests. Past the limit, the address is refused until its oldest
// counted event is a minute old.

export const RATE_WINDOW_MS = 60_000;
export const RATE_LIMIT = 10;

export class RateLimit {
  readonly #events = new Map<string, number[]>();
  readonly #limit: number;

  constructor(limit = RATE_LIMIT) {
    this.#limit = limit;
  }

  #recent(address: string, now: number): number[] {
    const times = (this.#events.get(address) ?? []).filter((time) => now - time < RATE_WINDOW_MS);
    if (times.length === 0) this.#events.delete(address);
    else this.#events.set(address, times);
    return times;
  }

  /** Seconds to wait before this address may try again, or 0 if it may now. */
  retryAfter(address: string, now: number): number {
    const times = this.#recent(address, now);
    if (times.length < this.#limit) return 0;
    const oldest = times[times.length - this.#limit] ?? now;
    return Math.max(1, Math.ceil((oldest + RATE_WINDOW_MS - now) / 1000));
  }

  record(address: string, now: number): void {
    const times = this.#recent(address, now);
    times.push(now);
    this.#events.set(address, times);
  }
}
