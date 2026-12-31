// The Backups tab, for the database's admins: its backups in the backup sets
// (Restore, for server admins) and the files restores replaced, each of
// which can be recovered from; and the suspects recovering found: versions
// only an old file had, each shown beside the document as it is now, to
// accept, accept with edits, or discard.
//
// In this version the real use is: restore a database from a backup, then
// recover from the file the restore kept aside, which holds what was written
// after the backup.

import { useCallback, useEffect, useState } from "react";
import { api } from "../../api/client.ts";
import type { Schemas } from "../../api/schema.ts";
import { errorMessage, formatBytes, formatMoment } from "../../app/format.ts";
import { useMe } from "../../app/session.ts";
import { usePageTitle } from "../../app/title.ts";
import { ConfirmDialog } from "../../components/ConfirmDialog.tsx";
import { useReadOnly } from "../database/read-only.tsx";
import { restoredText } from "../server/BackupsPage.tsx";
import { SuspectCard } from "./SuspectCard.tsx";

type Backups = Schemas["DatabaseBackups"];
type Suspect = Schemas["Suspect"];
type Backup = Backups["backups"][number];

const PAGE = 20;

type Loaded<T> = { readonly kind: "loading" } | { readonly kind: "failed"; readonly message: string } | { readonly kind: "ready"; readonly value: T };

type Asking = { readonly kind: "restore"; readonly backup: Backup } | { readonly kind: "recover"; readonly from: { set: string } | { replaced: string }; readonly what: string };

/** What a recover found, for people. */
export function recoveredText(found: Schemas["Recovered"], what: string): string {
  const already = found.known + found.seen;
  if (found.suspects === 0) {
    return `Nothing new in ${what}: everything in it is already here${already === 0 ? "" : ` (${already} ${already === 1 ? "version" : "versions"} compared)`}.`;
  }
  return `Found ${found.suspects} ${found.suspects === 1 ? "version" : "versions"} only ${what} has. ${found.suspects === 1 ? "It is" : "They are"} listed below as suspects, to accept or discard.`;
}

