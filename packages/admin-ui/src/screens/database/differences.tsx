// What a sync can't settle by itself, told to the database's admins across
// its tabs: documents of which two servers hold different versions that look
// the same to a sync, and access lists other than the ones in force.

import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { api } from "../../api/client.ts";
import { EVERYONE, useNames } from "../../api/names.ts";
import type { Schemas } from "../../api/schema.ts";
import { errorMessage, formatMoment } from "../../app/format.ts";
import { useMe } from "../../app/session.ts";
import { LIST_LABELS, LISTS, type ListName } from "../access/grid.ts";

type Lists = Schemas["AclLists"];
type Difference = Schemas["AccessDifference"];

/** Points to the Backups tab while documents have two versions that look the same to a sync. */
export function ClashBanner({ databaseId, count }: { databaseId: string; count: number }) {
  if (count === 0) return null;
  return (
    <div className="banner warning" role="status">
      <p>
        <strong>{count === 1 ? "One document has two versions" : `${count} documents have two versions`} that a sync can&apos;t choose between.</strong> Both are kept. Choose one on
        the <Link to={`/databases/${encodeURIComponent(databaseId)}/backups`}>Backups</Link> tab, and it is settled on every server.
      </p>
    </div>
  );
}

/** What the other lists have that the ones in force don't, and the other way round, list by list. */
export function listChanges(inForce: Lists, other: Lists): { list: ListName; more: string[]; fewer: string[] }[] {
  return LISTS.map((list) => ({
    list,
    more: other[list].filter((id) => !inForce[list].includes(id)),
    fewer: inForce[list].filter((id) => !other[list].includes(id)),
  })).filter(({ more, fewer }) => more.length > 0 || fewer.length > 0);
}

/** The access lists an old file had, or another server has, where they differ from the ones in force. */
export function AccessDifferencesBanner({ database, onChanged }: { database: Schemas["Database"]; onChanged: () => void }) {
  const { databaseId, home } = database;
  const me = useMe();
  const [found, setFound] = useState<{ differences: readonly Difference[]; inForce: Lists; version: string } | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);

  const load = useCallback(async () => {
    try {
      const { data } = await api("listAccessDifferences", { params: { databaseId } });
      if (data.differences.length === 0) return setFound(undefined);
      const { data: inForce, version } = await api("getAcl", { params: { databaseId } });
      setFound({ differences: data.differences, inForce, version: version ?? inForce.version });
    } catch {
      // Told when the page is next opened.
      setFound(undefined);
    }
  }, [databaseId]);
  useEffect(() => void load(), [load]);

  const shown = (found?.differences ?? []).map((one) => ({ one, changes: found === undefined ? [] : listChanges(found.inForce, one.lists) }));
  const book = useNames(shown.flatMap(({ changes }) => changes.flatMap(({ more, fewer }) => [...more, ...fewer])));
  const names = (ids: readonly string[]) => ids.map((id) => (id === EVERYONE ? "everyone who logs in" : book.label(id, me.personId).text)).join(", ");
  if (shown.length === 0) return null;

  const act = async (what: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await what();
      onChanged();
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const dismiss = () => act(() => api("dismissAccessDifferences", { params: { databaseId } }));
  // Saved once more as they are, they are later than the other server's.
  const keep = () => {
    if (found === undefined) return Promise.resolve();
    const { admins, creators, writers, readers, noAccess } = found.inForce;
    return act(() => api("saveAcl", { params: { databaseId }, body: { admins, creators, writers, readers, noAccess }, ifMatch: found.version }));
  };
  const unsettled = shown.some(({ one }) => one.why === "synced");
  const here = home === null || home.here;

  const access = `/databases/${encodeURIComponent(databaseId)}/access`;
  return (
    <div className="banner warning stacked" role="status">
      {shown.map(({ one, changes }) => (
        <div key={`${one.from} ${one.at}`}>
          {one.why === "joined" ? (
            <p>
              <strong>The old file put back here had other access lists.</strong> The other servers&apos; lists are the ones in force. If something below should be so, change it on
              the <Link to={access}>Access</Link> tab.
            </p>
          ) : (
            <p>
              <strong>{one.fromName ?? "Another server"} has other access lists than this server, and a sync can&apos;t tell which are later.</strong> Each server goes by its own.
              {here ? (
                <>
                  {" "}
                  To settle it, keep this server&apos;s, or change them on the <Link to={access}>Access</Link> tab: either goes to every server.
                </>
              ) : (
                ` To settle it, save them on ${home.name}, where they are changed.`
              )}
            </p>
          )}
          {changes.length === 0 ? (
            <p>They are the same as the ones in force now.</p>
          ) : (
            <ul>
              {changes.map(({ list, more, fewer }) => (
                <li key={list}>
                  {LIST_LABELS[list]}:{" "}
                  {[
                    more.length === 0 ? "" : `only ${one.why === "joined" ? "in the old file" : `on ${one.fromName ?? "the other server"}`}, ${names(more)}`,
                    fewer.length === 0 ? "" : `only ${one.why === "joined" ? "now" : "here"}, ${names(fewer)}`,
                  ]
                    .filter((part) => part !== "")
                    .join("; ")}
                </li>
              ))}
            </ul>
          )}
          <p className="small">Seen {formatMoment(one.at)}.</p>
        </div>
      ))}
      {unsettled && here ? (
        <button type="button" className="button small-button" disabled={busy} onClick={() => void keep()}>
          Keep this server&apos;s lists
        </button>
      ) : null}
      {unsettled ? null : (
        <button type="button" className="button small-button" disabled={busy} onClick={() => void dismiss()}>
          Don&apos;t show this again
        </button>
      )}
      {problem === undefined ? null : (
        <p role="alert" className="error">
          {problem}
        </p>
      )}
    </div>
  );
}
