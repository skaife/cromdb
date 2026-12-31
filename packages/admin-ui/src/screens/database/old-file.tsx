// An old file of a database that someone put back, found by the server at a
// start: what happened, how far back the file is, what works now, and what
// to do next. The same words on the database's page and on Server status.

import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { api } from "../../api/client.ts";
import type { Schemas } from "../../api/schema.ts";
import { errorMessage, formatMoment } from "../../app/format.ts";
import { useMe } from "../../app/session.ts";
import { NewCopyButton } from "./sync.tsx";

type Database = Schemas["Database"];
type OldFile = Schemas["OldFile"];

/** A moment inside a sentence: "today, 02:02 PM". */
const moment = (time: string) => formatMoment(time).replace(/^(Today|Yesterday)/, (word) => word.toLowerCase());

/** When it was noticed, and how far back the file is. */
export function howFarBack(oldFile: OldFile): string {
  const last = oldFile.fileChangeAt === null ? "The file has no changes in it" : `The last change in the file is from ${moment(oldFile.fileChangeAt)}`;
  return `Noticed ${moment(oldFile.noticedAt)}, when this server started. ${last}; this server had changes up to ${moment(oldFile.lastKnownAt)}. What was saved in between isn't in this file.`;
}

const names = (holders: readonly { readonly name: string }[]) =>
  holders.length <= 1 ? (holders[0]?.name ?? "the other servers") : `${holders.slice(0, -1).map((holder) => holder.name).join(", ")} and ${holders[holders.length - 1]?.name ?? ""}`;

/** What works, while the old file is in use. */
export function whatWorks(shared: boolean, holders: readonly { readonly name: string }[] = []): string {
  if (!shared) return "Everything works.";
  const [who, verb] = [names(holders), holders.length === 1 ? "doesn't" : "don't"];
  return `People can go on reading and saving. What they save stays on this server: ${who} ${verb} take changes from this copy, or send it any, until you get a new copy. The access lists can't be changed until then.`;
}

/** The banner across the database page, for its admins and server admins. */
export function OldFileBanner({ database, onChanged }: { database: Database; onChanged: () => void }) {
  const me = useMe();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const { oldFile } = database;
  // A new copy on its way has its own banner, and a copy that takes no changes says why.
  if (oldFile === null || database.newCopy !== null || database.state !== "ok") return null;
  const backups = `/databases/${encodeURIComponent(database.databaseId)}/backups`;
  const shared = database.otherHolders.length > 0;

  const done = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      await api("oldFileDone", { params: { databaseId: database.databaseId } });
      onChanged();
    } catch (error) {
      setProblem(errorMessage(error));
      setBusy(false);
    }
  };
  const doneButton = me.serverAdmin ? (
    <button type="button" className="button small-button" disabled={busy} onClick={() => void done()}>
      Done with the old file
    </button>
  ) : null;

  let body: ReactNode;
  if (oldFile.newCopyAt !== null) {
    body = (
      <>
        <p>
          <strong>One step left after an old file was put back.</strong> A new copy took its place {moment(oldFile.newCopyAt)}, and everything works again.
        </p>
        <ol>
          <li>
            On the <Link to={backups}>Backups</Link> tab, recover from the file that was replaced, to bring over what was saved in it. It is kept for 30 days.
          </li>
        </ol>
        {doneButton}
      </>
    );
  } else {
    body = (
      <>
        <p>
          <strong>An old file of this database was put back.</strong> {howFarBack(oldFile)}
        </p>
        <p>
          <strong>What works now:</strong> {whatWorks(shared, database.otherHolders)}
        </p>
        {oldFile.found === "backups" ? (
          <p>
            This server&apos;s whole data folder was probably put back, not this file alone
            {me.serverAdmin ? (
              <>
                : see <Link to="/server/status">Server status</Link>
              </>
            ) : null}
            .
          </p>
        ) : null}
        <p>
          <strong>What to do next:</strong>
        </p>
        <ol>
          {shared ? (
            <>
              <li>
                {me.serverAdmin ? "Get a new copy, below." : "Ask a server admin to get a new copy."} It brings back everything that had reached {names(database.otherHolders)}. The old
                file is kept.
              </li>
              <li>
                On the <Link to={backups}>Backups</Link> tab, recover from the old file, to bring over what was saved in it.
              </li>
            </>
          ) : (
            <>
              <li>
                If there is a backup from after the file&apos;s last change, recover from it on the <Link to={backups}>Backups</Link> tab, to bring over what the file lacks.
              </li>
              <li>{me.serverAdmin ? "Then end this notice, below." : "Then ask a server admin to end this notice."}</li>
            </>
          )}
        </ol>
        {shared ? <NewCopyButton database={database} onDone={onChanged} /> : doneButton}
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
