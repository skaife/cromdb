// What the app's browser tests share: pages of their own per person, signed
// in through the session bar; the "Shopping" database, emptied before each
// test, with lists and items made through the API; and the checks every
// screen gets (axe, nothing wider than the window, no console error, no
// refused request) with its screenshot.

import AxeBuilder from "@axe-core/playwright";
import { expect, type Browser, type Page, type TestInfo } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

export const PEOPLE = {
  ada: "Ada Admin (ada@example.com)",
  bob: "Bob Baker (bob@example.com)",
  ivy: "Ivy Invited (ivy@example.com)",
} as const;

export type Person = keyof typeof PEOPLE;

export const PHONE = { width: 390, height: 844 };

export interface PersonPage {
  page: Page;
  /** Console errors, page errors and refused requests, since signing in. */
  problems: string[];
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

/** A page of its own for who, signed in through the session bar, at path. */
export async function personAt(browser: Browser, who: Person, path = "/", viewport?: { width: number; height: number }): Promise<PersonPage> {
  const context = await browser.newContext({ locale: "en-US", timezoneId: "UTC", ...(viewport === undefined ? {} : { viewport }) });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("response", (response) => {
    if (response.status() >= 400) problems.push(`${response.status()} ${response.request().method()} ${new URL(response.url()).pathname}`);
  });
  await page.goto(path);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("link", { name: PEOPLE[who] }).click();
  await expect(page).toHaveURL((url) => url.pathname === path);
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  // Before signing in, the app asks who is signed in, and the server says nobody (401).
  problems.splice(0);
  return { page, problems };
}

/** The ID of the person signed in on page. */
export async function personIdOn(page: Page): Promise<string> {
  const me = await api<{ personId: string }>(page, "GET", "/api/v0/me");
  expect(me.status).toBe(200);
  return me.body.personId;
}

/**
 * The "Shopping" database, made by Ada the first time, emptied every time.
 * Ada and Bob may read, write and make documents; everyone else signed in
 * (Ivy) may only read: database-level access, as a server's admin sets it.
 */
export async function emptyShopping(ada: Page, bob: Page): Promise<string> {
  const all = await api<{ databases: { databaseId: string; name: string }[] }>(ada, "GET", "/api/v0/databases");
  let db = all.body.databases.find((database) => database.name === "Shopping")?.databaseId;
  if (db === undefined) {
    const made = await api<{ databaseId: string }>(ada, "POST", "/api/v0/databases", { name: "Shopping" });
    expect(made.status).toBe(201);
    db = made.body.databaseId;
    const acl = await api<{ admins: string[]; noAccess: string[] }>(ada, "GET", `/api/v0/databases/${db}/acl`);
    const family = [await personIdOn(ada), await personIdOn(bob)];
    const saved = await api(ada, "PUT", `/api/v0/databases/${db}/acl`, { admins: acl.body.admins, creators: family, writers: family, readers: ["*"], noAccess: acl.body.noAccess }, acl.etag ?? "");
    expect(saved.status).toBe(200);
  }
  // Items first, then the lists they belong to.
  const documents = await api<{ documents: { id: string; version: string; parentId: string }[] }>(ada, "POST", `/api/v0/databases/${db}/find`, { limit: 1000 });
  expect(documents.status).toBe(200);
  const children = documents.body.documents.filter((document) => document.parentId !== "");
  for (const document of [...children, ...documents.body.documents.filter((document) => document.parentId === "")]) {
    const deleted = await api(ada, "DELETE", `/api/v0/databases/${db}/documents/${document.id}`, undefined, document.version);
    expect([200, 204]).toContain(deleted.status);
  }
  return db;
}

/** Makes a list and its items through the API, as the person on page. Returns the list's ID and the items' IDs by name. */
export async function makeList(page: Page, db: string, name: string, items: { item: string; note?: string; done?: boolean }[]): Promise<{ id: string; items: Record<string, string> }> {
  const list = await api<{ id: string }>(page, "POST", `/api/v0/databases/${db}/documents`, { content: { name } });
  expect(list.status).toBe(201);
  const ids: Record<string, string> = {};
  for (const { item, note = "", done = false } of items) {
    const made = await api<{ id: string }>(page, "POST", `/api/v0/databases/${db}/documents`, { content: { item, note, done }, parentId: list.body.id });
    expect(made.status).toBe(201);
    ids[item] = made.body.id;
  }
  return { id: list.body.id, items: ids };
}

/**
 * What every screen gets: no accessibility violation under WCAG 2.1 A and
 * AA, nothing wider than the window, no console error and no refused
 * request. Then a screenshot, when CROMDB_SCREENS names a folder.
 */
export async function checkScreen(page: Page, info: TestInfo, name: string, problems: string[]): Promise<void> {
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(
    axe.violations.map((violation) => `${violation.id} (${violation.impact ?? "?"}): ${violation.help} (${violation.nodes.map((node) => node.target.join(" ")).join(", ")})`),
    `${name}: accessibility`,
  ).toEqual([]);
  const widths = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, window: document.documentElement.clientWidth }));
  expect(widths.page, `${name}: the page is wider than the window`).toBeLessThanOrEqual(widths.window);
  expect(problems, `${name}: console and requests`).toEqual([]);
  const folder = process.env["CROMDB_SCREENS"];
  if (folder !== undefined && folder !== "") {
    mkdirSync(folder, { recursive: true });
    await page.screenshot({ path: join(folder, `${info.project.name}-${name}.png`), fullPage: true });
  }
}

/** Drops the problems the test meant to cause: refused requests with these statuses, and the browser's log of them. */
export function refusalsExpected(problems: string[], ...statuses: number[]): void {
  const refused = new RegExp(`(status of (${statuses.join("|")})\\b)|(^(${statuses.join("|")}) )`);
  problems.splice(0, problems.length, ...problems.filter((problem) => !refused.test(problem)));
}

/** A group of the list, by its heading. */
export const group = (page: Page, heading: RegExp) => page.locator(".crom-list__group").filter({ has: page.getByRole("heading", { name: heading }) });

/** The items' names in a group, in order. */
export async function itemsIn(page: Page, heading: RegExp): Promise<string[]> {
  return group(page, heading).locator(".crom-list__row").evaluateAll((rows) => rows.map((row) => (row.querySelector(".crom-field__label")?.textContent ?? "").trim()));
}
