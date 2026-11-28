// The Backups tab, for the database's admins: its copies in the backup sets
// (Restore, for server admins) and the files restores replaced, each of
// which can be recovered from; and the suspects recovering found: versions
// only an old copy had, each shown beside the document as it is now, to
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
type Copy = Backups["copies"][number];

const PAGE = 20;

type Loaded<T> = { readonly kind: "loading" } | { readonly kind: "failed"; readonly message: string } | { readonly kind: "ready"; readonly value: T };

type Asking = { readonly kind: "restore"; readonly copy: Copy } | { readonly kind: "recover"; readonly from: { set: string } | { replaced: string }; readonly what: string };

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
        const { data } = await api("restoreDatabase", { params: { name: asking.copy.set }, body: { databaseId } });
        setOutcome({ ok: true, text: restoredText(data, asking.copy.set) });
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
        This database&apos;s copies the server keeps. Recovering from one compares it with the database as it is now and lists what only that copy has, for you to accept or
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
          {backups.value.copies.length === 0 ? (
            <p className="muted small">No backup set holds this database yet.</p>
          ) : (
            <div className="table-box plain" tabIndex={0} role="region" aria-label="Copies in the backup sets, scrollable">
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
                  {backups.value.copies.map((copy) => (
                    <tr key={copy.set}>
                      <th scope="row" className="row-name">
                        <span className="nowrap">{copy.set}</span>
                      </th>
                      <td>{formatMoment(copy.finishedAt)}</td>
                      <td className="nowrap">{formatBytes(copy.bytes)}</td>
                      <td>
                        <span className="row-actions">
                          {me.serverAdmin ? (
                            <button type="button" className="button small-button" disabled={busy} aria-label={`Restore from ${copy.set}`} onClick={() => setAsking({ kind: "restore", copy })}>
                              Restore…
                            </button>
                          ) : null}
                          {copy.ofThisCopy ? (
                            <span className="muted small">A backup of this copy: nothing to recover</span>
                          ) : (
                            <button
                              type="button"
                              className="button small-button"
                              disabled={busy || readOnly !== undefined}
                              title={readOnly}
                              aria-label={`Recover from this copy: ${copy.set}`}
                              onClick={() => setAsking({ kind: "recover", from: { set: copy.set }, what: `the backup ${copy.set}` })}
                            >
                              Recover from this copy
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
                          aria-label={`Recover from this copy: the file replaced ${formatMoment(file.keptAt)}`}
                          onClick={() => setAsking({ kind: "recover", from: { replaced: file.name }, what: `the file replaced ${formatMoment(file.keptAt)}` })}
                        >
                          Recover from this copy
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
        <p className="muted small">None waiting. Recover from a copy above to look for what only it has.</p>
      ) : (
        <>
          <p className="muted small">
            Each is a version only an old copy had, beside the document as it is here now. Accepting writes it as a new version, which replicates; discarding drops it, and
            recovering again won&apos;t offer it. Suspects stay on this server&apos;s copy only.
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
          title={`Restore "${database.name}" from ${asking.copy.set}?`}
          confirmLabel={busy ? "Restoring…" : "Restore"}
          danger
          busy={busy}
          onConfirm={() => void act()}
          onCancel={() => setAsking(undefined)}
        >
          <p>
            &quot;{database.name}&quot; goes back to how it was when this backup finished, {formatMoment(asking.copy.finishedAt)}. What was written to it since then won&apos;t be
            in it, and its access lists go back to how they were then too: check them after restoring. The file as it is now is kept aside for 30 days, and you can recover
            from it here. People using it see the restored copy at once.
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
            you do, and the copy itself is only read.
          </p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
