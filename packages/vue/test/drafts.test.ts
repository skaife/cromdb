import * as fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCromDBClient, useDocument, useNewDocument, useSession } from "../src/index.js";
import { DRAFT_MAX_CHARS, decodeDraft, encodeDraft } from "../src/drafts.js";
import { FakeServer } from "./fake-server.js";
import { mount, mountAll, settle, unmountAll } from "./mount.js";

interface Address {
  city: string;
  zip: string;
  notes?: string;
  due?: Date;
}

const SERVER = encodeURIComponent("https://cromdb.example");
const keyFor = (person: string, id: string, db = "db1") => `cromdb.draft.v1|${SERVER}|${person}|${db}|${id}`;
const newKeyFor = (person: string, name: string, db = "db1") => `cromdb.draft.v1|${SERVER}|${person}|${db}|new|${name}`;
const draftKeys = () => Object.keys(sessionStorage).filter((key) => key.startsWith("cromdb.draft."));
const kept = (key: string) => {
  const text = sessionStorage.getItem(key);
  return text === null ? null : (decodeDraft(text) as Record<string, unknown>);
};

function serverWithAddress(): FakeServer {
  const server = new FakeServer();
  server.databases.set("db1", [{ id: "a1", version: "v1", content: { city: "Oslo", zip: "0150", notes: "first" }, createdAt: new Date(0).toISOString() }]);
  return server;
}

function bobSaves(server: FakeServer, content: Record<string, unknown>): void {
  const document = server.document("db1", "a1");
  if (document === undefined) throw new Error("no a1");
  server.saveDocument(document, content);
}

/** The page is refreshed: the app goes, and a new one starts in the same tab (same storage). */
async function refresh<T>(old: { unmount: () => void }, composable: () => T, server: FakeServer) {
  old.unmount();
  const again = mount(composable, { server });
  await settle();
  return again;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  unmountAll();
  vi.useRealTimers();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

describe("drafts: encoding", () => {
  it("brings back any content as it was, Dates included", async () => {
    const key = fc.constantFrom("a", "b", "__proto__", "x/y", "t~", "0");
    const value = fc.letrec<{ value: unknown }>((tie) => ({
      value: fc.oneof(
        { depthSize: "small" },
        fc.constant(null),
        fc.boolean(),
        fc.integer(),
        fc.string(),
        fc.date({ noInvalidDate: true }),
        fc.array(tie("value"), { maxLength: 3 }),
        fc.dictionary(key, tie("value"), { maxKeys: 3 }),
      ),
    })).value;
    await fc.assert(
      fc.property(value, (original) => {
        expect(decodeDraft(encodeDraft(original))).toEqual(original);
      }),
    );
  });

  it("refuses text it didn't write", () => {
    for (const text of ["", "{", "[]", '{"value":1}', '{"value":{"a":1},"dates":["/b"]}', '{"value":{"a":1},"dates":[3]}']) {
      expect(decodeDraft(text)).toBeUndefined();
    }
  });
});

describe("drafts: kept while editing", () => {
  it("are written 300 ms after the last change, and removed when the draft is clean again", async () => {
    const { result } = mount(() => useDocument<Address>("db1", "a1"), { server: serverWithAddress() });
    await settle();
    result.draft.value!.city = "Bergen";
    await vi.advanceTimersByTimeAsync(200);
    result.draft.value!.zip = "5003";
    await vi.advanceTimersByTimeAsync(200);
    expect(draftKeys()).toEqual([]);
    await vi.advanceTimersByTimeAsync(100);
    expect(kept(keyFor("alice", "a1"))).toMatchObject({ baseVersion: "v1", draft: { content: { city: "Bergen", zip: "5003" } } });
    expect(result.draftKept.value).toBe(true);
    result.draft.value!.city = "Oslo";
    result.draft.value!.zip = "0150";
    await vi.advanceTimersByTimeAsync(300);
    expect(draftKeys()).toEqual([]);
  });

  it("are written at once when the page is hidden or left", async () => {
    const { result } = mount(() => useDocument<Address>("db1", "a1"), { server: serverWithAddress() });
    await settle();
    result.draft.value!.notes = "typed";
    await settle();
    window.dispatchEvent(new Event("pagehide"));
    expect(kept(keyFor("alice", "a1"))).toMatchObject({ draft: { content: { notes: "typed" } } });
    result.draft.value!.notes = "more";
    await settle();
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    try {
      document.dispatchEvent(new Event("visibilitychange"));
    } finally {
      Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    }
    expect(kept(keyFor("alice", "a1"))).toMatchObject({ draft: { content: { notes: "more" } } });
  });

  it("are removed by save(), discard() and remove()", async () => {
    const server = serverWithAddress();
    const { result } = mount(() => useDocument<Address>("db1", "a1"), { server });
    await settle();
    result.draft.value!.notes = "one";
    await vi.advanceTimersByTimeAsync(300);
    expect(await result.save()).toBe(true);
    expect(draftKeys()).toEqual([]);
    result.draft.value!.notes = "two";
    await vi.advanceTimersByTimeAsync(300);
    result.discard();
    expect(draftKeys()).toEqual([]);
    result.draft.value!.notes = "three";
    await vi.advanceTimersByTimeAsync(300);
    expect(await result.remove()).toBe(true);
    expect(draftKeys()).toEqual([]);
  });

  it("aren't kept with draft: false, or when the app turns drafts off", async () => {
    for (const setup of [{ draft: false }, {}]) {
      const { result, unmount } = mount(() => useDocument<Address>("db1", "a1", setup), {
        server: serverWithAddress(),
        ...("draft" in setup ? {} : { plugin: { drafts: false } }),
      });
      await settle();
      result.draft.value!.notes = "typed";
      await vi.advanceTimersByTimeAsync(300);
      expect(draftKeys()).toEqual([]);
      expect(result.draftKept.value).toBe(false);
      unmount();
    }
  });

  it("aren't kept when the tab has no storage, and the form still works", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("no", "SecurityError");
    });
    const { result } = mount(() => useDocument<Address>("db1", "a1"), { server: serverWithAddress() });
    await settle();
    expect(result.draftKept.value).toBe(false);
    result.draft.value!.notes = "typed";
    await vi.advanceTimersByTimeAsync(300);
    expect(await result.save()).toBe(true);
  });
});

