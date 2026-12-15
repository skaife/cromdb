// What the browser tests share: signing in through the fake provider's page,
// a database of addresses everyone signed in may edit, documents made
// directly through the API (from the signed-in page, so Origin and the
// cookie are the browser's own), and screenshots when asked.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type Browser, type BrowserContext, type Page, type TestInfo } from "@playwright/test";

export const PEOPLE = {
  ada: "Ada Admin (ada@example.com)",
  bob: "Bob Baker (bob@example.com)",
} as const;

export type Person = keyof typeof PEOPLE;

/** Picks the person on the fake provider's page, after the app sent the browser there. */
export async function pickPerson(page: Page, who: Person): Promise<void> {
  await page.getByRole("link", { name: PEOPLE[who] }).click();
  await expect(page.getByText(/^Signed in as /)).toBeVisible();
}

/** Signs in from the app's first page, then goes to path. */
export async function signIn(page: Page, who: Person, path = "/"): Promise<void> {
  await page.goto(path);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await pickPerson(page, who);
  await expect(page).toHaveURL((url) => url.pathname === path);
}

/** A browser context of its own, signed in. */
export async function personIn(browser: Browser, who: Person, path = "/"): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page, who, path);
  return { context, page };
}

/** Calls the API from the page, as the person signed in there. */
export async function api<T = unknown>(page: Page, method: string, path: string, body?: unknown, ifMatch?: string): Promise<{ status: number; body: T; etag: string | null }> {
  return page.evaluate(
    async ({ method, path, body, ifMatch }) => {
      const headers: Record<string, string> = {};
      if (body !== undefined) headers["content-type"] = "application/json";
      if (ifMatch !== undefined) headers["if-match"] = `"${ifMatch}"`;
      const response = await fetch(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const text = await response.text();
      return { status: response.status, body: (text === "" ? null : JSON.parse(text)) as never, etag: response.headers.get("etag")?.replace(/"/g, "") ?? null };
    },
    { method, path, body, ifMatch },
  );
}

/** A new database (Ada's, on her page) that everyone signed in may read, write and add to. */
export async function addressBook(adaPage: Page, name: string): Promise<string> {
  const made = await api<{ databaseId: string }>(adaPage, "POST", "/api/v0/databases", { name });
  expect(made.status).toBe(201);
  const db = made.body.databaseId;
  const acl = await api<{ admins: string[]; creators: string[]; writers: string[]; readers: string[]; noAccess: string[] }>(adaPage, "GET", `/api/v0/databases/${db}/acl`);
  const lists = acl.body;
  const saved = await api(adaPage, "PUT", `/api/v0/databases/${db}/acl`, {
    admins: lists.admins,
    creators: [...lists.creators, "*"],
    writers: [...lists.writers, "*"],
    readers: [...lists.readers, "*"],
    noAccess: lists.noAccess,
  }, acl.etag ?? "");
  expect(saved.status).toBe(200);
  return db;
}

export interface Address {
  city: string;
  zip: string;
  notes: string;
}

export interface Made {
  id: string;
  version: string;
}

/** Makes an address through the API. */
export async function makeAddress(page: Page, db: string, content: Address, parentId?: string): Promise<Made> {
  const made = await api<Made>(page, "POST", `/api/v0/databases/${db}/documents`, { content, ...(parentId === undefined ? {} : { parentId }) });
  expect(made.status).toBe(201);
  return made.body;
}

/** Saves an address through the API, over whatever version it has now. */
export async function saveAddress(page: Page, db: string, id: string, change: Partial<Address>): Promise<void> {
  const current = await api<{ content: Address; version: string }>(page, "GET", `/api/v0/databases/${db}/documents/${id}`);
  expect(current.status).toBe(200);
  const saved = await api(page, "PUT", `/api/v0/databases/${db}/documents/${id}`, { content: { ...current.body.content, ...change } }, current.body.version);
  expect(saved.status).toBe(200);
}

/** Deletes an address through the API. */
export async function deleteAddress(page: Page, db: string, id: string): Promise<void> {
  const current = await api<{ version: string }>(page, "GET", `/api/v0/databases/${db}/documents/${id}`);
  expect(current.status).toBe(200);
  const deleted = await api(page, "DELETE", `/api/v0/databases/${db}/documents/${id}`, undefined, current.body.version);
  expect(deleted.status).toBe(200);
}

/** The project's own name for what a test makes, so Chromium and Firefox runs don't share. */
export function unique(info: TestInfo, name: string): string {
  return `${name} (${info.project.name})`;
}

/** A screenshot of the page, when CROMDB_SCREENS names a folder. */
export async function screen(page: Page, info: TestInfo, name: string): Promise<void> {
  const folder = process.env["CROMDB_SCREENS"];
  if (folder === undefined || folder === "") return;
  mkdirSync(folder, { recursive: true });
  await page.screenshot({ path: join(folder, `${info.project.name}-${name}.png`), fullPage: true });
}

export const docPath = (db: string, id: string) => `/${encodeURIComponent(db)}/doc/${encodeURIComponent(id)}`;
