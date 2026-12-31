// The routes under /api/v0/server for server admins: the settings (read and
// saved, checked as "config set" checks them), the client secret
// (write-only), restart, and the status page's facts.

import { isAbsolute } from "node:path";
import { BackupNoSpaceError, BackupsOffError, type Backups } from "../backups/backups.js";
import { checkAllowedOrigins, originListProblem, originWarnings } from "../auth/origins.js";
import { RestoreError } from "../backups/restore.js";
import { compareSetNames } from "../backups/sets.js";
import { checkIssuer } from "../oidc-discovery.js";
import { StaleSettingsError } from "../server-admin.js";
import {
  isLiveSetting,
  isPlainHttpOffMachine,
  LOCAL_TIME_ZONE,
  parseSettingText,
  SETTING_KEYS,
  settingsContent,
  settingsProblems,
  type Settings,
  type SettingKey,
  type TlsFiles,
} from "../settings.js";
import { certificateValidUntil, loadTlsFiles, TlsError } from "../tls.js";
import { SERVER_PRINCIPAL } from "../directory/directory.js";
import { stateOf } from "../states.js";
import { oldFileJson } from "./database-routes.js";
import { ApiError } from "./errors.js";
import type { Context, ResponseDoc, Route } from "./route.js";
import { BackupList, BackupSetDetail, BackupStart, ClientSecretChange, DatabaseRestored, DatabaseRestoreRequest, ErrorBody, Restarting, ServerSettingsChange, ServerSettingsView, ServerStatus } from "./schemas.js";

const json = (description: string, schema: ResponseDoc["json"], extra: Partial<ResponseDoc> = {}): ResponseDoc => ({ description, json: schema, ...extra });

function actor(context: Context): string {
  if (context.person === undefined) {
    throw new Error("A server-admin route ran without a person");
  }
  return context.person.person.personId;
}

function invalid(key: string, problem: string, details: Record<string, unknown> = {}): ApiError {
  return new ApiError("INVALID_INPUT", problem, { path: `/${key}`, ...details });
}

/** A setting's value from the API as the text "config set" takes. */
function asText(key: Exclude<SettingKey, "tls">, value: unknown): string {
  if (key === "maintenanceTimeZone" && value === null) return LOCAL_TIME_ZONE;
  if (key === "trustProxy" || key === "updateCheck") return value === true ? "yes" : "no";
  if (key === "allowedOrigins") return (value as readonly string[]).join(" ");
  return String(value);
}

type Body = Omit<Settings, "tls" | "allowedOrigins"> & {
  readonly tls: TlsFiles | null;
  /** Left out: kept as saved (an admin UI from before the setting). */
  readonly allowedOrigins?: readonly string[];
  readonly allowPlainHttp?: boolean;
};

/**
 * The settings in a request body, checked exactly as "config set" checks
 * them: each value, the rules between them, the certificate files when they
 * change, and the issuer against its discovery document when it changes.
 * Throws INVALID_INPUT at the setting's path.
 */
