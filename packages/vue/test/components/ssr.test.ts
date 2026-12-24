// @vitest-environment node
// Rendering on a server (as Nuxt does): no page, the app rendered once and
// never mounted. Nothing may be left running afterwards: a timer would keep
// the server's process waiting (or, repeating, run for ever), as no unmount
// ever stops it.

import { afterEach, describe, expect, it, vi } from "vitest";
import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { createClient } from "@cromdb/client";
import { CromForm, CromPersonName, CromTextField } from "../../src/components/index.js";
import { createCromDB, useDocument, useFind, usePersonName, useSession } from "../../src/index.js";
import { FakeServer } from "../fake-server.js";

afterEach(() => {
  vi.useRealTimers();
});

/** Lets the answers to what the render asked for arrive, without moving the clock. */
async function answersArrive(): Promise<void> {
  for (let round = 0; round < 10; round++) await new Promise<void>((resolve) => queueMicrotask(resolve));
}

function taskServer(): FakeServer {
  const server = new FakeServer();
  server.databases.set("db1", [{ id: "t1", version: "v1", content: { title: "Paint the porch" }, createdAt: "2026-12-01T10:00:00.000Z", updatedBy: "someone" }]);
  server.databases.set("db2", []);
  server.addDocuments("db2", 3);
  return server;
}

describe("rendering on a server", () => {
  it("leaves no timer behind: the composables used directly", async () => {
    vi.useFakeTimers();
    const server = taskServer();
    const listed = await createClient({ baseUrl: "https://cromdb.example", fetch: server.fetch }).getDocument("db2", "d0");
    const Page = defineComponent({
      setup() {
        useSession();
        useDocument("db1", "t1", { checkEvery: 20 });
        useFind("db2", undefined, { refreshEvery: 30, refreshOnFocus: true });
        // A row's document, given by its list, and every match at once.
        useDocument("db2", "d0", { document: listed, checkEvery: false, checkOnFocus: false });
        useFind("db2", undefined, { all: true, refreshEvery: 30, refreshOnFocus: true });
        // Not known to the server: in a page it is asked again 60 s later.
        const name = usePersonName("someone");
        return () => h("p", name.name.value ?? "nobody");
      },
    });
    const app = createSSRApp(Page).use(createCromDB({ baseUrl: "https://cromdb.example", fetch: server.fetch }));
    expect(await renderToString(app)).toBe("<p>nobody</p>");
    await answersArrive();
    expect(server.to("/api/v0/people/cards")).toHaveLength(1);
    expect(server.to("/api/v0/databases/db2/documents/d0")).toHaveLength(1);
    expect(server.to("/api/v0/databases/db2/find")).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves no timer behind: the components, signed in or not", async () => {
    vi.useFakeTimers();
    for (const signedIn of [true, false]) {
      const server = taskServer();
      if (!signedIn) server.person = null;
      const app = createSSRApp({
        render: () => [
          h(CromPersonName, { id: "someone" }),
          h(CromForm, { db: "db1", id: "t1" }, { default: () => h(CromTextField, { name: "/title", label: "Title" }) }),
        ],
      }).use(createCromDB({ baseUrl: "https://cromdb.example", fetch: server.fetch }));
      expect(await renderToString(app)).toContain("Someone not known yet");
      await answersArrive();
      expect(vi.getTimerCount(), signedIn ? "signed in" : "not signed in").toBe(0);
    }
  });
});
