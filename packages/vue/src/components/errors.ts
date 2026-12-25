// What the components say for an error. The server's own message is shown
// as it is, except for two: no answer at all (NETWORK), where the browser's
// words would show ("Failed to fetch"), and a change refused for access
// (403), where the engine's message names IDs. The composables' error keeps
// the error itself, for the app's developers.

import type { Texts } from "./context.js";

const codeOf = (error: Error): string | undefined => ("code" in error && typeof error.code === "string" ? error.code : undefined);
const statusOf = (error: Error): number | undefined => ("status" in error && typeof error.status === "number" ? error.status : undefined);

/** The server couldn't be reached: no answer came. */
export function unreachable(error: Error | null): boolean {
  return error !== null && codeOf(error) === "NETWORK";
}

/**
 * The text a component shows for error. refused: what the error refused (a
 * change: a save or a resolution; or a delete), so a 403 says the person may
 * not do it. texts fills in {thing}: the callers pass a form's, a list's, a
 * table's or the resolver's.
 */
export function errorText(error: Error | null, texts: Texts, refused?: "change" | "delete"): string | null {
  if (error === null) return null;
  if (unreachable(error)) return texts("error.unreachable");
  if (refused !== undefined && statusOf(error) === 403) return refused === "delete" ? texts("error.notAllowedDelete") : texts("error.notAllowed");
  return error.message;
}
