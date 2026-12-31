// A database other servers hold, as this server's replica stands with them:
// changes waiting for a sync because the server can't tell whether its replica
// is the latest (with the server admin's "Take changes now"), a new replica asked for and on its way,
// and "Get a new replica", which the state banner offers for a bad one.

import { useState } from "react";
import { api } from "../../api/client.ts";
import type { Schemas } from "../../api/schema.ts";
import { errorMessage, formatMoment } from "../../app/format.ts";
import { useMe } from "../../app/session.ts";
import { ConfirmDialog } from "../../components/ConfirmDialog.tsx";

type Database = Schemas["Database"];

/** Why changes are refused while they wait for a sync, for disabled buttons; undefined when they don't wait. */
export function syncPendingReason(database: Database): string | undefined {
  return database.syncPending ? "This server can't tell whether its replica is the latest: changes wait until it has synced with another server that holds it" : undefined;
}

/** Who a new replica would come from, in words: the one other holder, or "another server". */
export function newReplicaSource(database: Database): string {
  const [only, ...more] = database.otherHolders;
  return only !== undefined && more.length === 0 ? only.name : "another server";
}

/** The banner while changes wait for a sync, or while a new replica is on its way. */
export function SyncBanner({ database, onChanged }: { database: Database; onChanged: () => void }) {
  const me = useMe();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);

  if (database.newReplica !== null && database.oldFile !== null && database.oldFile.newReplicaAt === null && database.state === "ok") {
    return (
      <div className="banner warning" role="status">
        <p>
          <strong>The old file of this database is being brought up to date.</strong> {database.newReplica.fromName} was asked {formatMoment(database.newReplica.requestedAt)}, and does it at its
          next sync with this server. There is nothing more to do; people can go on reading and saving.
        </p>
      </div>
    );
  }
  if (database.newReplica !== null) {
    return (
      <div className="banner warning" role="status">
        <p>
          <strong>A new replica is on its way.</strong> It was asked of {database.newReplica.fromName} {formatMoment(database.newReplica.requestedAt)}, and comes in that server&apos;s next
          sync with this one. Until then this replica stays as it is.
        </p>
      </div>
    );
  }
  if (!database.syncPending) return null;

  const take = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      await api("takeWrites", { body: { databaseId: database.databaseId } });
      setAsking(false);
      onChanged();
    } catch (error) {
      setAsking(false);
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="banner warning" role="status">
      <p>
        <strong>Waiting for a sync.</strong> The server&apos;s record of how far this database had come is missing or damaged, so it can&apos;t tell whether its replica is the
        latest. Changes wait until it has synced with another server that holds the database. Reading works.
      </p>
      {me.serverAdmin ? (
        <button type="button" className="button small-button" disabled={busy} onClick={() => setAsking(true)}>
          Take changes now…
        </button>
      ) : null}
      {problem === undefined ? null : (
        <p role="alert" className="error">
          {problem}
        </p>
      )}
      {asking ? (
        <ConfirmDialog
          title="Take changes now, before a sync?"
          confirmLabel="Take changes now"
          danger
          busy={busy}
          onConfirm={() => void take()}
          onCancel={() => setAsking(false)}
        >
          <p>
            If an old file of this database was put back, the other servers will refuse this replica, and what is saved here from now on may have to be brought over by hand: get a
            new replica, then recover.
          </p>
          <p>Take changes now if you know nobody put an old file back. This is logged with your name.</p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}

/** "Get a new replica from ...", for server admins, for a database other servers hold. */
export function NewReplicaButton({ database, onDone }: { database: Database; onDone: (text: string) => void }) {
  const me = useMe();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  if (!me.serverAdmin || database.otherHolders.length === 0 || database.newReplica !== null) return null;
  const source = newReplicaSource(database);

  const get = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      const { data } = await api("getNewReplica", { params: { catalogId: database.databaseId } });
      setAsking(false);
      onDone(
        data.joined
          ? `This replica has joined ${data.fromName} again with all it holds. Nothing is left to do.`
          : data.delivery === "now"
          ? `A new replica from ${data.fromName} is in place. The old file is kept for 30 days: recover from it on the Backups tab to bring forward what only it had.`
          : `A new replica was asked of ${data.fromName}: it comes in that server's next sync with this one.`,
      );
    } catch (error) {
      setAsking(false);
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button type="button" className="button small-button" disabled={busy} onClick={() => setAsking(true)}>
        Get a new replica from {source}…
      </button>
      {problem === undefined ? null : (
        <p role="alert" className="error">
          {problem}
        </p>
      )}
      {asking ? (
        <ConfirmDialog
          title={`Get a new replica from ${source}?`}
          confirmLabel={busy ? "Getting a new replica…" : "Get a new replica"}
          busy={busy}
          onConfirm={() => void get()}
          onCancel={() => setAsking(false)}
        >
          <p>
            If this replica can join {source === "another server" ? "the other server" : source} again, it does, and keeps all it holds. If it can&apos;t, a new replica made from{" "}
            {source === "another server" ? "the other server" : source}&apos;s takes its place, and its file is kept aside for 30 days.
          </p>
          <p>In that case, recover from that file on the Backups tab afterwards, to accept or discard what only it had.</p>
        </ConfirmDialog>
      ) : null}
    </>
  );
}
