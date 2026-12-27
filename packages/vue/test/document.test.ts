import { afterEach, describe, expect, it, vi } from "vitest";
import { computed, ref, watch } from "vue";
import { hasField, valueAt } from "../src/fields.js";
import type { StoredDocument } from "@cromdb/client";
import { useDocument, useFind, useNewDocument, type DocumentOptions, type EditedDocument, type NewDocument } from "../src/index.js";
import { addComputedFields, addDefaultValue } from "../src/internal.js";
import { FakeServer } from "./fake-server.js";
import { mount, mountAll, settle, unmountAll } from "./mount.js";

interface Address {
  city: string;
  zip: string;
  notes?: string;
  due?: Date;
}

const ZIPS: Record<string, string> = { Oslo: "0150", Bergen: "5003", Tromsø: "9008" };

function serverWithAddress(): FakeServer {
  const server = new FakeServer();
  server.databases.set("db1", [{ id: "a1", version: "v1", content: { city: "Oslo", zip: "0150", notes: "first" }, createdAt: new Date(0).toISOString() }]);
  return server;
}

/** A form: useDocument, and the zip computed from the city as an app would, by a watch on the draft. */
function addressForm(options: DocumentOptions = { computed: ["/zip"] }) {
  const edited = useDocument<Address>("db1", "a1", options);
  watch(
    () => edited.draft.value?.city,
    (city) => {
      if (edited.draft.value !== null && city !== undefined) edited.draft.value.zip = ZIPS[city] ?? "";
    },
  );
  return edited;
}

/** Bob saves the document on the server. */
function bobSaves(server: FakeServer, content: Record<string, unknown>, more: { readers?: string[] } = {}): void {
  const document = server.document("db1", "a1");
  if (document === undefined) throw new Error("no a1");
  server.saveDocument(document, content, more);
}

const puts = (server: FakeServer) => server.requests.filter((request) => request.method === "PUT");

afterEach(() => {
  unmountAll();
  vi.useRealTimers();
  sessionStorage.clear();
});

describe("useDocument: the draft", () => {
  it("is a copy: edits change only the draft until save()", async () => {
    const { result, server } = mount(() => addressForm(), { server: serverWithAddress() });
    await settle();
    expect(result.draft.value).toEqual({ city: "Oslo", zip: "0150", notes: "first" });
    expect(result.dirty.value).toBe(false);
    result.draft.value!.city = "Bergen";
    await settle();
    expect(result.draft.value?.zip).toBe("5003");
    expect(result.document.value?.content.city).toBe("Oslo");
    expect(result.dirty.value).toBe(true);
    expect(result.unsavedWork.value).toBe(true);
    expect(await result.save()).toBe(true);
    expect(puts(server)[0]).toMatchObject({ ifMatch: "v1", body: { content: { city: "Bergen", zip: "5003", notes: "first" } } });
    expect(result.document.value?.version).toBe("v2");
    expect(result.dirty.value).toBe(false);
    expect(server.document("db1", "a1")?.content.city).toBe("Bergen");
  });

  it("keeps what was typed while a save was on its way", async () => {
    const { result, server } = mount(() => addressForm(), { server: serverWithAddress() });
    await settle();
    result.draft.value!.notes = "second";
    let release = () => undefined as void;
    server.hold = new Promise((resolve) => (release = resolve));
    const saving = result.save();
    expect(result.saving.value).toBe(true);
    result.draft.value!.notes = "third";
    server.hold = undefined;
    release();
    expect(await saving).toBe(true);
    expect(result.document.value?.content.notes).toBe("second");
    expect(result.draft.value?.notes).toBe("third");
    expect(result.dirty.value).toBe(true);
  });

  it("saves readers and writers, and Dates as datetimes", async () => {
    const { result, server } = mount(() => useDocument<Address>("db1", "a1"), { server: serverWithAddress() });
    await settle();
    result.readers.value = ["alice"];
    result.draft.value!.due = new Date("2026-12-24T09:00:00.000Z");
    expect(await result.save()).toBe(true);
    expect(puts(server)[0]?.body).toMatchObject({ readers: ["alice"], fieldTypes: { "/due": "datetime" }, content: { due: "2026-12-24T09:00:00.000Z" } });
    expect(result.draft.value?.due).toBeInstanceOf(Date);
    expect(result.dirty.value).toBe(false);
  });

  it("discard() puts the draft back; reload() loads it again", async () => {
    const { result, server } = mount(() => addressForm(), { server: serverWithAddress() });
    await settle();
    result.draft.value!.notes = "x";
    result.discard();
    expect(result.draft.value?.notes).toBe("first");
    bobSaves(server, { city: "Tromsø", zip: "9008" });
    result.draft.value!.notes = "y";
    await result.reload();
    expect(result.draft.value).toEqual({ city: "Tromsø", zip: "9008" });
    expect(result.dirty.value).toBe(false);
  });

  it("remove() deletes the version loaded; refused when someone saved meanwhile", async () => {
    const first = mount(() => useDocument("db1", "a1"), { server: serverWithAddress() });
    await settle();
    bobSaves(first.server, { city: "Bergen" });
    expect(await first.result.remove()).toBe(false);
    expect(first.result.error.value).toMatchObject({ code: "STALE_VERSION" });
    expect(first.result.changedElsewhere.value).toBe("changed");
    await first.result.reload();
    expect(await first.result.remove()).toBe(true);
    expect(first.server.document("db1", "a1")).toBeUndefined();
    expect(first.result.document.value).toBeNull();
  });

  it("says NOT_FOUND for a document that isn't there", async () => {
    const { result } = mount(() => useDocument("db1", "nope"), { server: serverWithAddress() });
    await settle();
    expect(result.error.value).toMatchObject({ code: "NOT_FOUND" });
    expect(result.draft.value).toBeNull();
    expect(await result.save()).toBe(false);
  });

  it("keeps the draft and starts nothing when the session has ended (401)", async () => {
    const { result, server } = mount(() => addressForm(), { server: serverWithAddress() });
    await settle();
    result.draft.value!.notes = "unsaved";
    server.person = null;
    expect(await result.save()).toBe(false);
    expect(result.error.value).toMatchObject({ status: 401 });
    expect(result.stale.value).toBeNull();
    expect(result.draft.value?.notes).toBe("unsaved");
  });
});

