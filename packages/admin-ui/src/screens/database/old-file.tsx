// An old file of a database that someone put back, found by the server at a
// start: what happened, what works, and the one button that brings it up to date.
// The same words on the database's page and on Server status.

import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { api } from "../../api/client.ts";
import type { Schemas } from "../../api/schema.ts";
import { errorMessage, formatMoment } from "../../app/format.ts";
import { useMe } from "../../app/session.ts";

type Database = Schemas["Database"];
type OldFile = Schemas["OldFile"];

/** A moment inside a sentence: "today, 02:02 PM". */
const moment = (time: string) => formatMoment(time).replace(/^(Today|Yesterday)/, (word) => word.toLowerCase());

/** How far back the file is. */
export function howFarBack(oldFile: OldFile): string {
  const last = oldFile.fileChangeAt === null ? "It has no changes in it" : `Its last change is from ${moment(oldFile.fileChangeAt)}`;
  return `${last}; this server had changes up to ${moment(oldFile.lastKnownAt)}.`;
}

/** The other servers that hold it, in words. */
export const holderNames = (holders: readonly { readonly name: string }[]) =>
  holders.length <= 1 ? (holders[0]?.name ?? "the other servers") : `${holders.slice(0, -1).map((holder) => holder.name).join(", ")} and ${holders[holders.length - 1]?.name ?? ""}`;

/** What works, while the old file is in use. */
export function whatWorks(shared: boolean, holders: readonly { readonly name: string }[] = []): string {
  return shared ? `People can go on reading and saving here. Nothing syncs with ${holderNames(holders)} until this is brought up to date.` : "Everything works.";
}

/** The banner across the database page, for its admins and server admins. */
export function OldFileBanner({ database, onChanged }: { database: Database; onChanged: () => void }) {
  const me = useMe();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [joined, setJoined] = useState<string | undefined>(undefined);
  const { oldFile } = database;
  if (oldFile === null && joined !== undefined) {
    return (
      <div className="banner good" role="status">
        <p>
          <strong>It is up to date.</strong> What people saved here has gone to {joined}, and what the old file lacked has come in. If two people changed the same document, it
          shows as a conflict for them to settle.
        </p>
      </div>
    );
  }
  // One on its way has its own banner, and a replica that takes no changes says why.
  if (oldFile === null || database.newReplica !== null || database.state !== "ok") return null;
  const backups = `/databases/${encodeURIComponent(database.databaseId)}/backups`;
  const shared = database.otherHolders.length > 0;

  const act = async (what: () => Promise<void>) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await what();
      onChanged();
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  const bringUpToDate = () =>
    act(async () => {
      const { data } = await api("getNewReplica", { params: { catalogId: database.databaseId } });
      if (data.joined) setJoined(data.fromName);
    });
  const done = () =>
    act(async () => {
      await api("oldFileDone", { params: { databaseId: database.databaseId } });
    });
  const doneButton = me.serverAdmin ? (
    <button type="button" className="button small-button" disabled={busy} onClick={() => void done()}>
      Done with the old file
    </button>
  ) : null;

  let body: ReactNode;
  if (oldFile.newReplicaAt !== null) {
    body = (
      <>
        <p>
          <strong>One step left after an old file was put back.</strong> The old file couldn&apos;t join the other servers again, so a new replica took its place{" "}
          {moment(oldFile.newReplicaAt)}. Everything works.
        </p>
        <p>
          What was saved in the old file isn&apos;t here yet: recover it on the <Link to={backups}>Backups</Link> tab. The file is kept for 30 days.
        </p>
        {doneButton}
      </>
    );
  } else if (shared) {
    body = (
      <>
        <p>
          <strong>An old file of this database was put back.</strong> {howFarBack(oldFile)}
        </p>
        <p>{whatWorks(true, database.otherHolders)}</p>
        {me.serverAdmin ? (
          <button type="button" className="button primary" disabled={busy} onClick={() => void bringUpToDate()}>
            {busy ? "Bringing it up to date…" : "Bring it up to date"}
          </button>
        ) : (
          <p>Ask a server admin to bring it up to date: it takes one button on this page.</p>
        )}
      </>
    );
  } else {
    body = (
      <>
        <p>
          <strong>An old file of this database was put back.</strong> {howFarBack(oldFile)}
        </p>
        <p>
          {whatWorks(false)} If there is a backup from after that last change, recover what the file lacks on the <Link to={backups}>Backups</Link> tab.
        </p>
        {doneButton}
      </>
    );
  }
  return (
    <div className="banner warning stacked" role="status">
      {body}
      {problem === undefined ? null : (
        <p role="alert" className="error">
          {problem}
        </p>
      )}
    </div>
  );
}
