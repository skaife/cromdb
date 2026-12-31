// "When a server is lost", under Servers, for server admins: the databases
// only one server holds (lost with it, unless a backup of it survives), the
// replicas on this server and who else holds each (with Get a new replica, for a
// replica that went back), what losing each other server would mean, and the
// steps for a server gone for good and for a replica here that went back.
// Removing a server and taking over its homes stay on the Servers page,
// where Remove offers the takeover at once; this page says when and links
// there.

import { useCallback, useEffect, useId, useState } from "react";
import { Link } from "react-router";
import { api } from "../../api/client.ts";
import { errorMessage } from "../../app/format.ts";
import { usePageTitle } from "../../app/title.ts";
import { ConfirmDialog } from "../../components/ConfirmDialog.tsx";
import { atRisk, heldHere, exposures, exposureText, type CatalogEntry, type HeldHere } from "./lost.ts";
import type { View } from "./servers.ts";

type Loaded = { readonly kind: "loading" } | { readonly kind: "failed"; readonly message: string } | { readonly kind: "ready"; readonly view: View; readonly catalog: readonly CatalogEntry[] };
type Message = { readonly kind: "notice" | "error"; readonly text: string };

const replicasOf = (entry: CatalogEntry) => `/databases/${encodeURIComponent(entry.databaseId)}/replicas`;