describe("drafts: size", () => {
  it("drop base first when too big, then keep nothing and say so", async () => {
    const server = serverWithAddress();
    const big = "b".repeat(DRAFT_MAX_CHARS * 0.6);
    server.document("db1", "a1")!.content["notes"] = big;
    const { result } = mount(() => useDocument<Address>("db1", "a1"), { server });
    await settle();
    result.draft.value!.notes = "m".repeat(DRAFT_MAX_CHARS * 0.6);
    await vi.advanceTimersByTimeAsync(300);
    expect(result.draftKept.value).toBe(true);
    expect(kept(keyFor("alice", "a1"))).toMatchObject({ base: null, baseVersion: "v1" });
    result.draft.value!.notes = "m".repeat(DRAFT_MAX_CHARS + 1);
    await vi.advanceTimersByTimeAsync(300);
    expect(result.draftKept.value).toBe(false);
    expect(draftKeys()).toEqual([]);
  });

  it("drop base first when the quota is full, and never remove another draft to make room", async () => {
    sessionStorage.setItem("cromdb.draft.v1|other", "kept");
    const realSet = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
      if (value.includes('"base":{')) throw new DOMException("full", "QuotaExceededError");
      realSet.call(this, key, value);
    });
    const { result } = mount(() => useDocument<Address>("db1", "a1"), { server: serverWithAddress() });
    await settle();
    result.draft.value!.notes = "typed";
    await vi.advanceTimersByTimeAsync(300);
    expect(result.draftKept.value).toBe(true);
    expect(kept(keyFor("alice", "a1"))).toMatchObject({ base: null, draft: { content: { notes: "typed" } } });
    expect(sessionStorage.getItem("cromdb.draft.v1|other")).toBe("kept");
  });
});

