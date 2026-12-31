// On a database's Replicas tab, for server admins: the servers that hold the
// database, which of them is its home, and the actions across servers: Add
// to server (offering to link the two servers first when there is no link
// between them), Remove from a server, and moving the home.

import { useCallback, useEffect, useId, useState } from "react";
import { api, ApiError } from "../../api/client.ts";
import type { Schemas } from "../../api/schema.ts";
import { errorMessage } from "../../app/format.ts";
import { ConfirmDialog } from "../../components/ConfirmDialog.tsx";

type Entry = Schemas["CatalogEntry"];
type Server = Schemas["ServerEntry"];
type Asking =
  | { readonly kind: "remove" | "move"; readonly server: Entry["holders"][number] }
  | { readonly kind: "link"; readonly server: Server };

export function DatabaseServers({ database, onChanged }: { database: Schemas["Database"]; onChanged: () => void }) {
  const id = useId();
  const [entry, setEntry] = useState<Entry | undefined>(undefined);
  const [servers, setServers] = useState<Server[]>([]);
  const [target, setTarget] = useState("");
  const [asking, setAsking] = useState<Asking | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | undefined>(undefined);

  const load = useCallback(async () => {
    try {
      const [catalog, list] = await Promise.all([api("listCatalog", {}), api("listServers", {})]);
      setEntry(catalog.data.databases.find((item) => item.databaseId === database.databaseId));
      setServers(list.data.servers);
    } catch (error) {
      setOutcome({ ok: false, text: errorMessage(error) });
    }
  }, [database.databaseId]);
  useEffect(() => {
    void load();
  }, [load]);

  if (entry === undefined) return null;
  const others = servers.filter((server) => !server.self && server.removed === null && !entry.holders.some((holder) => holder.serverId === server.serverId));
  const catalogId = database.databaseId;

  const run = async (work: () => Promise<string>) => {
    setBusy(true);
    setOutcome(undefined);
    try {
      setOutcome({ ok: true, text: await work() });
      onChanged();
    } catch (error) {
      setOutcome({ ok: false, text: errorMessage(error) });
    } finally {
      setBusy(false);
      setAsking(undefined);
      await load();
    }
  };

  const add = async (server: Server) => {
    setBusy(true);
    setOutcome(undefined);
    try {
      const { data } = await api("addDatabaseToServer", { params: { catalogId }, body: { serverId: server.serverId } });
      setOutcome({
        ok: true,
        text: data.delivery === "delivered" ? `Added to ${server.name}.` : `Added to ${server.name}: it makes its replica in its next sync with this server.`,
      });
      setTarget("");
      await load();
    } catch (error) {
      if (error instanceof ApiError && error.code === "LINK_NEEDED") setAsking({ kind: "link", server });
      else setOutcome({ ok: false, text: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  };

  const chosen = others.find((server) => server.serverId === target);
  const thisServerIsHome = entry.home.here;
  return (
    <section className="database-servers" aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className="small-heading">
        Servers
      </h3>
      <ul className="holder-list">
        {entry.holders.map((holder) => {
          const self = servers.find((server) => server.serverId === holder.serverId)?.self === true;
          const isHome = holder.serverId === entry.home.serverId;
          return (
            <li key={holder.serverId}>
              <span className="strong">{holder.name}</span>
              {self ? <span className="muted small"> (this server)</span> : null}
              {isHome ? <span className="badge blue">Home</span> : null}
              {!self ? (
                <span className="row-actions">
                  {thisServerIsHome && !isHome ? (
                    <button type="button" className="button small-button" disabled={busy} onClick={() => setAsking({ kind: "move", server: holder })}>
                      Make it the home
                    </button>
                  ) : null}
                  {isHome ? (
                    <span className="muted small">The home: to remove it from {holder.name}, move the home to another server first.</span>
                  ) : (
                    <button type="button" className="button small-button danger" disabled={busy} onClick={() => setAsking({ kind: "remove", server: holder })}>
                      Remove from {holder.name}…
                    </button>
                  )}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
      {entry.home.removed && entry.holders.every((holder) => holder.serverId !== entry.home.serverId) ? (
        <p className="muted small">Its home, {entry.home.name}, was removed from the deployment.</p>
      ) : null}
      {others.length > 0 ? (
        <div className="add-to-server">
          <label htmlFor={`${id}-target`}>Add to server</label>
          <select id={`${id}-target`} value={target} onChange={(event) => setTarget(event.target.value)}>
            <option value="">Choose a server</option>
            {others.map((server) => (
              <option key={server.serverId} value={server.serverId}>
                {server.name}
              </option>
            ))}
          </select>
          <button type="button" className="button small-button" disabled={busy || chosen === undefined} onClick={() => chosen !== undefined && void add(chosen)}>
            Add
          </button>
        </div>
      ) : null}
      <div aria-live="polite">
        {outcome === undefined ? null : (
          <p className={outcome.ok ? "notice" : "error"} role={outcome.ok ? "status" : "alert"}>
            {outcome.text}
          </p>
        )}
      </div>
      {asking?.kind === "link" ? (
        <ConfirmDialog
          title={`Link to ${asking.server.name}?`}
          confirmLabel="Link, then add"
          busy={busy}
          onCancel={() => setAsking(undefined)}
          onConfirm={() =>
            void run(async () => {
              const { data } = await api("linkServer", { params: { serverId: asking.server.serverId }, body: {} });
              if (data.error !== null) throw new Error(data.error.message);
              const added = await api("addDatabaseToServer", { params: { catalogId }, body: { serverId: asking.server.serverId } });
              return added.data.delivery === "delivered" ? `Linked to ${asking.server.name}, and added it there.` : `Linked to ${asking.server.name}; it makes its replica in its next sync.`;
            })
          }
        >
          <p>
            There is no link between this server and {asking.server.name} yet. Link them? This server then runs the link, syncing with {asking.server.name} every interval, and
            sends it the database.
          </p>
        </ConfirmDialog>
      ) : null}
      {asking?.kind === "remove" ? (
        <ConfirmDialog
          title={`Remove ${database.name} from ${asking.server.name}?`}
          confirmLabel="Remove"
          danger
          busy={busy}
          onCancel={() => setAsking(undefined)}
          onConfirm={() =>
            void run(async () => {
              await api("removeDatabaseFromServer", { params: { catalogId }, body: { serverId: asking.server.serverId } });
              return `Removed from ${asking.server.name}. It takes the database off once it syncs; its file is kept there for 30 days.`;
            })
          }
        >
          <p>Its replica there is retired: every server refuses its changes from now on, and it takes the database off once it learns. Changes made there and not yet synced stay only in that file.</p>
        </ConfirmDialog>
      ) : null}
      {asking?.kind === "move" ? (
        <ConfirmDialog
          title={`Make ${asking.server.name} the home of ${database.name}?`}
          confirmLabel="Move the home"
          busy={busy}
          onCancel={() => setAsking(undefined)}
          onConfirm={() =>
            void run(async () => {
              await api("moveDatabaseHome", { params: { catalogId }, body: { serverId: asking.server.serverId } });
              return `The home is moving to ${asking.server.name}. Its access lists and name are changed there from now on.`;
            })
          }
        >
          <p>This server stops changing its access lists and name at once; {asking.server.name} starts when the change reaches it.</p>
        </ConfirmDialog>
      ) : null}
    </section>
  );
}
