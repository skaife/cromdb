// What the tests on two origins share: each project's addresses, signing in
// from the app, and calls to the server made from a page as its scripts
// would (fetch with the session cookie), so Origin, CORS and the cookie are
// the browser's own.

import { expect, test as base, type Page } from "@playwright/test";
import { PEOPLE, type Person } from "../helpers.ts";
import { ORIGINS, type Origins } from "./addresses.ts";

export interface OriginsOptions {
  origins: Origins;
}

export const test = base.extend<OriginsOptions>({
  origins: [ORIGINS.http, { option: true }],
});

export { expect };

/** Signs in from the app at url (its first page), back there signed in. */
export async function signInFrom(page: Page, url: string, who: Person): Promise<void> {
  await page.goto(url);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("link", { name: PEOPLE[who] }).click();
  await expect(page.getByText(/^Signed in as /)).toBeVisible();
  await expect(page).toHaveURL(url);
}

/** Signs in on the server's own pages (its admin UI), for the server-admin routes. */
export async function signInOnServer(page: Page, server: string, who: Person): Promise<void> {
  await page.goto(`${server}/auth/login?returnTo=${encodeURIComponent("/")}`);
  await page.getByRole("link", { name: PEOPLE[who] }).click();
  await expect(page).toHaveURL((url) => url.origin === server);
}

export interface Answer<T> {
  status: number;
  body: T;
  etag: string | null;
  retryAfter: string | null;
}

/**
 * Calls the server at url from the page, with the session cookie, as a
 * script on the page would. Rejects when the browser hands over no answer
 * (the page's origin isn't listed). ETag and Retry-After are what the page
 * can read of them.
 */
export async function call<T = unknown>(page: Page, method: string, url: string, body?: unknown, ifMatch?: string): Promise<Answer<T>> {
  return page.evaluate(
    async ({ method, url, body, ifMatch }) => {
      const headers: Record<string, string> = {};
      if (body !== undefined) headers["content-type"] = "application/json";
      if (ifMatch !== undefined) headers["if-match"] = `"${ifMatch}"`;
      const response = await fetch(url, { method, headers, credentials: "include", ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const text = await response.text();
      return {
        status: response.status,
        body: (text === "" ? null : JSON.parse(text)) as never,
        etag: response.headers.get("etag")?.replace(/"/g, "") ?? null,
        retryAfter: response.headers.get("retry-after"),
      };
    },
    { method, url, body, ifMatch },
  );
}

/** Whether the browser hands the page an answer from url at all. */
export async function answered(page: Page, url: string): Promise<boolean> {
  return page.evaluate((url) => fetch(url, { credentials: "include" }).then(() => true, () => false), url);
}

/** Posts a form from the page, as the client's logout does; resolves once the page has gone where it leads. */
export async function postForm(page: Page, action: string): Promise<void> {
  await page.evaluate((action) => {
    const form = document.createElement("form");
    form.method = "post";
    form.action = action;
    document.body.append(form);
    form.submit();
  }, action);
}

/** The server's session cookie, as the browser keeps it for the server's address. */
export async function sessionCookie(page: Page, server: string): Promise<string | undefined> {
  const cookies = await page.context().cookies(server);
  return cookies.find((cookie) => /^(__Host-)?cromdb-session$/.test(cookie.name))?.value;
}

/** A new database of the person signed in on the page, that everyone signed in may read, write and add to. */
export async function addressBookAt(page: Page, server: string, name: string): Promise<string> {
  const made = await call<{ databaseId: string }>(page, "POST", `${server}/api/v0/databases`, { name });
  expect(made.status).toBe(201);
  const db = made.body.databaseId;
  const acl = await call<{ admins: string[]; creators: string[]; writers: string[]; readers: string[]; noAccess: string[] }>(page, "GET", `${server}/api/v0/databases/${db}/acl`);
  const saved = await call(page, "PUT", `${server}/api/v0/databases/${db}/acl`, {
    admins: acl.body.admins,
    noAccess: acl.body.noAccess,
    creators: [...acl.body.creators, "*"],
    writers: [...acl.body.writers, "*"],
    readers: [...acl.body.readers, "*"],
  }, acl.etag ?? "");
  expect(saved.status).toBe(200);
  return db;
}