describe("drafts: restored after a refresh", () => {
  it("brings the draft back, and says so", async () => {
    const server = serverWithAddress();
    const form = () => useDocument<Address>("db1", "a1", { computed: ["/zip"] });
    const first = mount(form, { server });
    await settle();
    first.result.draft.value!.city = "Bergen";
    first.result.draft.value!.due = new Date(Date.UTC(2026, 4, 1));
    first.result.markEdited("/city");
    await vi.advanceTimersByTimeAsync(300);
    const { result } = await refresh(first, form, server);
    expect(result.draft.value).toEqual({ city: "Bergen", zip: "0150", notes: "first", due: new Date(Date.UTC(2026, 4, 1)) });
    expect(result.draftRestored.value).toBe(true);
    expect(result.dirty.value).toBe(true);
    expect(result.stale.value).toBeNull();
    expect(await result.save()).toBe(true);
    expect(result.draftRestored.value).toBe(false);
    expect(draftKeys()).toEqual([]);
  });

  it("starts the someone-saved-first flow at load when the document moved on", async () => {
    const server = serverWithAddress();
    const form = () => useDocument<Address>("db1", "a1");
    const first = mount(form, { server });
    await settle();
    first.result.draft.value!.city = "Bergen";
    await vi.advanceTimersByTimeAsync(300);
    first.unmount();
    bobSaves(server, { city: "Oslo", zip: "0150", notes: "bob" });
    const { result } = mount(form, { server });
    await settle();
    expect(result.draftRestored.value).toBe(true);
    expect(result.stale.value).toMatchObject({ reason: "changed", mine: { content: { city: "Bergen", notes: "first" } }, base: { content: { city: "Oslo", notes: "first" } } });
    expect(result.stale.value?.pending.map((change) => change.field)).toEqual(["/city"]);
    expect(result.draft.value?.notes).toBe("bob");
    expect(result.unsavedWork.value).toBe(true);
  });

  it("doesn't guess without base: a restored draft someone already matched starts no already-made state", async () => {
    const server = serverWithAddress();
    sessionStorage.setItem(keyFor("alice", "a1"), encodeDraft({ savedAt: "", baseVersion: "v1", base: null, parentId: null, draft: { content: { city: "Bergen", zip: "5003", notes: "first" }, readers: [], writers: [] }, marked: [], markedAny: false }));
    bobSaves(server, { city: "Bergen", zip: "5003", notes: "first" });
    const { result } = mount(() => useDocument<Address>("db1", "a1"), { server });
    await settle();
    expect(result.draftRestored.value).toBe(true);
    expect(result.alreadyMade.value).toBeNull();
    expect(result.stale.value).toMatchObject({ reason: "changed", base: null });
  });

  it("brings the someone-saved-first state back as it was, restored fields included", async () => {
    const server = serverWithAddress();
    const form = () => useDocument<Address>("db1", "a1");
    const first = mount(form, { server });
    await settle();
    first.result.draft.value!.city = "Bergen";
    first.result.draft.value!.zip = "5003";
    bobSaves(server, { city: "Oslo", zip: "0150", notes: "bob" });
    expect(await first.result.save()).toBe(false);
    first.result.restore("/city");
    await vi.advanceTimersByTimeAsync(300);
    const { result } = await refresh(first, form, server);
    expect(result.stale.value?.reason).toBe("changed");
    expect(result.stale.value?.theirs?.version).toBe(server.document("db1", "a1")!.version);
    expect(result.stale.value?.changes.find((change) => change.field === "/city")?.restored).toBe(true);
    expect(result.stale.value?.pending.map((change) => change.field)).toEqual(["/zip"]);
    expect(result.draft.value).toMatchObject({ city: "Bergen", zip: "0150", notes: "bob" });
    result.restore("/zip");
    expect(result.stale.value?.pending).toEqual([]);
  });

  it("keeps the draft of a document that went, to save as a new one under its old parent", async () => {
    const server = serverWithAddress();
    const list = server.databases.get("db1")!;
    list.push({ id: "p0", version: "v1", content: {}, createdAt: "" });
    list[0]!.parentId = "p0";
    const form = () => useDocument<Address>("db1", "a1");
    const first = mount(form, { server });
    await settle();
    first.result.draft.value!.notes = "mine";
    await vi.advanceTimersByTimeAsync(300);
    first.unmount();
    server.databases.set("db1", list.filter((document) => document.id !== "a1"));
    const { result } = mount(form, { server });
    await settle();
    expect(result.draftRestored.value).toBe(true);
    expect(result.stale.value).toMatchObject({ reason: "gone", canSaveAsNew: true, base: { content: { notes: "first" } } });
    expect(result.draft.value?.notes).toBe("mine");
    expect(result.unsavedWork.value).toBe(true);
    const created = await result.saveAsNew();
    expect(created).toMatchObject({ parentId: "p0", content: { notes: "mine" } });
    expect(draftKeys()).toEqual([]);
  });

  it("isn't written over before it was looked at, and loses to what was typed first", async () => {
    const server = serverWithAddress();
    let release: () => void = () => undefined;
    server.hold = new Promise((resolve) => (release = resolve));
    sessionStorage.setItem(keyFor("alice", "a1"), encodeDraft({ savedAt: "", baseVersion: "v1", base: null, parentId: null, draft: { content: { city: "Kept", zip: "1" }, readers: [], writers: [] }, marked: [], markedAny: false }));
    const { result } = mount(() => useDocument<Address>("db1", "a1"), { server });
    await vi.advanceTimersByTimeAsync(1000);
    expect(kept(keyFor("alice", "a1"))).toMatchObject({ draft: { content: { city: "Kept" } } });
    release();
    server.hold = undefined;
    await settle();
    expect(result.draft.value?.city).toBe("Kept");
  });

  it("ignores what it can't read", async () => {
    sessionStorage.setItem(keyFor("alice", "a1"), "{not a draft");
    const { result } = mount(() => useDocument<Address>("db1", "a1"), { server: serverWithAddress() });
    await settle();
    expect(result.draft.value?.city).toBe("Oslo");
    expect(result.draftRestored.value).toBe(false);
  });
});

