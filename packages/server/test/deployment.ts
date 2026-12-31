// What the tests with more than one server share: logging in, approving a
// join, syncing, and databases and documents through the API.

import { expect } from "vitest";
import type { TestBrowser, TestServer } from "./harness.js";

export async function adminOf(server: TestServer): Promise<TestBrowser> {
  const browser = server.browser();
  expect((await browser.login(server.harness, server.harness.users.admin)).status).toBe(302);
  return browser;
}

/** Waits until check passes, or fails after a while. */
export async function until(check: () => boolean | Promise<boolean>, what: string, ms = 25_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Approves every waiting join request on a, and waits for each joining server to finish. */
export async function approveAll(a: TestServer, admin: TestBrowser, ...servers: TestServer[]): Promise<void> {
  const list = await admin.api("GET", "/api/v0/server/servers");
  for (const request of list.body.joinRequests) {
    const approved = await admin.api("POST", `/api/v0/server/join-requests/${request.requestId}/approve`);
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  }
  for (const server of servers) await server.server.joined;
}

export const syncNow = (browser: TestBrowser, serverId: string) => browser.api("POST", `/api/v0/server/servers/${serverId}/sync`);

export async function newDatabase(browser: TestBrowser, name: string): Promise<string> {
  const made = await browser.api("POST", "/api/v0/databases", { name });
  expect(made.status).toBe(201);
  return made.body.databaseId;
}

export async function writeDocument(browser: TestBrowser, databaseId: string, title: string): Promise<string> {
  const made = await browser.api("POST", `/api/v0/databases/${databaseId}/documents`, { content: { title } });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body.document?.id ?? made.body.id;
}

export const titleOf = async (browser: TestBrowser, databaseId: string, documentId: string) =>
  (await browser.api("GET", `/api/v0/databases/${databaseId}/documents/${documentId}`)).body?.content?.title as string | undefined;
