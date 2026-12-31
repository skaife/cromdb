// The servers of this deployment, for server admins: join requests waiting
// for a decision (approved after comparing the key fingerprints shown on
// both servers), every server with how this one syncs with it, Sync now,
// linking and revoking links, removing a server for good, and the
// directory's home: moving it, and taking it over once its server was
// removed. The list is asked for again every POLL_MS, so a new join request
// shows up without a reload.

import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { api } from "../../api/client.ts";
import type { Schemas } from "../../api/schema.ts";
import { ConfirmDialog } from "../../components/ConfirmDialog.tsx";
import { errorMessage, formatMoment } from "../../app/format.ts";
import { usePageTitle } from "../../app/title.ts";
import { daysLeftText, heldText, homeBanner, incomingLink, lastSyncText, nameOf, retryText, runLink, serverStatus, versionNote, type ServerEntry, type View } from "./servers.ts";

/** How often the list is asked for again. */
export const POLL_MS = 5000;

const GUIDE = "https://github.com/skaife/cromdb/blob/main/docker/README.md#behind-a-proxy";

type PendingJoin = Schemas["PendingJoin"];
type Loaded = { readonly kind: "loading" } | { readonly kind: "failed"; readonly message: string } | { readonly kind: "ready"; readonly view: View };
type Message = { readonly kind: "notice" | "error"; readonly text: string };
type Asking =
  | { readonly kind: "approve" | "refuse"; readonly request: PendingJoin }
  | { readonly kind: "remove" | "move" | "revoke" | "link"; readonly server: ServerEntry }
  | { readonly kind: "offer"; readonly name: string; readonly directory: boolean; readonly databases: Schemas["ServerRemoved"]["databases"] }
  | { readonly kind: "takeOver" | "confirm" | "takeWrites" };