async function checkedSettings(context: Context, body: Body): Promise<Settings> {
  const saved = context.services.admin.saved;
  const values: Record<string, unknown> = {};
  for (const key of SETTING_KEYS) {
    if (key === "tls") continue;
    if (key === "allowedOrigins") {
      // A problem with one entry names it (/allowedOrigins/2), so a page can
      // show it there.
      const given = body.allowedOrigins ?? saved.allowedOrigins;
      const found = originListProblem(given, String(values["publicUrl"]));
      if (found !== undefined) throw invalid(found.index === undefined ? key : `${key}/${found.index}`, found.problem);
      const checked = checkAllowedOrigins(given);
      if (!checked.ok) throw invalid(key, checked.problem);
      values[key] = checked.value;
      continue;
    }
    const checked = parseSettingText(key, asText(key, body[key]));
    if (!checked.ok) throw invalid(key, checked.problem);
    values[key] = checked.value;
  }
  let tls: TlsFiles | null = null;
  if (body.tls !== null) {
    for (const file of ["certFile", "keyFile"] as const) {
      if (!isAbsolute(body.tls[file])) throw invalid(`tls/${file}`, `The ${file === "certFile" ? "certificate" : "key"} file must be an absolute path on the server, such as /data/tls/fullchain.pem`);
    }
    tls = { certFile: body.tls.certFile, keyFile: body.tls.keyFile };
    if (JSON.stringify(tls) !== JSON.stringify(saved.tls)) {
      try {
        loadTlsFiles(tls);
      } catch (error) {
        if (error instanceof TlsError) throw invalid("tls", error.message);
        throw error;
      }
    }
  }
  const settings = { ...values, tls } as unknown as Settings;
  for (const key of ["publicUrl", "oidcIssuer"] as const) {
    if (settings[key] !== saved[key] && isPlainHttpOffMachine(settings[key]) && body.allowPlainHttp !== true) {
      throw invalid(
        key,
        `${key === "publicUrl" ? "The public address" : "The issuer address"} is plain http:// and leaves this machine, so logins and sessions would cross the network unencrypted. Use https://, or confirm plain HTTP for a trusted network.`,
        { reason: "plainHttp" },
      );
    }
  }
  const problems = settingsProblems(settings);
  if (problems.length > 0) throw invalid(problems.some((problem) => problem.startsWith("allowedOrigins")) ? "allowedOrigins" : "publicUrl", problems.join(" "));
  if (settings.oidcIssuer !== saved.oidcIssuer) {
    try {
      await checkIssuer(settings.oidcIssuer, context.services.admin.fetch);
    } catch (error) {
      throw invalid("oidcIssuer", `The issuer was not saved: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return settings;
}

function viewOf(context: Context) {
  const { admin } = context.services;
  const running = admin.running;
  const last = admin.maintenance.lastRun;
  return {
    saved: settingsContent(admin.saved),
    running: settingsContent(running),
    allowedOriginWarnings: originWarnings(admin.saved.publicUrl, admin.saved.allowedOrigins),
    restartKeys: SETTING_KEYS.filter((key) => !isLiveSetting(key)),
    clientSecretSet: admin.clientSecretSet,
    clientSecretWaiting: admin.clientSecretWaiting,
    listenFixed: admin.listenFixed ?? null,
    certificate: running.tls === null ? null : { validUntil: certificateValidUntil(running.tls.certFile) ?? null },
    canRestart: admin.canRestart,
    serverTimeZone: admin.processZone ?? null,
    lastMaintenance: last === undefined ? null : { at: last.lastRunAt, ok: Object.values(last.databases).every((entry) => entry.ok) },
  };
}

const settingsReply = (context: Context, status = 200) => ({ status, json: viewOf(context), etag: context.services.admin.version });

/** The databases the newest set skipped, each with the sets kept for it, newest first. */
export async function skippedDatabases(backups: Backups) {
  const { databases, sets } = await backups.protection();
  const names = [...sets.keys()].sort(compareSetNames).reverse();
  return databases.map((database) => ({ ...database, sets: names.filter((name) => sets.get(name)?.some((kept) => kept.databaseId === database.databaseId)) }));
}

async function backupList(context: Context) {
  const { backups } = context.services;
  const last = backups.last;
  return {
    enabled: backups.enabled,
    folder: backups.folder ?? null,
    keep: backups.keep,
    running: backups.running,
    current: backups.current === undefined ? null : { running: true, ...backups.current },
    last: last ?? null,
    space: backups.space() ?? null,
    sets: backups.list().reverse(),
    skippedDatabases: await skippedDatabases(backups),
  };
}

/** The finished set named in the path, or NOT_FOUND. */
function namedSet(context: Context) {
  const name = context.params["name"] ?? "";
  const found = context.services.backups.set(name);
  if (found === undefined) {
    throw new ApiError("NOT_FOUND", `There is no backup set ${JSON.stringify(name)} in the backups folder`);
  }
  return found;
}

export const SERVER_ADMIN_ROUTES: readonly Route[] = [
  {
    method: "get",
    path: "/api/v0/server/settings",
    operationId: "getServerSettings",
    summary: "The server's settings, as saved and as in effect now. The client secret is never shown, only whether it is set.",
    tag: "administration",
    auth: "serverAdmin",
    responses: { 200: json("The settings; ETag is their version, to send when saving them.", ServerSettingsView, { etag: true }) },
    handler: (context) => settingsReply(context),
  },
  {
    method: "put",
    path: "/api/v0/server/settings",
    operationId: "saveServerSettings",
    summary:
      "Saves every setting but the client secret, checked as config set checks them. Server name, session lengths, maintenance, the update check, backups kept, the sync interval and the allowed origins take effect at once; the rest at the next restart. allowedOrigins may be left out to keep it as saved.",
    tag: "administration",
    auth: "serverAdmin",
    ifMatch: true,
    body: ServerSettingsChange,
    responses: {
      200: json("The settings as saved and as now in effect; ETag is their new version.", ServerSettingsView, { etag: true }),
      400: json(
        'INVALID_INPUT: a setting can\'t be used (details.path names it; /allowedOrigins/2 names one entry of the list). details.reason "plainHttp": an http:// address that leaves this machine, saved only with allowPlainHttp.',
        ErrorBody,
      ),
    },
    handler: async (context) => {
      const settings = await checkedSettings(context, context.body as Body);
      try {
        await context.services.admin.save(settings, context.ifMatch ?? "", actor(context));
      } catch (error) {
        if (error instanceof StaleSettingsError) throw new ApiError("STALE_VERSION", error.message);
        throw error;
      }
      return settingsReply(context);
    },
  },
  {
    method: "put",
    path: "/api/v0/server/client-secret",
    operationId: "setClientSecret",
    summary: "Replaces the login client secret. Write-only: it is never returned. Used from the next restart.",
    tag: "administration",
    auth: "serverAdmin",
    body: ClientSecretChange,
    responses: { 204: { description: "Replaced." } },
    handler: async (context) => {
      const { secret } = context.body as { secret: string };
      if (secret.trim() === "") throw invalid("secret", "The client secret can't be blank");
      await context.services.admin.setClientSecret(secret, actor(context));
      return { status: 204 };
    },
  },
  {
    method: "post",
    path: "/api/v0/server/restart",
    operationId: "restartServer",
    summary: "Stops the server cleanly so that what supervises it starts it again. Only when CROMDB_RESTART_ON_EXIT=1 says something will.",
    tag: "administration",
    auth: "serverAdmin",
    responses: {
      202: json("Stopping; the server is started again by what supervises it.", Restarting),
      409: json("NOT_SUPERVISED: nothing would start the server again (CROMDB_RESTART_ON_EXIT isn't 1). Restart it yourself.", ErrorBody),
    },
    handler: (context) => {
      const { admin } = context.services;
      if (!admin.canRestart) {
        throw new ApiError("NOT_SUPERVISED", "Nothing would start the server again after it stops (CROMDB_RESTART_ON_EXIT isn't 1). Restart it yourself.");
      }
      admin.restart(actor(context));
      return { status: 202, json: { restarting: true } };
    },
  },
  {
    method: "get",
    path: "/api/v0/server/backups",
    operationId: "listBackups",
    summary: "The backup sets in the server's backups folder, newest first, the last run, and the folder's free space.",
    tag: "administration",
    auth: "serverAdmin",
    responses: { 200: json("The backups.", BackupList) },
    handler: async (context) => ({ status: 200, json: await backupList(context) }),
  },
  {
    method: "post",
    path: "/api/v0/server/backups",
    operationId: "backUpNow",
    summary:
      "Starts a backup of the server: the server database, the directory and every database, as one set in the backups folder. Answers at once with the run, or with the run already going. GET /server/backups says when it has finished, and how it went.",
    tag: "administration",
    auth: "serverAdmin",
    responses: {
      202: json("The run, under way.", BackupStart),
      409: json("BACKUPS_OFF: the server has no backups folder.", ErrorBody),
      507: json("BACKUP_NO_SPACE: the files won't fit in the backups folder (the message says how much is needed and where); nothing was written.", ErrorBody),
    },
    handler: async (context) => {
      const { backups, log } = context.services;
      try {
        const going = backups.running;
        const run = await backups.start("manual");
        log(going ? `Back up now, asked for by ${actor(context)}: joins the backup under way` : `Back up now, asked for by ${actor(context)}`);
        return { status: 202, json: { running: true, ...run } };
      } catch (error) {
        if (error instanceof BackupsOffError) throw new ApiError("BACKUPS_OFF", error.message);
        if (error instanceof BackupNoSpaceError) throw new ApiError("BACKUP_NO_SPACE", error.message);
        throw error;
      }
    },
  },
  {
    method: "get",
    path: "/api/v0/server/backups/{name}",
    operationId: "getBackup",
    summary: "One backup set: what made it, when, and the databases in it, with whether the server has each now.",
    tag: "administration",
    auth: "serverAdmin",
    pathParams: { name: "The set's name, such as 2026-11-26T03-00-12Z" },
    responses: { 200: json("The set.", BackupSetDetail), 404: json("NOT_FOUND: no such set.", ErrorBody) },
    handler: (context) => {
      const { manifest } = namedSet(context);
      const set = context.services.backups.list().find((entry) => entry.name === manifest.name);
      return {
        status: 200,
        json: {
          ...set,
          contents: manifest.files
            .filter((file) => file.role === "database")
            .map((file) => ({
              databaseId: file.databaseId,
              name: file.name ?? file.databaseId,
              bytes: file.bytes,
              onServer: context.services.databases.get(file.databaseId) !== undefined,
              otherHolders: context.services.peers.otherHolders(file.databaseId),
            })),
        },
      };
    },
  },
  {
    method: "post",
    path: "/api/v0/server/backups/{name}/restore",
    operationId: "restoreDatabase",
    summary:
      "Puts one database back from a backup set, on the running server. The live file is kept aside for 30 days, and the set's backup takes its place with a new instance ID; anything written since the backup stays only in the file kept aside. A database the server no longer has is added back under its name in the set.",
    tag: "administration",
    auth: "serverAdmin",
    pathParams: { name: "The set's name" },
    body: DatabaseRestoreRequest,
    responses: {
      200: json("Restored.", DatabaseRestored),
      404: json("NOT_FOUND: no such set, or the set doesn't hold that database.", ErrorBody),
      409: json(
        "RESTORE_REFUSED: the set's backup can't be used (changed or damaged since the backup, say), or other servers hold the database (details.holders: get a new replica from one, then recover from this backup); the database is as it was.",
        ErrorBody,
      ),
    },
    handler: async (context) => {
      const { folder, manifest } = namedSet(context);
      const { databaseId } = context.body as { databaseId: string };
      if (!manifest.files.some((file) => file.role === "database" && file.databaseId === databaseId)) {
        throw new ApiError("NOT_FOUND", `The backup set ${manifest.name} doesn't hold database ${databaseId}`);
      }
      const holders = context.services.peers.otherHolders(databaseId);
      if (holders.length > 0) {
        throw new ApiError(
          "RESTORE_REFUSED",
          `Other servers hold this database (${holders.map((server) => server.name).join(", ")}): put back in place, this backup would be a replica that went back. Get a new replica from one of them, then recover from this backup.`,
          { holders },
        );
      }
      try {
        const done = await context.services.databases.restore({ from: folder, databaseId, by: actor(context), now: context.services.now() });
        return {
          status: 200,
          json: {
            databaseId,
            name: done.state.record.name,
            instanceId: done.instanceId,
            retired: done.retired,
            replaced: done.replaced ?? null,
            registered: done.registered,
          },
        };
      } catch (error) {
        if (error instanceof RestoreError) throw new ApiError("RESTORE_REFUSED", error.message);
        throw error;
      }
    },
  },
  {
    method: "get",
    path: "/api/v0/server/status",
    operationId: "getServerStatus",
    summary:
      "The server's versions, its databases, what the last maintenance run did, the last backup, the free space where the data and the backups are, and whether a newer version is published (when the update check is on).",
    tag: "administration",
    auth: "serverAdmin",
    responses: { 200: json("The status.", ServerStatus) },
    handler: async (context) => {
      const { admin, databases } = context.services;
      const skipped = await skippedDatabases(context.services.backups);
      const running = admin.running;
      const states = databases.list();
      const last = admin.maintenance.lastRun;
      const { bookmarks, peers } = context.services;
      const named = (databaseId: string) => ({ databaseId, name: databases.get(databaseId)?.record.name ?? databaseId });
      const rewound = [];
      for (const state of states) {
        if (state.status !== "open") continue;
        const sync = await databases.driver.call("sync.state", { handle: state.handle, principal: SERVER_PRINCIPAL }).catch(() => undefined);
        if (sync !== undefined && stateOf(sync) === "rewound") rewound.push(named(state.record.databaseId));
      }
      return {
        status: 200,
        json: {
          serverName: running.serverName,
          publicUrl: running.publicUrl,
          versions: admin.versions,
          startedAt: admin.startedAt.toISOString(),
          databases: {
            available: states.filter((state) => state.status === "open").length,
            unavailable: states.flatMap((state) =>
              state.status === "open" ? [] : [{ databaseId: state.record.databaseId, name: state.record.name, reason: state.reason, since: admin.startedAt.toISOString() }],
            ),
            oldFiles: states.flatMap(({ record: { databaseId } }) => {
              const old = databases.oldFile(databaseId);
              return old === undefined ? [] : [{ ...named(databaseId), oldFile: oldFileJson(old), shared: peers.otherHolders(databaseId).length > 0 }];
            }),
            rewound,
            directoryWentBack: await peers.directoryWentBack(),
          },
          bookmarks: {
            dataProblem: bookmarks.problems.data,
            inBackups: bookmarks.hasBackupsFolder,
            backupsProblem: bookmarks.problems.backups,
            unchecked: [...databases.unchecked].map(named),
          },
          maintenance: {
            lastRunAt: last?.lastRunAt ?? null,
            nextDueAt: admin.maintenance.nextDueAt.toISOString(),
            hour: admin.maintenance.hour,
            zone: admin.maintenance.zone,
            databases: Object.entries(last?.databases ?? {}).map(([databaseId, entry]) => ({
              databaseId,
              what: entry.what,
              at: entry.at,
              ok: entry.ok,
              ...(entry.tombstones === undefined ? {} : { tombstones: entry.tombstones }),
              ...(entry.entries === undefined ? {} : { entries: entry.entries }),
              ...(entry.compactedAt === undefined ? {} : { compactedAt: entry.compactedAt }),
              ...(entry.error === undefined ? {} : { error: entry.error }),
              ...(entry.skipped === undefined ? {} : { skipped: entry.skipped }),
            })),
          },
          update: admin.updates.status,
          backups: { enabled: context.services.backups.enabled, last: context.services.backups.last ?? null, space: context.services.backups.space() ?? null, skippedDatabases: skipped },
          dataSpace: admin.dataSpace ?? null,
        },
      };
    },
  },
];