describe("useDocument: fields missing at first", () => {
  it("notices a field the draft or a reload adds after loading", async () => {
    const { result, server } = mount(
      () => {
        const edited = useDocument<Address & { tags?: { first?: string } }>("db1", "a1");
        return {
          edited,
          due: computed(() => valueAt(edited.draft.value, "/due")),
          first: computed(() => valueAt(edited.draft.value, "/tags/first")),
          hasFirst: computed(() => hasField(edited.draft.value, "/tags/first")),
        };
      },
      { server: serverWithAddress() },
    );
    await settle();
    expect(result.due.value).toBeUndefined();
    expect(result.first.value).toBeUndefined();
    expect(result.hasFirst.value).toBe(false);
    const due = new Date(86_400_000);
    result.edited.draft.value!.due = due;
    result.edited.draft.value!.tags = {};
    expect(result.due.value).toEqual(due);
    expect(result.hasFirst.value).toBe(false);
    result.edited.draft.value!.tags.first = "milk";
    expect(result.first.value).toBe("milk");
    expect(result.hasFirst.value).toBe(true);
    delete result.edited.draft.value!.tags.first;
    expect(result.first.value).toBeUndefined();
    expect(result.hasFirst.value).toBe(false);
    bobSaves(server, { city: "Oslo", zip: "0150", tags: { first: "bread" } });
    await result.edited.reload();
    expect(result.first.value).toBe("bread");
    expect(result.hasFirst.value).toBe(true);
  });
});

describe("useDocument: one state per document in an app", () => {
  it("shares the draft between components, and keeps it while any of them is shown", async () => {
    const server = serverWithAddress();
    const { results, shown } = mountAll([() => useDocument<Address>("db1", "a1"), () => useDocument<Address>("db1", "a1")], { server });
    await settle();
    expect(server.requests.filter((request) => request.path.endsWith("/documents/a1"))).toHaveLength(1);
    results[0]!.draft.value!.notes = "shared";
    expect(results[1]?.draft.value?.notes).toBe("shared");
    shown.value = [false, true];
    await settle();
    expect(results[1]?.draft.value?.notes).toBe("shared");
    shown.value = [false, false];
    await settle();
    shown.value = [true, false];
    await settle();
    // Nothing held it any more: a fresh load, and the edit back from the tab's storage.
    expect(results[0]?.draft.value?.notes).toBe("shared");
    expect(results[0]?.draftRestored.value).toBe(true);
    expect(server.requests.filter((request) => request.method === "GET" && request.path.endsWith("/documents/a1"))).toHaveLength(2);
  });

  it("starts afresh when nothing holds it any more and drafts are off", async () => {
    const server = serverWithAddress();
    const { results, shown } = mountAll([() => useDocument<Address>("db1", "a1", { draft: false })], { server });
    await settle();
    results[0]!.draft.value!.notes = "mine";
    shown.value = [false];
    await settle();
    shown.value = [true];
    await settle();
    expect(results[0]?.draft.value?.notes).toBe("first");
    expect(results[0]?.draftKept.value).toBe(false);
  });

  it("follows the document ID", async () => {
    const server = serverWithAddress();
    server.addDocuments("db1", 1);
    const id = ref<string | null>("a1");
    const { result } = mount(() => useDocument<Record<string, unknown>>("db1", id), { server });
    await settle();
    expect(result.draft.value?.["city"]).toBe("Oslo");
    id.value = "d1";
    await settle();
    expect(result.draft.value?.["n"]).toBe(1);
    id.value = null;
    await settle();
    expect(result.draft.value).toBeNull();
    expect(await result.save()).toBe(false);
  });
});

