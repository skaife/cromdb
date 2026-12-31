// The Servers page's routes, for server admins: the servers of the deployment
// and the links between them, join requests, Sync now, linking, revoking,
// removing a server, and the directory's home. And the waiting screen of a
// server that is joining, which anyone may see.

import { fingerprint } from "../peers/keys.js";
import type { JoinRequest, LinkStatus } from "../peers/peers.js";
import type { CatalogRecord, LinkRecord, ServerRecord } from "../directory/servers.js";
import { isPlainHttpOffMachine } from "../settings.js";
import { ApiError } from "./errors.js";
import { peerErrors } from "./peer-routes.js";
import type { Context, ResponseDoc, Route } from "./route.js";
import { AddDatabase, CatalogEntry, CatalogList, DatabaseAdded, ErrorBody, HomeMove, Joining, LinkRequest, LinkSync, NewReplicaMade, ServerRemoved, ServersView, TakeWrites, WritesTaken } from "./schemas.js";

const json = (description: string, schema: ResponseDoc["json"]): ResponseDoc => ({ description, json: schema });

function actor(context: Context): string {
  if (context.person === undefined) throw new Error("A server-admin route ran without a person");
  return context.person.person.personId;
}

function linkJson(context: Context, link: LinkRecord) {
  const { peers, deployment } = context.services;
  const run = link.runner === peers.serverId ? peers.runLinks().find((entry) => entry.linkId === link.linkId) : undefined;
  const sync = run === undefined ? undefined : peers.linkStatus(link.linkId);
  const served = link.peer === peers.serverId ? peers.servedStatus(link.linkId) : undefined;
  return {
    linkId: link.linkId,
    runner: link.runner,
    peer: link.peer,
    status: link.status,
    createdAt: link.createdAt,
    runHere: run !== undefined,
    plainHttp: run !== undefined && isPlainHttpOffMachine(run.peerUrl),
    sync:
      sync === undefined
        ? null
        : {
            lastAttemptAt: sync.lastAttemptAt,
            lastSuccessAt: sync.lastSuccessAt,
            reachable: sync.reachable,
            since: sync.since,
            error: sync.error,
            received: sync.received,
            sent: sync.sent,
            running: sync.running,
            databases: sync.databases.map((entry) => ({ ...entry, name: deployment.catalogEntry(entry.databaseId)?.name ?? entry.databaseId })),
            failures: sync.failures,
            nextAt: sync.nextAt,
          },
    served: served === undefined ? null : { lastAt: served.lastAt, received: served.received },
  };
}

async function serverJson(context: Context, server: ServerRecord) {
  const { peers, deployment } = context.services;
  const self = server.serverId === peers.serverId;
  const version = peers.status().version;
  const links = deployment
    .links()
    .filter((link) => (link.runner === peers.serverId && link.peer === server.serverId) || (link.peer === peers.serverId && link.runner === server.serverId))
    .map((link) => linkJson(context, link));
  return {
    serverId: server.serverId,
    name: server.name,
    publicUrl: server.publicUrl,
    fingerprint: fingerprint(server.publicKey),
    version: server.version,
    versionDiffers: server.version !== version,
    joinedAt: server.joinedAt,
    approvedBy: server.approvedBy,
    removed: server.removed,
    self,
    directoryHome: deployment.deployment?.home.home === server.serverId,
    links: self ? [] : links,
    daysLeft: self || server.removed !== null ? null : await peers.fewestDaysLeft(server.serverId),
  };
}

function joinJson(context: Context, request: JoinRequest) {
  return {
    requestId: request.requestId,
    serverId: request.serverId,
    name: request.name,
    publicUrl: request.publicUrl,
    address: request.address,
    version: request.version,
    versionDiffers: request.version !== context.services.peers.status().version,
    fingerprint: fingerprint(request.publicKey),
    receivedAt: request.receivedAt,
    expiresAt: request.expiresAt,
  };
}