describe("drafts: the session", () => {
  it("are written at once, and kept, when the session ends mid-edit", async () => {
    const server = serverWithAddress();
    const { results } = mountAll<unknown>([() => useDocument<Address>("db1", "a1"), () => useSession()], { server });
    const [edited, session] = results as [ReturnType<typeof useDocument<Address>>, ReturnType<typeof useSession>];
    await settle();
    edited.draft.value!.notes = "typed";
    server.person = null;
    expect(await edited.save()).toBe(false);
    expect(edited.error.value).toMatchObject({ code: "UNAUTHENTICATED" });
    expect(edited.stale.value).toBeNull();
    expect(edited.draft.value?.notes).toBe("typed");
    expect(session.sessionEnded.value).toBe(true);
    expect(kept(keyFor("alice", "a1"))).toMatchObject({ draft: { content: { notes: "typed" } } });
  });

  it("stop the background checks while the session has ended", async () => {
    const server = serverWithAddress();
    const { result } = mount(() => useDocument<Address>("db1", "a1", { checkEvery: 10 }), { server });
    await settle();
    server.person = null;
    await vi.advanceTimersByTimeAsync(10_000);
    await settle();
    const gets = () => server.requests.filter((request) => request.method === "GET" && request.path.endsWith("/documents/a1")).length;
    const before = gets();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(gets()).toBe(before);
    expect(result.draft.value?.city).toBe("Oslo");
  });

  it("come back after signing in again, the someone-saved-first flow with them", async () => {
    const server = serverWithAddress();
    const form = () => useDocument<Address>("db1", "a1");
    const first = mountAll<unknown>([form, () => useSession(), () => useCromDBClient()], { server });
    await settle();
    const edited = first.results[0] as ReturnType<typeof form>;
    const session = first.results[1] as ReturnType<typeof useSession>;
    const login = vi.spyOn(first.results[2] as ReturnType<typeof useCromDBClient>, "login").mockImplementation(() => undefined);
    edited.draft.value!.city = "Bergen";
    server.person = null;
    await edited.save();
    session.login();
    expect(login).toHaveBeenCalled();
    server.person = { personId: "alice", displayName: "Alice" };
    bobSaves(server, { city: "Oslo", zip: "0150", notes: "bob" });
    const { result } = await refresh(first, form, server);
    expect(result.draftRestored.value).toBe(true);
    expect(result.stale.value?.reason).toBe("changed");
    expect(result.stale.value?.mine.content.city).toBe("Bergen");
  });

  it("are all removed by logout(), before the page is left, and no more are written", async () => {
    sessionStorage.setItem(keyFor("alice", "other"), "x");
    const server = serverWithAddress();
    const { results } = mountAll<unknown>([() => useDocument<Address>("db1", "a1"), () => useSession(), () => useCromDBClient()], { server });
    await settle();
    const edited = results[0] as ReturnType<typeof useDocument<Address>>;
    const logout = vi.spyOn(results[2] as ReturnType<typeof useCromDBClient>, "logout").mockImplementation(() => {
      expect(draftKeys()).toEqual([]);
    });
    edited.draft.value!.notes = "typed";
    await vi.advanceTimersByTimeAsync(300);
    expect(draftKeys()).toHaveLength(2);
    (results[1] as ReturnType<typeof useSession>).logout();
    expect(logout).toHaveBeenCalled();
    window.dispatchEvent(new Event("pagehide"));
    edited.draft.value!.notes = "more";
    await vi.advanceTimersByTimeAsync(300);
    expect(draftKeys()).toEqual([]);
  });

  it("of another person are removed when someone signs in, and never shown", async () => {
    sessionStorage.setItem(keyFor("bob", "a1"), "bob's");
    sessionStorage.setItem(keyFor("alice", "a2"), encodeDraft({}));
    sessionStorage.setItem(`cromdb.draft.v1|${encodeURIComponent("https://elsewhere.example")}|bob|db1|a1`, "another server");
    const server = serverWithAddress();
    const { results } = mountAll<unknown>([() => useDocument<Address>("db1", "a1"), () => useSession()], { server });
    await settle();
    expect(draftKeys().sort()).toEqual([keyFor("alice", "a2"), `cromdb.draft.v1|${encodeURIComponent("https://elsewhere.example")}|bob|db1|a1`]);
    const edited = results[0] as ReturnType<typeof useDocument<Address>>;
    const session = results[1] as ReturnType<typeof useSession>;
    edited.draft.value!.notes = "alice's";
    await vi.advanceTimersByTimeAsync(300);
    // Alice's session ends; Bob signs in, in another tab; this tab comes back.
    server.person = null;
    await edited.save();
    server.person = { personId: "bob", displayName: "Bob" };
    await session.recheck();
    await settle();
    expect(session.person.value?.personId).toBe("bob");
    expect(edited.draft.value?.notes).toBe("first");
    expect(edited.dirty.value).toBe(false);
    expect(draftKeys().filter((key) => key.includes("cromdb.example"))).toEqual([]);
  });
});

