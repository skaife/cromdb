// The running server: opens the server database, the directory and the
// databases through the driver, then serves HTTP or HTTPS.
//
// A server set up to join a deployment first serves only its waiting screen
// (and asks the server it joins, peers/joiner.ts). Once approved and synced,
// it opens everything else and serves as any server, on the same listener.

import { readFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";
import { createServer as createHttpsServer, type Server as HttpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import type { Driver } from "@cromdb/driver";
import { createLevel4Driver } from "@cromdb/driver-level-4";
import { resolve } from "node:path";
import { LoginStates } from "./auth/login-states.js";
import { LogoutReturns } from "./auth/logout-returns.js";
import { Backups, fileSystemSpace, type Space } from "./backups/backups.js";
import { OidcClient, type Fetch } from "./auth/oidc.js";
import { Bookmarks } from "./bookmarks.js";
import { SESSION_FLUSH_MS, Sessions } from "./auth/sessions.js";
import { dataPaths, type DataPaths } from "./data-dir.js";
import { Databases } from "./databases.js";
import { Deployment } from "./directory/deployment.js";
import { Directory } from "./directory/directory.js";
import { createApp } from "./http/app.js";
import { openApiDocument } from "./http/openapi.js";
import type { CookieNames } from "./http/route.js";
import { ROUTES } from "./http/routes.js";
import { adminUiDist, loadAdminUi } from "./http/static.js";
import { Maintenance } from "./maintenance/maintenance.js";
import { maintenanceTimeZone, processTimeZone } from "./maintenance/schedule.js";
import { Joiner } from "./peers/joiner.js";
import { fingerprint, newKeyPair, publicKeyOf } from "./peers/keys.js";
import { Peers } from "./peers/peers.js";
import type { Services } from "./http/route.js";
import { ServerAdmin } from "./server-admin.js";
import { parseListen } from "./settings.js";
import { openServerFile } from "./store/open.js";
import { ServerDb, ServerDbError, type Identity } from "./store/server-db.js";
import { CertificateWatcher } from "./tls.js";
import { githubSource, UpdateCheck, type UpdateSource } from "./update-check.js";

/** How often the certificate files are checked for renewal. */
export const CERTIFICATE_CHECK_MS = 60_000;

/**
 * How long an idle connection is kept open. Longer than the 60 s that
 * proxies and load balancers commonly keep theirs, so the proxy always
 * closes an idle connection first and never sends a request on one the
 * server is closing.
 */
export const KEEP_ALIVE_MS = 65_000;

/** How long a request's headers may take; Node needs it longer than the keep-alive. */
export const HEADERS_TIMEOUT_MS = 66_000;

const PACKAGE = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

/**
 * The cookie names. With an https public URL the session cookie is
 * __Host- (Secure, Path=/, no Domain: no other host can set or overwrite
 * it) and the login cookie __Secure-.
 */
export function cookieNames(secure: boolean): CookieNames {
  return secure ? { session: "__Host-cromdb-session", login: "__Secure-cromdb-login" } : { session: "cromdb-session", login: "cromdb-login" };
}

export interface ServerOptions {
  readonly dataDir: string;
  /** The backups folder; default CROMDB_BACKUPS. With neither, or null, backups are off. */
  readonly backupsDir?: string | null;
  /** For tests: how the free space of a folder's file system is read. */
  readonly fileSystemSpace?: (path: string) => Space | undefined;
  /** Overrides the listen setting, "host:port". */
  readonly listen?: string;
  readonly log?: (message: string) => void;
  /** For tests: how often to check the certificate files. */
  readonly certificateCheckMs?: number;
  /** For tests: the driver to use instead of a new level-4 driver. */
  readonly driver?: Driver;
  /** For tests: how the server reaches the login service. */
  readonly fetch?: Fetch;
  /** For tests: the server's clock. */
  readonly now?: () => Date;
  /** For tests: the admin UI's build folder instead of the installed one's. */
  readonly adminUiDir?: string;
  /** Whether something starts the server again when it exits. Default: CROMDB_RESTART_ON_EXIT is 1. */
  readonly restartOnExit?: boolean;
  /** Called when a server admin asks for a restart (and restartOnExit allows it): the caller stops the server and exits. */
  readonly onRestart?: () => void;
  /** For tests and the dev server: where the update check gets the tags, instead of GitHub. */
  readonly updateSource?: UpdateSource;
  /** For tests and the dev server: how long the update check waits for its first check. */
  readonly updateFirstCheckMs?: number;
  /** For tests: how often a joining server asks the server it joins. */
  readonly joinPollMs?: number;
  /** For tests: whether to run the sync rounds on a timer (default true); Sync now works either way. */
  readonly syncTimer?: boolean;
}

export interface RunningServer {
  /** Where it listens: http or https, the address and the actual port. */
  readonly url: string;
  readonly port: number;
  readonly paths: DataPaths;
  readonly serverDb: ServerDb;
  /** Whether it is still waiting to join a deployment. The members below throw until it has joined. */
  readonly joining: boolean;
  /** Resolves once the server serves as any server: at once, or when its join finishes. */
  readonly joined: Promise<void>;
  /** For a joining server: what its waiting screen shows. */
  readonly joiner: Joiner | undefined;
  readonly directory: Directory;
  readonly deployment: Deployment;
  readonly peers: Peers;
  readonly databases: Databases;
  readonly sessions: Sessions;
  readonly loginStates: LoginStates;
  /** The daily purge. */
  readonly maintenance: Maintenance;
  readonly backups: Backups;
  /** Settings as saved and running, restart, status. */
  readonly admin: ServerAdmin;
  /** For tests: checks the certificate files now; true if a new pair was loaded. */
  checkCertificates(): boolean;
  close(): Promise<void>;
}

function defaultLog(message: string): void {
  console.log(`${new Date().toISOString()} ${message}`);
}

/** The parts of a server that serves as any server: made at start, or once a join finishes. */
interface Parts {
  readonly directory: Directory;
  readonly deployment: Deployment;
  readonly peers: Peers;
  readonly databases: Databases;
  readonly sessions: Sessions;
  readonly loginStates: LoginStates;
  readonly maintenance: Maintenance;
  readonly backups: Backups;
  readonly admin: ServerAdmin;
  readonly app: (req: IncomingMessage, res: ServerResponse) => void;
  stop(): Promise<void>;
}

/** Opens everything and starts listening. Rejects with ServerDbError, TlsError, or a listen error. */
export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const log = options.log ?? defaultLog;
  const paths = dataPaths(options.dataDir);
  const now = options.now ?? (() => new Date());
  // The engine counts purge's days by the same clock as the server.
  const driver = options.driver ?? createLevel4Driver({ now });
  let watcher: CertificateWatcher | undefined;
  let listener: HttpServer | HttpsServer | undefined;
  let parts: Parts | undefined;
  let joiner: Joiner | undefined;
  try {
    const serverDb = await ServerDb.open(driver, paths.serverDb, log);
    const { settings } = serverDb;
    if (serverDb.serverKey === undefined) {
      // Servers set up before servers synced have none yet.
      const keys = newKeyPair();
      await serverDb.setServerKey(keys.privateKey);
      log(`Made this server's key pair: fingerprint ${fingerprint(keys.publicKey)}`);
    }
    const publicKey = publicKeyOf(serverDb.serverKey as string);
    const purgeChange = await serverDb.applyPurgeSetting();
    if (purgeChange !== undefined) {
      log(`The server database now keeps tombstones ${purgeChange.to} days (serverDbPurgeAfterDays), not ${purgeChange.from}`);
    }
    const listen = parseListen(options.listen ?? settings.listen);
    if (!listen.ok) {
      throw new ServerDbError(listen.problem);
    }
    const info = await driver.call("driver.info", {});
    const versions = { server: PACKAGE.version, driver: info.driver.version, engine: info.engine.version };
    const levels = { min: info.levels.min, max: info.levels.max };
    const fetchFn = options.fetch ?? fetch;
    const secure = settings.publicUrl.startsWith("https:");
    const cookies = cookieNames(secure);
    const adminUi = loadAdminUi(options.adminUiDir ?? adminUiDist(), log);
    const openapi = openApiDocument(ROUTES, { version: PACKAGE.version, sessionCookie: cookies.session });

    // justJoined: the directory's replica was made from a ticket moments ago, so it
    // can't have gone back, and its writes aren't held.
    const open = async (identity: Identity, justJoined = false): Promise<Parts> => {
      let flushTimer: NodeJS.Timeout | undefined;
      let maintenance: Maintenance | undefined;
      let backups: Backups | undefined;
      let updates: UpdateCheck | undefined;
      let peers: Peers | undefined;
      let bookmarks: Bookmarks | undefined;
      try {
        const opened = await openServerFile(driver, paths.directory, "the directory", log);
        if (opened.databaseId !== identity.directoryDatabaseId) {
          throw new ServerDbError(`${paths.directory} holds database ${opened.databaseId}, not this server's directory ${identity.directoryDatabaseId}`);
        }
        const directory = await Directory.load({ driver, handle: opened.handle, serverId: identity.serverId, log });
        const deployment = await Deployment.load({ driver, handle: opened.handle, serverId: identity.serverId, log });
        if (deployment.self === undefined) {
          // The server that started the deployment, or one set up before servers synced.
          const at = now().toISOString();
          const { instanceId } = await driver.call("database.info", { handle: opened.handle });
          await deployment.changeServer(identity.serverId, (current) =>
            current !== undefined
              ? current
              : {
                  serverId: identity.serverId,
                  name: settings.serverName,
                  nameAt: at,
                  publicUrl: settings.publicUrl,
                  publicUrlAt: at,
                  publicKey,
                  version: PACKAGE.version,
                  levels,
                  versionAt: at,
                  joinedAt: identity.createdAt,
                  approvedBy: "setup",
                  approvedOn: identity.serverId,
                  directoryInstanceId: instanceId,
                  removed: null,
                  homes: {},
                  holds: {},
                  holdsAt: at,
                  changedAt: at,
                  changedOn: identity.serverId,
                },
          );
        }
        if (deployment.deployment === undefined && deployment.servers().length === 1) {
          await deployment.ensureDeployment(identity.deploymentId, now(), "setup");
        }
        const backupsDir = options.backupsDir === null ? undefined : (options.backupsDir ?? (process.env["CROMDB_BACKUPS"] || undefined));
        let served: Databases | undefined;
        const marks = new Bookmarks({
          driver,
          serverDb,
          folder: paths.bookmarks,
          backupsFolder: backupsDir === undefined ? undefined : resolve(backupsDir),
          handle: (databaseId) => served?.bookmarkHandle(databaseId),
          now,
          log,
        });
        bookmarks = marks;
        const databases = await Databases.open({ driver, paths, serverDb, log, bookmarks: marks, now });
        served = databases;
        const databaseIds = () => databases.list().map((state) => state.record.databaseId);
        // Both are live settings, so the saved values are the ones in effect.
        backups = new Backups({
          driver,
          serverDb,
          directoryHandle: opened.handle,
          databases,
          folder: backupsDir === undefined ? undefined : resolve(backupsDir),
          keep: () => serverDb.settings.backupKeep,
          versions,
          serverName: () => serverDb.settings.serverName,
          ...(options.fileSystemSpace === undefined ? {} : { fileSystemSpace: options.fileSystemSpace }),
          now,
          log,
        });
        const made = backups;
        log(made.folder === undefined ? "Backups are off: there is no backups folder (--backups, or CROMDB_BACKUPS)" : `Backups are saved in ${made.folder}, the newest ${settings.backupKeep} kept`);
        const { zone, fallback } = maintenanceTimeZone(settings.maintenanceTimeZone, processTimeZone());
        maintenance = new Maintenance({
          driver,
          serverDb,
          databases: () => [
            { databaseId: serverDb.databaseId, what: "the server database", handle: serverDb.handle },
            { databaseId: opened.databaseId, what: "the directory", handle: opened.handle },
            ...databases.list().flatMap((state) =>
              state.status === "open" ? [{ databaseId: state.record.databaseId, what: `database ${JSON.stringify(state.record.name)}`, handle: state.handle }] : [],
            ),
          ],
          skipped: () =>
            databases.list().flatMap((state) => (state.status === "open" ? [] : [`database ${JSON.stringify(state.record.name)} (${state.record.databaseId}): ${state.reason}`])),
          hour: settings.maintenanceHour,
          zone,
          ...(made.enabled ? { backup: () => made.run("scheduled") } : {}),
          tidy: () => void databases.pruneReplaced(now()),
          after: () => marks.saveAll(databaseIds(), { backup: true }),
          now,
          log,
        });
        const hour = `${String(settings.maintenanceHour).padStart(2, "0")}:00`;
        log(
          fallback
            ? `Maintenance is due daily at ${hour} UTC: the server's own time zone isn't known (set TZ, or maintenanceTimeZone)`
            : `Maintenance is due daily at ${hour} ${zone}`,
        );

        const clientSecret = serverDb.secret("oidcClientSecret");
        if (clientSecret === undefined) {
          throw new ServerDbError('The client secret is not set. Run "cromdb-server config set oidcClientSecret" first.');
        }
        const sessions = await Sessions.load({
          driver,
          handle: serverDb.handle,
          limits: { idleMinutes: settings.sessionIdleMinutes, maxDays: settings.sessionMaxDays },
          now,
          log,
        });
        flushTimer = setInterval(() => {
          sessions.flush().catch((error: unknown) => log(`Writing sessions failed: ${error instanceof Error ? error.message : String(error)}`));
        }, SESSION_FLUSH_MS);
        flushTimer.unref();
        const loginStates = new LoginStates();
        const logoutReturns = new LogoutReturns();
        const oidc = new OidcClient({
          issuer: settings.oidcIssuer,
          clientId: settings.oidcClientId,
          clientSecret,
          redirectUri: `${settings.publicUrl}/auth/callback`,
          fetch: fetchFn,
          now,
        });
        updates = new UpdateCheck({
          running: PACKAGE.version,
          enabled: settings.updateCheck,
          source: options.updateSource ?? githubSource(),
          now,
          log,
          ...(options.updateFirstCheckMs === undefined ? {} : { firstCheckMs: options.updateFirstCheckMs }),
        });
        const admin = new ServerAdmin({
          serverDb,
          sessions,
          maintenance,
          updates,
          started: { ...settings, listen: options.listen ?? settings.listen },
          listenFixed: options.listen,
          startedAt: now(),
          dataSpace: () => (options.fileSystemSpace ?? fileSystemSpace)(paths.root),
          versions,
          processZone: processTimeZone(),
          canRestart: options.restartOnExit ?? process.env["CROMDB_RESTART_ON_EXIT"] === "1",
          restart: () => options.onRestart?.(),
          fetch: fetchFn,
          log,
        });
        peers = new Peers({
          driver,
          serverDb,
          identity,
          directory,
          deployment,
          directoryHandle: opened.handle,
          databases,
          bookmarks: marks,
          sessions,
          settings: () => admin.running,
          version: PACKAGE.version,
          levels,
          fetch: fetchFn,
          now,
          log,
        });
        const madePeers = peers;
        await madePeers.afterChange();
        if (!justJoined) await madePeers.holdWrites();
        const app = createApp({
          adminUi,
          trustProxy: settings.trustProxy,
          routes: ROUTES,
          services: {
            get settings() {
              return admin.running;
            },
            admin,
            backups: made,
            directory,
            deployment,
            peers: madePeers,
            databases,
            bookmarks: marks,
            sessions,
            loginStates,
            logoutReturns,
            oidc,
            cookies,
            secure,
            now,
            log,
            openapi,
          },
        });
        const madeMaintenance = maintenance;
        const madeUpdates = updates;
        return {
          directory,
          deployment,
          peers: madePeers,
          databases,
          sessions,
          loginStates,
          maintenance: madeMaintenance,
          backups: made,
          admin,
          app,
          start() {
            madeMaintenance.start();
            marks.start(databaseIds);
            if (options.syncTimer !== false) madePeers.start();
          },
          async stop() {
            madeUpdates.close();
            clearInterval(flushTimer);
            await madePeers.close();
            await madeMaintenance.stop();
            await made.settled();
            await marks.stop();
          },
          async flush() {
            try {
              await sessions.flush();
            } catch (error) {
              log(`Writing sessions at shutdown failed: ${error instanceof Error ? error.message : String(error)}`);
            }
            await marks.saveAll(databaseIds(), { backup: true });
          },
        } as Parts & { start(): void; flush(): Promise<void> };
      } catch (error) {
        updates?.close();
        clearInterval(flushTimer);
        await peers?.close();
        await maintenance?.stop();
        await backups?.settled();
        await bookmarks?.stop();
        throw error;
      }
    };

    let handler: (req: IncomingMessage, res: ServerResponse) => void;
    let joined: Promise<void>;
    if (serverDb.joining) {
      const madeJoiner = new Joiner({
        driver,
        serverDb,
        paths,
        settings,
        version: PACKAGE.version,
        levels,
        fetch: fetchFn,
        now,
        log,
        ...(options.joinPollMs === undefined ? {} : { pollMs: options.joinPollMs }),
      });
      joiner = madeJoiner;
      const stub = undefined as never;
      const services: Services = {
        settings,
        admin: stub,
        backups: stub,
        directory: stub,
        deployment: stub,
        peers: stub,
        databases: stub,
        bookmarks: stub,
        sessions: { use: () => undefined } as unknown as Sessions,
        loginStates: stub,
        logoutReturns: stub,
        oidc: stub,
        cookies,
        secure,
        now,
        log,
        openapi,
        joining: () => (joiner === undefined ? undefined : madeJoiner.view()),
      };
      handler = createApp({ adminUi, trustProxy: settings.trustProxy, routes: ROUTES, services, joining: true });
    } else {
      parts = await open(serverDb.identity);
      handler = parts.app;
    }

    if (settings.tls === null) {
      listener = createHttpServer((req, res) => handler(req, res));
    } else {
      watcher = new CertificateWatcher(settings.tls, log);
      const https = createHttpsServer({ ...watcher.initial() }, (req, res) => handler(req, res));
      watcher.start(https, options.certificateCheckMs ?? CERTIFICATE_CHECK_MS);
      listener = https;
    }
    const server = listener;
    server.keepAliveTimeout = KEEP_ALIVE_MS;
    server.headersTimeout = HEADERS_TIMEOUT_MS;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(listen.value.port, listen.value.host, () => {
        server.off("error", reject);
        resolve();
      });
    });
    const address = server.address() as AddressInfo;
    const scheme = settings.tls === null ? "http" : "https";
    const host = address.family === "IPv6" ? `[${address.address}]` : address.address;
    const url = `${scheme}://${host}:${address.port}`;

    const began = (made: Parts) => {
      (made as Parts & { start(): void }).start();
      const people = made.directory.index.size;
      const databases = made.databases.list().length;
      log(
        `${settings.serverName} is listening on ${url} (public URL ${settings.publicUrl}), fingerprint ${fingerprint(publicKey)}; ${people} ${people === 1 ? "person" : "people"}, ${databases} ${databases === 1 ? "database" : "databases"}`,
      );
    };
    let closing = false;
    if (parts !== undefined) {
      began(parts);
      joined = Promise.resolve();
    } else {
      const madeJoiner = joiner as Joiner;
      log(`${settings.serverName} is listening on ${url} (public URL ${settings.publicUrl}), fingerprint ${fingerprint(publicKey)}, and is waiting to join a deployment`);
      joined = (async () => {
        const identity = await madeJoiner.run();
        if (identity === undefined || closing) return;
        const made = await open(identity, true);
        if (closing) {
          await made.stop();
          return;
        }
        parts = made;
        joiner = undefined;
        handler = made.app;
        began(made);
      })();
      joined.catch((error: unknown) => log(`Finishing the join failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`));
    }

    const need = <T>(get: (made: Parts) => T): T => {
      if (parts === undefined) throw new Error("The server is waiting to join a deployment");
      return get(parts);
    };
    let closed: Promise<void> | undefined;
    return {
      url,
      port: address.port,
      paths,
      serverDb,
      get joining() {
        return parts === undefined;
      },
      joined,
      get joiner() {
        return joiner;
      },
      get directory() {
        return need((made) => made.directory);
      },
      get deployment() {
        return need((made) => made.deployment);
      },
      get peers() {
        return need((made) => made.peers);
      },
      get databases() {
        return need((made) => made.databases);
      },
      get sessions() {
        return need((made) => made.sessions);
      },
      get loginStates() {
        return need((made) => made.loginStates);
      },
      get maintenance() {
        return need((made) => made.maintenance);
      },
      get backups() {
        return need((made) => made.backups);
      },
      get admin() {
        return need((made) => made.admin);
      },
      checkCertificates: () => (watcher === undefined ? false : watcher.check(server as HttpsServer)),
      close() {
        closed ??= (async () => {
          closing = true;
          joiner?.stop();
          await joined.catch(() => undefined);
          watcher?.stop();
          await parts?.stop();
          await new Promise<void>((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections();
          });
          await (parts as (Parts & { flush(): Promise<void> }) | undefined)?.flush();
          await driver.shutdown();
        })();
        return closed;
      },
    };
  } catch (error) {
    joiner?.stop();
    watcher?.stop();
    await parts?.stop();
    listener?.close();
    await driver.shutdown();
    throw error;
  }
}