describe("useDocument: a document the caller has", () => {
  /** a1 as a list reads it. */
  async function listed(server: FakeServer): Promise<StoredDocument<Address>> {
    const { result, unmount } = mount(() => useFind<Address>("db1"), { server });
    await settle();
    const found = result.documents.value.find((document) => document.id === "a1");
    unmount();
    if (found === undefined) throw new Error("a1 not listed");
    return found;
  }
  const gets = (server: FakeServer) => server.requests.filter((request) => request.method === "GET" && request.path.endsWith("/documents/a1"));

  it("shows it at once, with no GET, and saves over its version", async () => {
    const server = serverWithAddress();
    const given = await listed(server);
    const { result } = mount(() => useDocument<Address>("db1", "a1", { document: given, checkEvery: false, checkOnFocus: false }), { server });
    expect(result.document.value?.version).toBe("v1");
    expect(result.draft.value?.city).toBe("Oslo");
    expect(result.loading.value).toBe(false);
    await settle();
    expect(gets(server)).toHaveLength(0);
    result.draft.value!.notes = "edited";
    expect(await result.save()).toBe(true);
    expect(server.document("db1", "a1")?.content["notes"]).toBe("edited");
    expect(gets(server)).toHaveLength(0);
  });

  it("starts no timer and no focus check with checks off", async () => {
    vi.useFakeTimers();
    try {
      const server = serverWithAddress();
      const given = await listed(server);
      mount(() => useDocument<Address>("db1", "a1", { document: given, checkEvery: false, checkOnFocus: false, draft: false }), { server });
      await settle();
      expect(vi.getTimerCount()).toBe(0);
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(120_000);
      expect(gets(server)).toHaveLength(0);
    } finally {
      unmountAll();
      vi.useRealTimers();
    }
  });

  it("is loaded as usual when the document given is another one", async () => {
    const server = serverWithAddress();
    server.addDocuments("db1", 1);
    const { result: list, unmount } = mount(() => useFind<Address>("db1"), { server });
    await settle();
    const other = list.documents.value.find((document) => document.id === "d1");
    unmount();
    const { result } = mount(() => useDocument<Address>("db1", "a1", { document: other }), { server });
    await settle();
    expect(gets(server)).toHaveLength(1);
    expect(result.draft.value?.city).toBe("Oslo");
  });

  it("takes a newer copy (the list refreshed) while nothing is unsaved, and never over unsaved work", async () => {
    const server = serverWithAddress();
    const given = ref<StoredDocument<Address>>(await listed(server));
    const { result } = mount(() => useDocument<Address>("db1", "a1", { document: given, checkEvery: false, checkOnFocus: false }), { server });
    await settle();
    bobSaves(server, { city: "Bergen", zip: "5003", notes: "bob" });
    given.value = await listed(server);
    await settle();
    expect(result.document.value?.version).toBe(given.value.version);
    expect(result.draft.value?.city).toBe("Bergen");

    result.draft.value!.notes = "mine";
    bobSaves(server, { city: "Tromsø", zip: "9008", notes: "bob again" });
    given.value = await listed(server);
    await settle();
    // Unsaved work: the copy is not taken; a save finds Bob's version as usual.
    expect(result.draft.value).toMatchObject({ city: "Bergen", notes: "mine" });
    expect(await result.save()).toBe(false);
    expect(result.stale.value?.reason).toBe("changed");
    expect(gets(server)).toHaveLength(1);
  });

  it("takes whether it is in conflict, and the access, from a copy of the version it shows", async () => {
    const server = serverWithAddress();
    const given = ref<StoredDocument<Address>>(await listed(server));
    const { result } = mount(() => useDocument<Address>("db1", "a1", { document: given, checkEvery: false, checkOnFocus: false }), { server });
    await settle();
    expect(result.inConflict.value).toBe(false);

    // A conflict arrives (the version shown stays the same: it won for now).
    server.conflicts.set("a1", { version: "c1", versionIds: ["a1", "a1-other"] });
    given.value = await listed(server);
    await settle();
    expect(given.value.version).toBe("v1");
    expect(result.inConflict.value).toBe(true);

    // Resolved elsewhere, at the same version.
    server.conflicts.delete("a1");
    given.value = await listed(server);
    await settle();
    expect(result.inConflict.value).toBe(false);

    // Access lost, then gained, at the same version.
    const stored = server.document("db1", "a1")!;
    stored.access = { read: true, update: false, delete: false };
    given.value = await listed(server);
    await settle();
    expect(result.access.value).toEqual({ read: true, update: false, delete: false });
    stored.access = { read: true, update: true, delete: true };
    given.value = await listed(server);
    await settle();
    expect(result.access.value).toEqual({ read: true, update: true, delete: true });
    expect(gets(server)).toHaveLength(0);
  });

  it("takes them over unsaved work without touching the draft, and not while a save is on its way", async () => {
    const server = serverWithAddress();
    const given = ref<StoredDocument<Address>>(await listed(server));
    const { result } = mount(() => useDocument<Address>("db1", "a1", { document: given, checkEvery: false, checkOnFocus: false }), { server });
    await settle();
    result.draft.value!.notes = "mine";
    server.conflicts.set("a1", { version: "c1", versionIds: ["a1", "a1-other"] });
    given.value = await listed(server);
    await settle();
    expect(result.inConflict.value).toBe(true);
    expect(result.draft.value?.notes).toBe("mine");
    expect(result.dirty.value).toBe(true);

    // A save on its way: a copy given meanwhile changes nothing; the save's answer counts.
    let release = () => {};
    server.hold = new Promise<void>((resolve) => (release = resolve));
    const saving = result.save();
    await settle();
    server.conflicts.delete("a1");
    const copy = { ...given.value, inConflict: false, access: { read: true, update: false, delete: false } };
    given.value = copy;
    await settle();
    expect(result.inConflict.value).toBe(true);
    expect(result.access.value?.update).toBe(true);
    server.hold = undefined;
    release();
    expect(await saving).toBe(true);
    expect(result.inConflict.value).toBe(false);
    expect(result.access.value?.update).toBe(true);
  });

  it("gives a component that opens it later the newer copy too", async () => {
    const server = serverWithAddress();
    const first = await listed(server);
    bobSaves(server, { city: "Bergen", zip: "5003" });
    const second = await listed(server);
    const { results } = mountAll(
      [() => useDocument<Address>("db1", "a1", { document: first, checkEvery: false }), () => useDocument<Address>("db1", "a1", { document: second, checkEvery: false })],
      { server },
    );
    await settle();
    expect(results[0]?.draft.value?.city).toBe("Bergen");
    expect(results[1]?.document.value?.version).toBe(second.version);
    expect(gets(server)).toHaveLength(0);
  });
});