async function serversView(context: Context) {
  const { peers, deployment, settings } = context.services;
  const { record, state } = peers.directoryHome();
  const servers = deployment.servers().sort((a, b) => (a.serverId === peers.serverId ? -1 : b.serverId === peers.serverId ? 1 : a.name.localeCompare(b.name) || (a.serverId < b.serverId ? -1 : 1)));
  return {
    serverId: peers.serverId,
    fingerprint: peers.fingerprint,
    removed: deployment.self?.removed != null,
    directoryHome:
      record === undefined || state === undefined
        ? null
        : {
            home: record.home,
            generation: record.generation,
            kind: record.kind,
            at: record.at,
            state: state.kind,
            waitingFor: state.kind === "pending" ? [...state.waitingFor] : [],
            homeRemoved: deployment.server(record.home)?.removed != null,
          },
    servers: await Promise.all(servers.map((server) => serverJson(context, server))),
    joinRequests: (await peers.pendingJoins()).map((request) => joinJson(context, request)),
    syncIntervalSeconds: settings.syncIntervalSeconds,
    writesHeld: peers.heldWrites(),
  };
}

function syncJson(context: Context, status: LinkStatus) {
  const { linkId: _l, peer: _p, databases, ...sync } = status;
  return { ...sync, databases: databases.map((entry) => ({ ...entry, name: context.services.deployment.catalogEntry(entry.databaseId)?.name ?? entry.databaseId })) };
}

function catalogJson(context: Context, entry: CatalogRecord) {
  const { peers, deployment } = context.services;
  return {
    databaseId: entry.databaseId,
    name: entry.name,
    createdAt: entry.createdAt,
    createdBy: entry.createdBy,
    here: context.services.databases.get(entry.databaseId)?.status === "open",
    home: peers.homeView(entry.databaseId),
    holders: deployment.holders(entry.databaseId).map((server) => ({ serverId: server.serverId, name: server.name, publicUrl: server.publicUrl, instanceId: server.holds[entry.databaseId] as string })),
  };
}

function catalogEntry(context: Context): CatalogRecord {
  const id = context.params["catalogId"] ?? "";
  const entry = context.services.deployment.catalogEntry(id);
  if (entry === undefined) throw new ApiError("NOT_FOUND", `There is no database ${id} in the deployment`);
  return entry;
}

const notFound = (what: string) => json(`NOT_FOUND: no such ${what}.`, ErrorBody);
const catalogId = { catalogId: "The database's ID" };
const serverId = { serverId: "The server's ID" };

