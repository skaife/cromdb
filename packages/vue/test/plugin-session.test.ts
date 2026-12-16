import { CromDBError } from "@cromdb/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, defineComponent, effectScope } from "vue";
import { createCromDB, useCromDBClient, useDatabases, useSession } from "../src/index.js";
import { FakeServer } from "./fake-server.js";
import { mount, mountAll, settle } from "./mount.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the plugin", () => {
  it("gives every component the same client", () => {
    const { results } = mountAll([() => useCromDBClient(), () => useCromDBClient()]);
    expect(results[0]).toBe(results[1]);
  });

  it("says how to set it up when it hasn't been", () => {
    expect(() => effectScope().run(() => useSession())).toThrow("call app.use(createCromDB()) first");
    const app = createApp(defineComponent({ setup: () => (useDatabases(), () => null) }));
    app.config.warnHandler = () => undefined;
    const errors: unknown[] = [];
    app.config.errorHandler = (error) => void errors.push(error);
    app.mount(document.createElement("div"));
    expect(String(errors[0])).toContain("call app.use(createCromDB()) first");
  });

  it("works in app.runWithContext, without a component", async () => {
    const server = new FakeServer();
    const app = createApp({});
    app.use(createCromDB({ baseUrl: "https://cromdb.example", fetch: server.fetch }));
    const databases = app.runWithContext(() => useDatabases());
    await settle();
    expect(databases.databases.value.map((database) => database.databaseId)).toEqual(["db1"]);
  });

  it("passes baseUrl and retryFor to the client", async () => {
    vi.useFakeTimers();
    const server = new FakeServer();
    server.interruptions.push(FakeServer.error(503, "SYNC_PENDING", { "retry-after": "1" }));
    const { result } = mount(() => useDatabases(), { server, plugin: { retryFor: 0 } });
    await settle();
    expect(result.error.value).toMatchObject({ code: "SYNC_PENDING" });
    expect(server.requests[0]?.path).toBe("/api/v0/databases");
    vi.useRealTimers();
  });
});