describe("useDocument: someone else saved first", () => {
  it("loads theirs into the draft and keeps mine and base read-only, with the changes", async () => {
    const { result, server } = mount(() => addressForm(), { server: serverWithAddress() });
    await settle();
    result.draft.value!.city = "Bergen";
    result.draft.value!.notes = "mine";
    await settle();
    bobSaves(server, { city: "Oslo", zip: "0150", notes: "bob's" });
    expect(await result.save()).toBe(false);
    const stale = result.stale.value!;
    expect(stale.reason).toBe("changed");
    expect(stale.mine.content).toEqual({ city: "Bergen", zip: "5003", notes: "mine" });
    expect(stale.base?.content).toEqual({ city: "Oslo", zip: "0150", notes: "first" });
    expect(stale.theirs?.version).toBe("v2");
    expect(result.draft.value).toEqual({ city: "Oslo", zip: "0150", notes: "bob's" });
    expect(result.document.value?.version).toBe("v2");
    expect(stale.changes.map((change) => [change.field, change.edited, change.mine, change.theirs])).toEqual([
      ["/city", true, "Bergen", "Oslo"],
      ["/notes", true, "mine", "bob's"],
      ["/zip", false, "5003", "0150"],
    ]);
    expect(stale.pending.map((change) => change.field)).toEqual(["/city", "/notes"]);
    expect(result.dirty.value).toBe(false);
    expect(result.unsavedWork.value).toBe(true);
    expect(result.error.value).toBeNull();
  });

  it("restore() puts mine back as typing would, so computed fields recalculate", async () => {
    const { result, server } = mount(() => addressForm(), { server: serverWithAddress() });
    await settle();
    result.draft.value!.city = "Bergen";
    await settle();
    bobSaves(server, { city: "Oslo", zip: "0150", notes: "bob's" });
    await result.save();
    result.restore("/city");
    await settle();
    expect(result.draft.value).toEqual({ city: "Bergen", zip: "5003", notes: "bob's" });
    expect(result.stale.value?.changes.find((change) => change.field === "/city")?.restored).toBe(true);
    expect(result.stale.value?.pending).toEqual([]);
    expect(await result.save()).toBe(true);
    expect(result.stale.value).toBeNull();
    expect(server.document("db1", "a1")?.content).toEqual({ city: "Bergen", zip: "5003", notes: "bob's" });
  });

  it("restores a field mine removed by removing it, and readers as a list", async () => {
    const { result, server } = mount(() => useDocument<Address>("db1", "a1"), { server: serverWithAddress() });
    await settle();
    delete result.draft.value!.notes;
    result.readers.value = ["alice"];
    bobSaves(server, { city: "Oslo", zip: "0150", notes: "bob's" }, { readers: ["bob"] });
    await result.save();
    const changes = result.stale.value!.changes;
    expect(changes.map((change) => [change.field, change.presence])).toEqual([
      ["readers", "both"],
      ["/notes", "theirsOnly"],
    ]);
    result.restore("/notes");
    result.restore("readers");
    expect(result.draft.value).toEqual({ city: "Oslo", zip: "0150" });
    expect(result.readers.value).toEqual(["alice"]);
  });

  it("restoring a field theirs doesn't have adds it so watches see it", async () => {
    const { result, server } = mount(() => useDocument<Address>("db1", "a1"), { server: serverWithAddress() });
    await settle();
    const seen: (string | undefined)[] = [];
    watch(
      () => result.draft.value?.notes,
      (notes) => seen.push(notes),
    );
    result.draft.value!.notes = "mine";
    await settle();
    bobSaves(server, { city: "Oslo", zip: "0150" });
    await result.save();
    await settle();
    expect(result.stale.value?.changes.map((change) => [change.field, change.presence])).toEqual([["/notes", "mineOnly"]]);
    result.restore("/notes");
    await settle();
    expect(result.draft.value?.notes).toBe("mine");
    expect(seen).toEqual(["mine", undefined, "mine"]);
  });

  it("counts only marked fields once the app marks any, and never restores a noRestore field", async () => {
    const { result, server } = mount(() => addressForm({ noRestore: ["/notes"] }), { server: serverWithAddress() });
    await settle();
    result.draft.value!.city = "Bergen";
    result.markEdited("/city");
    result.draft.value!.notes = "mine";
    await settle();
    bobSaves(server, { city: "Oslo", zip: "0150", notes: "bob's" });
    await result.save();
    const changes = result.stale.value!.changes;
    expect(changes.map((change) => [change.field, change.edited, change.restorable])).toEqual([
      ["/city", true, true],
      ["/notes", false, false],
      ["/zip", false, true],
    ]);
    expect(() => result.restore("/notes")).toThrow("/notes can't be restored");
    expect(() => result.restore("/nothing")).toThrow("isn't among the changed fields");
  });

  it("without computed or marks, flags every changed field", async () => {
    const { result, server } = mount(() => addressForm({}), { server: serverWithAddress() });
    await settle();
    result.draft.value!.city = "Bergen";
    await settle();
    bobSaves(server, { city: "Oslo", zip: "0150", notes: "bob's" });
    await result.save();
    expect(result.stale.value?.pending.map((change) => change.field)).toEqual(["/city", "/zip"]);
  });

  it("on a second 412, mine is the draft at that moment and base the theirs it started from", async () => {
    const { result, server } = mount(() => addressForm(), { server: serverWithAddress() });
    await settle();
    result.draft.value!.city = "Bergen";
    await settle();
    bobSaves(server, { city: "Oslo", zip: "0150", notes: "bob's" });
    await result.save();
    result.restore("/city");
    await settle();
    bobSaves(server, { city: "Oslo", zip: "0150", notes: "carol's" });
    expect(await result.save()).toBe(false);
    const stale = result.stale.value!;
    expect(stale.mine.content).toEqual({ city: "Bergen", zip: "5003", notes: "bob's" });
    expect(stale.base?.content).toEqual({ city: "Oslo", zip: "0150", notes: "bob's" });
    expect(stale.theirs?.content).toEqual({ city: "Oslo", zip: "0150", notes: "carol's" });
    // The restored city counts as the person's, the zip the app computed doesn't.
    expect(stale.changes.map((change) => [change.field, change.edited, change.restored])).toEqual([
      ["/city", true, false],
      ["/zip", false, false],
    ]);
  });

  it("dismiss() ends the state without changing the draft", async () => {
    const { result, server } = mount(() => addressForm(), { server: serverWithAddress() });
    await settle();
    result.draft.value!.notes = "mine";
    bobSaves(server, { city: "Oslo", zip: "0150", notes: "bob's" });
    await result.save();
    result.dismiss();
    expect(result.stale.value).toBeNull();
    expect(result.draft.value?.notes).toBe("bob's");
    expect(result.unsavedWork.value).toBe(false);
  });
});

