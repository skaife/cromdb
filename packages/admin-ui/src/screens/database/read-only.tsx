// A database whose copy here takes no changes: why, and what to do about
// it. The database page puts a banner across every tab, and the tabs read
// the reason (useReadOnly) to disable what would change the database.

import { createContext, useContext, useState } from "react";
import { api } from "../../api/client.ts";
import type { Schemas } from "../../api/schema.ts";
import { errorMessage } from "../../app/format.ts";
import { useMe } from "../../app/session.ts";
import { ConfirmDialog } from "../../components/ConfirmDialog.tsx";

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
      return "This copy is stale: it takes no changes until it is resynced";
    case "backup":
      return "This copy is a backup: it takes no changes";
    case "rewound":
      return "This copy went back: it is read-only for good";
    case "retired":
      return "This copy is retired: it is read-only for good";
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
      return <span className="badge amber">Backup copy</span>;
    case "rewound":
      return <span className="badge red">Rewound: read-only for good</span>;
    case "retired":
      return <span className="badge red">Retired: read-only for good</span>;
  }
}

const RESTORE_THEN_RECOVER =
  "To go on with this database, restore it from a backup (on the Backups tab), then recover from this copy: the restore keeps this file aside, and recovering brings forward what only it has, for you to accept or discard.";

/** The banner across the database page, for a copy that takes no changes. */
export function StateBanner({ database, onAdopted }: { database: Schemas["Database"]; onAdopted: () => void }) {
  const me = useMe();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | undefined>(undefined);
  const { state } = database;
  if (state === "ok") return null;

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
          <strong>This copy is stale.</strong> A sync found it can&apos;t show it holds everything another copy purged, so it takes no changes until it is resynced. Reads
          work. Resyncing comes when servers sync with each other.
        </p>
      ) : state === "backup" ? (
        <>
          <p>
            <strong>This copy is a backup.</strong> Its file is a backup someone put in place. {reads} It can be made the live copy, with a new identity, but only safely when no
            other copy of it is in use.
          </p>
          {me.serverAdmin ? (
            <button type="button" className="button small-button" onClick={() => setAsking(true)}>
              Make this the live copy…
            </button>
          ) : null}
        </>
      ) : state === "rewound" ? (
        <p>
          <strong>This copy went back.</strong> A sync found its change log went back: it was restored or copied, so it is read-only for good. {reads} {RESTORE_THEN_RECOVER}
        </p>
      ) : (
        <p>
          <strong>This copy is retired.</strong> Its own replica was retired, so it is read-only for good. {reads} {RESTORE_THEN_RECOVER}
        </p>
      )}
      {message === undefined ? null : (
        <p role="alert" className="error">
          {message}
        </p>
      )}
      {asking ? (
        <ConfirmDialog
          title="Make this backup the live copy?"
          confirmLabel={busy ? "Making it the live copy…" : "Make it the live copy"}
          danger
          busy={busy}
          onConfirm={() => void adopt()}
          onCancel={() => setAsking(false)}
        >
          <p>
            It gets a new identity, the copy it was a backup of is retired in it, and it takes changes again. Do this only if no other copy of it is in use: one that is would
            no longer be recognised by it.
          </p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
