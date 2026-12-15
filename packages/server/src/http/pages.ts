// The bare pages the server makes itself: the login refusals, and the page
// shown when the admin UI isn't built. No script, no style.

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function page(title: string, body: string): string {
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(title)}</title>`,
    "</head>",
    "<body>",
    body,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

export type LoginOutcome = "invalid" | "unverified" | "not-invited" | "disabled" | "unavailable" | "sync-pending";

const MESSAGES: Readonly<Record<LoginOutcome, string>> = {
  invalid: "The login expired or was not valid. Please try again.",
  unverified: "Your email address is not verified with the login service, so you can't log in here yet.",
  "not-invited": "You have not been invited to this server. Ask a server admin for an invitation.",
  disabled: "Your account on this server is disabled.",
  unavailable: "The login service can't be reached right now. Please try again later.",
  "sync-pending": "This server has just started and is waiting to sync with the other servers before it lets anyone log in for the first time. Please try again in a minute.",
};

export const OUTCOME_STATUS: Readonly<Record<LoginOutcome, number>> = {
  invalid: 400,
  unverified: 403,
  "not-invited": 403,
  disabled: 403,
  unavailable: 502,
  "sync-pending": 409,
};

/**
 * One sentence for a login that didn't end in a session. Details are in the
 * server log only. returnTo is where the login was to go back to, already
 * checked (safeReturnTo): an app on another address gets a link back to it.
 */
export function loginRefusedPage(serverName: string, outcome: LoginOutcome, returnTo = "/"): string {
  const toApp = !returnTo.startsWith("/");
  const again = outcome === "invalid" || outcome === "unavailable" || outcome === "sync-pending";
  const links = [
    again ? `<a href="/auth/login?returnTo=${toApp ? escapeHtml(encodeURIComponent(returnTo)) : "%2F"}">Log in</a>` : undefined,
    toApp ? `<a href="${escapeHtml(returnTo)}">Back to the app</a>` : again ? undefined : '<a href="/">Home</a>',
  ].filter((link) => link !== undefined);
  return page(`${serverName}: not logged in`, `<p>${escapeHtml(MESSAGES[outcome])}</p>\n<p>${links.join(" ")}</p>`);
}
