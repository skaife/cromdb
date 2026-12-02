// What the Servers page says about each server, its links and the
// directory's home, in words. Pure, so it is tested on its own.

import type { Schemas } from "../../api/schema.ts";
import { formatMoment } from "../../app/format.ts";

export type View = Schemas["ServersView"];
export type ServerEntry = Schemas["ServerEntry"];
export type ServerLink = Schemas["ServerLink"];
export type Home = Schemas["DirectoryHome"];

export type Tone = "green" | "amber" | "red" | "grey" | "blue";

export interface StatusText {
  readonly label: string;
  readonly tone: Tone;
  /** A sentence more, when there is one. */
  readonly detail?: string;
}

/** A server's name by ID, or the ID when it isn't known. */
export function nameOf(view: View, serverId: string): string {
  return view.servers.find((server) => server.serverId === serverId)?.name ?? serverId;
}

/** The link this server runs to that one, if any. */
export function runLink(server: ServerEntry): ServerLink | undefined {
  return server.links.find((link) => link.runHere);
}

/** The link that server runs to this one, if any. */
export function incomingLink(server: ServerEntry): ServerLink | undefined {
  return server.links.find((link) => !link.runHere);
}

/** How this server stands with another: the badge in the Status column. */
export function serverStatus(view: View, server: ServerEntry, now: Date = new Date()): StatusText {
  if (server.self) return view.removed ? { label: "Removed", tone: "red", detail: "This server was removed from the deployment: it no longer syncs." } : { label: "This server", tone: "blue" };
  if (server.removed !== null) return { label: "Removed", tone: "grey", detail: `Removed ${formatMoment(server.removed.at, now)} on ${nameOf(view, server.removed.on)}.` };
  const run = runLink(server);
  if (run !== undefined && run.status === "active") {
    const sync = run.sync;
    if (sync === null || sync.reachable === null) return { label: "Not synced yet", tone: "grey" };
    if (sync.error !== null) {
      if (sync.error.failure === "revoked") return { label: `Refused by ${server.name}`, tone: "red", detail: `${sync.error.message} Link again to ask it for a new token.` };
      if (sync.error.failure === "unreachable") {
        return { label: "Not reachable", tone: "red", detail: `${sync.since === null ? "" : `Since ${formatMoment(sync.since, now)}. `}${sync.error.message}` };
      }
      return { label: "Sync failed", tone: "amber", detail: sync.error.message };
    }
    const failed = sync.databases.filter((database) => database.error !== null);
    if (failed.length > 0) {
      return { label: "Reachable", tone: "green", detail: failed.map((database) => `"${database.name}" didn't sync: ${database.error?.message ?? ""}`).join(" ") };
    }
    return { label: "Reachable", tone: "green" };
  }
  const incoming = incomingLink(server);
  if (incoming !== undefined && incoming.status === "active") return { label: `Run by ${server.name}`, tone: "grey", detail: `${server.name} runs the link to this server: Sync now is on its Servers page.` };
  if (incoming !== undefined && incoming.status === "revoked") return { label: "Link revoked", tone: "amber", detail: `This server revoked ${server.name}'s link. It syncs again once it links again.` };
  return { label: "No link", tone: "grey", detail: "The two sync only through other servers. Link to it to sync directly." };
}

/**
 * The last round over the link between this server and that one, for the
 * Last sync column: this server's own round when it runs the link, else
 * when that server last called this one, with the changes that came in.
 */
export function lastSyncText(server: ServerEntry, now: Date = new Date()): string {
  const sync = runLink(server)?.sync;
  if (sync === null || sync === undefined) {
    const served = incomingLink(server)?.served;
    if (served === null || served === undefined) return "";
    return `${formatMoment(served.lastAt, now)}, by ${server.name}${served.received > 0 ? `, ${served.received} in` : ""}`;
  }
  if (sync.running) return "Syncing…";
  if (sync.lastSuccessAt === null) return "Never";
  const moved = sync.received + sync.sent;
  return `${formatMoment(sync.lastSuccessAt, now)}${moved > 0 ? `, ${sync.received} in, ${sync.sent} out` : ""}`;
}

/** A different version is worth a word: upgrades are encouraged, never forced. */
export function versionNote(view: View, server: ServerEntry): string | undefined {
  if (!server.versionDiffers || server.removed !== null) return undefined;
  const own = view.servers.find((entry) => entry.self)?.version ?? "";
  return `Runs ${server.version}; this server runs ${own}. Servers sync across versions while their database levels match, but upgrade them all when you can.`;
}

/** What the directory's home is doing, for the banner above the table, or undefined when there is nothing to say. */
export function homeBanner(view: View): { readonly tone: "warning" | "danger"; readonly text: string; readonly action?: "takeOver" | "confirm" } | undefined {
  const home = view.directoryHome;
  if (home === null || view.removed) return undefined;
  const name = nameOf(view, home.home);
  switch (home.state) {
    case "home":
      return undefined;
    case "pending":
      return {
        tone: "warning",
        text: `This server took over the directory's home. It does the directory's housekeeping once every other server has acknowledged that; still waiting for ${home.waitingFor.map((id) => nameOf(view, id)).join(", ")}.`,
        action: "confirm",
      };
    case "lost":
      return { tone: "warning", text: `${name} became the directory's home instead of this server, which took it over at the same time.` };
    case "elsewhere":
      return home.homeRemoved
        ? {
            tone: "danger",
            text: `The directory's home, ${name}, was removed. Resolving the directory's conflicts and merging two invitations of one email wait until another server becomes its home.`,
            action: "takeOver",
          }
        : undefined;
  }
}