export function ServersPage() {
  usePageTitle("Servers");
  const id = useId();
  const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });
  const [message, setMessage] = useState<Message | undefined>(undefined);
  const [asking, setAsking] = useState<Asking | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [address, setAddress] = useState("");

  const load = useCallback(async () => {
    try {
      const { data } = await api("listServers", {});
      setLoaded({ kind: "ready", view: data });
    } catch (error) {
      setLoaded((current) => (current.kind === "ready" ? current : { kind: "failed", message: errorMessage(error) }));
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  /** Runs one action: the dialog closes, the list is read again, and a sentence says how it went. */
  async function act(work: () => Promise<string | undefined>) {
    setBusy(true);
    try {
      const text = await work();
      if (text !== undefined) setMessage({ kind: "notice", text });
    } catch (error) {
      setMessage({ kind: "error", text: errorMessage(error) });
    } finally {
      setBusy(false);
      setAsking((current) => (current?.kind === "offer" ? current : undefined));
      await load();
    }
  }

  async function syncNow(server: ServerEntry) {
    await act(async () => {
      const { data } = await api("syncNow", { params: { serverId: server.serverId } });
      if (data.error !== null) throw new Error(data.error.message);
      return `Synced with ${server.name}: ${data.received} ${data.received === 1 ? "change" : "changes"} in, ${data.sent} out.`;
    }).catch(() => undefined);
  }

  if (loaded.kind !== "ready") {
    return (
      <section className="page" aria-labelledby={`${id}-title`}>
        <h1 id={`${id}-title`}>Servers</h1>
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

  const { view } = loaded;
  const self = view.servers.find((server) => server.self);
  const banner = homeBanner(view);
  const isHome = view.directoryHome?.state === "home";

  const actions = (server: ServerEntry): ReactNode[] => {
    if (server.self || server.removed !== null || view.removed) return [];
    const run = runLink(server);
    const incoming = incomingLink(server);
    const buttons: ReactNode[] = [];
    const button = (key: string, label: string, onClick: () => void, danger = false) => (
      <button key={key} type="button" className={danger ? "button small-button danger" : "button small-button"} disabled={busy} aria-label={`${label}: ${server.name}`} onClick={onClick}>
        {label}
      </button>
    );
    const theirs = incoming !== undefined && incoming.status === "active";
    if (run !== undefined && run.status === "active" && run.sync?.error?.failure !== "revoked") {
      buttons.push(button("sync", "Sync now", () => void syncNow(server)));
    } else if (!theirs) {
      // One link per pair: when that server runs one to this, the two sync over it.
      buttons.push(
        button("link", run !== undefined ? "Link again" : "Link", () => {
          setAddress("");
          setAsking({ kind: "link", server });
        }),
      );
    }
    if (incoming !== undefined && incoming.status === "active") buttons.push(button("revoke", "Revoke link", () => setAsking({ kind: "revoke", server })));
    if (isHome) buttons.push(button("move", "Make directory home", () => setAsking({ kind: "move", server })));
    buttons.push(button("remove", "Remove", () => setAsking({ kind: "remove", server }), true));
    return buttons;
  };

  const dialog = (() => {
    if (asking === undefined) return null;
    const cancel = () => setAsking(undefined);
    switch (asking.kind) {
      case "approve":
        return (
          <ConfirmDialog
            title={`Let ${asking.request.name} join?`}
            confirmLabel="Approve"
            busy={busy}
            onCancel={cancel}
            onConfirm={() =>
              void act(async () => {
                await api("approveJoin", { params: { requestId: asking.request.requestId } });
                return `Approved ${asking.request.name}. It joins once it has synced the directory, in a few seconds.`;
              })
            }
          >
            <p>Approve only if {asking.request.name}'s own screen (or its log) shows the same two fingerprints:</p>
            <dl className="fingerprints">
              <dt>{asking.request.name}</dt>
              <dd className="mono">{asking.request.fingerprint}</dd>
              <dt>This server, {self?.name}</dt>
              <dd className="mono">{view.fingerprint}</dd>
            </dl>
            <p>It then holds a replica of the directory: everyone invited here can log in there, and its server admins are server admins everywhere.</p>
          </ConfirmDialog>
        );
      case "refuse":
        return (
          <ConfirmDialog
            title={`Refuse ${asking.request.name}?`}
            confirmLabel="Refuse"
            danger
            busy={busy}
            onCancel={cancel}
            onConfirm={() =>
              void act(async () => {
                await api("refuseJoin", { params: { requestId: asking.request.requestId } });
                return `Refused ${asking.request.name}.`;
              })
            }
          >
            <p>{asking.request.name} stops asking and shows that it was refused. To ask again, it is set up again, or "cromdb-server join-again" is run there.</p>
          </ConfirmDialog>
        );
      case "remove":
        return (
          <ConfirmDialog
            title={`Remove ${asking.server.name} for good?`}
            confirmLabel="Remove"
            danger
            busy={busy}
            onCancel={cancel}
            onConfirm={() =>
              void act(async () => {
                const { data } = await api("removeServer", { params: { serverId: asking.server.serverId } });
                if (data.directoryHome || data.databases.length > 0) setAsking({ kind: "offer", name: asking.server.name, directory: data.directoryHome, databases: data.databases });
                return `Removed ${asking.server.name}.`;
              })
            }
          >
            <ul className="warning-list">
              <li>Its links are revoked on every server, as the removal reaches each.</li>
              <li>Its replica of the directory is retired: anything it writes from now on is refused everywhere.</li>
              <li>It can never join again. A machine set up anew joins as a new server.</li>
              <li>Whatever only it holds is lost, unless a backup of it survives.</li>
              {asking.server.directoryHome ? <li>It is the directory's home: you can make this server the home next.</li> : null}
            </ul>
            <p>
              Remove a server only when it is gone for good. One that is only offline syncs again when it is back. <Link to="/server/servers/lost">When a server is lost</Link> says
              what removing each server loses.
            </p>
          </ConfirmDialog>
        );
      case "offer": {
        const here = asking.databases.filter((database) => database.heldHere);
        const there = asking.databases.filter((database) => !database.heldHere);
        const homes = [...(asking.directory ? ["the directory"] : []), ...(asking.databases.length > 0 ? [`${asking.databases.length} ${asking.databases.length === 1 ? "database" : "databases"}`] : [])].join(" and ");
        return (
          <ConfirmDialog
            title={`${asking.name} was the home of ${homes}`}
            confirmLabel="Make this server their home"
            busy={busy}
            onCancel={cancel}
            onConfirm={() =>
              void act(async () => {
                if (asking.directory) await api("takeOverDirectoryHome", {});
                for (const database of here) await api("takeOverDatabaseHome", { params: { catalogId: database.databaseId } });
                return `This server took over ${[...(asking.directory ? ["the directory's home"] : []), ...here.map((database) => `"${database.name}"`)].join(", ")}. It waits for the other servers to acknowledge it.`;
              })
            }
          >
            <p>Make this server their home now? Until a server is, their access lists and names are frozen{asking.directory ? ", and the directory's housekeeping waits" : ""}.</p>
            <ul className="warning-list">
              {asking.directory ? <li>The directory</li> : null}
              {here.map((database) => (
                <li key={database.databaseId}>{database.name}</li>
              ))}
              {there.map((database) => (
                <li key={database.databaseId}>
                  {database.name}: held by {database.holders.map((id) => nameOf(view, id)).join(", ") || "no server left"}; take it over there
                </li>
              ))}
            </ul>
            <p>Each waits until the other servers that hold it acknowledge the takeover.</p>
          </ConfirmDialog>
        );
      }
      case "takeWrites":
        return (
          <ConfirmDialog
            title="Take changes now, before a first sync?"
            confirmLabel="Take changes now"
            danger
            busy={busy}
            onCancel={cancel}
            onConfirm={() =>
              void act(async () => {
                const { data } = await api("takeWrites", { body: {} });
                return `Changes are taken now: ${heldText(data.released)}.`;
              })
            }
          >
            <p>
              This server hasn't synced {heldText(view.writesHeld)} with another server since it started. If its replica went back (it was put back from a backup, or copied), the
              other servers will refuse it, and changes made here now may be lost or have to be brought over by hand.
            </p>
            <p>Take changes now only if you know this server's replicas are as they were when it stopped. This is logged with your name.</p>
          </ConfirmDialog>
        );
      case "takeOver":
        return (
          <ConfirmDialog
            title="Make this server the directory's home?"
            confirmLabel="Make this the home"
            busy={busy}
            onCancel={cancel}
            onConfirm={() =>
              void act(async () => {
                await api("takeOverDirectoryHome", {});
                return "This server took over the directory's home. It waits for the other servers to acknowledge it.";
              })
            }
          >
            <p>Changes the removed home made to the directory but never sent to another server are lost.</p>
            <p>This server waits until every other server has acknowledged it before it acts as the home. If another server takes it over at the same time, the earlier of the two becomes the home on every server.</p>
          </ConfirmDialog>
        );
      case "confirm": {
        const waiting = (view.directoryHome?.waitingFor ?? []).map((server) => nameOf(view, server)).join(", ");
        return (
          <ConfirmDialog
            title="Make this server the home without waiting?"
            confirmLabel="Make it the home now"
            danger
            busy={busy}
            onCancel={cancel}
            onConfirm={() =>
              void act(async () => {
                await api("confirmDirectoryHome", {});
                return "This server is the directory's home.";
              })
            }
          >
            <p>{waiting} {waiting.includes(",") ? "haven't" : "hasn't"} acknowledged the takeover. If one of them took the home over too, both may resolve the directory's conflicts until they sync.</p>
            <p>This is logged with your name.</p>
          </ConfirmDialog>
        );
      }
      case "move":
        return (
          <ConfirmDialog
            title={`Make ${asking.server.name} the directory's home?`}
            confirmLabel="Move the home"
            busy={busy}
            onCancel={cancel}
            onConfirm={() =>
              void act(async () => {
                await api("moveDirectoryHome", { body: { serverId: asking.server.serverId } });
                return `The directory's home is moving to ${asking.server.name}. It takes over when the change reaches it.`;
              })
            }
          >
            <p>This server stops the directory's housekeeping at once: resolving its conflicts and merging two invitations of one email. {asking.server.name} starts when the change reaches it.</p>
          </ConfirmDialog>
        );
      case "revoke":
        return (
          <ConfirmDialog
            title={`Revoke ${asking.server.name}'s link?`}
            confirmLabel="Revoke"
            danger
            busy={busy}
            onCancel={cancel}
            onConfirm={() =>
              void act(async () => {
                const link = incomingLink(asking.server);
                if (link === undefined) return undefined;
                await api("revokeLink", { params: { linkId: link.linkId } });
                return `Revoked ${asking.server.name}'s link. Its next sync with this server is refused.`;
              })
            }
          >
            <p>{asking.server.name} runs this link: its next sync with this server is refused, until a server admin there links again.</p>
          </ConfirmDialog>
        );
      case "link":
        return (
          <ConfirmDialog
            title={`Link to ${asking.server.name}?`}
            confirmLabel="Link"
            busy={busy}
            onCancel={cancel}
            onConfirm={() =>
              void act(async () => {
                const typed = address.trim();
                const { data } = await api("linkServer", { params: { serverId: asking.server.serverId }, body: typed === "" ? {} : { address: typed } });
                if (data.error !== null) throw new Error(data.error.message);
                return `Linked to ${asking.server.name}, and synced: ${data.received} in, ${data.sent} out.`;
              })
            }
          >
            <p>This server then syncs with {asking.server.name} every {view.syncIntervalSeconds} seconds, making every call itself, so only {asking.server.name} needs to be reachable from here.</p>
            <div className="dialog-field">
              <label htmlFor={`${id}-address`}>Address to call it at</label>
              <input id={`${id}-address`} type="url" value={address} placeholder={asking.server.publicUrl} onChange={(event) => setAddress(event.target.value)} aria-describedby={`${id}-address-help`} />
              <p id={`${id}-address-help`} className="muted small">
                Leave it empty to use its public address.
              </p>
            </div>
          </ConfirmDialog>
        );
    }
  })();

  return (
    <section className="page wide" aria-labelledby={`${id}-title`}>
      <h1 id={`${id}-title`}>Servers</h1>
      <p className="muted small">
        This server's key fingerprint: <span className="mono">{view.fingerprint}</span>. It syncs every {view.syncIntervalSeconds} seconds with each server it runs a link to.
      </p>

      {view.removed ? (
        <div className="banner danger" role="status">
          <p>This server was removed from the deployment. It no longer syncs, and the other servers refuse what it writes.</p>
        </div>
      ) : null}
      {banner !== undefined ? (
        <div className={`banner ${banner.tone}`} role="status">
          <p>{banner.text}</p>
          {banner.action === "takeOver" ? (
            <button type="button" className="button small-button" disabled={busy} onClick={() => setAsking({ kind: "takeOver" })}>
              Make this the directory home
            </button>
          ) : banner.action === "confirm" ? (
            <button type="button" className="button small-button" disabled={busy} onClick={() => setAsking({ kind: "confirm" })}>
              Make it the home now
            </button>
          ) : null}
        </div>
      ) : null}

      {view.writesHeld.length > 0 ? (
        <div className="banner warning" role="status">
          <p>
            Changes to {heldText(view.writesHeld)} wait until this server has synced with another server that holds them, since it started. Then a replica that went back is found
            before anything is changed in it. Reading works.
          </p>
          <button type="button" className="button small-button" disabled={busy} onClick={() => setAsking({ kind: "takeWrites" })}>
            Take changes now…
          </button>
        </div>
      ) : null}

      {view.joinRequests.length > 0 ? (
        <>
          <h2 className="small-heading">Asking to join</h2>
          <div className="table-box" tabIndex={0} role="region" aria-label="Servers asking to join, scrollable">
            <table>
              <caption className="visually-hidden">Servers asking to join this deployment</caption>
              <thead>
                <tr>
                  <th scope="col">Server</th>
                  <th scope="col">Address</th>
                  <th scope="col">Fingerprint</th>
                  <th scope="col">Version</th>
                  <th scope="col">Asked</th>
                  <th scope="col">
                    <span className="visually-hidden">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {view.joinRequests.map((request) => (
                  <tr key={request.requestId}>
                    <th scope="row" className="row-name">
                      <span className="strong">{request.name}</span>
                    </th>
                    <td className="wrap">
                      {request.publicUrl}
                      <div className="muted small">from {request.address}</div>
                    </td>
                    <td className="mono">{request.fingerprint}</td>
                    <td>
                      {request.version}
                      {request.versionDiffers ? <span className="badge amber">differs</span> : null}
                    </td>
                    <td>{formatMoment(request.receivedAt)}</td>
                    <td className="actions-cell">
                      <span className="row-actions">
                        <button type="button" className="button small-button" disabled={busy} aria-label={`Approve ${request.name}`} onClick={() => setAsking({ kind: "approve", request })}>
                          Approve
                        </button>
                        <button type="button" className="button small-button danger" disabled={busy} aria-label={`Refuse ${request.name}`} onClick={() => setAsking({ kind: "refuse", request })}>
                          Refuse
                        </button>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted small">Compare each fingerprint with the one the joining server shows on its own screen before approving it.</p>
        </>
      ) : null}

      <h2 className="small-heading">In this deployment</h2>
      <div className="table-box" tabIndex={0} role="region" aria-label="The servers, scrollable">
        <table>
          <caption className="visually-hidden">The servers in this deployment</caption>
          <thead>
            <tr>
              <th scope="col">Server</th>
              <th scope="col">Address</th>
              <th scope="col">Status</th>
              <th scope="col">Last sync</th>
              <th scope="col">Version</th>
              <th scope="col">Fingerprint</th>
              <th scope="col">
                <span className="visually-hidden">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {view.servers.map((server) => {
              const status = serverStatus(view, server);
              const note = versionNote(view, server);
              const retry = retryText(server);
              const left = daysLeftText(server);
              const run = runLink(server);
              return (
                <tr key={server.serverId}>
                  <th scope="row" className="row-name">
                    <span className="strong">{server.name}</span>
                    {server.directoryHome ? (
                      <div>
                        <span className="badge blue">Directory home</span>
                      </div>
                    ) : null}
                  </th>
                  <td className="wrap">
                    {server.self || server.removed !== null ? (
                      server.publicUrl
                    ) : (
                      <a href={server.publicUrl} target="_blank" rel="noreferrer">
                        {server.publicUrl}
                      </a>
                    )}
                    {run?.plainHttp === true ? (
                      <div>
                        <span className="badge amber">Not encrypted</span>
                      </div>
                    ) : null}
                  </td>
                  <td>
                    <span className={`badge ${status.tone}`}>{status.label}</span>
                    {status.detail !== undefined ? <div className="muted small">{status.detail}</div> : null}
                    {retry !== undefined ? <div className="muted small">{retry}</div> : null}
                  </td>
                  <td>
                    {lastSyncText(server)}
                    {left !== undefined ? (
                      <div className="small" title={left.detail}>
                        {left.urgent ? <span className="badge red">{left.text}</span> : <span className="muted">{left.text}</span>}
                      </div>
                    ) : null}
                  </td>
                  <td>
                    {server.version}
                    {note !== undefined ? (
                      <div className="muted small">
                        <span className="badge amber">differs</span> {note}
                      </div>
                    ) : null}
                  </td>
                  <td className="mono">{server.fingerprint}</td>
                  <td className="actions-cell">
                    <span className="row-actions">{actions(server)}</span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div aria-live="polite">
        {message !== undefined ? (
          <p className={message.kind === "error" ? "error" : "notice"} role={message.kind === "error" ? "alert" : "status"}>
            {message.text}
          </p>
        ) : null}
      </div>
      <p className="small">
        A server lost for good, or a replica here that went back: see <Link to="/server/servers/lost">When a server is lost</Link>, with the databases at risk.
      </p>
      <p className="muted small">
        To add a server, set it up with "cromdb-server setup --join" and this server's address (or CROMDB_JOIN in Docker): its request shows up here. Behind a reverse proxy, let it pass
        bodies up to 32 MB under /api/v0/peer/; see the <a href={GUIDE}>guide</a>.
      </p>
      {dialog}
    </section>
  );
}
