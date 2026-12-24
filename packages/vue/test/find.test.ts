import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import type { FindFilter } from "@cromdb/client";
import { useFind } from "../src/index.js";
import { FakeServer } from "./fake-server.js";
import { mount, settle } from "./mount.js";

afterEach(() => {
  vi.useRealTimers();
});

const ids = (documents: readonly { id: string }[]) => documents.map((document) => document.id);
const finds = (server: FakeServer) => server.to("/api/v0/databases/db1/find");

describe("useFind", () => {
  it("loads the first page and pages with next and previous", async () => {
    const server = new FakeServer();
    server.addDocuments("db1", 5);
    const { result } = mount(() => useFind("db1", undefined, { limit: 2 }), { server });
    await settle();
    expect(ids(result.documents.value)).toEqual(["d0", "d1"]);
    expect([result.page.value, result.hasPrevious.value, result.hasNext.value]).toEqual([1, false, true]);
    await result.next();
    await result.next();
    expect(ids(result.documents.value)).toEqual(["d4"]);
    expect([result.page.value, result.hasNext.value]).toEqual([3, false]);
    await result.next();
    expect(result.page.value).toBe(3);
    await result.previous();
    expect(ids(result.documents.value)).toEqual(["d2", "d3"]);
    expect(finds(server).at(-1)?.body).toEqual({ limit: 2, after: "2" });
  });

  it("walks every document once, in order, whatever the page size, and back again", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 30 }), fc.integer({ min: 1, max: 7 }), async (count, limit) => {
        const server = new FakeServer();
        server.addDocuments("db1", count);
        const mounted = mount(() => useFind("db1", undefined, { limit }), { server });
        const { result } = mounted;
        await settle();
        const pages = [ids(result.documents.value)];
        while (result.hasNext.value) {
          await result.next();
          pages.push(ids(result.documents.value));
        }
        expect(pages.flat()).toEqual(Array.from({ length: count }, (_, n) => `d${n}`));
        for (let page = pages.length - 1; page >= 1; page--) {
          await result.previous();
          expect(ids(result.documents.value)).toEqual(pages[page - 1]);
        }
        expect(result.page.value).toBe(1);
        mounted.unmount();
      }),
      { numRuns: 25 },
    );
  });

  it("refreshes only when asked by default, keeping page, filter and selection", async () => {
    vi.useFakeTimers();
    const server = new FakeServer();
    server.addDocuments("db1", 6);
    const filter = ref<FindFilter>({ where: { status: "open" } });
    const { result } = mount(() => useFind("db1", filter, { limit: 2 }), { server });
    await settle();
    await result.next();
    result.selected.value.add("d4");
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(600_000);
    expect(finds(server)).toHaveLength(2);
    server.databases.get("db1")?.push({ id: "d9", version: "v1", content: { status: "open" }, createdAt: "" });
    await result.refresh();
    expect(finds(server).at(-1)?.body).toEqual({ filter: { where: { status: "open" } }, limit: 2, after: "2" });
    expect(ids(result.documents.value)).toEqual(["d4", "d9"]);
    expect(result.page.value).toBe(2);
    expect([...result.selected.value]).toEqual(["d4"]);
  });

  it("starts again at page 1 with nothing selected when the database or filter changes, not when an equal filter comes", async () => {
    const server = new FakeServer();
    server.addDocuments("db1", 6);
    server.addDocuments("db2", 2);
    const db = ref("db1");
    const filter = ref<FindFilter | undefined>(undefined);
    const { result } = mount(() => useFind(db, filter, { limit: 2 }), { server });
    await settle();
    await result.next();
    result.selected.value.add("d2");
    filter.value = undefined;
    await settle();
    expect(result.page.value).toBe(2);
    filter.value = { where: { status: "done" } };
    await settle();
    expect(result.page.value).toBe(1);
    expect(ids(result.documents.value)).toEqual(["d1", "d3"]);
    expect(result.selected.value.size).toBe(0);
    filter.value = { where: { status: "done" } };
    await settle();
    expect(finds(server)).toHaveLength(3);
    db.value = "db2";
    await settle();
    // The filter stays: db2's done document.
    expect(ids(result.documents.value)).toEqual(["d1"]);
  });

  it("takes a getter, and loads nothing without a database", async () => {
    const server = new FakeServer();
    server.addDocuments("db1", 1);
    const db = ref<string | null>(null);
    const { result } = mount(() => useFind(() => db.value), { server });
    await settle();
    expect(server.requests.filter((request) => request.path.endsWith("/find"))).toHaveLength(0);
    expect(result.documents.value).toEqual([]);
    db.value = "db1";
    await settle();
    expect(ids(result.documents.value)).toEqual(["d0"]);
  });

  it("refreshes on focus when asked to", async () => {
    const server = new FakeServer();
    const { result } = mount(() => useFind("db1", undefined, { refreshOnFocus: true }), { server });
    await settle();
    server.addDocuments("db1", 1);
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(ids(result.documents.value)).toEqual(["d0"]);
  });

  it("refreshes every refreshEvery seconds while the tab is in view, and stops when the component goes", async () => {
    vi.useFakeTimers();
    const server = new FakeServer();
    const { shown } = mount(() => useFind("db1", undefined, { refreshEvery: 30 }), { server });
    await settle();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(finds(server)).toHaveLength(4);
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(finds(server)).toHaveLength(4);
    visibility.mockRestore();
    shown.value = [false];
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(finds(server)).toHaveLength(4);
  });

  it("keeps only the latest answer when asked again before one arrives", async () => {
    const server = new FakeServer();
    server.addDocuments("db1", 4);
    const filter = ref<FindFilter>({ where: { status: "open" } });
    let release = () => undefined as void;
    server.hold = new Promise((resolve) => (release = resolve));
    const { result } = mount(() => useFind("db1", filter), { server });
    filter.value = { where: { status: "done" } };
    await settle();
    server.hold = undefined;
    release();
    await settle();
    expect(ids(result.documents.value)).toEqual(["d1", "d3"]);
    expect(result.loading.value).toBe(false);
  });

  it("says what failed, and clears it on the next good answer", async () => {
    const server = new FakeServer();
    server.interruptions.push({ ...FakeServer.error(403, "ACCESS_DENIED"), path: "/api/v0/databases/db1/find" });
    const { result } = mount(() => useFind("db1"), { server });
    await settle();
    expect(result.error.value).toMatchObject({ code: "ACCESS_DENIED" });
    await result.refresh();
    expect(result.error.value).toBeNull();
  });

  describe("all", () => {
    it("reads every match through findAll, page after page, as one page with paging off", async () => {
      await fc.assert(
        fc.asyncProperty(fc.integer({ min: 0, max: 30 }), fc.integer({ min: 1, max: 7 }), async (count, limit) => {
          const server = new FakeServer();
          server.addDocuments("db1", count);
          const mounted = mount(() => useFind("db1", undefined, { all: true, limit }), { server });
          const { result } = mounted;
          await settle();
          expect(ids(result.documents.value)).toEqual(Array.from({ length: count }, (_, n) => `d${n}`));
          expect([result.page.value, result.hasNext.value, result.hasPrevious.value, result.loading.value]).toEqual([1, false, false, false]);
          // One request per page of limit, and one for an empty database.
          expect(finds(server)).toHaveLength(Math.max(1, Math.ceil(count / limit)));
          await result.next();
          await result.previous();
          expect(finds(server)).toHaveLength(Math.max(1, Math.ceil(count / limit)));
          mounted.unmount();
        }),
        { numRuns: 20 },
      );
    });

    it("keeps the filter, refreshes everything, and keeps the selection on a refresh", async () => {
      const server = new FakeServer();
      server.addDocuments("db1", 5);
      const { result } = mount(() => useFind("db1", { where: { status: "open" } }, { all: true, limit: 2 }), { server });
      await settle();
      expect(ids(result.documents.value)).toEqual(["d0", "d2", "d4"]);
      result.selected.value = new Set(["d2"]);
      server.addDocuments("db1", 2);
      await result.refresh();
      expect(ids(result.documents.value)).toEqual(["d0", "d2", "d4", "d6"]);
      expect([...result.selected.value]).toEqual(["d2"]);
      expect(finds(server).at(-1)?.body).toEqual({ filter: { where: { status: "open" } }, limit: 2, after: "2" });
    });

    it("keeps only the latest answer, and says what failed", async () => {
      const server = new FakeServer();
      server.addDocuments("db1", 4);
      const filter = ref<FindFilter>({ where: { status: "open" } });
      let release = () => undefined as void;
      server.hold = new Promise((resolve) => (release = resolve));
      const { result } = mount(() => useFind("db1", filter, { all: true }), { server });
      filter.value = { where: { status: "done" } };
      await settle();
      server.hold = undefined;
      release();
      await settle();
      expect(ids(result.documents.value)).toEqual(["d1", "d3"]);
      server.interruptions.push({ ...FakeServer.error(403, "ACCESS_DENIED"), path: "/api/v0/databases/db1/find" });
      await result.refresh();
      expect(result.error.value).toMatchObject({ code: "ACCESS_DENIED" });
      expect(ids(result.documents.value)).toEqual(["d1", "d3"]);
      expect(result.loading.value).toBe(false);
    });
  });
});
