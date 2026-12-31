// One database: its name, the tabs (Documents, Access and Backups for its
// admins, Replicas, Settings) and the tab's screen. A replica that takes no
// changes gets a banner across every tab saying why, and the tabs disable
// what would change it; so does one whose file is an old one put back.

import { useCallback, useEffect, useState } from "react";
import { Link, Navigate, NavLink, Route, Routes, useParams } from "react-router";
import { api, ApiError } from "../../api/client.ts";
import type { Schemas } from "../../api/schema.ts";
import { errorMessage } from "../../app/format.ts";
import { usePageTitle } from "../../app/title.ts";
import { AccessScreen } from "../access/AccessScreen.tsx";
import { DatabaseBackupsScreen } from "../backups/DatabaseBackupsScreen.tsx";
import { DocumentsScreen } from "../documents/DocumentsScreen.tsx";
import { ReplicasScreen } from "../replicas/ReplicasScreen.tsx";
import { DatabaseSettingsScreen } from "../settings/DatabaseSettingsScreen.tsx";
import { HomeBanner } from "./home.tsx";
import { AccessDifferencesBanner, ClashBanner } from "./differences.tsx";
import { OldFileBanner } from "./old-file.tsx";
import { readOnlyReason, ReadOnlyContext, StateBanner } from "./read-only.tsx";
import { SyncBanner, syncPendingReason } from "./sync.tsx";

type State =
  | { readonly kind: "loading" }
  | { readonly kind: "missing" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "loaded"; readonly database: Schemas["Database"] };

export function DatabasePage() {
  const databaseId = useParams()["databaseId"] ?? "";
  const [state, setState] = useState<State>({ kind: "loading" });
  const [reloads, setReloads] = useState(0);
  const [suspects, setSuspects] = useState<{ count: number; capped: boolean; sameClock: number } | undefined>(undefined);
  const admin = state.kind === "loaded" && state.database.access.admin;

  useEffect(() => {
    let live = true;
    if (reloads === 0) setState({ kind: "loading" });
    api("getDatabase", { params: { databaseId } }).then(
      ({ data }) => live && setState({ kind: "loaded", database: data }),
      (error: unknown) => {
        if (!live) return;
        setState(error instanceof ApiError && error.code === "NOT_FOUND" ? { kind: "missing" } : { kind: "failed", message: errorMessage(error) });
      },
    );
    return () => {
      live = false;
    };
  }, [databaseId, reloads]);

  // The Backups tab's count of suspects waiting, for the database's admins.
  const countSuspects = useCallback(() => {
    api("getDatabaseBackups", { params: { databaseId } }).then(
      ({ data }) => setSuspects({ count: data.suspects, capped: data.suspectsCapped, sameClock: data.sameClock }),
      () => setSuspects(undefined),
    );
  }, [databaseId]);
  useEffect(() => {
    if (admin) countSuspects();
  }, [admin, countSuspects]);

  if (state.kind !== "loaded") {
    return <DatabaseProblem state={state} />;
  }
  const { database } = state;
  // Absolute: in a route ending in /*, a relative link resolves against the whole address.
  const base = `/databases/${encodeURIComponent(database.databaseId)}`;
  const tab = ({ isActive }: { isActive: boolean }) => (isActive ? "tab active" : "tab");
  return (
    <section className="page wide database-page" aria-labelledby="database-title">
      <nav aria-label="Breadcrumb" className="breadcrumb">
        <Link to="/databases">Databases</Link> <span aria-hidden="true">/</span>
      </nav>
      <h1 id="database-title">{database.name}</h1>
      <StateBanner database={database} onAdopted={() => setReloads(reloads + 1)} />
      <OldFileBanner database={database} onChanged={() => setReloads(reloads + 1)} />
      <SyncBanner database={database} onChanged={() => setReloads(reloads + 1)} />
      {database.access.admin ? <ClashBanner databaseId={database.databaseId} count={suspects?.sameClock ?? 0} /> : null}
      {database.access.admin ? <AccessDifferencesBanner key={`${database.databaseId} ${reloads}`} database={database} onChanged={() => setReloads(reloads + 1)} /> : null}
      <HomeBanner database={database} onChanged={() => setReloads(reloads + 1)} />
      <nav aria-label="Database" className="tabs">
        <NavLink to={`${base}/documents`} className={tab}>
          Documents
        </NavLink>
        {database.access.admin ? (
          <NavLink to={`${base}/access`} className={tab}>
            Access
          </NavLink>
        ) : null}
        <NavLink to={`${base}/replicas`} className={tab}>
          Replicas
        </NavLink>
        {database.access.admin ? (
          <NavLink to={`${base}/backups`} className={tab}>
            Backups
            {suspects !== undefined && suspects.count > 0 ? (
              <span className="badge amber tab-count" aria-label={`${suspects.count}${suspects.capped ? " or more" : ""} suspects waiting`}>
                {suspects.count}
                {suspects.capped ? "+" : ""}
              </span>
            ) : null}
          </NavLink>
        ) : null}
        <NavLink to={`${base}/settings`} className={tab}>
          Settings
        </NavLink>
      </nav>
      <ReadOnlyContext.Provider value={readOnlyReason(database.state) ?? syncPendingReason(database)}>
      <Routes>
        <Route index element={<Navigate to={`${base}/documents`} replace />} />
        <Route path="documents/*" element={<DocumentsScreen database={database} changes={reloads} />} />
        <Route
          path="access"
          element={database.access.admin ? <AccessScreen database={database} onSaved={() => setReloads(reloads + 1)} /> : <p className="muted">Only the database&apos;s admins can see who has access to it.</p>}
        />
        <Route path="replicas" element={<ReplicasScreen database={database} onChanged={() => setReloads(reloads + 1)} />} />
        <Route
          path="backups"
          element={
            database.access.admin ? (
              <DatabaseBackupsScreen database={database} onChanged={() => { countSuspects(); setReloads(reloads + 1); }} />
            ) : (
              <p className="muted">Only the database&apos;s admins can see its backups.</p>
            )
          }
        />
        <Route
          path="settings"
          element={<DatabaseSettingsScreen database={database} onRenamed={(name) => setState({ kind: "loaded", database: { ...database, name } })} />}
        />
        <Route path="*" element={<p className="muted">There is no such page for a database.</p>} />
      </Routes>
      </ReadOnlyContext.Provider>
    </section>
  );
}

function DatabaseProblem({ state }: { state: Exclude<State, { kind: "loaded" }> }) {
  usePageTitle(state.kind === "loading" ? "Database" : "Database not found");
  return (
    <section className="page">
      {state.kind === "loading" ? (
        <p className="muted" aria-busy="true">
          Loading…
        </p>
      ) : (
        <>
          <h1>{state.kind === "missing" ? "Database not found" : "Database"}</h1>
          <p role="alert" className={state.kind === "missing" ? "muted" : "error"}>
            {state.kind === "missing" ? "There is no such database, or you can no longer see it." : state.message}
          </p>
          <p>
            <Link to="/databases">Back to Databases</Link>
          </p>
        </>
      )}
    </section>
  );
}
