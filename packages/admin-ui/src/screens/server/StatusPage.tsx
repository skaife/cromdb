// The server's status, for server admins: its name, address and versions;
// whether a newer version is published (when the update check is on); how
// many databases it serves and which it couldn't open; the last backup and
// the free space where the data and the backups are kept; warnings for the
// databases the newest backup skipped; old files put back, first of all
// (OldFilesSection); and what the last nightly maintenance did to each
// database. The other servers are on the Servers page.

import { useEffect, useState } from "react";
import { Link } from "react-router";
import { api } from "../../api/client.ts";
import type { Schemas } from "../../api/schema.ts";
import { errorMessage, formatMoment } from "../../app/format.ts";
import { usePageTitle } from "../../app/title.ts";
import { lastRunText, skippedDatabaseWarning, skippedWarning, spaceText } from "./BackupsPage.tsx";
import { OldFilesSection } from "./OldFilesSection.tsx";
import { hourLabel } from "./server-settings.ts";

type Status = Schemas["ServerStatus"];
type Result = Schemas["MaintenanceResult"];
type Update = Status["update"];

const REPOSITORY = "https://github.com/skaife/cromdb";
type Loaded = { readonly kind: "loading" } | { readonly kind: "failed"; readonly message: string } | { readonly kind: "ready"; readonly status: Status };

/** Loads the status once. */
export function useServerStatus(): Loaded {
  const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });
  useEffect(() => {
    let live = true;
    api("getServerStatus", {}).then(
      ({ data }) => live && setLoaded({ kind: "ready", status: data }),
      (error: unknown) => live && setLoaded({ kind: "failed", message: errorMessage(error) }),
    );
    return () => {
      live = false;
    };
  }, []);
  return loaded;
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** What one database's step did, in a few words. */
export function resultText(result: Result): string {
  if (!result.ok) return `Failed: ${result.error ?? "see the server's log"}`;
  if (result.skipped !== undefined) return skippedWarning(result.skipped);
  const parts = [`${plural(result.tombstones ?? 0, "deletion")} removed`];
  if ((result.entries ?? 0) > 0) parts.push(`${plural(result.entries ?? 0, "change entry", "change entries")} dropped`);
  if (result.compactedAt !== undefined && result.compactedAt >= result.at.slice(0, 10)) parts.push("file compacted");
  return parts.join(", ");
}

/** The last run as a whole: every database's deletions, and any failures. */
export function runSummary(results: readonly Result[]): string {
  const failed = results.filter((result) => !result.ok).length;
  const removed = results.reduce((sum, result) => sum + (result.tombstones ?? 0), 0);
  const compacted = results.filter((result) => result.ok && result.compactedAt !== undefined && result.compactedAt >= result.at.slice(0, 10)).length;
  const parts = [`${plural(removed, "deletion")} removed`];
  if (compacted > 0) parts.push(`${plural(compacted, "file")} compacted`);
  if (failed > 0) parts.push(`${plural(failed, "database")} failed`);
  return parts.join(", ");
}

export function StatusPage() {
  usePageTitle("Server status");
  const loaded = useServerStatus();

  return (
    <section className="page wide" aria-labelledby="status-title">
      <h1 id="status-title">Server status</h1>
      {loaded.kind === "failed" ? (
        <p role="alert" className="error">
          {loaded.message}
        </p>
      ) : loaded.kind === "loading" ? (
        <p className="muted" aria-busy="true">
          Loading…
        </p>
      ) : (
        <StatusBody status={loaded.status} />
      )}
    </section>
  );
}

