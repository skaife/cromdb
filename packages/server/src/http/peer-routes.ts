// The routes other servers call, under /api/v0/peer/: what a server joining
// may learn and ask (signed with its own key), a token for a link (signed),
// and, with a link's token, the sync calls. None takes a cookie or needs
// Origin; bodies may be up to 32 MB.

import type { JsonObject } from "@cromdb/driver";
import { PeerError, type PeerCaller } from "../peers/peers.js";
import { ApiError } from "./errors.js";
import type { Context, Reply, ResponseDoc, Route } from "./route.js";
import {
  ErrorBody,
  ExportRequest,
  JoinAccepted,
  JoinRequestBody,
  JoinStatus,
  JoinStatusRequest,
  LinkToken,
  PeerInfo,
  PeerStatus,
  PositionRequest,
  SyncApplied,
  SyncBatch,
  SyncHello,
  SyncPosition,
  TicketAnswer,
  TicketDelivery,
  TicketList,
  TicketReceived,
  TicketRequest,
  TokenRequest,
} from "./schemas.js";

const json = (description: string, schema: ResponseDoc["json"]): ResponseDoc => ({ description, json: schema });

/** Runs a handler, turning the peers' refusals into the API's errors. */
export async function peerErrors(work: () => Promise<Reply> | Reply): Promise<Reply> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof PeerError) throw new ApiError(error.code, error.message, error.details, error.retryAfter);
    throw error;
  }
}

function caller(context: Context): PeerCaller {
  if (context.peer === undefined) throw new Error("A peer route ran without a peer");
  return context.peer;
}

const databaseId = { databaseId: "The database to sync: the directory's databaseId" };
const syncRefused = json(
  'SYNC_REFUSED: the database refused (details.code: the engine\'s code, such as SYNC_MISMATCH, REWIND_DETECTED, STALE_REPLICA or READ_ONLY; or NO_HELLO when no hello came first on this link).',
  ErrorBody,
);
const unknownDatabase = json("NOT_FOUND: this server doesn't sync that database with other servers.", ErrorBody);

