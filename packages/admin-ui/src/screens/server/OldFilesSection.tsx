// Server status: what went back, or may have without the server noticing. An
// old file put back, a copy another server refused, the whole data folder
// put back, and bookmarks (what the server compares its files with at a
// start) that can't be kept.

import type { ReactNode } from "react";
import { Link } from "react-router";
import type { Schemas } from "../../api/schema.ts";
import { howFarBack, whatWorks } from "../database/old-file.tsx";

type Status = Schemas["ServerStatus"];

const page = (databaseId: string) => `/databases/${encodeURIComponent(databaseId)}`;

export function OldFilesSection({ status }: { status: Status }) {
  const { oldFiles, rewound, directoryWentBack } = status.databases;
  const { dataProblem, backupsProblem, unchecked } = status.bookmarks;
  const items: { key: string; body: ReactNode }[] = [];

  if (directoryWentBack || oldFiles.some(({ oldFile }) => oldFile.found === "backups" && oldFile.newCopyAt === null)) {
    items.push({
      key: "data",
      body: directoryWentBack ? (
        <>
          <p>
            <strong>This server&apos;s whole data folder was put back from an old copy.</strong> The other servers refuse this server until it is set up anew. Reading and saving
            documents works, but nothing syncs, and people and invitations can&apos;t be changed here.
          </p>
          <ol>
            <li>
              On the <Link to="/server/backups">Backups</Link> page, back up now, so what was saved here since is kept.
            </li>
            <li>Set this server up anew and join it to the deployment again: the guide&apos;s &quot;Restoring a server that syncs&quot; shows how.</li>
            <li>Add its databases, then recover each from that backup.</li>
          </ol>
        </>
      ) : (
        <p>
          <strong>This server&apos;s whole data folder was probably put back from an old copy.</strong> If the people or invitations changed since, the other servers will refuse
          this server when it next reaches them, and this page then says what to do. If they didn&apos;t, the steps for each database below are enough.
        </p>
      ),
    });
  }
  for (const { databaseId, name, oldFile, shared } of oldFiles) {
    items.push({
      key: databaseId,
      body:
        oldFile.newCopyAt !== null ? (
          <p>
            <strong>{name}: one step left after an old file was put back.</strong> A new copy took its place: on{" "}
            <Link to={`${page(databaseId)}/backups`}>its Backups tab</Link>, recover from the file that was replaced, to bring over what was saved in it.
          </p>
        ) : (
          <>
            <p>
              <strong>{name}: an old file of this database was put back.</strong> {howFarBack(oldFile)} {directoryWentBack ? null : whatWorks(shared)}
            </p>
            {directoryWentBack ? null : shared ? (
              <ol>
                <li>
                  On <Link to={page(databaseId)}>its page</Link>, get a new copy from another server. It brings back everything that had reached the others. The old file is kept.
                </li>
                <li>On its Backups tab, recover from the old file, to bring over what was saved in it.</li>
              </ol>
            ) : (
              <ol>
                <li>
                  If there is a backup from after the file&apos;s last change, recover from it on <Link to={`${page(databaseId)}/backups`}>its Backups tab</Link>.
                </li>
                <li>
                  Then end this notice on <Link to={page(databaseId)}>its page</Link>.
                </li>
              </ol>
            )}
          </>
        ),
    });
  }
  for (const { databaseId, name } of rewound) {
    items.push({
      key: databaseId,
      body: (
        <p>
          <strong>{name}: another server found that this copy went back.</strong> It was put back from an old file, or copied, and takes no changes now.{" "}
          <Link to={page(databaseId)}>Its page</Link> says what to do.
        </p>
      ),
    });
  }
  for (const { databaseId, name } of unchecked) {
    items.push({
      key: `unchecked ${databaseId}`,
      body: (
        <p>
          <strong>{name}: couldn&apos;t be checked at the last start.</strong> The server&apos;s record of how far this database had come was missing, so it can&apos;t tell whether
          the file is the latest. It goes on with the file as it is, and will notice an old one again from now on. Nothing to do, unless someone put a file back.
        </p>
      ),
    });
  }
  if (dataProblem !== null) {
    items.push({
      key: "data-problem",
      body: (
        <p>
          <strong>An old database file put back may not be noticed.</strong> The server can&apos;t keep its record of how far each database has come in the data folder: {dataProblem}.
        </p>
      ),
    });
  }
  if (backupsProblem !== null) {
    items.push({
      key: "backups-problem",
      body: (
        <p>
          <strong>An old copy of the whole data folder put back may not be noticed.</strong> The server can&apos;t keep its record of how far each database has come in the backups
          folder: {backupsProblem}.
        </p>
      ),
    });
  }

  if (items.length === 0) return null;
  return (
    <section className="card" aria-labelledby="status-old-files">
      <h2 id="status-old-files" className="small-heading">
        Needs attention
      </h2>
      <ul className="small attention-list">
        {items.map(({ key, body }) => (
          <li key={key}>{body}</li>
        ))}
      </ul>
    </section>
  );
}