function StatusBody({ status }: { status: Status }) {
  const { databases, maintenance, versions, backups } = status;
  const failed = maintenance.databases.filter((result) => !result.ok).length;
  return (
    <>
      <OldFilesSection status={status} />
      <div className="stat-cards">
        <section className="card stat-card" aria-labelledby="status-server">
          <h2 id="status-server" className="stat-label">
            Server
          </h2>
          <p className="stat-value">{status.serverName}</p>
          <p className="muted small wrap">{status.publicUrl}</p>
          <p className="muted small">
            Server {versions.server} · driver {versions.driver} · engine {versions.engine}
          </p>
          <p className="muted small">Started {formatMoment(status.startedAt)}</p>
        </section>
        <section className="card stat-card" aria-labelledby="status-databases">
          <h2 id="status-databases" className="stat-label">
            Databases
          </h2>
          <p className="stat-value">
            {databases.available} available, {databases.unavailable.length} unavailable
          </p>
          <p className="muted small">The directory and the server database are not counted.</p>
        </section>
        <section className="card stat-card" aria-labelledby="status-maintenance">
          <h2 id="status-maintenance" className="stat-label">
            Last maintenance
          </h2>
          <p className={failed > 0 ? "stat-value error" : "stat-value"}>{maintenance.lastRunAt === null ? "Not run yet" : formatMoment(maintenance.lastRunAt)}</p>
          {maintenance.lastRunAt === null ? null : <p className="muted small">{runSummary(maintenance.databases)}</p>}
          <p className="muted small">
            Next due {formatMoment(maintenance.nextDueAt)} (daily at {hourLabel(maintenance.hour)}, {maintenance.zone})
          </p>
        </section>
        <section className="card stat-card" aria-labelledby="status-backup">
          <h2 id="status-backup" className="stat-label">
            Last backup
          </h2>
          <p className={backups.last !== null && !backups.last.ok ? "stat-value error" : "stat-value"}>
            {!backups.enabled ? "Backups are off" : backups.last === null ? "None yet" : backups.last.ok ? formatMoment(backups.last.at) : "Failed"}
          </p>
          {backups.last === null ? null : <p className="muted small">{lastRunText(backups.last)}</p>}
          {status.bookmarks.inBackups ? null : <p className="muted small">With no backups folder, an old copy of the whole data folder put back isn&apos;t noticed at a start.</p>}
          <p className="muted small">
            <Link to="/server/backups">Backups</Link>
          </p>
        </section>
        <section className="card stat-card" aria-labelledby="status-space">
          <h2 id="status-space" className="stat-label">
            Storage
          </h2>
          <p className="small">Data: {status.dataSpace === null ? "free space unknown" : spaceText(status.dataSpace)}</p>
          {backups.enabled ? <p className="small">Backups: {backups.space === null ? "free space unknown" : spaceText(backups.space)}</p> : null}
        </section>
      </div>

      {backups.skippedDatabases.length === 0 ? null : (
        <section className="card" aria-labelledby="status-warnings">
          <h2 id="status-warnings" className="small-heading">
            Warnings
          </h2>
          <ul className="small warning-list">
            {backups.skippedDatabases.map((database) => (
              <li key={database.databaseId}>{skippedDatabaseWarning(database)}</li>
            ))}
          </ul>
          <p className="muted small">
            <Link to="/server/backups">Backups</Link>
          </p>
        </section>
      )}

      <UpdateSection update={status.update} running={versions.server} />

      <section className="card" aria-labelledby="status-unavailable">
        <h2 id="status-unavailable" className="small-heading">
          Unavailable databases
        </h2>
        {databases.unavailable.length === 0 ? (
          <p className="muted small">None: the server opened every database it holds.</p>
        ) : (
          <div className="table-box plain" tabIndex={0} role="region" aria-label="The unavailable databases, scrollable">
            <table>
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Reason</th>
                  <th scope="col">Since</th>
                </tr>
              </thead>
              <tbody>
                {databases.unavailable.map((database) => (
                  <tr key={database.databaseId}>
                    <th scope="row" className="row-name">
                      {database.name}
                    </th>
                    <td>{database.reason}</td>
                    <td className="nowrap">Server start, {formatMoment(database.since)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card" aria-labelledby="status-runs">
        <h2 id="status-runs" className="small-heading">
          Maintenance by database
        </h2>
        {maintenance.databases.length === 0 ? (
          <p className="muted small">Nothing yet: the first run comes when it is due.</p>
        ) : (
          <div className="table-box plain" tabIndex={0} role="region" aria-label="Maintenance by database, scrollable">
            <table>
              <thead>
                <tr>
                  <th scope="col">Database</th>
                  <th scope="col">Finished</th>
                  <th scope="col">Result</th>
                </tr>
              </thead>
              <tbody>
                {maintenance.databases.map((result) => (
                  <tr key={result.databaseId} className={result.ok ? undefined : "failed"}>
                    <th scope="row" className="row-name">
                      {result.what}
                    </th>
                    <td className="nowrap">{formatMoment(result.at)}</td>
                    <td className={result.ok ? undefined : "error"}>{resultText(result)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="muted small">
          Each night the server removes deletions older than each database keeps them, and compacts a file once a quarter of it, and at least 64 MB, is free space.
        </p>
      </section>
    </>
  );
}

/** The update check's last word: off, not checked yet, up to date, a newer version with the steps, or GitHub not reached. */
function UpdateSection({ update, running }: { update: Update; running: string }) {
  const checked = update.checkedAt === null ? "" : formatMoment(update.checkedAt);
  return (
    <section className="card" aria-labelledby="status-updates">
      <h2 id="status-updates" className="small-heading">
        Updates
      </h2>
      {update.state === "off" ? (
        <p className="muted small">
          Update check is off. Turn it on in <Link to="/server/settings">Settings</Link>.
        </p>
      ) : update.state === "pending" ? (
        <p className="muted small">Not checked yet.</p>
      ) : update.state === "current" ? (
        <p className="small">Up to date. Last checked {checked}.</p>
      ) : update.state === "failed" ? (
        <p className="small">Last checked {checked}: could not reach GitHub.</p>
      ) : (
        <UpdateNotice latest={update.latest ?? ""} changesUrl={update.changesUrl ?? ""} running={running} checked={checked} />
      )}
    </section>
  );
}

function UpdateNotice({ latest, changesUrl, running, checked }: { latest: string; changesUrl: string; running: string; checked: string }) {
  const tag = `${REPOSITORY}/blob/server-v${latest}`;
  return (
    <div className="update-notice">
      <p>
        <strong>
          CromDB Server {latest} is available (this server runs {running})
        </strong>
        .{" "}
        <a href={changesUrl} target="_blank" rel="noopener noreferrer">
          What changed
        </a>
      </p>
      <p className="small">With Docker Compose, in the folder with compose.yaml:</p>
      <ol className="small">
        <li>
          Back up first (<a href={`${tag}/docker/README.md#backups`} target="_blank" rel="noopener noreferrer">the guide's Backups</a>): an older version can't open the data once a newer one has.
        </li>
        <li>
          Set <code>CROMDB_VERSION={latest}</code> in <code>.env</code>.
        </li>
        <li>
          <code>docker compose pull</code>
        </li>
        <li>
          <code>docker compose up -d</code>
        </li>
      </ol>
      <p className="small">
        Not using Docker? See the{" "}
        <a href={`${tag}/packages/server/README.md#upgrading`} target="_blank" rel="noopener noreferrer">
          server README
        </a>
        .
      </p>
      <p className="muted small">Last checked {checked}.</p>
    </div>
  );
}
