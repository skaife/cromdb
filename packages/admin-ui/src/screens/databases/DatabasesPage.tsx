// The databases the person can see, with their access, where they are (here
// and the home, or here), and two counts; and for server admins the ones the
// server couldn't open, the ones other servers hold but this one doesn't
// ("Elsewhere", with Add to this server), and a way to make a new one. The counts are asked for each row once the list shows, so the list
// doesn't wait for them: counting conflicts reads the whole database.

import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { api, ApiError } from "../../api/client.ts";
import { useNames } from "../../api/names.ts";
import type { Schemas } from "../../api/schema.ts";
import { errorMessage, formatDay } from "../../app/format.ts";
import { useMe } from "../../app/session.ts";
import { usePageTitle } from "../../app/title.ts";
import { ConfirmDialog } from "../../components/ConfirmDialog.tsx";
import { Name } from "../../components/Name.tsx";
import { StateBadge } from "../database/read-only.tsx";
import { accessBadges } from "./access.ts";
import { useSummaries, type Summary } from "./summaries.ts";
import { NewDatabasePanel } from "./NewDatabasePanel.tsx";

type List = Schemas["DatabaseList"];
type State = { readonly kind: "loading" } | { readonly kind: "failed"; readonly message: string } | { readonly kind: "loaded"; readonly list: List };

