// One sync round of one database over one link, as the server that runs the
// link (R) does it. P, the other server, only answers.
//
//   hello   R sends its hello; P checks it and answers with its own; R
//           checks P's. Both have checked each other before any batch.
//   pull    R asks P for batches since R's position for P, and applies them,
//           while P says there are more.
//   push    R asks P where P stands with R's changes, then exports from
//           there and sends batches for P to apply, while there are more.
//
// Nothing is resumed: each apply is one transaction and the engine keeps the
// positions, so after any failure the next round starts from them. A round
// stops after ROUND_MS or ROUND_BATCHES batches each way, and the next round
// goes on.

import type { Driver, JsonObject } from "@cromdb/driver";
import { SERVER_PRINCIPAL } from "../directory/directory.js";

/** Documents per batch to start with; halved while a batch is over MAX_BATCH_BYTES. */
export const BATCH_LIMIT = 500;
/** The largest batch sent in one request, as JSON: the peer routes take bodies up to 32 MB. */
export const MAX_BATCH_BYTES = 32 * 1024 * 1024 - 64 * 1024;
export const ROUND_MS = 5 * 60 * 1000;
export const ROUND_BATCHES = 100;

/** What R needs of P for one database: its four sync calls. */
export interface PeerSync {
  hello(hello: JsonObject): Promise<JsonObject>;
  exportSince(since: number, limit: number): Promise<JsonObject>;
  position(sourceInstanceId: string): Promise<number>;
  apply(batch: JsonObject): Promise<{ applied: number; skipped: number; hasMore: boolean }>;
  /** Called once both sides have checked each other's hello. */
  greeted?(): Promise<void>;
}

export interface RoundResult {
  /** Changes applied here from P, and at P from here. */
  readonly received: number;
  readonly sent: number;
  /** Whether the round stopped at its limits with more to move. */
  readonly unfinished: boolean;
}

/** A batch that fits in one request, halving the limit until it does. */
export async function exportFitting(exportSince: (limit: number) => Promise<JsonObject>, limit = BATCH_LIMIT): Promise<{ batch: JsonObject; size: number }> {
  for (let tries = limit; ; tries = Math.floor(tries / 2)) {
    const batch = await exportSince(Math.max(1, tries));
    const size = Buffer.byteLength(JSON.stringify(batch), "utf8");
    if (size <= MAX_BATCH_BYTES || tries <= 1) return { batch, size };
  }
}

function instanceOf(hello: JsonObject): string {
  const instanceId = Object.hasOwn(hello, "instanceId") ? hello["instanceId"] : undefined;
  if (typeof instanceId !== "string") throw new Error("The peer's hello has no instance ID");
  return instanceId;
}

/** Runs one round of one database with P. Engine refusals (DriverError) and call failures are thrown as they are. */
export async function syncRound(driver: Driver, handle: string, peer: PeerSync, now: () => number = Date.now): Promise<RoundResult> {
  const on = { handle, principal: SERVER_PRINCIPAL };
  const started = now();
  const { hello } = await driver.call("sync.hello", on);
  const theirs = await peer.hello(hello);
  await driver.call("sync.checkPeer", { ...on, hello: theirs });
  await peer.greeted?.();
  const peerInstance = instanceOf(theirs);
  const ourInstance = instanceOf(hello);
  let received = 0;
  let sent = 0;
  const inTime = (batches: number) => batches < ROUND_BATCHES && now() - started < ROUND_MS;

  let batches = 0;
  let more = true;
  while (more && inTime(batches)) {
    const { since } = await driver.call("sync.position", { ...on, sourceInstanceId: peerInstance });
    const batch = await peer.exportSince(since, BATCH_LIMIT);
    const result = await driver.call("sync.apply", { ...on, batch });
    received += result.applied;
    more = result.hasMore;
    batches++;
  }
  const pullUnfinished = more;

  batches = 0;
  more = true;
  while (more && inTime(batches)) {
    const since = await peer.position(ourInstance);
    const { batch } = await exportFitting(async (limit) => (await driver.call("sync.export", { ...on, since, limit })).batch);
    const result = await peer.apply(batch);
    sent += result.applied;
    more = result.hasMore;
    batches++;
  }
  return { received, sent, unfinished: pullUnfinished || more };
}
