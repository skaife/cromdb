import { describe, expect, it } from "vitest";
import { ref } from "vue";
import { useConflict } from "../src/index.js";
import { FakeServer } from "./fake-server.js";
import { mount, settle } from "./mount.js";

function conflicted(): FakeServer {
  const server = new FakeServer();
  server.addDocuments("db1", 2);
  server.conflicts.set("d0", { version: "c1", versionIds: ["d0", "d0-x"] });
  return server;
}

const resolves = (server: FakeServer) => server.to("/api/v0/databases/db1/documents/d0/conflict/resolve");

describe("useConflict", () => {
  it("reads the versions in conflict", async () => {
    const { result } = mount(() => useConflict("db1", "d0"), { server: conflicted() });
    await settle();
    expect(result.conflict.value?.version).toBe("c1");
    expect(result.conflict.value?.versions.map((version) => [version.document.id, version.isPrimary])).toEqual([
      ["d0", true],
      ["d0-x", false],
    ]);
  });

  it("resolves each of the three ways with the conflict's version", async () => {
    for (const [how, body] of [
      ["choose", { chooseId: "d0-x" }],
      ["content", { content: { n: 7 }, fieldTypes: {} }],
      ["delete", { delete: true }],
    ] as const) {
      const server = conflicted();
      const { result } = mount(() => useConflict("db1", "d0"), { server });
      await settle();
      const done = how === "choose" ? result.chooseVersion("d0-x") : how === "content" ? result.resolveWith({ content: { n: 7 } }) : result.resolveByDeleting();
      expect(result.resolving.value).toBe(true);
      expect(await done).toBe(true);
      expect(resolves(server)[0]).toMatchObject({ ifMatch: "c1", body });
      expect(result.conflict.value).toBeNull();
      expect(result.error.value).toBeNull();
      expect(result.resolving.value).toBe(false);
    }
  });

  it("reads the conflict again and says STALE_VERSION when it changed before resolving", async () => {
    const server = conflicted();
    const { result } = mount(() => useConflict("db1", "d0"), { server });
    await settle();
    server.conflicts.set("d0", { version: "c2", versionIds: ["d0", "d0-x", "d0-y"] });
    expect(await result.chooseVersion("d0")).toBe(false);
    expect(result.error.value).toMatchObject({ code: "STALE_VERSION" });
    expect(result.conflict.value?.version).toBe("c2");
    expect(result.conflict.value?.versions).toHaveLength(3);
    expect(await result.chooseVersion("d0-y")).toBe(true);
    expect(resolves(server).map((request) => request.ifMatch)).toEqual(["c1", "c2"]);
  });

  it("says NOT_FOUND for a document that isn't in conflict, and does nothing when asked to resolve it", async () => {
    const server = conflicted();
    const { result } = mount(() => useConflict("db1", "d1"), { server });
    await settle();
    expect(result.conflict.value).toBeNull();
    expect(result.error.value).toMatchObject({ code: "NOT_FOUND" });
    expect(await result.resolveByDeleting()).toBe(false);
    expect(server.requests.filter((request) => request.path.endsWith("/resolve"))).toHaveLength(0);
  });

  it("follows the document ID, and loads nothing without one", async () => {
    const server = conflicted();
    server.conflicts.set("d1", { version: "k1", versionIds: ["d1", "d1-x"] });
    const id = ref<string | undefined>(undefined);
    const { result } = mount(() => useConflict("db1", id), { server });
    await settle();
    expect(server.requests.filter((request) => request.path.endsWith("/conflict"))).toHaveLength(0);
    id.value = "d0";
    await settle();
    expect(result.conflict.value?.version).toBe("c1");
    id.value = "d1";
    await settle();
    expect(result.conflict.value?.version).toBe("k1");
  });

  it("refuses a second resolve while one is on its way", async () => {
    const server = conflicted();
    const { result } = mount(() => useConflict("db1", "d0"), { server });
    await settle();
    const first = result.chooseVersion("d0");
    expect(await result.chooseVersion("d0-x")).toBe(false);
    expect(await first).toBe(true);
    expect(resolves(server)).toHaveLength(1);
  });
});