export function DatabasesPage() {
  usePageTitle("Databases");
  const me = useMe();
  const navigate = useNavigate();
  const [state, setState] = useState<State>({ kind: "loading" });
  const [creating, setCreating] = useState(false);
  const [elsewhere, setElsewhere] = useState<Schemas["CatalogEntry"][]>([]);
  const [adding, setAdding] = useState<Schemas["CatalogEntry"] | undefined>(undefined);
  const [linking, setLinking] = useState<{ entry: Schemas["CatalogEntry"]; serverId: string } | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | undefined>(undefined);

  const load = useCallback(() => {
    let live = true;
    api("listDatabases", {}).then(
      ({ data }) => live && setState({ kind: "loaded", list: data }),
      (error: unknown) => live && setState({ kind: "failed", message: errorMessage(error) }),
    );
    return () => {
      live = false;
    };
  }, []);
  useEffect(load, [load]);

  const loadElsewhere = useCallback(() => {
    if (!me.serverAdmin) return;
    api("listCatalog", {}).then(
      ({ data }) => setElsewhere(data.databases.filter((entry) => !entry.here)),
      () => setElsewhere([]),
    );
  }, [me.serverAdmin]);
  useEffect(loadElsewhere, [loadElsewhere]);

  const addHere = async (entry: Schemas["CatalogEntry"], linkFirst?: string) => {
    setBusy(true);
    setMessage(undefined);
    try {
      if (linkFirst !== undefined) {
        const { data } = await api("linkServer", { params: { serverId: linkFirst }, body: {} });
        if (data.error !== null) throw new Error(data.error.message);
      }
      await api("addDatabaseHere", { params: { catalogId: entry.databaseId } });
      setMessage({ ok: true, text: `Added "${entry.name}" to this server.` });
      load();
      loadElsewhere();
    } catch (error) {
      const serverId = error instanceof ApiError && error.code === "LINK_NEEDED" ? error.details?.["serverId"] : undefined;
      if (typeof serverId === "string" && linkFirst === undefined) setLinking({ entry, serverId });
      else setMessage({ ok: false, text: errorMessage(error) });
    } finally {
      setBusy(false);
      setAdding(undefined);
    }
  };

  const list = state.kind === "loaded" ? state.list : undefined;
  const book = useNames(list?.databases.map((database) => database.createdBy) ?? []);
  const summaries = useSummaries(list?.databases.map((database) => database.databaseId) ?? []);

  return (
    <section className="page" aria-labelledby="databases-title">
      <div className="page-head">
        <h1 id="databases-title">Databases</h1>
        {me.serverAdmin && !creating ? (
          <button type="button" className="button primary" onClick={() => setCreating(true)}>
            New database
          </button>
        ) : null}
      </div>
      <p className="muted small">
        Only databases you can see are listed.{me.serverAdmin ? " Databases the server couldn't open are shown to server admins only." : ""}
      </p>
      {creating ? (
        <NewDatabasePanel
          onCancel={() => setCreating(false)}
          onCreated={(database) => navigate(`/databases/${encodeURIComponent(database.databaseId)}/documents`)}
        />
      ) : null}
      {state.kind === "loading" ? (
        <p className="muted" aria-busy="true">
          Loading…
        </p>
      ) : state.kind === "failed" ? (
        <p role="alert" className="error">
          {state.message}
        </p>
      ) : state.list.databases.length === 0 && state.list.unavailable.length === 0 && elsewhere.length === 0 ? (
        <div className="card empty">
          <p>{me.serverAdmin ? "There are no databases yet. Make one with New database." : "You can't see any databases yet. A database admin can give you access."}</p>
        </div>
      ) : (
        <div className="table-box">
          <table>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Where</th>
                <th scope="col">Your access</th>
                <th scope="col" className="number">
                  Replicas
                </th>
                <th scope="col" className="number">
                  Conflicts
                </th>
                <th scope="col">Created</th>
              </tr>
            </thead>
            <tbody>
              {state.list.databases.map((database) => {
                const { badges, note } = accessBadges(database.access);
                return (
                  <tr key={database.databaseId}>
                    <td>
                      <Link className="strong" to={`/databases/${encodeURIComponent(database.databaseId)}/documents`}>
                        {database.name}
                      </Link>
                      {database.state === "ok" ? null : (
                        <>
                          {" "}
                          <StateBadge state={database.state} />
                        </>
                      )}
                    </td>
                    <td>{database.home === null || database.home.here ? <span className="badge blue">Here (home)</span> : <span className="badge grey">Here</span>}</td>
                    <td>
                      <span className="badges">
                        {badges.map((badge) => (
                          <span key={badge} className={badge === "admin" ? "badge blue" : "badge green"}>
                            {badge}
                          </span>
                        ))}
                        {note === undefined ? null : <span className="muted small">({note})</span>}
                      </span>
                    </td>
                    <SummaryCells databaseId={database.databaseId} summary={summaries.get(database.databaseId)} />
                    <td>
                      {formatDay(database.createdAt)} by <Name label={book.label(database.createdBy, me.personId)} />
                    </td>
                  </tr>
                );
              })}
              {state.list.unavailable.map((database) => (
                <tr key={database.databaseId} className="unavailable">
                  <td>
                    <span className="strong">{database.name}</span> <span className="badge grey">Unavailable</span>
                  </td>
                  <td colSpan={5}>{database.reason}</td>
                </tr>
              ))}
              {elsewhere
                // The list and the catalog are read apart: one just added here may still be in the catalog's answer as elsewhere.
                .filter((entry) => !state.list.databases.some((database) => database.databaseId === entry.databaseId))
                .map((entry) => (
                <tr key={entry.databaseId} className="elsewhere">
                  <td>
                    <span className="strong">{entry.name}</span>
                  </td>
                  <td colSpan={4}>
                    Elsewhere:{" "}
                    {entry.holders.map((holder, index) => (
                      <span key={holder.serverId}>
                        {index > 0 ? ", " : ""}
                        <a href={`${holder.publicUrl}/databases/${encodeURIComponent(entry.databaseId)}/documents`} target="_blank" rel="noreferrer">
                          {holder.name}
                        </a>
                      </span>
                    ))}
                  </td>
                  <td>
                    <button type="button" className="button small-button" disabled={busy} aria-label={`Add to this server: ${entry.name}`} onClick={() => setAdding(entry)}>
                      Add to this server
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div aria-live="polite">
        {message === undefined ? null : (
          <p className={message.ok ? "notice" : "error"} role={message.ok ? "status" : "alert"}>
            {message.text}
          </p>
        )}
      </div>
      {adding === undefined ? null : (
        <ConfirmDialog title={`Add "${adding.name}" to this server?`} confirmLabel="Add" busy={busy} onCancel={() => setAdding(undefined)} onConfirm={() => void addHere(adding)}>
          <p>This server gets its own replica from {adding.holders.map((holder) => holder.name).join(" or ")}, and syncs it from then on. Its access lists stay as they are, changed on its home, {adding.home.name}.</p>
        </ConfirmDialog>
      )}
      {linking === undefined ? null : (
        <ConfirmDialog
          title="Link the two servers first?"
          confirmLabel="Link, then add"
          busy={busy}
          onCancel={() => setLinking(undefined)}
          onConfirm={() => {
            const { entry, serverId } = linking;
            setLinking(undefined);
            void addHere(entry, serverId);
          }}
        >
          <p>
            This server runs no link to a server that holds &quot;{linking.entry.name}&quot;. Link to {linking.entry.holders.find((holder) => holder.serverId === linking.serverId)?.name ?? "it"}? This server
            then syncs with it every interval, and gets the database from it.
          </p>
        </ConfirmDialog>
      )}
    </section>
  );
}

function SummaryCells({ databaseId, summary }: { databaseId: string; summary: Summary | undefined }) {
  if (summary === undefined || summary.kind === "loading") {
    return (
      <>
        <td className="number muted" aria-busy="true">
          <span aria-label="Counting">…</span>
        </td>
        <td className="number muted" aria-busy="true">
          <span aria-label="Counting">…</span>
        </td>
      </>
    );
  }
  if (summary.kind === "failed") {
    return (
      <td colSpan={2} className="muted small">
        Couldn&apos;t count: {summary.message}
      </td>
    );
  }
  const { replicas, conflicts, conflictsCapped } = summary.counts;
  const text = conflictsCapped ? `${conflicts}+` : String(conflicts);
  return (
    <>
      <td className="number">{replicas}</td>
      <td className="number">
        {conflicts === 0 ? (
          "0"
        ) : (
          <Link to={`/databases/${encodeURIComponent(databaseId)}/documents?conflict=1`} aria-label={`${text} ${conflicts === 1 && !conflictsCapped ? "document" : "documents"} in conflict: show them`}>
            {text}
          </Link>
        )}
      </td>
    </>
  );
}
