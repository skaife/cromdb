// What a database's replica here can't have done to it, from sync.state: a replica
// that is read-only for good (rewound, retired, or a backup put in place)
// takes no purge and no backup from the engine, and a stale one no purge
// until it is resynced. Maintenance and backups skip such a replica, saying
// why, rather than failing on it every night.

import type { Output } from "@cromdb/driver";

type SyncState = Output<"sync.state">;

/** Why the engine backs up no replica in this state, or undefined when it does. */
export function noBackupReason(sync: SyncState): string | undefined {
  if (sync.retired) return "This replica is retired, read-only for good, and the engine backs up no such replica. Earlier backup sets hold it as it was.";
  if (sync.rewound) return "This replica went back (a sync found it was restored or copied), read-only for good, and the engine backs up no such replica. Earlier backup sets hold it as it was.";
  if (sync.backupOf !== undefined) return "This replica's file is a backup put in place, and the engine doesn't back up a backup. Make it the live replica first.";
  return undefined;
}

/** Why maintenance doesn't purge a replica in this state, or undefined when it does. */
export function noPurgeReason(sync: SyncState): string | undefined {
  if (sync.retired || sync.rewound || sync.backupOf !== undefined) return "it is read-only for good, so there is nothing to purge";
  if (sync.stale) return "it is stale, and takes no changes until it is resynced";
  return undefined;
}

export type ReplicaState = "ok" | "stale" | "backup" | "rewound" | "retired";
export type ReadOnlyState = Extract<ReplicaState, "backup" | "rewound" | "retired">;

/** This replica's state, from sync.state: the one that matters most when several hold. */
export function stateOf(sync: SyncState): ReplicaState {
  if (sync.retired) return "retired";
  if (sync.rewound) return "rewound";
  if (sync.backupOf !== undefined) return "backup";
  if (sync.stale) return "stale";
  return "ok";
}

/** The state of a replica that can't change until it is restored or made the live replica, or undefined for one that can. */
export function readOnlyState(sync: SyncState): ReadOnlyState | undefined {
  const state = stateOf(sync);
  return state === "ok" || state === "stale" ? undefined : state;
}