export const PEER_ROUTES: readonly Route[] = [
  {
    method: "get",
    path: "/api/v0/peer/info",
    operationId: "peerInfo",
    summary: "What a server asked to join may tell anyone: its name, address, key fingerprint, version and login provider.",
    tag: "server",
    auth: "none",
    responses: { 200: json("The server.", PeerInfo) },
    handler: (context) => {
      const { settings, peers } = context.services;
      return {
        status: 200,
        json: {
          serverId: peers.serverId,
          serverName: settings.serverName,
          publicUrl: settings.publicUrl,
          fingerprint: peers.fingerprint,
          version: peers.status().version,
          levels: peers.status().levels,
          issuer: settings.oidcIssuer,
          clientId: settings.oidcClientId,
        },
      };
    },
  },
  {
    method: "post",
    path: "/api/v0/peer/join",
    operationId: "peerJoin",
    summary:
      "A new server asks to join this server's deployment, signed with its own key. A server admin here approves or refuses it on the Servers page; the joining server asks how it stands with peerJoinStatus.",
    tag: "server",
    auth: "none",
    body: JoinRequestBody,
    responses: {
      202: json("Taken: it waits for a server admin, for 24 hours at most.", JoinAccepted),
      401: json("PEER_UNAUTHENTICATED: not signed with the key it carries, too far from this server's time, or sent before.", ErrorBody),
      409: json('JOIN_REFUSED: details.reason "issuer" (another login provider), "member" (already in the deployment), "removed" (removed from it, for good), or "level" (database levels that can\'t sync).', ErrorBody),
      429: json("RATE_LIMITED: too many join requests from this address in the last minute.", ErrorBody),
    },
    handler: (context) => peerErrors(async () => ({ status: 202, json: await context.services.peers.receiveJoin(context.body as never, context.address) })),
  },
  {
    method: "post",
    path: "/api/v0/peer/join/status",
    operationId: "peerJoinStatus",
    summary: "A joining server asks how its request stands, signed with its key. Once approved, the answer carries what it needs to join: keep it secret.",
    tag: "server",
    auth: "none",
    body: JoinStatusRequest,
    responses: {
      200: json("Pending, refused, or approved (with the approval).", JoinStatus),
      401: json("PEER_UNAUTHENTICATED: too far from this server's time, or sent before.", ErrorBody),
      404: json("NOT_FOUND: no such request here (it expired), or not signed by the server that made it.", ErrorBody),
    },
    handler: (context) => peerErrors(async () => ({ status: 200, json: await context.services.peers.joinStatus(context.body as never) })),
  },
  {
    method: "post",
    path: "/api/v0/peer/token",
    operationId: "peerToken",
    summary: "A server of the deployment asks for a token for a link it runs to this server, signed with its key. Replaces any token it had for that link.",
    tag: "server",
    auth: "none",
    body: TokenRequest,
    responses: {
      200: json("The link's token.", LinkToken),
      401: json("PEER_UNAUTHENTICATED: not signed by a server of this deployment, or for another server, or sent before. PEER_REVOKED: that server (or this one) was removed.", ErrorBody),
      409: json("LINK_EXISTS: this server runs a link to the asking server already (details.runner); one link per pair.", ErrorBody),
    },
    handler: (context) => peerErrors(async () => ({ status: 200, json: await context.services.peers.grantToken(context.body as never) })),
  },
  {
    method: "post",
    path: "/api/v0/peer/token/rotate",
    operationId: "peerRotateToken",
    summary: "A new token for the caller's link. The old one still works for 10 minutes.",
    tag: "server",
    auth: "peer",
    responses: { 200: json("The new token.", LinkToken) },
    handler: (context) => peerErrors(async () => ({ status: 200, json: await context.services.peers.rotateToken(caller(context)) })),
  },
  {
    method: "get",
    path: "/api/v0/peer/status",
    operationId: "peerStatus",
    summary: "This server's ID, deployment, version and database levels, for a server with a link to it.",
    tag: "server",
    auth: "peer",
    responses: { 200: json("This server.", PeerStatus) },
    handler: (context) => ({ status: 200, json: context.services.peers.status() }),
  },
  {
    method: "post",
    path: "/api/v0/peer/sync/{databaseId}/hello",
    operationId: "peerHello",
    summary: "Starts a sync round of one database: checks the caller's hello and answers with this server's.",
    tag: "server",
    auth: "peer",
    pathParams: databaseId,
    body: SyncHello,
    responses: { 200: json("This server's hello.", SyncHello), 404: unknownDatabase, 409: syncRefused },
    handler: (context) =>
      peerErrors(async () => ({
        status: 200,
        json: { hello: await context.services.peers.hello(caller(context), context.params["databaseId"] ?? "", (context.body as { hello: JsonObject }).hello) },
      })),
  },
  {
    method: "post",
    path: "/api/v0/peer/sync/{databaseId}/export",
    operationId: "peerExport",
    summary: "A batch of this server's changes since a position in its change log, at most limit documents, smaller if it would be over 32 MB.",
    tag: "server",
    auth: "peer",
    pathParams: databaseId,
    body: ExportRequest,
    responses: { 200: json("The batch.", SyncBatch), 404: unknownDatabase, 409: syncRefused },
    handler: (context) =>
      peerErrors(async () => {
        const { since, limit } = context.body as { since: number; limit: number };
        return { status: 200, json: { batch: await context.services.peers.exportFor(caller(context), context.params["databaseId"] ?? "", since, limit) } };
      }),
  },
  {
    method: "post",
    path: "/api/v0/peer/sync/{databaseId}/position",
    operationId: "peerPosition",
    summary: "How far into a replica's change log this server has applied: where the caller's next batch starts.",
    tag: "server",
    auth: "peer",
    pathParams: databaseId,
    body: PositionRequest,
    responses: { 200: json("The position.", SyncPosition), 404: unknownDatabase, 409: syncRefused },
    handler: (context) =>
      peerErrors(async () => ({
        status: 200,
        json: { since: await context.services.peers.position(caller(context), context.params["databaseId"] ?? "", (context.body as { sourceInstanceId: string }).sourceInstanceId) },
      })),
  },
  {
    method: "post",
    path: "/api/v0/peer/sync/{databaseId}/apply",
    operationId: "peerApply",
    summary: "Applies a batch of the caller's changes, in one transaction.",
    tag: "server",
    auth: "peer",
    pathParams: databaseId,
    body: SyncBatch,
    responses: { 200: json("What was applied.", SyncApplied), 404: unknownDatabase, 409: syncRefused },
    handler: (context) =>
      peerErrors(async () => ({ status: 200, json: await context.services.peers.apply(caller(context), context.params["databaseId"] ?? "", (context.body as { batch: JsonObject }).batch) })),
  },
  {
    method: "post",
    path: "/api/v0/peer/tickets/deliver",
    operationId: "peerDeliverTicket",
    summary: "The caller adds a database it holds to this server: this server makes its replica from the ticket.",
    tag: "server",
    auth: "peer",
    body: TicketDelivery,
    responses: {
      200: json("Made: this server holds the database now (with replaces: its replica joined the others, or a new one is in place).", TicketReceived),
      404: json("NOT_FOUND: the database isn't in this server's catalog yet.", ErrorBody),
      409: json("ALREADY_HELD: this server holds it already. NOT_ALLOWED: with replaces, a new replica this server didn't ask the caller for.", ErrorBody),
    },
    handler: (context) =>
      peerErrors(async () => {
        const { databaseId, ticket, replaces, hello } = context.body as { databaseId: string; ticket: JsonObject; replaces?: string; hello?: JsonObject };
        await context.services.peers.receiveTicket(caller(context), databaseId, ticket, replaces, hello);
        return { status: 200, json: { databaseId } };
      }),
  },
  {
    method: "get",
    path: "/api/v0/peer/tickets",
    operationId: "peerTickets",
    summary: "The tickets this server keeps for the caller, for databases added to it here, handed over once; and the new replicas this server asks of the caller.",
    tag: "server",
    auth: "peer",
    responses: { 200: json("The tickets.", TicketList) },
    handler: (context) =>
      peerErrors(async () => ({ status: 200, json: { tickets: await context.services.peers.ticketsFor(caller(context)), wanted: await context.services.peers.replicasWantedFrom(caller(context)) } })),
  },
  {
    method: "post",
    path: "/api/v0/peer/tickets/request",
    operationId: "peerRequestTicket",
    summary: "The caller asks for a ticket for a database this server holds, to add it to itself; or, with replaces, for its own replica to join the others again or be replaced: this server retires the identity it had first. This server's hello comes along, so the caller can tell whether its replica is too old to join.",
    tag: "server",
    auth: "peer",
    body: TicketRequest,
    responses: {
      200: json("The ticket: single use.", TicketAnswer),
      404: json("NOT_FOUND: this server doesn't hold it, or doesn't know the caller yet.", ErrorBody),
      409: json("ALREADY_HELD: the caller holds it already (without replaces). NOT_ALLOWED: replaces isn't the caller's replica, this server's own replica can't give one, or it is from an old file (details.oldFile: true) while a third server holds the database.", ErrorBody),
    },
    handler: (context) =>
      peerErrors(async () => {
        const { databaseId, replaces, anyway } = context.body as { databaseId: string; replaces?: string; anyway?: boolean };
        return { status: 200, json: await context.services.peers.requestTicket(caller(context), databaseId, replaces, anyway) };
      }),
  },
];
