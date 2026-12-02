// A database other servers hold, as this server's copy stands with them:
// changes waiting for this server's first sync since it started (with the
// server admin's "Take changes now"), a new copy asked for and on its way,
// and "Get a new copy", which the state banner offers for a bad copy.

import { useState } from "react";
import { api } from "../../api/client.ts";
import type { Schemas } from "../../api/schema.ts";
import { errorMessage, formatMoment } from "../../app/format.ts";
import { useMe } from "../../app/session.ts";
import { ConfirmDialog } from "../../components/ConfirmDialog.tsx";

type Database = Schemas["Database"];

/** Why changes are refused while they wait for a first sync, for disabled buttons; undefined when they don't wait. */
export function syncPendingReason(database: Database): string | undefined {
  return database.syncPending ? "Changes wait until this server has synced this database with another server that holds it" : undefined;
}

/** Who a new copy would come from, in words: the one other holder, or "another server". */
export function newCopySource(database: Database): string {
  const [only, ...more] = database.otherHolders;
  return only !== undefined && more.length === 0 ? only.name : "another server";
}

/** The banner while changes wait for a first sync, or while a new copy is on its way. */
export function SyncBanner({ database, onChanged }: { database: Database; onChanged: () => void }) {
  const me = useMe();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);

  if (database.newCopy !== null) {
    return (
      <div className="banner warning" role="status">
        <p>
          <strong>A new copy is on its way.</strong> It was asked of {database.newCopy.fromName} {formatMoment(database.newCopy.requestedAt)}, and comes in that server&apos;s next
          sync with this one. Until then this copy stays as it is.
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
        <strong>Waiting for a first sync.</strong> This server hasn&apos;t synced this database with another server that holds it since it started, so changes wait. Then a copy
        that went back (put back from a backup, or copied) is found before it writes over what the others have. Reading works.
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
          title="Take changes now, before a first sync?"
          confirmLabel="Take changes now"
          danger
          busy={busy}
          onConfirm={() => void take()}
          onCancel={() => setAsking(false)}
        >
          <p>If this server&apos;s copy went back (it was put back from a backup, or copied), changes made here now may write over what the other servers have.</p>
          <p>Take changes now only if you know this copy is as it was when the server stopped. This is logged with your name.</p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}

/** "Get a new copy from ...", for server admins, on a copy other servers hold. */
export function NewCopyButton({ database, onDone }: { database: Database; onDone: (text: string) => void }) {
  const me = useMe();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  if (!me.serverAdmin || database.otherHolders.length === 0 || database.newCopy !== null) return null;
  const source = newCopySource(database);

  const get = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      const { data } = await api("getNewCopy", { params: { catalogId: database.databaseId } });
      setAsking(false);
      onDone(
        data.delivery === "now"
          ? `A new copy from ${data.fromName} is in place. The old file is kept for 30 days: recover from it on the Backups tab to bring forward what only it had.`
          : `A new copy was asked of ${data.fromName}: it comes in that server's next sync with this one.`,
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
        Get a new copy from {source}…
      </button>
      {problem === undefined ? null : (
        <p role="alert" className="error">
          {problem}
        </p>
      )}
      {asking ? (
        <ConfirmDialog
          title={`Get a new copy from ${source}?`}
          confirmLabel={busy ? "Getting a new copy…" : "Get a new copy"}
          busy={busy}
          onConfirm={() => void get()}
          onCancel={() => setAsking(false)}
        >
          <p>
            {source === "another server" ? "The other server" : source} retires this server&apos;s copy and gives it a new one, made from its own. Changes only this copy has stay
            in its file, which is kept aside for 30 days.
          </p>
          <p>Then recover from that file on the Backups tab, to accept or discard what only it had.</p>
        </ConfirmDialog>
      ) : null}
    </>
  );
}
