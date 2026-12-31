// What the "When a server is lost" page says, from the servers and the
// catalog: the replicas on this server and who else holds each, the databases
// that are on one server only, and, for each other server, what it alone
// holds and what it is the home of. Pure, so it is tested on its own.

import type { Schemas } from "../../api/schema.ts";
import type { ServerEntry, View } from "./servers.ts";

export type CatalogEntry = Schemas["CatalogEntry"];

/** A replica on this server: the database, and the other servers that hold it. */
export interface HeldHere {
  readonly entry: CatalogEntry;
  readonly others: readonly { readonly serverId: string; readonly name: string }[];
}

/** The databases this server holds, each with the other servers that hold it. */
export function heldHere(view: View, catalog: readonly CatalogEntry[]): HeldHere[] {
  return catalog.filter((entry) => entry.here).map((entry) => ({ entry, others: entry.holders.filter((holder) => holder.serverId !== view.serverId) }));
}

/** The databases only one server holds: losing that server loses them, unless a backup of it survives. */
export function atRisk(catalog: readonly CatalogEntry[]): CatalogEntry[] {
  return catalog.filter((entry) => entry.holders.length === 1);
}

/** What losing one other server would mean: what only it holds, and what it is the home of. */
export interface Exposure {
  readonly server: ServerEntry;
  readonly onlyThere: readonly CatalogEntry[];
  readonly homeOf: readonly CatalogEntry[];
  readonly directoryHome: boolean;
}

/** For each other server still in the deployment, what losing it would mean. */
export function exposures(view: View, catalog: readonly CatalogEntry[]): Exposure[] {
  return view.servers
    .filter((server) => !server.self && server.removed === null)
    .map((server) => ({
      server,
      onlyThere: catalog.filter((entry) => entry.holders.length === 1 && entry.holders[0]?.serverId === server.serverId),
      homeOf: catalog.filter((entry) => entry.home.serverId === server.serverId),
      directoryHome: server.directoryHome,
    }));
}

/** Names in a sentence: "Sales", "Sales" and "Notes", "Sales", "Notes" and "Paging", or past most, "Sales", "Notes", "Paging" and 2 more. */
export function namesText(entries: readonly { readonly name: string }[], most = 4): string {
  const names = entries.map((entry) => `"${entry.name}"`);
  if (names.length > most) return `${names.slice(0, most - 1).join(", ")} and ${names.length - (most - 1)} more`;
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1] ?? ""}`;
}

/** What losing a server would lose and leave without a home, in a sentence; undefined when nothing. */
export function exposureText(exposure: Exposure): string | undefined {
  const parts: string[] = [];
  if (exposure.onlyThere.length > 0) parts.push(`only it holds ${namesText(exposure.onlyThere)}`);
  const homes = [...(exposure.directoryHome ? ["the directory"] : []), ...(exposure.homeOf.length > 0 ? [namesText(exposure.homeOf)] : [])];
  if (homes.length > 0) parts.push(`it is the home of ${homes.join(" and ")}`);
  if (parts.length === 0) return undefined;
  const text = parts.join("; ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}