export const SERVERS_ROUTES: readonly Route[] = [
  {
    method: "get",
    path: "/api/v0/server/joining",
    operationId: "getJoining",
    summary: "While this server waits to join a deployment: what its waiting screen shows (names, addresses and key fingerprints). Anyone may see it.",
    tag: "server",
    auth: "none",
    responses: { 200: json("The join under way.", Joining), 404: json("NOT_FOUND: this server isn't joining a deployment.", ErrorBody) },
    handler: (context) => {
      const view = context.services.joining?.();
      if (view === undefined) throw new ApiError("NOT_FOUND", "This server isn't joining a deployment");
      return { status: 200, json: view };
    },
  },
  {
    method: "get",
    path: "/api/v0/server/servers",
    operationId: "listServers",
    summary: "The servers of the deployment, the links between this server and each, how its rounds went, join requests waiting, and the directory's home.",
    tag: "administration",
    auth: "serverAdmin",
    responses: { 200: json("The servers.", ServersView) },
    handler: async (context) => ({ status: 200, json: await serversView(context) }),
  },
  {
    method: "post",
    path: "/api/v0/server/writes/take",
    operationId: "takeWrites",
    summary:
      "Takes changes at once, before this server has synced with another server that holds the database (or the directory) since it started: one, or all when databaseId is left out. If this server's replica went back (it was restored or copied), its changes may then write over what the others have. Logged with who.",
    tag: "administration",
    auth: "serverAdmin",
    body: TakeWrites,
    responses: { 200: json("What no longer waits.", WritesTaken), 404: notFound("database whose changes wait") },
    handler: (context) =>
      peerErrors(async () => {
        const { databaseId } = context.body as { databaseId?: string };
        return { status: 200, json: { released: await context.services.peers.takeWrites(databaseId, actor(context)) } };
      }),
  },
  {
    method: "post",
    path: "/api/v0/server/join-requests/{requestId}/approve",
    operationId: "approveJoin",
    summary:
      "Approves a join request, after comparing its fingerprint with the one the joining server shows: it gets its record in the directory, a replica of the directory, and a link to this server.",
    tag: "administration",
    auth: "serverAdmin",
    pathParams: { requestId: "The request's ID" },
    responses: {
      200: json("Approved; the servers, as listServers gives them.", ServersView),
      404: notFound("join request waiting"),
      409: json("JOIN_REFUSED: that server is in the deployment already, or was removed. SERVER_REMOVED: this server was removed.", ErrorBody),
    },
    handler: (context) =>
      peerErrors(async () => {
        await context.services.peers.approveJoin(context.params["requestId"] ?? "", actor(context));
        return { status: 200, json: await serversView(context) };
      }),
  },
  {
    method: "post",
    path: "/api/v0/server/join-requests/{requestId}/refuse",
    operationId: "refuseJoin",
    summary: "Refuses a join request. The joining server stops asking and says it was refused.",
    tag: "administration",
    auth: "serverAdmin",
    pathParams: { requestId: "The request's ID" },
    responses: { 200: json("Refused; the servers, as listServers gives them.", ServersView), 404: notFound("join request waiting") },
    handler: (context) =>
      peerErrors(async () => {
        await context.services.peers.refuseJoin(context.params["requestId"] ?? "", actor(context));
        return { status: 200, json: await serversView(context) };
      }),
  },
  {
    method: "post",
    path: "/api/v0/server/servers/{serverId}/sync",
    operationId: "syncNow",
    summary: "Runs a sync round now with a server this server runs a link to, and answers when it is done.",
    tag: "administration",
    auth: "serverAdmin",
    pathParams: serverId,
    responses: {
      200: json("How the round went (it may have failed: see error).", LinkSync),
      409: json('NOT_RUNNER: this server doesn\'t run a link to that server (details.runner: that server runs it, so use Sync now there).', ErrorBody),
    },
    handler: (context) =>
      peerErrors(async () => {
        const status = await context.services.peers.syncNow(context.params["serverId"] ?? "");
        return { status: 200, json: syncJson(context, status) };
      }),
  },
  {
    method: "post",
    path: "/api/v0/server/servers/{serverId}/link",
    operationId: "linkServer",
    summary:
      "Sets up a link run by this server to another server of the deployment (or sets it up again after a revocation): asks it for a token, signed with this server's key, then runs a first round. address, if given, is where to call it instead of its public URL.",
    tag: "administration",
    auth: "serverAdmin",
    pathParams: serverId,
    body: LinkRequest,
    responses: {
      200: json("Linked; how the first round went.", LinkSync),
      404: notFound("server"),
      409: json("SERVER_REMOVED: that server was removed. NOT_ALLOWED: it is this server. LINK_EXISTS: that server runs a link to this one already (details.runner); one link per pair.", ErrorBody),
      502: json("PEER_UNREACHABLE: the other server can't be reached. PEER_FAILED: it refused (details.code), or a proxy did (details.failure \"tooLarge\").", ErrorBody),
    },
    handler: (context) =>
      peerErrors(async () => {
        const address = (context.body as { address?: string }).address;
        const status = await context.services.peers.linkTo(context.params["serverId"] ?? "", address?.trim().replace(/\/+$/, ""), actor(context));
        return { status: 200, json: syncJson(context, status) };
      }),
  },
  {
    method: "post",
    path: "/api/v0/server/links/{linkId}/revoke",
    operationId: "revokeLink",
    summary: "Revokes a link another server runs to this one: its next call is refused (PEER_REVOKED) until it links again.",
    tag: "administration",
    auth: "serverAdmin",
    pathParams: { linkId: "The link's ID" },
    responses: { 200: json("Revoked; the servers, as listServers gives them.", ServersView), 404: notFound("link to this server") },
    handler: (context) =>
      peerErrors(async () => {
        await context.services.peers.revoke(context.params["linkId"] ?? "", actor(context));
        return { status: 200, json: await serversView(context) };
      }),
  },
  {
    method: "post",
    path: "/api/v0/server/servers/{serverId}/remove",
    operationId: "removeServer",
    summary:
      "Removes a server from the deployment, for good: its links are revoked on every server, its replica of the directory is retired, and it can never join again (a rebuilt machine joins as a new server). Says whether it was the directory's home, so this server may take that over.",
    tag: "administration",
    auth: "serverAdmin",
    pathParams: serverId,
    responses: {
      200: json("Removed.", ServerRemoved),
      404: notFound("server"),
      409: json("NOT_ALLOWED: it is this server (remove it from another). SERVER_REMOVED: this server was removed.", ErrorBody),
    },
    handler: (context) =>
      peerErrors(async () => {
        const { server, directoryHome, databases } = await context.services.peers.removeServer(context.params["serverId"] ?? "", actor(context));
        return { status: 200, json: { server: await serverJson(context, server), directoryHome, databases: databases.map((entry) => ({ ...entry, holders: [...entry.holders] })) } };
      }),
  },
  {
    method: "post",
    path: "/api/v0/server/directory-home/move",
    operationId: "moveDirectoryHome",
    summary: "Moves the directory's home to another server. Only on the home, which stops its housekeeping at once; the other becomes the home when the change reaches it.",
    tag: "administration",
    auth: "serverAdmin",
    body: HomeMove,
    responses: {
      200: json("Moved; the servers, as listServers gives them.", ServersView),
      404: notFound("server"),
      409: json("NOT_HOME: this server isn't the directory's home. SERVER_REMOVED: that server was removed. NOT_ALLOWED: it is this server.", ErrorBody),
    },
    handler: (context) =>
      peerErrors(async () => {
        await context.services.peers.moveDirectoryHome((context.body as { serverId: string }).serverId, actor(context));
        return { status: 200, json: await serversView(context) };
      }),
  },
  {
    method: "post",
    path: "/api/v0/server/directory-home/take-over",
    operationId: "takeOverDirectoryHome",
    summary:
      "Makes this server the directory's home, only after the home's server was removed. It is pending until every other server has acknowledged it; if another server took it over at the same time, one of the two wins on every server.",
    tag: "administration",
    auth: "serverAdmin",
    responses: {
      200: json("Taken over, pending; the servers, as listServers gives them.", ServersView),
      409: json("HOME_NOT_REMOVED: the home's server wasn't removed. NOT_ALLOWED: this server is the home already. SERVER_REMOVED: this server was removed.", ErrorBody),
    },
    handler: (context) =>
      peerErrors(async () => {
        await context.services.peers.takeOverDirectoryHome(actor(context));
        return { status: 200, json: await serversView(context) };
      }),
  },
  {
    method: "post",
    path: "/api/v0/server/directory-home/confirm",
    operationId: "confirmDirectoryHome",
    summary:
      "Ends a pending takeover's wait at once, without the servers it still waits for: a server admin's override, logged. If one of them took the home over too and can't be reached, both may edit until they sync.",
    tag: "administration",
    auth: "serverAdmin",
    responses: {
      200: json("This server is the directory's home; the servers, as listServers gives them.", ServersView),
      409: json("NOT_ALLOWED: this server isn't waiting to become the directory's home.", ErrorBody),
    },
    handler: (context) =>
      peerErrors(async () => {
        await context.services.peers.confirmDirectoryHomeNow(actor(context));
        return { status: 200, json: await serversView(context) };
      }),
  },
  {
    method: "get",
    path: "/api/v0/server/databases",
    operationId: "listCatalog",
    summary: "Every database of the deployment, from the catalog: whether this server holds it, its home, and the servers that hold it.",
    tag: "administration",
    auth: "serverAdmin",
    responses: { 200: json("The catalog, by name.", CatalogList) },
    handler: (context) => ({
      status: 200,
      json: {
        databases: context.services.deployment
          .catalog()
          .filter((entry) => context.services.peers.homeView(entry.databaseId) !== undefined)
          .sort((a, b) => a.name.localeCompare(b.name) || (a.databaseId < b.databaseId ? -1 : 1))
          .map((entry) => catalogJson(context, entry)),
      },
    }),
  },
  {
    method: "post",
    path: "/api/v0/server/databases/{catalogId}/add",
    operationId: "addDatabaseToServer",
    summary:
      "Adds a database this server holds to another server: a ticket for its replica, sent at once over a link this server runs to it, or kept until that server's next round over its link to this one. LINK_NEEDED when neither runs a link to the other.",
    tag: "administration",
    auth: "serverAdmin",
    pathParams: catalogId,
    body: AddDatabase,
    responses: {
      200: json("Added: delivered, or waiting for that server to collect it.", DatabaseAdded),
      404: notFound("database held here, or server"),
      409: json("LINK_NEEDED: no link between the two servers (details.serverId); link them, then add. ALREADY_HELD: it holds the database already. SERVER_REMOVED: it was removed.", ErrorBody),
      502: json("PEER_UNREACHABLE or PEER_FAILED: the ticket couldn't be delivered.", ErrorBody),
    },
    handler: (context) =>
      peerErrors(async () => {
        const entry = catalogEntry(context);
        const delivery = await context.services.peers.addToServer(entry.databaseId, (context.body as { serverId: string }).serverId, actor(context));
        return { status: 200, json: { delivery } };
      }),
  },
  {
    method: "post",
    path: "/api/v0/server/databases/{catalogId}/add-here",
    operationId: "addDatabaseHere",
    summary: "Adds a database other servers hold to this one: asks a holder this server runs a link to for a ticket, makes the replica, and syncs it.",
    tag: "administration",
    auth: "serverAdmin",
    pathParams: catalogId,
    responses: {
      200: json("Added; the database as the catalog shows it.", CatalogEntry),
      404: notFound("database in the deployment"),
      409: json("LINK_NEEDED: this server runs no link to a server that holds it (details.serverId: one that does). ALREADY_HELD: it is here already.", ErrorBody),
      502: json("PEER_UNREACHABLE or PEER_FAILED: the holder couldn't be asked.", ErrorBody),
    },
    handler: (context) =>
      peerErrors(async () => {
        const entry = catalogEntry(context);
        await context.services.peers.addHere(entry.databaseId, actor(context));
        return { status: 200, json: catalogJson(context, entry) };
      }),
  },
  {
    method: "post",
    path: "/api/v0/server/databases/{catalogId}/new-replica",
    operationId: "getNewReplica",
    summary:
      "Brings this server's replica of a database up to date with a ticket from another server that holds it: for one that is stale, went back, or is from an old file. The replica joins the others with all it holds: its changes go out, and what it missed comes in. One that can't (it was away longer than deletions are kept, or was written to after it went back before anyone noticed, or is a backup) is replaced with an empty replica that fills with what the others hold, and its file is kept aside for 30 days, to recover from (replaced). Over a link this server runs it is done at once; when only other servers run links to this one, in the next round of one of them.",
    tag: "administration",
    auth: "serverAdmin",
    pathParams: catalogId,
    responses: {
      200: json("Made, or asked for.", NewReplicaMade),
      404: notFound("database held here"),
      409: json("NOT_ALLOWED: no other server holds it (restore it from a backup instead), or the other server refused. LINK_NEEDED: no link between this server and one that holds it (details.serverId).", ErrorBody),
      502: json("PEER_UNREACHABLE: the server asked can't be reached. PEER_FAILED: it answered with an error.", ErrorBody),
    },
    handler: (context) =>
      peerErrors(async () => {
        const entry = catalogEntry(context);
        return { status: 200, json: await context.services.peers.newReplica(entry.databaseId, actor(context)) };
      }),
  },
  {
    method: "post",
    path: "/api/v0/server/databases/{catalogId}/remove",
    operationId: "removeDatabaseFromServer",
    summary:
      "Removes a database from another server that holds it: its replica is retired here, and that server takes the database off (its file kept 30 days) once the retirement reaches it. A server's own replica is removed from another holder.",
    tag: "administration",
    auth: "serverAdmin",
    pathParams: catalogId,
    body: AddDatabase,
    responses: {
      200: json("Removed; the database as the catalog shows it.", CatalogEntry),
      404: notFound("database held here, or server holding it"),
      409: json("NOT_ALLOWED: it is this server (remove it from another holder), it is the database's home (details.home; move the home first), or the database refused (details.code).", ErrorBody),
    },
    handler: (context) =>
      peerErrors(async () => {
        const entry = catalogEntry(context);
        await context.services.peers.removeFromServer(entry.databaseId, (context.body as { serverId: string }).serverId, actor(context));
        return { status: 200, json: catalogJson(context, entry) };
      }),
  },
  {
    method: "post",
    path: "/api/v0/server/databases/{catalogId}/home/move",
    operationId: "moveDatabaseHome",
    summary: "Moves a database's home to another server that holds it. Only on the home, which stops changing its access lists and name at once.",
    tag: "administration",
    auth: "serverAdmin",
    pathParams: catalogId,
    body: HomeMove,
    responses: {
      200: json("Moved; the database as the catalog shows it.", CatalogEntry),
      404: notFound("database or server"),
      409: json("NOT_HOME: this server isn't its home. NOT_ALLOWED: that server doesn't hold it, or is this one. SERVER_REMOVED: it was removed.", ErrorBody),
    },
    handler: (context) =>
      peerErrors(async () => {
        const entry = catalogEntry(context);
        await context.services.peers.moveHome(entry.databaseId, (context.body as { serverId: string }).serverId, actor(context));
        return { status: 200, json: catalogJson(context, entry) };
      }),
  },
  {
    method: "post",
    path: "/api/v0/server/databases/{catalogId}/home/take-over",
    operationId: "takeOverDatabaseHome",
    summary:
      "Makes this server a database's home, only after its home's server was removed, and only on a server that holds it. Pending until every other server that holds it acknowledges it; of two takeovers at once, the earlier wins on every server.",
    tag: "administration",
    auth: "serverAdmin",
    pathParams: catalogId,
    responses: {
      200: json("Taken over, pending; the database as the catalog shows it.", CatalogEntry),
      404: notFound("database"),
      409: json("HOME_NOT_REMOVED: its home's server wasn't removed. NOT_ALLOWED: this server is its home already, or doesn't hold it. SERVER_REMOVED: this server was removed.", ErrorBody),
    },
    handler: (context) =>
      peerErrors(async () => {
        const entry = catalogEntry(context);
        await context.services.peers.takeOverHome(entry.databaseId, actor(context));
        return { status: 200, json: catalogJson(context, entry) };
      }),
  },
  {
    method: "post",
    path: "/api/v0/server/databases/{catalogId}/home/confirm",
    operationId: "confirmDatabaseHome",
    summary: "Ends a pending takeover of a database's home at once, without the servers it still waits for: a server admin's override, logged.",
    tag: "administration",
    auth: "serverAdmin",
    pathParams: catalogId,
    responses: {
      200: json("This server is the home; the database as the catalog shows it.", CatalogEntry),
      404: notFound("database"),
      409: json("NOT_ALLOWED: this server isn't waiting to become its home.", ErrorBody),
    },
    handler: (context) =>
      peerErrors(async () => {
        const entry = catalogEntry(context);
        await context.services.peers.confirmHomeNow(entry.databaseId, actor(context));
        return { status: 200, json: catalogJson(context, entry) };
      }),
  },
];