describe("useDocument: someone else already made the change", () => {
  it("writes nothing when every field the person changed already has their value: theirs is loaded, save() is true", async () => {
    const { result, server } = mount(() => addressForm(), { server: serverWithAddress() });
    await settle();
    result.draft.value!.city = "Bergen";
    await settle();
    // Bob made the same change, and another of his own.
    bobSaves(server, { city: "Bergen", zip: "5003", notes: "bob's" });
    expect(await result.save()).toBe(true);
    expect(puts(server)).toHaveLength(1);
    expect(server.document("db1", "a1")?.version).toBe("v2");
    expect(result.alreadyMade.value?.theirs.version).toBe("v2");
    expect(result.alreadyMade.value?.changes.map((change) => [change.field, change.mine, change.sameAsTheirs])).toEqual([["/city", "Bergen", true]]);
    expect(result.stale.value).toBeNull();
    expect(result.document.value?.version).toBe("v2");
    expect(result.draft.value).toEqual({ city: "Bergen", zip: "5003", notes: "bob's" });
    expect(result.dirty.value).toBe(false);
    expect(result.unsavedWork.value).toBe(false);
    expect(result.error.value).toBeNull();
    expect(result.changedElsewhere.value).toBe(false);
  });

  it("doesn't count fields the app computes: they may differ", async () => {
    const { result, server } = mount(() => addressForm(), { server: serverWithAddress() });
    await settle();
    result.draft.value!.city = "Bergen";
    await settle();
    bobSaves(server, { city: "Bergen", zip: "5004", notes: "first" });
    expect(await result.save()).toBe(true);
    expect(result.alreadyMade.value?.changes.map((change) => change.field)).toEqual(["/city"]);
    expect(result.draft.value?.zip).toBe("5004");
    expect(puts(server)).toHaveLength(1);
  });

  it("partly the same: the someone-saved-first flow, asking only about the fields that differ", async () => {
    const { result, server } = mount(() => addressForm(), { server: serverWithAddress() });
    await settle();
    result.draft.value!.city = "Bergen";
    result.draft.value!.notes = "mine";
    await settle();
    bobSaves(server, { city: "Bergen", zip: "5003", notes: "bob's" });
    expect(await result.save()).toBe(false);
    expect(result.alreadyMade.value).toBeNull();
    expect(result.stale.value?.reason).toBe("changed");
    expect(result.stale.value?.pending.map((change) => change.field)).toEqual(["/notes"]);
  });

  it("counts readers and writers the person set", async () => {
    const differs = mount(() => useDocument<Address>("db1", "a1"), { server: serverWithAddress() });
    await settle();
    differs.result.readers.value = ["alice"];
    bobSaves(differs.server, { city: "Oslo", zip: "0150", notes: "first" }, { readers: ["bob"] });
    expect(await differs.result.save()).toBe(false);
    expect(differs.result.stale.value?.pending.map((change) => change.field)).toEqual(["readers"]);

    const same = mount(() => useDocument<Address>("db1", "a1"), { server: serverWithAddress() });
    await settle();
    same.result.readers.value = ["alice"];
    bobSaves(same.server, { city: "Oslo", zip: "0150", notes: "bob's" }, { readers: ["alice"] });
    expect(await same.result.save()).toBe(true);
    expect(same.result.alreadyMade.value?.changes.map((change) => change.field)).toEqual(["readers"]);
    expect(same.result.readers.value).toEqual(["alice"]);
  });

  it("is a change the person removed, too", async () => {
    const { result, server } = mount(() => useDocument<Address>("db1", "a1"), { server: serverWithAddress() });
    await settle();
    delete result.draft.value!.notes;
    bobSaves(server, { city: "Bergen", zip: "5003" });
    expect(await result.save()).toBe(true);
    expect(result.alreadyMade.value?.changes.map((change) => [change.field, change.presence])).toEqual([["/notes", "baseOnly"]]);
  });

  it("ends when the person changes something again, saves again, or calls dismiss()", async () => {
    const { result, server } = mount(() => addressForm(), { server: serverWithAddress() });
    await settle();
    const madeAgain = async () => {
      result.draft.value!.notes = "same";
      await settle();
      bobSaves(server, { ...server.document("db1", "a1")!.content, notes: "same" });
      expect(await result.save()).toBe(true);
      expect(result.alreadyMade.value).not.toBeNull();
    };
    await madeAgain();
    result.draft.value!.city = "Bergen";
    await settle();
    expect(result.alreadyMade.value).toBeNull();
    result.discard();
    result.draft.value!.notes = "other";
    await settle();
    bobSaves(server, { ...server.document("db1", "a1")!.content, notes: "other" });
    expect(await result.save()).toBe(true);
    result.dismiss();
    expect(result.alreadyMade.value).toBeNull();
    result.draft.value!.notes = "third";
    await settle();
    bobSaves(server, { ...server.document("db1", "a1")!.content, notes: "third" });
    expect(await result.save()).toBe(true);
    expect(result.alreadyMade.value).not.toBeNull();
    result.draft.value!.notes = "fourth";
    await settle();
    expect(await result.save()).toBe(true);
    expect(result.alreadyMade.value).toBeNull();
    expect(server.document("db1", "a1")?.content["notes"]).toBe("fourth");
  });

  it("saveChange: true with nothing written when the field already has the value, whatever goes with it", async () => {
    const { result, server } = mount(() => addressForm(), { server: serverWithAddress() });
    await settle();
    bobSaves(server, { city: "Bergen", zip: "5003", notes: "ticked" });
    expect(await result.saveChange("/notes", "ticked", { "/zip": "0151", writers: ["alice"] })).toBe(true);
    expect(puts(server)).toHaveLength(1);
    expect(server.document("db1", "a1")?.version).toBe("v2");
    expect(result.alreadyMade.value?.theirs.version).toBe("v2");
    expect(result.alreadyMade.value?.changes.map((change) => change.field)).toEqual(["/notes"]);
    expect(result.draft.value).toEqual({ city: "Bergen", zip: "5003", notes: "ticked" });
    expect(result.error.value).toBeNull();
    expect(result.stale.value).toBeNull();
    // The next change goes over the version it loaded.
    expect(await result.saveChange("/notes", "unticked")).toBe(true);
    expect(result.alreadyMade.value).toBeNull();
    expect(server.document("db1", "a1")?.content["notes"]).toBe("unticked");
  });
});