describe("useSession", () => {
  it("asks who is signed in once for the whole app", async () => {
    const { results, server } = mountAll([() => useSession(), () => useSession()]);
    await settle();
    expect(server.to("/api/v0/me")).toHaveLength(1);
    expect(results[0]?.person.value?.personId).toBe("alice");
    expect(results[1]?.signedIn.value).toBe(true);
    expect(results[0]?.sessionEnded.value).toBe(false);
  });

  it("tells never signed in apart from a session that ended", async () => {
    const server = new FakeServer();
    server.person = null;
    const { result } = mount(() => ({ session: useSession(), databases: useDatabases() }), { server });
    await settle();
    expect(result.session.person.value).toBeNull();
    expect(result.session.signedIn.value).toBe(false);
    expect(result.session.sessionEnded.value).toBe(false);
    expect(result.session.error.value).toBeNull();
    expect(result.databases.error.value).toMatchObject({ status: 401 });
  });

  it("ends on a 401 from any call once signed in, keeping the person", async () => {
    const { result, server } = mount(() => ({ session: useSession(), databases: useDatabases() }));
    await settle();
    server.person = null;
    await result.databases.refresh();
    expect(result.session.sessionEnded.value).toBe(true);
    expect(result.session.signedIn.value).toBe(false);
    expect(result.session.person.value?.personId).toBe("alice");
  });

  it("asks again when the tab comes back while ended, and carries on when signed in again", async () => {
    const { result, server } = mount(() => ({ session: useSession(), databases: useDatabases() }));
    await settle();
    server.person = null;
    await result.databases.refresh();
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(server.to("/api/v0/me")).toHaveLength(2);
    expect(result.session.sessionEnded.value).toBe(true);
    server.person = { personId: "alice", displayName: "Alice" };
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(server.to("/api/v0/me")).toHaveLength(3);
    expect(result.session.sessionEnded.value).toBe(false);
    expect(result.session.signedIn.value).toBe(true);
  });

  it("doesn't ask on focus while the session is fine", async () => {
    const { server } = mount(() => useSession());
    await settle();
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(server.to("/api/v0/me")).toHaveLength(1);
  });

  it("keeps other failures in error, not as signed out", async () => {
    const server = new FakeServer();
    server.interruptions.push(FakeServer.error(500, "INTERNAL"));
    const { result } = mount(() => useSession(), { server });
    await settle();
    expect(result.error.value).toBeInstanceOf(CromDBError);
    expect(result.sessionEnded.value).toBe(false);
    await result.recheck();
    expect(result.error.value).toBeNull();
    expect(result.signedIn.value).toBe(true);
  });

  it("stops listening when the app is unmounted", async () => {
    const { result, unmount, server } = mount(() => ({ session: useSession(), client: useCromDBClient() }));
    await settle();
    unmount();
    server.person = null;
    await expect(result.client.getMe()).rejects.toMatchObject({ status: 401 });
    expect(result.session.sessionEnded.value).toBe(false);
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(server.to("/api/v0/me")).toHaveLength(2);
  });

  it("signs in and out through the client", async () => {
    const { result } = mount(() => ({ session: useSession(), client: useCromDBClient() }));
    const login = vi.spyOn(result.client, "login").mockImplementation(() => undefined);
    const logout = vi.spyOn(result.client, "logout").mockImplementation(() => undefined);
    result.session.login("/back");
    result.session.logout();
    result.session.logout("/bye");
    expect(login).toHaveBeenCalledWith("/back");
    expect(logout.mock.calls).toEqual([[undefined], ["/bye"]]);
  });

  it("says crossSite when the server answers CROSS_SITE, not signed out and not ended", async () => {
    const server = new FakeServer();
    server.interruptions.push({ ...FakeServer.error(401, "UNAUTHENTICATED", {}, { reason: "CROSS_SITE" }), path: "/api/v0/me" });
    const { result } = mount(() => useSession(), { server });
    await settle();
    expect(result.crossSite.value).toBe(true);
    expect(result.signedIn.value).toBe(false);
    expect(result.sessionEnded.value).toBe(false);
    expect(result.error.value).toBeNull();
    await result.recheck();
    expect(result.crossSite.value).toBe(false);
    expect(result.signedIn.value).toBe(true);
  });

  it("doesn't end the session for a CROSS_SITE from another call", async () => {
    const { result, server } = mount(() => ({ session: useSession(), databases: useDatabases() }));
    await settle();
    server.interruptions.push({ ...FakeServer.error(401, "UNAUTHENTICATED", {}, { reason: "CROSS_SITE" }), path: "/api/v0/databases" });
    await result.databases.refresh();
    expect(result.databases.error.value).toMatchObject({ status: 401, code: "CROSS_SITE" });
    expect(result.session.sessionEnded.value).toBe(false);
    expect(result.session.signedIn.value).toBe(true);
  });
});

describe("useDatabases", () => {
  it("lists the databases and asks again on refresh", async () => {
    const { result, server } = mount(() => useDatabases());
    expect(result.loading.value).toBe(true);
    await settle();
    expect(result.loading.value).toBe(false);
    expect(result.databases.value.map((database) => database.databaseId)).toEqual(["db1"]);
    server.databases.set("db2", []);
    await result.refresh();
    expect(result.databases.value.map((database) => database.databaseId)).toEqual(["db1", "db2"]);
  });

  it("stops its request when the component goes", async () => {
    const server = new FakeServer();
    let release = () => undefined as void;
    server.hold = new Promise((resolve) => (release = resolve));
    const { result, shown } = mount(() => useDatabases(), { server });
    shown.value = [false];
    await settle();
    release();
    await settle();
    expect(result.databases.value).toEqual([]);
    expect(result.error.value).toBeNull();
  });
});
