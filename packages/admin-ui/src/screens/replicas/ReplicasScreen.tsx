// The Replicas tab: the database's home, every replica of it that this
// server's replica knows of (each replica's name, which is the server it was
// made for, created date, active or retired, whether this replica has anything
// from it yet, and whether this replica is stale), and, for server admins, the
// servers that hold it, with Add to server, Remove from, and moving the
// home. The database's admins can retire a replica that is neither this one nor
// another server's of the deployment (that one is removed from its server).

import { useCallback, useEffect, useState } from "react";
import { shortId } from "../../api/names.ts";
import { api } from "../../api/client.ts";
import type { Schemas } from "../../api/schema.ts";
import { errorMessage, formatDay } from "../../app/format.ts";
import { usePageTitle } from "../../app/title.ts";
import { ConfirmDialog } from "../../components/ConfirmDialog.tsx";
import { useMe } from "../../app/session.ts";
import { useReadOnly } from "../database/read-only.tsx";
import { DatabaseServers } from "./DatabaseServers.tsx";

type List = Schemas["ReplicaList"];
type Replica = List["replicas"][number];
type State = { readonly kind: "loading" } | { readonly kind: "failed"; readonly message: string } | { readonly kind: "loaded"; readonly list: List };

/** A replica's name, or its shortened instance ID when it has none. */
export function replicaName(replica: { readonly name?: string; readonly instanceId: string }): string {
  return replica.name === undefined || replica.name === "" ? shortId(replica.instanceId) : replica.name;
}