describe("useDocument: the document went", () => {
  it("keeps mine in the draft, refuses to save it under the old ID, and saves it as a new document", async () => {
    const { result, server } = mount(() => useDocument<Address>("db1", "a1"), { server: serverWithAddress() });
    await settle();
    result.draft.value!.notes = "mine";
    server.databases.set("db1", []);
    expect(await result.save()).toBe(false);
    await settle();
    const stale = result.stale.value!;
    expect(stale.reason).toBe("gone");
    expect(stale.mine.content.notes).toBe("mine");
    expect(stale.canSaveAsNew).toBe(true);
    expect(result.draft.value?.notes).toBe("mine");
    expect(result.changedElsewhere.value).toBe("gone");
    expect(result.unsavedWork.value).toBe(true);
    expect(await result.save()).toBe(false);
    expect(result.error.value).toMatchObject({ code: "GONE" });
    expect(puts(server)).toHaveLength(1);
    const created = await result.saveAsNew();
    expect(created?.id).toBe("new0");
    expect(created?.content).toEqual({ city: "Oslo", zip: "0150", notes: "mine" });
    expect(server.requests.at(-1)).toMatchObject({ method: "POST", path: "/api/v0/databases/db1/documents" });
    expect(result.stale.value).toBeNull();
  });

  it("stays gone after discard(): the draft is put back, the document is still gone", async () => {
    const { result, server } = mount(() => addressForm(), { server: serverWithAddress() });
    await settle();
    result.draft.value!.notes = "mine";
    server.databases.set("db1", []);
    await result.save();
    expect(result.stale.value?.reason).toBe("gone");
    result.discard();
    expect(result.stale.value).toBeNull();
    expect(result.changedElsewhere.value).toBe("gone");
    expect(result.dirty.value).toBe(false);
  });

  it("saves as new under the old document's parent by default, another one when asked, or top-level with null", async () => {
    for (const [choice, expected] of [
      [undefined, "p0"],
      [{ parentId: "p1" }, "p1"],
      [{ parentId: null }, undefined],
    ] as const) {
      const server = serverWithAddress();
      const list = server.databases.get("db1")!;
      list.push({ id: "p0", version: "v1", content: {}, createdAt: "" }, { id: "p1", version: "v1", content: {}, createdAt: "" });
      list[0]!.parentId = "p0";
      const { result } = mount(() => useDocument<Address>("db1", "a1"), { server });
      await settle();
      list.splice(0, 1);
      await result.save();
      await settle();
      const created = await result.saveAsNew(choice);
      expect(created).not.toBeNull();
      expect((server.requests.at(-1)?.body as { parentId?: string }).parentId).toBe(expected);
      expect(created?.parentId).toBe(expected ?? created?.id);
    }
  });

  it("sends no parent for a document that was top-level", async () => {
    const { result, server } = mount(() => useDocument<Address>("db1", "a1"), { server: serverWithAddress() });
    await settle();
    server.databases.set("db1", []);
    await result.save();
    await settle();
    await result.saveAsNew();
    expect(server.requests.at(-1)?.body).not.toHaveProperty("parentId");
  });

  it("keeps the draft when the parent is gone too, and saves top-level when asked", async () => {
    const server = serverWithAddress();
    const list = server.databases.get("db1")!;
    list.push({ id: "p0", version: "v1", content: {}, createdAt: "" });
    list[0]!.parentId = "p0";
    const { result } = mount(() => useDocument<Address>("db1", "a1"), { server });
    await settle();
    result.draft.value!.notes = "mine";
    server.databases.set("db1", []);
    await result.save();
    await settle();
    expect(await result.saveAsNew()).toBeNull();
    expect(result.error.value).toMatchObject({ code: "PARENT_GONE", status: 400, details: { path: "/parentId", parentId: "p0" } });
    expect(result.error.value?.cause).toMatchObject({ code: "INVALID_INPUT", details: { path: "/parentId" } });
    expect(result.stale.value?.reason).toBe("gone");
    expect(result.draft.value?.notes).toBe("mine");
    const created = await result.saveAsNew({ parentId: null });
    expect(created?.content.notes).toBe("mine");
  });

  it("says PARENT_GONE for a chosen parent too, and only for the parent", async () => {
    const server = serverWithAddress();
    const { result } = mount(() => useDocument<Address>("db1", "a1"), { server });
    await settle();
    server.databases.set("db1", []);
    await result.save();
    await settle();
    expect(await result.saveAsNew({ parentId: "nope" })).toBeNull();
    expect(result.error.value).toMatchObject({ code: "PARENT_GONE", details: { parentId: "nope" } });
    server.interruptions.push(FakeServer.error(400, "INVALID_INPUT", undefined, { path: "/content/zip" }));
    expect(await result.saveAsNew({ parentId: "nope" })).toBeNull();
    expect(result.error.value).toMatchObject({ code: "INVALID_INPUT", details: { path: "/content/zip" } });
    expect(result.stale.value?.reason).toBe("gone");
  });

  it("says when the person may not make documents", async () => {
    const server = serverWithAddress();
    server.canCreate = false;
    const { result } = mount(() => useDocument<Address>("db1", "a1"), { server });
    await settle();
    server.databases.set("db1", []);
    await result.save();
    await settle();
    expect(result.stale.value?.canSaveAsNew).toBe(false);
    expect(await result.saveAsNew()).toBeNull();
    expect(result.error.value).toMatchObject({ code: "ACCESS_DENIED" });
  });

  it("is found after a 412 too, when theirs can no longer be read", async () => {
    const { result, server } = mount(() => useDocument<Address>("db1", "a1"), { server: serverWithAddress() });
    await settle();
    result.draft.value!.notes = "mine";
    server.interruptions.push({ ...FakeServer.error(412, "STALE_VERSION"), path: "/api/v0/databases/db1/documents/a1" });
    const saving = result.save();
    server.databases.set("db1", []);
    expect(await saving).toBe(false);
    expect(result.stale.value?.reason).toBe("gone");
    expect(result.draft.value?.notes).toBe("mine");
  });
});