export function DatabaseBackupsScreen({ database, onChanged }: { database: Schemas["Database"]; onChanged: () => void }) {
  usePageTitle(`${database.name}: Backups`);
  const me = useMe();
  const readOnly = useReadOnly();
  const { databaseId } = database;
  const [backups, setBackups] = useState<Loaded<Backups>>({ kind: "loading" });
  const [suspects, setSuspects] = useState<Loaded<{ list: Suspect[]; next: string | null }>>({ kind: "loading" });
  const [asking, setAsking] = useState<Asking | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | undefined>(undefined);

  const loadBackups = useCallback(async () => {
    try {
      const { data } = await api("getDatabaseBackups", { params: { databaseId } });
      setBackups({ kind: "ready", value: data });
    } catch (error) {
      setBackups({ kind: "failed", message: errorMessage(error) });
    }
  }, [databaseId]);

  const loadSuspects = useCallback(
    async (after?: string) => {
      try {
        const { data } = await api("listSuspects", { params: { databaseId }, query: { limit: PAGE, ...(after === undefined ? {} : { after }) } });
        setSuspects((before) => ({
          kind: "ready",
          value: { list: after === undefined || before.kind !== "ready" ? [...data.suspects] : [...before.value.list, ...data.suspects], next: data.next },
        }));
      } catch (error) {
        setSuspects({ kind: "failed", message: errorMessage(error) });
      }
    },
    [databaseId],
  );

  useEffect(() => {
    void loadBackups();
    void loadSuspects();
  }, [loadBackups, loadSuspects]);

  const decided = (key: string) => {
    setSuspects((before) => (before.kind === "ready" ? { kind: "ready", value: { ...before.value, list: before.value.list.filter((s) => s.key !== key) } } : before));
    onChanged();
  };

  const act = async () => {
    if (asking === undefined) return;
    setBusy(true);
    setOutcome(undefined);
    try {
      if (asking.kind === "restore") {
        const { data } = await api("restoreDatabase", { params: { name: asking.backup.set }, body: { databaseId } });
        setOutcome({ ok: true, text: restoredText(data, asking.backup.set) });
      } else {
        const { data } = await api("recoverDatabase", { params: { databaseId }, body: asking.from });
        setOutcome({ ok: true, text: recoveredText(data, asking.what) });
      }
      await Promise.all([loadBackups(), loadSuspects()]);
      onChanged();
    } catch (error) {
      setOutcome({ ok: false, text: errorMessage(error) });
    } finally {
      setBusy(false);
      setAsking(undefined);
    }
  };

  const list = suspects.kind === "ready" ? suspects.value.list : [];
  return (
    <div className="tab-body">
      <h2>Backups</h2>
      <p className="muted small">
        This database&apos;s backups and old files that the server keeps. Recovering from one compares it with the database as it is now and lists what only it has, for you to accept or
        discard; nothing is written until you do.
      </p>
      {backups.kind === "loading" ? (
        <p className="muted" aria-busy="true">
          Loading…
        </p>
      ) : backups.kind === "failed" ? (
        <p role="alert" className="error">
          {backups.message}
        </p>
      ) : (
        <>
          <h3 className="section-label">In the backup sets</h3>
          {backups.value.backups.length === 0 ? (
            <p className="muted small">No backup set holds this database yet.</p>
          ) : (
            <div className="table-box plain" tabIndex={0} role="region" aria-label="Backups in the backup sets, scrollable">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Backup</th>
                    <th scope="col">Finished</th>
                    <th scope="col">Size</th>
                    <th scope="col">
                      <span className="visually-hidden">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {backups.value.backups.map((backup) => (
                    <tr key={backup.set}>
                      <th scope="row" className="row-name">
                        <span className="nowrap">{backup.set}</span>
                      </th>
                      <td>{formatMoment(backup.finishedAt)}</td>
                      <td className="nowrap">{formatBytes(backup.bytes)}</td>
                      <td>
                        <span className="row-actions">
                          {me.serverAdmin ? (
                            <button type="button" className="button small-button" disabled={busy} aria-label={`Restore from ${backup.set}`} onClick={() => setAsking({ kind: "restore", backup })}>
                              Restore…
                            </button>
                          ) : null}
                          {backup.ofThisReplica ? (
                            <span className="muted small">A backup of this replica: nothing to recover</span>
                          ) : (
                            <button
                              type="button"
                              className="button small-button"
                              disabled={busy || readOnly !== undefined}
                              title={readOnly}
                              aria-label={`Recover from this backup: ${backup.set}`}
                              onClick={() => setAsking({ kind: "recover", from: { set: backup.set }, what: `the backup ${backup.set}` })}
                            >
                              Recover from this backup
                            </button>
                          )}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <h3 className="section-label">Replaced by a restore</h3>
          {backups.value.replaced.length === 0 ? (
            <p className="muted small">None. When this database is restored, the file it had is kept here for 30 days.</p>
          ) : (
            <div className="table-box plain" tabIndex={0} role="region" aria-label="Files replaced by a restore, scrollable">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Replaced</th>
                    <th scope="col">Size</th>
                    <th scope="col">
                      <span className="visually-hidden">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {backups.value.replaced.map((file) => (
                    <tr key={file.name}>
                      <th scope="row" className="row-name">
                        <span title={file.name}>{formatMoment(file.keptAt)}</span>
                      </th>
                      <td className="nowrap">{formatBytes(file.bytes)}</td>
                      <td>
                        <button
                          type="button"
                          className="button small-button"
                          disabled={busy || readOnly !== undefined}
                          title={readOnly}
                          aria-label={`Recover from this file: the file replaced ${formatMoment(file.keptAt)}`}
                          onClick={() => setAsking({ kind: "recover", from: { replaced: file.name }, what: `the file replaced ${formatMoment(file.keptAt)}` })}
                        >
                          Recover from this file
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      <div aria-live="polite">
        {outcome === undefined ? null : (
          <p className={outcome.ok ? "notice" : "error"} role={outcome.ok ? "status" : "alert"}>
            {outcome.text}
          </p>
        )}
      </div>

      <h3 className="section-label">
        Suspects{suspects.kind === "ready" && list.length > 0 ? ` (${list.length}${suspects.value.next === null ? "" : "+"})` : ""}
      </h3>
      {suspects.kind === "loading" ? (
        <p className="muted" aria-busy="true">
          Loading…
        </p>
      ) : suspects.kind === "failed" ? (
        <p role="alert" className="error">
          {suspects.message}
        </p>
      ) : list.length === 0 ? (
        <p className="muted small">None waiting. Recover from a backup or file above to look for what only it has.</p>
      ) : (
        <>
          <p className="muted small">
            Each is a version only a backup, an old file or another replica had, beside the document as it is here now. Accepting writes it as a new version, which replicates; discarding drops it, and
            recovering again won&apos;t offer it.
          </p>
          {list.map((suspect) => (
            <SuspectCard key={suspect.key} databaseId={databaseId} suspect={suspect} onDecided={() => decided(suspect.key)} onStale={() => void loadSuspects()} />
          ))}
          {suspects.value.next === null ? null : (
            <div className="actions">
              <button type="button" className="button" onClick={() => void loadSuspects(suspects.value.next ?? undefined)}>
                Show more
              </button>
            </div>
          )}
        </>
      )}

      {asking?.kind === "restore" ? (
        <ConfirmDialog
          title={`Restore "${database.name}" from ${asking.backup.set}?`}
          confirmLabel={busy ? "Restoring…" : "Restore"}
          danger
          busy={busy}
          onConfirm={() => void act()}
          onCancel={() => setAsking(undefined)}
        >
          <p>
            &quot;{database.name}&quot; goes back to how it was when this backup finished, {formatMoment(asking.backup.finishedAt)}. What was written to it since then won&apos;t be
            in it, and its access lists go back to how they were then too: check them after restoring. The file as it is now is kept aside for 30 days, and you can recover
            from it here. People using it see the restored database at once.
          </p>
        </ConfirmDialog>
      ) : asking?.kind === "recover" ? (
        <ConfirmDialog
          title={`Recover from ${asking.what}?`}
          confirmLabel={busy ? "Comparing…" : "Recover"}
          busy={busy}
          onConfirm={() => void act()}
          onCancel={() => setAsking(undefined)}
        >
          <p>
            Every version in it is compared with this database. What only it has is listed as suspects, for you to accept or discard. Nothing in the database changes until
            you do, and the backup or file itself is only read.
          </p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
