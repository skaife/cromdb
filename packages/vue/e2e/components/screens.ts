// What the components' browser tests share: the Task of the wireframes,
// pages of their own per person (signed in through the session bar), tasks
// made through the API, and the checks every screen gets (axe, nothing wider
// than the window, no console error) with its screenshot.

import AxeBuilder from "@axe-core/playwright";
import { expect, type Browser, type Page, type TestInfo } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { addressBook, api, PEOPLE, unique, type Person } from "../helpers.ts";

export interface Task {
  title: string;
  due: string | null;
  status: string | null;
  assignee: { id: string; name: string } | null;
  notes: string;
}

export const PORCH: Task = {
  title: "Paint the porch",
  due: "2026-12-30",
  status: "In progress",
  assignee: null,
  notes: "Buy paint for the porch. Check the color card in the garage first.",
};

/** Console errors and page errors, per page. */
export function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
  return problems;
}

/**
 * What every screen gets: no accessibility violation under WCAG 2.1 A and
 * AA, nothing wider than the window, no console error. Then a screenshot,
 * when CROMDB_SCREENS names a folder.
 */
export async function checkScreen(page: Page, info: TestInfo, name: string, problems: string[]): Promise<void> {
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(
    axe.violations.map((violation) => `${violation.id} (${violation.impact ?? "?"}): ${violation.help} (${violation.nodes.map((node) => node.target.join(" ")).join(", ")})`),
    `${name}: accessibility`,
  ).toEqual([]);
  const widths = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, window: document.documentElement.clientWidth }));
  expect(widths.page, `${name}: the page is wider than the window`).toBeLessThanOrEqual(widths.window);
  expect(problems, `${name}: console`).toEqual([]);
  const folder = process.env["CROMDB_SCREENS"];
  if (folder !== undefined && folder !== "") {
    mkdirSync(folder, { recursive: true });
    await page.screenshot({ path: join(folder, `${info.project.name}-${name}.png`), fullPage: true });
  }
}

/**
 * Drops the console errors browsers log for requests the server refused as
 * the test meant it to (Chromium logs "Failed to load resource" with the
 * status); any other problem stays, for checkScreen to report.
 */
export function refusalsExpected(problems: string[], ...statuses: number[]): void {
  const refused = new RegExp(`status of (${statuses.join("|")})\\b`);
  problems.splice(0, problems.length, ...problems.filter((problem) => !refused.test(problem)));
}

/** A page of its own for who, signed in through the session bar, at path. */
export async function personAt(browser: Browser, who: Person, path: string, options: { viewport?: { width: number; height: number }; colorScheme?: "light" | "dark" } = {}) {
  const context = await browser.newContext({ locale: "en-US", timezoneId: "UTC", ...options });
  const page = await context.newPage();
  const problems = watch(page);
  await page.goto(path);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("link", { name: PEOPLE[who] }).click();
  await expect(page).toHaveURL((url) => url.pathname === path);
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  // Before signing in, the browser logs the server's 401 to "who is signed in?" as an error.
  problems.splice(0);
  return { context, page, problems };
}

/** A tasks database everyone may use, and one task in it (Ada's page makes them). */
export async function taskIn(page: Page, info: TestInfo, task: Task = PORCH, writers?: string[]): Promise<{ db: string; id: string; path: string }> {
  const db = await addressBook(page, unique(info, `Tasks ${Date.now()}`));
  const made = await api<{ id: string }>(page, "POST", `/api/v0/databases/${db}/documents`, { content: task, ...(writers === undefined ? {} : { writers }) });
  expect(made.status).toBe(201);
  return { db, id: made.body.id, path: `/${encodeURIComponent(db)}/${encodeURIComponent(made.body.id)}` };
}

/** Ada, signed in on the app's first page, ready to make tasks. */
export async function ada(browser: Browser, options: Parameters<typeof personAt>[3] = {}) {
  return personAt(browser, "ada", "/", options);
}

/** The family the person fields offer (the app's own list), as a document in db. */
export async function familyIn(page: Page, db: string, people: { id: string; name: string }[]): Promise<void> {
  const made = await api(page, "POST", `/api/v0/databases/${db}/documents`, { content: { kind: "family", people } });
  expect(made.status).toBe(201);
}

/** The ID of the person signed in on page. */
export async function personIdOn(page: Page): Promise<string> {
  const me = await api<{ personId: string }>(page, "GET", "/api/v0/me");
  expect(me.status).toBe(200);
  return me.body.personId;
}

export const field = (page: Page, label: string) => page.locator("dt", { hasText: new RegExp(`^${label}$`) }).locator("xpath=following-sibling::dd[1]");

type Json = Record<string, unknown>;

/**
 * A replication conflict needs two servers; here the browser is told of one.
 * Tells page the task id is in conflict: the document says inConflict, and
 * the conflict has two versions (Ada's, shown now, and Bob's), until it is
 * resolved. bobs: more that Bob's version changes. staleOnce: the next
 * resolve answers 412, and a third version arrives first. The bodies sent are kept in sent.
 */
export async function conflictFor(page: Page, db: string, id: string, bobId: string, bobs: Json = {}) {
  const path = `/api/v0/databases/${db}/documents/${id}`;
  const real = (await api<Json>(page, "GET", path)).body;
  const content = real["content"] as Json;
  const version = (versionId: string, more: Json, by: string, at: string) => ({
    document: { ...real, id: versionId, content: { ...content, ...more }, updatedBy: by, updatedAt: at },
    isPrimary: versionId === id,
    authorized: true,
    deleted: false,
  });
  const state = {
    resolved: false,
    staleOnce: false,
    /** What the document says the person may do; null: as the server says. */
    access: null as Json | null,
    sent: [] as Json[],
    conflict: {
      primaryId: id,
      version: "c1",
      versions: [
        version(id, { notes: "Buy paint for the porch. Check the color card in the garage first." }, String(real["updatedBy"]), "2026-12-20T09:00:00.000Z"),
        version(`${id}-bob`, { status: "Done", notes: "Bob painted it.", ...bobs }, bobId, "2026-12-20T09:05:00.000Z"),
      ],
    },
  };
  await page.route(`**${path}`, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch();
    const body = (await response.json()) as Json;
    await route.fulfill({ response, json: { ...body, inConflict: !state.resolved, ...(state.access === null ? {} : { access: state.access }) } });
  });
  await page.route(`**${path}/conflict`, async (route) => {
    if (state.resolved) return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND", message: "This document isn't in conflict." } } });
    await route.fulfill({ status: 200, json: state.conflict, headers: { etag: `"${state.conflict.version}"` } });
  });
  await page.route(`**${path}/conflict/resolve`, async (route) => {
    const body = route.request().postDataJSON() as Json;
    if (state.staleOnce) {
      state.staleOnce = false;
      state.conflict = {
        ...state.conflict,
        version: "c2",
        versions: [...state.conflict.versions, version(`${id}-third`, { status: "Open", notes: "A third version, from another server." }, bobId, "2026-12-20T09:07:00.000Z")],
      };
      return route.fulfill({ status: 412, json: { error: { code: "STALE_VERSION", message: "The conflict changed." } } });
    }
    expect(route.request().headers()["if-match"]).toBe(`"${state.conflict.version}"`);
    state.sent.push(body);
    state.resolved = true;
    await route.fulfill({ status: 200, json: { editedThroughConflict: false } });
  });
  return state;
}
