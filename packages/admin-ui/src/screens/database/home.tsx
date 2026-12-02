// A database's home: the one server that may change its access lists and
// name. On another server those are read-only, with where to change them.
// When the home's server was removed they are frozen everywhere until
// another server that holds the database becomes its home: the banner says
// so, and server admins can make this server the home from it.

import { useState } from "react";
import { api } from "../../api/client.ts";
import type { Schemas } from "../../api/schema.ts";
import { errorMessage } from "../../app/format.ts";
import { useMe } from "../../app/session.ts";
import { ConfirmDialog } from "../../components/ConfirmDialog.tsx";

type Home = Schemas["DatabaseHome"];

/** Why access lists and the name can't change here, or undefined when this server is the home. */
export function notHomeReason(home: Home | null): string | undefined {
  if (home === null || home.here) return undefined;
  if (home.removed && home.state !== "pending") return `Frozen: the home server ${home.name} was removed`;
  if (home.state === "pending") return "This server takes over as the home once the other servers that hold it acknowledge it";
  return `Changed only on the home server, ${home.name}`;
}

/** Where to change them: a sentence, with the home's address when it is known. */
export function ChangeOnHome({ home, what }: { home: Home | null; what: string }) {
  if (home === null || home.here) return null;
  if (home.removed || home.state === "pending") return <p className="muted small">{notHomeReason(home)}.</p>;
  return (
    <p className="muted small">
      {what} {what.endsWith("s") ? "are" : "is"} changed only on the database&apos;s home server: change {what.endsWith("s") ? "them" : "it"} on{" "}
      {home.publicUrl === null ? (
        home.name
      ) : (
        <a href={home.publicUrl} target="_blank" rel="noreferrer">
          {home.name}
        </a>
      )}
      .
    </p>
  );
}

/** The banner across a database's page when its home is frozen, pending here, or lost to another server. */
export function HomeBanner({ database, onChanged }: { database: Schemas["Database"]; onChanged: () => void }) {
  const me = useMe();
  const [asking, setAsking] = useState<"takeOver" | "confirm" | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const home = database.home;
  if (home === null || home.state === "home" || (home.state === "elsewhere" && !home.removed)) return null;

  const act = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      if (asking === "takeOver") await api("takeOverDatabaseHome", { params: { catalogId: database.databaseId } });
      else await api("confirmDatabaseHome", { params: { catalogId: database.databaseId } });
      onChanged();
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
      setAsking(undefined);
    }
  };

  const text =
    home.state === "pending"
      ? `This server took over as this database's home. Its access lists and name stay frozen until the other servers that hold it acknowledge that (still waiting for ${home.waitingFor.length} ${home.waitingFor.length === 1 ? "server" : "servers"}).`
      : home.state === "lost"
        ? `${home.name} became this database's home instead of this server, which took it over at the same time.`
        : `The home server ${home.name} was removed. Changes to access lists and the name are frozen until another server becomes the home.`;
  return (
    <div className={`banner ${home.state === "elsewhere" ? "danger" : "warning"}`} role="status">
      <p>{text}</p>
      {me.serverAdmin && home.state === "elsewhere" ? (
        <button type="button" className="button small-button" disabled={busy} onClick={() => setAsking("takeOver")}>
          Make this the home
        </button>
      ) : null}
      {me.serverAdmin && home.state === "pending" ? (
        <button type="button" className="button small-button" disabled={busy} onClick={() => setAsking("confirm")}>
          Make it the home now
        </button>
      ) : null}
      {problem === undefined ? null : (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
      {asking === undefined ? null : (
        <ConfirmDialog
          title={asking === "takeOver" ? `Make this server the home of ${database.name}?` : "Make this server the home without waiting?"}
          confirmLabel={asking === "takeOver" ? "Make this the home" : "Make it the home now"}
          danger={asking === "confirm"}
          busy={busy}
          onConfirm={() => void act()}
          onCancel={() => setAsking(undefined)}
        >
          {asking === "takeOver" ? (
            <>
              <p>Changes to its access lists or name that {home.name} made but never sent to another server are lost.</p>
              <p>This server waits until every other server that holds the database has acknowledged it. If another server takes it over at the same time, the earlier of the two becomes the home on every server.</p>
            </>
          ) : (
            <>
              <p>Not every server that holds this database has acknowledged the takeover. If one of them took it over too, both may change its access lists until they sync.</p>
              <p>This is logged with your name.</p>
            </>
          )}
        </ConfirmDialog>
      )}
    </div>
  );
}