describe("useDocument: changed elsewhere", () => {
  it("checks every 60 s while open and flags a newer version, never touching the draft", async () => {
    vi.useFakeTimers();
    const { result, server } = mount(() => addressForm(), { server: serverWithAddress() });
    await settle();
    result.draft.value!.notes = "mine";
    bobSaves(server, { city: "Oslo", zip: "0150", notes: "bob's" });
    await vi.advanceTimersByTimeAsync(59_000);
    expect(result.changedElsewhere.value).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(result.changedElsewhere.value).toBe("changed");
    expect(result.draft.value?.notes).toBe("mine");
    expect(result.document.value?.version).toBe("v1");
    server.databases.set("db1", []);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(result.changedElsewhere.value).toBe("gone");
  });

  it("checks when the tab comes back, and updates inConflict from what it reads", async () => {
    const { result, server } = mount(() => useDocument("db1", "a1"), { server: serverWithAddress() });
    await settle();
    server.conflicts.set("a1", { version: "c1", versionIds: ["a1", "a1-x"] });
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(result.inConflict.value).toBe(true);
    expect(result.changedElsewhere.value).toBe(false);
  });

  it("can be slower, or off, and skips while the tab is hidden", async () => {
    vi.useFakeTimers();
    const off = mount(() => useDocument("db1", "a1", { checkEvery: false, checkOnFocus: false }), { server: serverWithAddress() });
    await settle();
    await vi.advanceTimersByTimeAsync(600_000);
    window.dispatchEvent(new Event("focus"));
    await settle();
    // The first load only.
    expect(off.server.requests.filter((request) => request.path.endsWith("/documents/a1"))).toHaveLength(1);
    const hidden = mount(() => useDocument("db1", "a1", { checkEvery: 10 }), { server: serverWithAddress() });
    await settle();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(hidden.server.requests.filter((request) => request.path.endsWith("/documents/a1"))).toHaveLength(1);
    visibility.mockRestore();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(hidden.server.requests.filter((request) => request.path.endsWith("/documents/a1"))).toHaveLength(2);
  });

  it("with reloadWhenClean, loads a newer version into a draft with no changes, and only then", async () => {
    vi.useFakeTimers();
    const { result, server } = mount(() => useDocument<Address>("db1", "a1", { reloadWhenClean: true }), { server: serverWithAddress() });
    await settle();
    bobSaves(server, { city: "Bergen", zip: "5003" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(result.changedElsewhere.value).toBe(false);
    expect(result.draft.value).toEqual({ city: "Bergen", zip: "5003" });
    result.draft.value!.notes = "mine";
    bobSaves(server, { city: "Tromsø", zip: "9008" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(result.changedElsewhere.value).toBe("changed");
    expect(result.draft.value?.city).toBe("Bergen");
  });

  it("stops checking when nothing holds the document", async () => {
    vi.useFakeTimers();
    const { server, shown } = mount(() => useDocument("db1", "a1"), { server: serverWithAddress() });
    await settle();
    shown.value = [false];
    await settle();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(server.requests.filter((request) => request.path.endsWith("/documents/a1"))).toHaveLength(1);
  });
});

describe("useDocument: saveChange", () => {
  it("saves one field of the document as loaded, over its version, and the draft follows", async () => {
    const { result, server } = mount(() => addressForm(), { server: serverWithAddress() });
    await settle();
    expect(await result.saveChange("/notes", "ticked")).toBe(true);
    expect(puts(server)).toHaveLength(1);
    expect(puts(server)[0]?.ifMatch).toBe("v1");
    expect(puts(server)[0]?.body).toMatchObject({ content: { city: "Oslo", zip: "0150", notes: "ticked" } });
    expect(result.document.value?.content.notes).toBe("ticked");
    expect(result.draft.value?.notes).toBe("ticked");
    expect(result.dirty.value).toBe(false);
    expect(result.error.value).toBeNull();
  });

  it("merges nothing when someone saved meanwhile: loads the document again, says STALE_VERSION, starts no stale state", async () => {
    const { result, server } = mount(() => addressForm(), { server: serverWithAddress() });
    await settle();
    bobSaves(server, { city: "Bergen", zip: "5003", notes: "Bob's" });
    expect(await result.saveChange("/notes", "ticked")).toBe(false);
    expect(puts(server)).toHaveLength(1);
    expect(server.document("db1", "a1")?.content).toEqual({ city: "Bergen", zip: "5003", notes: "Bob's" });
    expect(result.document.value?.content.notes).toBe("Bob's");
    expect(result.draft.value?.notes).toBe("Bob's");
    expect(result.error.value).toMatchObject({ code: "STALE_VERSION" });
    expect(result.stale.value).toBeNull();
    expect(result.dirty.value).toBe(false);
    // The next change goes over the version it loaded.
    expect(await result.saveChange("/notes", "ticked")).toBe(true);
    expect(server.document("db1", "a1")?.content["notes"]).toBe("ticked");
    expect(result.error.value).toBeNull();
  });

  it("saves the other fields that go with the change in the same save, over the same version", async () => {
    const { result, server } = mount(() => addressForm(), { server: serverWithAddress() });
    await settle();
    expect(await result.saveChange("/notes", "ticked", { "/zip": "0151", writers: ["alice", "bob"] })).toBe(true);
    expect(puts(server)).toHaveLength(1);
    expect(puts(server)[0]?.ifMatch).toBe("v1");
    expect(puts(server)[0]?.body).toMatchObject({ content: { city: "Oslo", zip: "0151", notes: "ticked" }, writers: ["alice", "bob"] });
    expect(result.draft.value).toMatchObject({ zip: "0151", notes: "ticked" });
    expect(result.writers.value).toEqual(["alice", "bob"]);
    expect(result.dirty.value).toBe(false);
  });

  it("merges nothing with other fields either when someone saved meanwhile", async () => {
    const { result, server } = mount(() => addressForm(), { server: serverWithAddress() });
    await settle();
    bobSaves(server, { city: "Bergen", zip: "5003", notes: "Bob's" });
    expect(await result.saveChange("/notes", "ticked", { "/zip": "0151", writers: ["alice"] })).toBe(false);
    expect(puts(server)).toHaveLength(1);
    expect(server.document("db1", "a1")?.content).toEqual({ city: "Bergen", zip: "5003", notes: "Bob's" });
    expect(result.draft.value).toMatchObject({ zip: "5003", notes: "Bob's" });
    expect(result.error.value).toMatchObject({ code: "STALE_VERSION" });
    expect(result.stale.value).toBeNull();
  });

  it("is refused while the draft has changes, sending nothing", async () => {
    const { result, server } = mount(() => addressForm(), { server: serverWithAddress() });
    await settle();
    result.draft.value!.city = "Bergen";
    await settle();
    expect(await result.saveChange("/notes", "ticked")).toBe(false);
    expect(puts(server)).toHaveLength(0);
    expect(result.error.value).toBeNull();
    expect(result.draft.value?.city).toBe("Bergen");
  });

  it("is refused while someone else's save is being looked at", async () => {
    const { result, server } = mount(() => addressForm(), { server: serverWithAddress() });
    await settle();
    result.draft.value!.notes = "mine";
    bobSaves(server, { city: "Oslo", zip: "0150", notes: "Bob's" });
    await result.save();
    expect(result.stale.value?.reason).toBe("changed");
    const before = puts(server).length;
    expect(await result.saveChange("/city", "Bergen")).toBe(false);
    expect(puts(server)).toHaveLength(before);
  });

  it("says when the document went", async () => {
    const { result, server } = mount(() => addressForm(), { server: serverWithAddress() });
    await settle();
    server.databases.set("db1", []);
    expect(await result.saveChange("/notes", "ticked")).toBe(false);
    expect(result.changedElsewhere.value).toBe("gone");
    expect(result.error.value).toMatchObject({ status: 404 });
  });

  it("does nothing before a document is chosen", async () => {
    const { result, server } = mount(() => useDocument("db1", null), { server: serverWithAddress() });
    await settle();
    expect(await result.saveChange("/notes", "x")).toBe(false);
    expect(puts(server)).toHaveLength(0);
  });
});

describe("useNewDocument", () => {
  it("makes the document from the draft, with parent, readers and writers", async () => {
    const { result, server } = mount(() => useNewDocument<Address>("db1", { parentId: "a1", initial: () => ({ city: "", zip: "" }), readers: ["alice"] }), {
      server: serverWithAddress(),
    });
    expect(result.dirty.value).toBe(false);
    result.draft.value.city = "Oslo";
    expect(result.dirty.value).toBe(true);
    const created = await result.save();
    expect(created?.content.city).toBe("Oslo");
    expect(server.requests.at(-1)?.body).toMatchObject({ content: { city: "Oslo", zip: "" }, readers: ["alice"], parentId: "a1" });
    expect(result.created.value?.id).toBe(created?.id);
    expect(result.draft.value).toEqual({ city: "", zip: "" });
  });

  it("keeps the draft and says why when refused; discard() starts again", async () => {
    const server = serverWithAddress();
    server.canCreate = false;
    const { result } = mount(() => useNewDocument<Address>("db1"), { server });
    result.draft.value.city = "Oslo";
    expect(await result.save()).toBeNull();
    expect(result.error.value).toMatchObject({ code: "ACCESS_DENIED" });
    expect(result.draft.value.city).toBe("Oslo");
    result.discard();
    expect(result.draft.value).toEqual({});
    expect(result.error.value).toBeNull();
  });
});

describe("the components' hooks (internal)", () => {
  it("addComputedFields: a field added later is computed too, not the person's change", async () => {
    const { result, server } = mount(
      () => {
        const edited = useDocument<Address>("db1", "a1");
        watch(
          () => edited.draft.value?.city,
          (city) => {
            if (edited.draft.value !== null && city !== undefined) edited.draft.value.zip = ZIPS[city] ?? "";
          },
        );
        addComputedFields(edited as EditedDocument<object>, ["/zip"]);
        return edited;
      },
      { server: serverWithAddress() },
    );
    await settle();
    result.draft.value!.city = "Bergen";
    await settle();
    bobSaves(server, { city: "Oslo", zip: "0150", notes: "bob's" });
    await result.save();
    expect(result.stale.value?.changes.map((change) => [change.field, change.edited])).toEqual([
      ["/city", true],
      ["/zip", false],
    ]);
  });

  it("addDefaultValue: a new document starts with the value, not a change, and again after a save", async () => {
    const { result, server } = mount(
      () => {
        const made = useNewDocument<Address>("db1", { initial: () => ({ city: "", zip: "" }) });
        addDefaultValue(made as NewDocument<object>, "/notes", "none yet");
        addDefaultValue(made as NewDocument<object>, "/city", "Oslo");
        return made;
      },
      { server: serverWithAddress() },
    );
    // initial has a city: its value stays.
    expect(result.draft.value).toEqual({ city: "", zip: "", notes: "none yet" });
    expect(result.dirty.value).toBe(false);
    result.draft.value.city = "Bergen";
    await result.save();
    expect(server.requests.at(-1)?.body).toMatchObject({ content: { city: "Bergen", zip: "", notes: "none yet" } });
    expect(result.draft.value).toEqual({ city: "", zip: "", notes: "none yet" });
    expect(result.dirty.value).toBe(false);
  });
});
