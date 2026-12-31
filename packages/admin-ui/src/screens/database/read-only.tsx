// A database whose replica here takes no changes: why, and what to do about
// it. The database page puts a banner across every tab, and the tabs read
// the reason (useReadOnly) to disable what would change the database.

import { createContext, useContext, useState } from "react";
import { api } from "../../api/client.ts";
import type { Schemas } from "../../api/schema.ts";
import { errorMessage } from "../../app/format.ts";
import { useMe } from "../../app/session.ts";
import { ConfirmDialog } from "../../components/ConfirmDialog.tsx";
import { NewReplicaButton } from "./sync.tsx";

export type DatabaseState = Schemas["Database"]["state"];

/** Why the database takes no changes here, for a disabled button's title; undefined when it takes them. */
export const ReadOnlyContext = createContext<string | undefined>(undefined);

export function useReadOnly(): string | undefined {
  return useContext(ReadOnlyContext);
}

/** The short reason, for disabled buttons. */
export function readOnlyReason(state: DatabaseState): string | undefined {
  switch (state) {
    case "ok":
      return undefined;
    case "stale":
      return "This replica is stale: it takes no changes until it is resynced";
    case "backup":
      return "This replica is a backup: it takes no changes";
    case "rewound":
      return "This replica went back: it is read-only for good";
    case "retired":
      return "This replica is retired: it is read-only for good";
  }
}

/** The badge for the databases list; none for "ok". */
export function StateBadge({ state }: { state: DatabaseState }) {
  switch (state) {
    case "ok":
      return null;
    case "stale":
      return <span className="badge amber">Stale</span>;
    case "backup":
      return <span className="badge amber">Backup</span>;
    case "rewound":
      return <span className="badge red">Rewound: read-only for good</span>;
    case "retired":
      return <span className="badge red">Retired: read-only for good</span>;
  }
}

const RESTORE_THEN_RECOVER =
  "To go on with this database, restore it from a backup (on the Backups tab), then recover from this file: the restore keeps this file aside, and recovering brings forward what only it has, for you to accept or discard.";
const NEW_COPY_THEN_RECOVER =
  "Other servers hold this database: to go on with it here, get a new replica from one of them, then recover from this file: its file is kept aside, and recovering brings forward what only it has, for you to accept or discard.";

/** The banner across the database page, for a replica that takes no changes. */
export function StateBanner({ database, onAdopted }: { database: Schemas["Database"]; onAdopted: () => void }) {
  const me = useMe();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | undefined>(undefined);
  const [done, setDone] = useState<string | undefined>(undefined);
  const { state } = database;
  if (done !== undefined) {
    return (
      <div className="banner" role="status">
        <p>{done}</p>
      </div>
    );
  }
  if (state === "ok") return null;
  const elsewhere = database.otherHolders.length > 0;
  const then = elsewhere ? NEW_COPY_THEN_RECOVER : RESTORE_THEN_RECOVER;
  const newReplica = (
    <NewReplicaButton
      database={database}
      onDone={(text) => {
        setDone(text);
        onAdopted();
      }}
    />
  );

  const adopt = async () => {
    setBusy(true);
    setMessage(undefined);
    try {
      await api("adoptDatabase", { params: { databaseId: database.databaseId } });
      setAsking(false);
      onAdopted();
    } catch (error) {
      setAsking(false);
      setMessage(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const reads = "Reads work; changes are refused, and it doesn't sync.";
  return (
    <div className={state === "rewound" || state === "retired" ? "banner danger" : "banner warning"} role="status">
      {state === "stale" ? (
        <p>
          <strong>This replica is stale.</strong> A sync found it can&apos;t show it holds everything another replica purged, so it takes no changes until it is resynced. Reads
          work.{" "}
          {elsewhere
            ? "Get a new replica from another server that holds it: this replica's file is kept aside, to recover from what only it had."
            : "No other server holds this database, so nothing can resync it: a backup of it can be restored instead."}
        </p>
      ) : state === "backup" && elsewhere ? (
        <p>
          <strong>This replica is a backup.</strong> Its file is a backup someone put in place. {reads} Other servers hold this database, so making it the live replica isn&apos;t
          safe: get a new replica from one of them instead, then recover from this file.
        </p>
      ) : state === "backup" ? (
        <>
          <p>
            <strong>This replica is a backup.</strong> Its file is a backup someone put in place. {reads} It can be made the live replica, with a new identity, but only safely when no
            other replica of the database is in use.
          </p>
          {me.serverAdmin ? (
            <button type="button" className="button small-button" onClick={() => setAsking(true)}>
              Make this the live replica…
            </button>
          ) : null}
        </>
      ) : state === "rewound" ? (
        <p>
          <strong>This replica went back.</strong> A sync found its change log went back: it was restored or copied, so it is read-only for good. {reads} {then}
        </p>
      ) : (
        <p>
          <strong>This replica is retired.</strong> Its own replica was retired, so it is read-only for good. {reads} {then}
        </p>
      )}
      {elsewhere ? newReplica : null}
      {message === undefined ? null : (
        <p role="alert" className="error">
          {message}
        </p>
      )}
      {asking ? (
        <ConfirmDialog
          title="Make this backup the live replica?"
          confirmLabel={busy ? "Making it the live replica…" : "Make it the live replica"}
          danger
          busy={busy}
          onConfirm={() => void adopt()}
          onCancel={() => setAsking(false)}
        >
          <p>
            It gets a new identity, the replica it was a backup of is retired in it, and it takes changes again. Do this only if no other replica of the database is in use: one that is would
            no longer be recognised by it.
          </p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
