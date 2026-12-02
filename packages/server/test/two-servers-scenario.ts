// Two servers of one deployment, end to end through the real login: a
// person invited on one logs in for the first time on the other, writes to
// a database the first made, and each server sees the other's changes.
// Written against LoginHarness only, like the login scenarios, so it runs
// against the fake provider in every test run (two-servers.test.ts) and
// against real Keycloak (keycloak.test.ts).

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startTestServer, type LoginHarness, type TestBrowser, type TestServer } from "./harness.js";

export function twoServerScenario(makeHarness: () => Promise<LoginHarness>): void {
  let h: LoginHarness;
  const started: TestServer[] = [];

  beforeEach(async () => {
    h = await makeHarness();
  });
  afterEach(async () => {
    for (const server of started.splice(0).reverse()) await server.close();
    await h.close();
  });

  async function login(server: TestServer, who: keyof LoginHarness["users"]): Promise<TestBrowser> {
    const browser = server.browser();
    const done = await browser.login(h, h.users[who]);
    expect(done.status, done.text).toBe(302);
    return browser;
  }

  describe("two servers", () => {
    it("a person invited on one logs in on the other, writes there, and each server sees the other's changes", async () => {
      // 1. Alpha is set up against the provider; Beta joins it.
      const alpha = await startTestServer(h, { serverName: "Alpha" });
      started.push(alpha);
      const onAlpha = await login(alpha, "admin");
      const beta = await startTestServer(h, { serverName: "Beta", join: alpha.server.url });
      started.push(beta);
      const requests = async () => (await onAlpha.api("GET", "/api/v0/server/servers")).body.joinRequests as { requestId: string; name: string }[];
      const deadline = Date.now() + 10_000;
      while ((await requests()).length === 0) {
        if (Date.now() > deadline) throw new Error("Beta's join request never came");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const [request] = await requests();
      expect(request?.name).toBe("Beta");
      expect((await onAlpha.api("POST", `/api/v0/server/join-requests/${request?.requestId}/approve`)).status).toBe(200);
      await beta.server.joined;
      const onBeta = await login(beta, "admin");
      const alphaId = alpha.server.peers.serverId;
      const sync = async () => {
        const round = await onBeta.api("POST", `/api/v0/server/servers/${alphaId}/sync`);
        expect(round.status, JSON.stringify(round.body)).toBe(200);
        expect(round.body.error).toBeNull();
      };

      // 2. Alpha's admin invites a person whose email the provider has verified.
      const invited = await onAlpha.api("POST", "/api/v0/invitations", { email: h.users.invited.email });
      expect(invited.status, JSON.stringify(invited.body)).toBe(201);
      const personId: string = invited.body.personId;

      // 3. Once the directory has synced, they log in on Beta for the first time.
      await sync();
      const ivy = await login(beta, "invited");
      expect((await ivy.api("GET", "/api/v0/me")).body).toMatchObject({ personId, email: h.users.invited.email, serverAdmin: false });
      expect(beta.logs.join("\n")).toContain(`Login: person ${personId} (admitted from an invitation)`);

      // 4. A database made on Alpha, its home, gives them write access there, and is added to Beta.
      const made = await onAlpha.api("POST", "/api/v0/databases", { name: "Field notes" });
      expect(made.status).toBe(201);
      const databaseId: string = made.body.databaseId;
      const acl = await onAlpha.api("GET", `/api/v0/databases/${databaseId}/acl`);
      const lists = acl.body as Record<"admins" | "creators" | "writers" | "readers" | "noAccess", string[]>;
      const granted = await onAlpha.api(
        "PUT",
        `/api/v0/databases/${databaseId}/acl`,
        { admins: lists.admins, creators: [...lists.creators, personId], writers: [...lists.writers, personId], readers: [...lists.readers, personId], noAccess: lists.noAccess },
        { "if-match": acl.headers.get("etag") ?? "" },
      );
      expect(granted.status, JSON.stringify(granted.body)).toBe(200);
      await sync();
      const added = await onBeta.api("POST", `/api/v0/server/databases/${databaseId}/add-here`);
      expect(added.status, JSON.stringify(added.body)).toBe(200);
      const documents = `/api/v0/databases/${databaseId}/documents`;

      // 5. They write a document on Beta; it appears on Alpha.
      const written = await ivy.api("POST", documents, { content: { title: "Written on Beta" } });
      expect(written.status, JSON.stringify(written.body)).toBe(201);
      const documentId: string = written.body.id;
      await sync();
      const onAlphaNow = await onAlpha.api("GET", `${documents}/${documentId}`);
      expect(onAlphaNow.status).toBe(200);
      expect(onAlphaNow.body.content).toEqual({ title: "Written on Beta" });

      // 6. Alpha's admin edits it; the edit appears on Beta.
      const edited = await onAlpha.api("PUT", `${documents}/${documentId}`, { content: { title: "Edited on Alpha" } }, { "if-match": onAlphaNow.headers.get("etag") ?? "" });
      expect(edited.status, JSON.stringify(edited.body)).toBe(200);
      await sync();
      const onBetaNow = await ivy.api("GET", `${documents}/${documentId}`);
      expect(onBetaNow.status).toBe(200);
      expect(onBetaNow.body.content).toEqual({ title: "Edited on Alpha" });
    }, 60_000);
  });
}
