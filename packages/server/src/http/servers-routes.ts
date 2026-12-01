// The Servers page's routes, for server admins: the servers of the deployment
// and the links between them, join requests, Sync now, linking, revoking,
// removing a server, and the directory's home. And the waiting screen of a
// server that is joining, which anyone may see.

import { fingerprint } from "../peers/keys.js";
import type { JoinRequest } from "../peers/peers.js";
import type { LinkRecord, ServerRecord } from "../directory/servers.js";
import { isPlainHttpOffMachine } from "../settings.js";
import { ApiError } from "./errors.js";
import { peerErrors } from "./peer-routes.js";
import type { Context, ResponseDoc, Route } from "./route.js";
import { ErrorBody, HomeMove, Joining, LinkRequest, LinkSync, ServerRemoved, ServersView } from "./schemas.js";

const json = (description: string, schema: ResponseDoc["json"]): ResponseDoc => ({ description, json: schema });

function actor(context: Context): string {
  if (context.person === undefined) throw new Error("A server-admin route ran without a person");
  return context.person.person.personId;
}

function linkJson(context: Context, link: LinkRecord) {
  const { peers } = context.services;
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
          },
    served: served === undefined ? null : { lastAt: served.lastAt, received: served.received },
  };
}

function serverJson(context: Context, server: ServerRecord) {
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
    servers: servers.map((server) => serverJson(context, server)),
    joinRequests: (await peers.pendingJoins()).map((request) => joinJson(context, request)),
    syncIntervalSeconds: settings.syncIntervalSeconds,
  };
}

const notFound = (what: string) => json(`NOT_FOUND: no such ${what}.`, ErrorBody);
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
        const { linkId: _l, peer: _p, ...sync } = status;
        return { status: 200, json: sync };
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
        const { linkId: _l, peer: _p, ...sync } = status;
        return { status: 200, json: sync };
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
        const { server, directoryHome } = await context.services.peers.removeServer(context.params["serverId"] ?? "", actor(context));
        return { status: 200, json: { server: serverJson(context, server), directoryHome } };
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
];