export function LostServerPage() {
  usePageTitle("When a server is lost");
  const id = useId();
  const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });
  const [asking, setAsking] = useState<HeldHere | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message | undefined>(undefined);

  const load = useCallback(async () => {
    try {
      const [servers, catalog] = await Promise.all([api("listServers", {}), api("listCatalog", {})]);
      setLoaded({ kind: "ready", view: servers.data, catalog: catalog.data.databases });
    } catch (error) {
      setLoaded((current) => (current.kind === "ready" ? current : { kind: "failed", message: errorMessage(error) }));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const heading = (
    <>
      <p className="breadcrumb small">
        <Link to="/server/servers">Servers</Link> <span aria-hidden="true">/</span>
      </p>
      <h1 id={`${id}-title`}>When a server is lost</h1>
    </>
  );

  if (loaded.kind !== "ready") {
    return (
      <section className="page" aria-labelledby={`${id}-title`}>
        {heading}
        {loaded.kind === "failed" ? (
          <p role="alert" className="error">
            {loaded.message}
          </p>
        ) : (
          <p className="muted" aria-busy="true">
            Loading…
          </p>
        )}
      </section>
    );
  }

  const { view, catalog } = loaded;
  const risky = atRisk(catalog);
  const here = heldHere(view, catalog);
  const others = exposures(view, catalog);

  const getNewReplica = async (held: HeldHere) => {
    setBusy(true);
    setMessage(undefined);
    try {
      const { data } = await api("getNewReplica", { params: { catalogId: held.entry.databaseId } });
      setMessage({
        kind: "notice",
        text:
          data.joined
            ? `"${held.entry.name}" here has joined ${data.fromName} again with all it holds. Nothing is left to do.`
            : data.delivery === "now"
            ? `A new replica of "${held.entry.name}" from ${data.fromName} is in place. The old file is kept for 30 days: recover from it on the Backups tab to bring forward what only it had.`
            : `A new replica of "${held.entry.name}" was asked of ${data.fromName}: it comes in that server's next sync with this one.`,
      });
    } catch (error) {
      setMessage({ kind: "error", text: errorMessage(error) });
    } finally {
      setBusy(false);
      setAsking(undefined);
      await load();
    }
  };

  return (
    <section className="page wide" aria-labelledby={`${id}-title`}>
      {heading}
      <p>
        A server that is only offline needs nothing done: it syncs again when it is back. What follows is for a server that is gone for good, and for a replica on this server
        that went back.
      </p>

      <h2 className="small-heading">Databases at risk</h2>
      {risky.length === 0 ? (
        <p>Every database is on at least two servers: losing one server loses none of them.</p>
      ) : (
        <>
          <p>
            {risky.length === 1 ? "This database is" : "These databases are"} on one server only. If that server is lost, {risky.length === 1 ? "it is" : "they are"} lost
            too, unless a backup of {risky.length === 1 ? "it" : "them"} survives. Add each to a second server on its Replicas tab.
          </p>
          <div className="table-box" tabIndex={0} role="region" aria-label="Databases at risk, scrollable">
            <table>
              <caption className="visually-hidden">Databases on one server only</caption>
              <thead>
                <tr>
                  <th scope="col">Database</th>
                  <th scope="col">Only on</th>
                </tr>
              </thead>
              <tbody>
                {risky.map((entry) => {
                  const holder = entry.holders[0];
                  return (
                    <tr key={entry.databaseId}>
                      <th scope="row" className="row-name">
                        {entry.here ? <Link to={replicasOf(entry)}>{entry.name}</Link> : <span className="strong">{entry.name}</span>}
                      </th>
                      <td>
                        <span className="badge red">{holder === undefined ? "No server" : holder.serverId === view.serverId ? "This server" : holder.name}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      <h2 className="small-heading">The replicas on this server</h2>
      {here.length === 0 ? (
        <p>This server holds no databases.</p>
      ) : (
        <div className="table-box" tabIndex={0} role="region" aria-label="The replicas on this server, scrollable">
          <table>
            <caption className="visually-hidden">The databases this server holds, and the other servers that hold them</caption>
            <thead>
              <tr>
                <th scope="col">Database</th>
                <th scope="col">Also on</th>
                <th scope="col">Home</th>
                <th scope="col">
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {here.map((held) => (
                <tr key={held.entry.databaseId}>
                  <th scope="row" className="row-name">
                    <Link to={replicasOf(held.entry)}>{held.entry.name}</Link>
                  </th>
                  <td className="wrap">{held.others.length === 0 ? <span className="badge red">Only here</span> : held.others.map((other) => other.name).join(", ")}</td>
                  <td>
                    {held.entry.home.here ? "This server" : held.entry.home.name}
                    {held.entry.home.removed ? (
                      <div>
                        <span className="badge amber">Removed: no home</span>
                      </div>
                    ) : null}
                  </td>
                  <td className="actions-cell">
                    {held.others.length > 0 ? (
                      <button type="button" className="button small-button" disabled={busy} aria-label={`Get a new replica: ${held.entry.name}`} onClick={() => setAsking(held)}>
                        Get a new replica…
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div aria-live="polite">
        {message !== undefined ? (
          <p className={message.kind === "error" ? "error" : "notice"} role={message.kind === "error" ? "alert" : "status"}>
            {message.text}
          </p>
        ) : null}
      </div>

      <h2 className="small-heading">If another server is gone for good</h2>
      <ol className="steps">
        <li>Be sure it is gone for good: a disk that died with no backup, a machine that won't come back. Removing a server can't be undone, and it can never join again.</li>
        <li>
          Remove it on the <Link to="/server/servers">Servers page</Link>. The other servers refuse anything it writes from then on.
        </li>
        <li>
          Make this server the home of what it was the home of: Remove offers it at once. Until a server takes a home over, that database&apos;s access lists and name are frozen
          (for the directory, its housekeeping waits). A database this server doesn&apos;t hold is taken over on a server that holds it.
        </li>
        <li>
          To bring its machine back, set it up anew to join (with <span className="mono">CROMDB_JOIN</span> in Docker), with the same backups folder, and approve it here. Add
          each database to it on the database&apos;s Replicas tab, then recover each from the newest backup set on its Backups tab. Never put back an old data volume.
        </li>
        <li>What only it held is lost, unless a backup of it survives.</li>
      </ol>
      {others.length > 0 ? (
        <div className="table-box" tabIndex={0} role="region" aria-label="What losing each server would mean, scrollable">
          <table>
            <caption className="visually-hidden">What losing each other server would mean</caption>
            <thead>
              <tr>
                <th scope="col">Server</th>
                <th scope="col">If it is lost</th>
              </tr>
            </thead>
            <tbody>
              {others.map((exposure) => (
                <tr key={exposure.server.serverId}>
                  <th scope="row" className="row-name">
                    <span className="strong">{exposure.server.name}</span>
                  </th>
                  <td className="wrap">{exposureText(exposure) ?? "Nothing is lost: every database it holds is on another server too, and it is the home of none."}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted">This server is the only one in the deployment.</p>
      )}

      <h2 className="small-heading">If a replica here went back</h2>
      <ol className="steps">
        <li>
          A replica went back when its file was put back as it was earlier: an old data volume, or a snapshot of the machine. Never do that to a server that syncs: set
          it up anew instead, as above.
        </li>
        <li>
          If it happened, changes to each database other servers hold wait when the server starts, until it has synced it with one of them. The{" "}
          <Link to="/server/servers">Servers page</Link> says what waits.
        </li>
        <li>That sync finds each replica that went back. Its database page says so, and offers Get a new replica from a server that holds it, as the list above does.</li>
        <li>
          The old file is kept for 30 days: recover from it on the database&apos;s Backups tab to bring forward what only it had, for you to accept or discard.
        </li>
      </ol>

      {asking !== undefined ? (
        <ConfirmDialog
          title={`Get a new replica of "${asking.entry.name}"?`}
          confirmLabel={busy ? "Getting a new replica…" : "Get a new replica"}
          busy={busy}
          onConfirm={() => void getNewReplica(asking)}
          onCancel={() => setAsking(undefined)}
        >
          <p>
            If this server&apos;s replica can join {asking.others.length === 1 ? (asking.others[0]?.name ?? "the other server") : "the others"} again, it does, and keeps all it holds.
            If it can&apos;t, a new replica takes its place, and its file is kept aside for 30 days.
          </p>
          <p>Do this when this server&apos;s replica went back or is stale. If a new replica took its place, recover from that file on the Backups tab, to accept or discard what only it had.</p>
        </ConfirmDialog>
      ) : null}
    </section>
  );
}