describe("drafts: leaving the page", () => {
  const leave = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };

  it("asks only while there is unsaved work", async () => {
    const { result } = mount(() => useDocument<Address>("db1", "a1"), { server: serverWithAddress() });
    await settle();
    expect(leave()).toBe(false);
    result.draft.value!.notes = "typed";
    await settle();
    expect(leave()).toBe(true);
    result.discard();
    await settle();
    expect(leave()).toBe(false);
  });

  it("doesn't ask with warnOnUnload: false, or when going to sign in with the draft kept", async () => {
    const quiet = mount(() => useDocument<Address>("db1", "a1", { warnOnUnload: false }), { server: serverWithAddress() });
    await settle();
    quiet.result.draft.value!.notes = "typed";
    await settle();
    expect(leave()).toBe(false);
    quiet.unmount();

    const { results } = mountAll<unknown>([() => useDocument<Address>("db1", "a1"), () => useSession(), () => useCromDBClient()], { server: serverWithAddress() });
    await settle();
    vi.spyOn(results[2] as ReturnType<typeof useCromDBClient>, "login").mockImplementation(() => undefined);
    (results[0] as ReturnType<typeof useDocument<Address>>).draft.value!.notes = "typed";
    await settle();
    expect(leave()).toBe(true);
    (results[1] as ReturnType<typeof useSession>).login();
    expect(leave()).toBe(false);
  });
});

describe("drafts: new documents", () => {
  it("are kept under their draftKey and come back, until saved", async () => {
    const server = new FakeServer();
    const form = () => useNewDocument<Address>("db1", { draftKey: "contact", initial: () => ({ city: "", zip: "" }), readers: ["alice"] });
    const first = mount(form, { server });
    await settle();
    first.result.draft.value.city = "Oslo";
    first.result.readers.value = ["alice", "bob"];
    await vi.advanceTimersByTimeAsync(300);
    expect(kept(newKeyFor("alice", "contact"))).toMatchObject({ draft: { city: "Oslo" }, readers: ["alice", "bob"] });
    const { result } = await refresh(first, form, server);
    expect(result.draftRestored.value).toBe(true);
    expect(result.draft.value).toEqual({ city: "Oslo", zip: "" });
    expect(result.readers.value).toEqual(["alice", "bob"]);
    expect(await result.save()).not.toBeNull();
    expect(result.draftRestored.value).toBe(false);
    expect(draftKeys()).toEqual([]);
  });

  it("are keyed by parent when there is no draftKey, and removed by discard()", async () => {
    const server = new FakeServer();
    const { results } = mountAll(
      [() => useNewDocument<Address>("db1", { parentId: "p1" }), () => useNewDocument<Address>("db1", { draft: false }), () => useNewDocument<Address>("db1")],
      { server },
    );
    await settle();
    const [underP1, off, plain] = results as ReturnType<typeof useNewDocument<Address>>[];
    underP1!.draft.value.city = "a";
    off!.draft.value.city = "b";
    plain!.draft.value.city = "c";
    await vi.advanceTimersByTimeAsync(300);
    expect(draftKeys().sort()).toEqual([newKeyFor("alice", ""), newKeyFor("alice", "p1")]);
    expect(off!.draftKept.value).toBe(false);
    underP1!.discard();
    plain!.discard();
    expect(draftKeys()).toEqual([]);
  });
});