export function ReplicasScreen({ database, onChanged = () => {} }: { database: Schemas["Database"]; onChanged?: () => void }) {
  const me = useMe();
  usePageTitle(`${database.name}: Replicas`);
  const { databaseId } = database;
  const [state, setState] = useState<State>({ kind: "loading" });

  const load = useCallback(() => {
    let live = true;
    api("listReplicas", { params: { databaseId } }).then(
      ({ data }) => live && setState({ kind: "loaded", list: data }),
      (error: unknown) => live && setState({ kind: "failed", message: errorMessage(error) }),
    );
    return () => {
      live = false;
    };
  }, [databaseId]);
  useEffect(load, [load]);

  // For server admins: which server holds each replica, by instance ID.
  const [servers, setServers] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    if (!me.serverAdmin) return;
    let live = true;
    api("listCatalog", {}).then(
      ({ data }) => {
        const entry = data.databases.find((item) => item.databaseId === databaseId);
        if (live) setServers(new Map((entry?.holders ?? []).map((holder) => [holder.instanceId, holder.name])));
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [me.serverAdmin, databaseId, state]);

  return (
    <div className="tab-body">
      <h2>Replicas</h2>
      <p className="muted small">Every replica of this database that this server&apos;s replica knows of. A replica learns of the others when it syncs.</p>
      {database.home === null ? null : (
        <p>
          Home: <span className="strong">{database.home.name}</span>
          {database.home.here ? <span className="muted"> (this server)</span> : null}
          {database.home.removed ? <span className="badge red">Removed</span> : null}
          <span className="muted small"> Its access lists and name are changed there.</span>
        </p>
      )}
      {me.serverAdmin ? <DatabaseServers database={database} onChanged={() => { load(); onChanged(); }} /> : null}
      {state.kind === "loading" ? (
        <p className="muted" aria-busy="true">
          Loading…
        </p>
      ) : state.kind === "failed" ? (
        <p role="alert" className="error">
          {state.message}
        </p>
      ) : (
        <Replicas list={state.list} database={database} onRetired={load} servers={servers} />
      )}

    </div>
  );
}

function Replicas({ list, database, onRetired, servers }: { list: List; database: Schemas["Database"]; onRetired: () => void; servers: ReadonlyMap<string, string> }) {
  const me = useMe();
  const readOnly = useReadOnly();
  const [asking, setAsking] = useState<Replica | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const introduced = (replica: Replica) => list.replicas.filter((other) => other.introducedBy === replica.instanceId && other.status === "active");

  const retire = async (replica: Replica) => {
    setBusy(true);
    setOutcome(undefined);
    try {
      await api("retireReplica", { params: { databaseId: database.databaseId, instanceId: replica.instanceId } });
      setOutcome({ ok: true, text: `Retired ${replicaName(replica)}. This replica refuses its changes from now on.` });
      onRetired();
    } catch (error) {
      setOutcome({ ok: false, text: errorMessage(error) });
    } finally {
      setBusy(false);
      setAsking(undefined);
    }
  };

  const source = list.staleSource === undefined ? undefined : list.replicas.find((replica) => replica.instanceId === list.staleSource);
  return (
    <>
      {list.stale ? (
        <div className="banner warning" role="status">
          This server&apos;s replica is stale: it needs a resync, and takes no changes until then. It was found stale when it synced with{" "}
          {source === undefined ? (list.staleSource === undefined ? "another replica" : shortId(list.staleSource)) : replicaName(source)}, which had purged deletions this
          replica can&apos;t show it holds.
        </div>
      ) : null}
      {/* Focusable, so the table can be scrolled sideways from the keyboard on a narrow screen. */}
      <div className="table-box" tabIndex={0} role="region" aria-label="The replicas, scrollable">
        <table>
          <caption className="visually-hidden">The replicas</caption>
          <thead>
            <tr>
              <th scope="col">Replica</th>
              <th scope="col">Status</th>
              <th scope="col">Synced with this replica</th>
              <th scope="col">Created</th>
              {database.access.admin ? (
                <th scope="col">
                  <span className="visually-hidden">Retire</span>
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {list.replicas.map((replica) => (
              <tr key={replica.instanceId}>
                <th scope="row" className="who">
                  <span title={replica.instanceId}>{replicaName(replica)}</span>
                  {replica.thisReplica ? <span className="muted small"> (this replica)</span> : null}
                  {servers.has(replica.instanceId) && servers.get(replica.instanceId) !== replicaName(replica) ? (
                    <span className="muted small"> on {servers.get(replica.instanceId)}</span>
                  ) : null}
                </th>
                <td>
                  {replica.status === "retired" ? (
                    <span className="badge grey">Retired</span>
                  ) : replica.thisReplica && list.stale ? (
                    <span className="badge amber">Stale: needs a resync</span>
                  ) : (
                    <span className="badge green">Active</span>
                  )}
                </td>
                <td>{replica.thisReplica ? <span className="muted">n/a</span> : (replica.knownThrough ?? 0) > 0 ? "Yes" : "Not yet"}</td>
                <td>{formatDay(replica.createdAt)}</td>
                {database.access.admin ? (
                  <td>
                    {replica.thisReplica || replica.status === "retired" ? null : replica.heldBy !== undefined ? (
                      <span className="muted small">
                        {replica.heldBy.name}&apos;s replica
                        {replica.heldBy.serverId === database.home?.serverId
                          ? ", the home's"
                          : me.serverAdmin
                            ? ": remove the database from that server above"
                            : ": a server admin can remove the database from that server"}
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="button small-button danger"
                        disabled={busy || readOnly !== undefined}
                        title={readOnly}
                        aria-label={`Retire ${replicaName(replica)}`}
                        onClick={() => setAsking(replica)}
                      >
                        Retire…
                      </button>
                    )}
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div aria-live="polite">
        {outcome === undefined ? null : (
          <p className={outcome.ok ? "notice" : "error"} role={outcome.ok ? "status" : "alert"}>
            {outcome.text}
          </p>
        )}
      </div>
      {asking === undefined ? null : (
        <ConfirmDialog
          title={`Retire ${replicaName(asking)}?`}
          confirmLabel={busy ? "Retiring…" : "Retire"}
          danger
          busy={busy}
          onConfirm={() => void retire(asking)}
          onCancel={() => setAsking(undefined)}
        >
          <p>
            Retiring is for good: this replica refuses that replica&apos;s changes from now on, and once servers sync, so will every replica that learns of it. Retire a replica that is
            gone, or that went back, and won&apos;t be used again.
          </p>
          {introduced(asking).length === 0 ? null : (
            <p className="error">
              It introduced {introduced(asking).length === 1 ? "another replica" : `${introduced(asking).length} other replicas`} ({introduced(asking).map(replicaName).join(", ")}).
              Make sure {introduced(asking).length === 1 ? "that replica has" : "those replicas have"} synced with another replica first, or they may not be recognised.
            </p>
          )}
        </ConfirmDialog>
      )}
    </>
  );
}
