import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import type { ChangeEntry, DocumentEnvelope } from "../src/envelope.js";
import { Session } from "../src/session.js";
import { SqliteAdapter } from "../src/storage/sqlite-adapter.js";

function envelope(overrides: Partial<DocumentEnvelope> = {}): DocumentEnvelope {
  return {
    id: "doc-1",
    parentId: "doc-1",
    kind: "document",
    vectorClock: { "replica-a": 2, "replica-b": 1 },
    deleted: false,
    createdAt: "2026-10-09T08:00:00.000Z",
    createdBy: "bob",
    updatedAt: "2026-10-10T12:00:00.000Z",
    updatedBy: "alice",
    updatedOn: "replica-a",
    readers: ["alice", "bob"],
    writers: ["alice"],
    content: { title: "Hello", due: "2026-11-01T00:00:00.000Z", tags: ["a", "b"], nested: { n: 1.5, ok: true, x: null } },
    fieldTypes: { "/due": "datetime" },
    ...overrides,
  };
}

function change(overrides: Partial<Omit<ChangeEntry, "seq">> = {}): Omit<ChangeEntry, "seq"> {
  return {
    docId: "doc-1",
    vectorClock: { "replica-a": 1 },
    op: "put",
    instanceId: "replica-a",
    updatedBy: "alice",
    timestamp: "2026-10-10T12:00:00.000Z",
    suspect: false,
    suspectReason: null,
    ...overrides,
  };
}

describe("SqliteAdapter", () => {
  let adapter: SqliteAdapter;

  beforeEach(() => {
    adapter = SqliteAdapter.open(":memory:");
  });

  afterEach(() => {
    adapter.close();
  });

  describe("documents", () => {
    it("returns what was put", () => {
      const doc = envelope();
      adapter.putDocument(doc);
      expect(adapter.getDocument("doc-1")).toEqual(doc);
    });

    it("keeps optional fields", () => {
      const doc = envelope({ deleted: true, deletedAt: "2026-10-11T00:00:00.000Z", conflictOf: "doc-0" });
      adapter.putDocument(doc);
      expect(adapter.getDocument("doc-1")).toEqual(doc);
    });

    it("returns undefined for a missing id", () => {
      expect(adapter.getDocument("missing")).toBeUndefined();
    });

    it("replaces a document with the same id", () => {
      adapter.putDocument(envelope());
      const replacement = envelope({ parentId: "doc-0", kind: "system", content: { other: 1 }, fieldTypes: {} });
      adapter.putDocument(replacement);
      expect(adapter.getDocument("doc-1")).toEqual(replacement);
    });

    it("round-trips a __proto__ content key intact", () => {
      const content = JSON.parse('{"__proto__": {"x": 1}, "constructor": "c", "toString": 2}') as DocumentEnvelope["content"];
      const doc = envelope({ content, vectorClock: JSON.parse('{"__proto__": 3}') as Record<string, number> });
      adapter.putDocument(doc);

      const stored = adapter.getDocument("doc-1");
      expect(stored).toEqual(doc);
      expect(Object.hasOwn(stored?.content ?? {}, "__proto__")).toBe(true);
      expect(Object.getPrototypeOf(stored?.content)).toBe(Object.prototype);
      expect(Object.getOwnPropertyDescriptor(stored?.content, "__proto__")?.value).toEqual({ x: 1 });
      expect(Object.hasOwn(stored?.vectorClock ?? {}, "__proto__")).toBe(true);
    });
  });

  describe("live documents", () => {
    beforeEach(() => {
      adapter.putDocument(envelope({ id: "top", parentId: "top" }));
      adapter.putDocument(envelope({ id: "child", parentId: "top" }));
      adapter.putDocument(envelope({ id: "grandchild", parentId: "child" }));
      adapter.putDocument(envelope({ id: "orphan", parentId: "missing" }));
      adapter.putDocument(envelope({ id: "deleted", parentId: "top", deleted: true, deletedAt: "2026-10-11T00:00:00.000Z" }));
      adapter.putDocument(envelope({ id: "system", parentId: "system", kind: "system" }));
    });

    function ids(docs: DocumentEnvelope[]): string[] {
      return docs.map((doc) => doc.id).sort();
    }

    it("returns every live document of kind document", () => {
      const docs = adapter.liveDocuments();
      expect(ids(docs)).toEqual(["child", "grandchild", "orphan", "top"]);
      expect(docs.find((doc) => doc.id === "child")).toEqual(envelope({ id: "child", parentId: "top" }));
    });

    it("narrows by parentId, including a top-level document with that id", () => {
      expect(ids(adapter.liveDocuments({ parentId: "top" }))).toEqual(["child", "top"]);
      expect(ids(adapter.liveDocuments({ parentId: "missing" }))).toEqual(["orphan"]);
      expect(ids(adapter.liveDocuments({ parentId: "system" }))).toEqual([]);
    });

    it("narrows to top-level documents", () => {
      expect(ids(adapter.liveDocuments({ topLevel: true }))).toEqual(["top"]);
    });
  });

  describe("change log", () => {
    it("assigns increasing seq numbers", () => {
      const first = adapter.appendChange(change());
      const second = adapter.appendChange(change({ docId: "doc-2" }));
      const third = adapter.appendChange(change({ op: "delete" }));
      expect(first).toBeGreaterThan(0);
      expect(second).toBeGreaterThan(first);
      expect(third).toBeGreaterThan(second);
    });

    it("returns entries after the given seq, in order, with seq filled in", () => {
      const entries = [
        change(),
        change({ docId: "doc-2", vectorClock: { "replica-b": 1 }, instanceId: "replica-b" }),
        change({ op: "delete", suspect: true, suspectReason: "clock went backwards" }),
      ];
      const seqs = entries.map((entry) => adapter.appendChange(entry));

      expect(adapter.changesSince(0)).toEqual(entries.map((entry, i) => ({ ...entry, seq: seqs[i] })));
      expect(adapter.changesSince(seqs[0] ?? 0)).toEqual(
        entries.slice(1).map((entry, i) => ({ ...entry, seq: seqs[i + 1] })),
      );
      expect(adapter.changesSince(seqs[2] ?? 0)).toEqual([]);
    });

    it("does not store fields beyond the change entry", () => {
      adapter.appendChange({ ...change(), seq: 999, extra: "x" } as Omit<ChangeEntry, "seq">);
      const [entry] = adapter.changesSince(0);
      expect(entry?.seq).not.toBe(999);
      expect(entry).not.toHaveProperty("extra");
    });
  });

  describe("local state", () => {
    it("sets, gets, and overwrites values", () => {
      expect(adapter.getLocal("instanceId")).toBeUndefined();
      adapter.setLocal("instanceId", "replica-a");
      expect(adapter.getLocal("instanceId")).toBe("replica-a");
      adapter.setLocal("instanceId", "replica-b");
      expect(adapter.getLocal("instanceId")).toBe("replica-b");
      adapter.setLocal("__proto__", "p");
      expect(adapter.getLocal("__proto__")).toBe("p");
    });
  });

  describe("all documents, last seq, empty", () => {
    it("lists every document in id order, all kinds and deleted included", () => {
      const docs = [
        envelope({ id: "c", parentId: "c" }),
        envelope({ id: "a", parentId: "a", kind: "system" }),
        envelope({ id: "b", parentId: "b", deleted: true, deletedAt: "2026-10-11T00:00:00.000Z" }),
      ];
      for (const doc of docs) {
        adapter.putDocument(doc);
      }
      expect(adapter.allDocuments()).toEqual([docs[1], docs[2], docs[0]]);
    });

    it("gives the highest seq, or 0 with no entries", () => {
      expect(adapter.lastSeq()).toBe(0);
      adapter.appendChange(change());
      const seq = adapter.appendChange(change({ docId: "doc-2" }));
      expect(adapter.lastSeq()).toBe(seq);
      expect(seq).toBe(2);
    });

    it("is empty only with no documents, change entries or local state", () => {
      expect(adapter.isEmpty()).toBe(true);
      const others = [SqliteAdapter.open(":memory:"), SqliteAdapter.open(":memory:"), SqliteAdapter.open(":memory:")];
      const [withDoc, withChange, withLocal] = others as [SqliteAdapter, SqliteAdapter, SqliteAdapter];
      withDoc.putDocument(envelope());
      withChange.appendChange(change());
      withLocal.setLocal("anything", "x");
      for (const other of others) {
        expect(other.isEmpty()).toBe(false);
        other.close();
      }
    });
  });

  describe("transaction", () => {
    it("returns the function's result", () => {
      expect(adapter.transaction(() => 42)).toBe(42);
    });

    it("rolls back every write when the function throws", () => {
      adapter.setLocal("kept", "before");
      const failure = new Error("boom");

      expect(() =>
        adapter.transaction(() => {
          adapter.putDocument(envelope());
          adapter.appendChange(change());
          adapter.setLocal("kept", "after");
          throw failure;
        }),
      ).toThrow(failure);

      expect(adapter.getDocument("doc-1")).toBeUndefined();
      expect(adapter.changesSince(0)).toEqual([]);
      expect(adapter.getLocal("kept")).toBe("before");
    });

    it("commits nested transactions with the outer one", () => {
      adapter.transaction(() => {
        adapter.setLocal("outer", "1");
        adapter.transaction(() => {
          adapter.setLocal("inner", "2");
        });
      });
      expect(adapter.getLocal("outer")).toBe("1");
      expect(adapter.getLocal("inner")).toBe("2");
    });

    it("rolls back only the inner transaction when the outer one catches its error", () => {
      adapter.transaction(() => {
        adapter.setLocal("outer", "1");
        try {
          adapter.transaction(() => {
            adapter.setLocal("inner", "2");
            throw new Error("inner");
          });
        } catch {
          // The outer transaction carries on.
        }
      });
      expect(adapter.getLocal("outer")).toBe("1");
      expect(adapter.getLocal("inner")).toBeUndefined();
    });

    it("rolls back nested work when the outer transaction throws", () => {
      expect(() =>
        adapter.transaction(() => {
          adapter.transaction(() => {
            adapter.setLocal("inner", "2");
          });
          throw new Error("outer");
        }),
      ).toThrow("outer");
      expect(adapter.getLocal("inner")).toBeUndefined();
    });
  });
});

describe("SqliteAdapter with a file database", () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "cromdb-test-"));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it("keeps data after close and reopen", () => {
    const filename = join(directory, "data.db");
    const doc = envelope();

    const first = SqliteAdapter.open(filename);
    first.putDocument(doc);
    const seq = first.appendChange(change());
    first.setLocal("instanceId", "replica-a");
    first.close();

    const second = SqliteAdapter.open(filename);
    try {
      expect(second.getDocument("doc-1")).toEqual(doc);
      expect(second.changesSince(0)).toEqual([{ ...change(), seq }]);
      expect(second.getLocal("instanceId")).toBe("replica-a");
    } finally {
      second.close();
    }
  });

  it("uses WAL and records the application id and format version", () => {
    const filename = join(directory, "data.db");
    SqliteAdapter.open(filename).close();

    const raw = new Database(filename, { readonly: true });
    try {
      expect(raw.pragma("journal_mode", { simple: true })).toBe("wal");
      expect(raw.pragma("application_id", { simple: true })).toBe(0x43524f4d);
      expect(raw.pragma("user_version", { simple: true })).toBe(1);
    } finally {
      raw.close();
    }
  });

  // What the connection itself says: the setting isn't in the file.
  const durability = (adapter: SqliteAdapter) => {
    const { db } = adapter as unknown as { db: Database.Database };
    return { synchronous: db.pragma("synchronous", { simple: true }), fullfsync: db.pragma("fullfsync", { simple: true }) };
  };
  const FULL = { synchronous: 2, fullfsync: 1 };

  it("waits for the disk at every commit: a new file, reopened, exclusive, and after compact and a transaction", () => {
    const filename = join(directory, "data.db");
    for (const options of [{}, {}, { exclusive: true }, { exclusive: true }]) {
      const adapter = SqliteAdapter.open(filename, options);
      try {
        expect(durability(adapter)).toEqual(FULL);
        adapter.transaction(() => adapter.setLocal("a", "1"));
        expect(durability(adapter)).toEqual(FULL);
        adapter.compact();
        expect(durability(adapter)).toEqual(FULL);
        adapter.transaction(() => adapter.setLocal("a", "2"));
        expect(durability(adapter)).toEqual(FULL);
      } finally {
        adapter.close();
      }
    }
  });

  it("waits for the disk in a file an engine before 0.8.2 made, and in a backup and an adopted one", async () => {
    const filename = join(directory, "earlier.db");
    SqliteAdapter.open(filename).close();
    const raw = new Database(filename);
    raw.pragma("synchronous = NORMAL");
    raw.exec("INSERT INTO local_state VALUES ('x', 'y')");
    raw.close();
    const reopened = SqliteAdapter.open(filename);
    expect(durability(reopened)).toEqual(FULL);
    reopened.close();

    const alice = Session.withId("alice");
    const live = SqliteAdapter.open(join(directory, "live.db"));
    const target = SqliteAdapter.open(join(directory, "backup.db"));
    try {
      await (await alice.openDatabase(live)).backup(target);
      expect(durability(target)).toEqual(FULL);
      await alice.openDatabase(target, { adopt: true });
      expect(durability(target)).toEqual(FULL);
    } finally {
      live.close();
      target.close();
    }
  });

  it("refuses a file with a later format version", () => {
    const filename = join(directory, "future.db");
    const raw = new Database(filename);
    raw.pragma("application_id = 0x43524f4d");
    raw.pragma("user_version = 4");
    raw.close();

    expect(() => SqliteAdapter.open(filename)).toThrow(/format version 4 .*\(expected 1, 2 or 3\)/);
  });

  function userVersion(filename: string): unknown {
    const raw = new Database(filename, { readonly: true });
    try {
      return raw.pragma("user_version", { simple: true });
    } finally {
      raw.close();
    }
  }

  it("marks a file for level 2 with format version 2, never lowering it, and reopens it", () => {
    const filename = join(directory, "marked.db");
    const adapter = SqliteAdapter.open(filename);
    adapter.markLevel(1);
    adapter.close();
    expect(userVersion(filename)).toBe(1);

    const again = SqliteAdapter.open(filename);
    again.markLevel(2);
    again.markLevel(1);
    again.close();
    expect(userVersion(filename)).toBe(2);

    const reopened = SqliteAdapter.open(filename);
    reopened.markLevel(3);
    reopened.close();
    expect(userVersion(filename)).toBe(2);
  });

  it("undoes the mark with the transaction it was made in", () => {
    const filename = join(directory, "rolled-back.db");
    const adapter = SqliteAdapter.open(filename);
    try {
      expect(() =>
        adapter.transaction(() => {
          adapter.markLevel(2);
          throw new Error("rolled back");
        }),
      ).toThrow("rolled back");
    } finally {
      adapter.close();
    }
    expect(userVersion(filename)).toBe(1);
  });

  it("is marked when a level-2 database is created in it, and when a replica of one is copied into it", async () => {
    const source = join(directory, "source.db");
    const copy = join(directory, "copy.db");
    const sourceAdapter = SqliteAdapter.open(source);
    const copyAdapter = SqliteAdapter.open(copy);
    try {
      const db = await Session.withId("alice").openDatabase(sourceAdapter);
      expect(userVersion(source)).toBe(2);
      expect(userVersion(copy)).toBe(1);
      await db.createReplica(copyAdapter);
      expect(userVersion(copy)).toBe(2);
    } finally {
      sourceAdapter.close();
      copyAdapter.close();
    }
  });

  it("refuses an unrelated SQLite file and leaves it unchanged", () => {
    const filename = join(directory, "other.db");
    const setup = new Database(filename);
    setup.exec("CREATE TABLE notes (body TEXT)");
    setup.close();

    expect(() => SqliteAdapter.open(filename)).toThrow(/not a CromDB database/);

    const raw = new Database(filename, { readonly: true });
    try {
      const tables = raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all();
      expect(tables).toEqual(["notes"]);
      expect(raw.pragma("journal_mode", { simple: true })).toBe("delete");
      expect(raw.pragma("application_id", { simple: true })).toBe(0);
      expect(raw.pragma("user_version", { simple: true })).toBe(0);
    } finally {
      raw.close();
    }
  });

  it("refuses an empty file with another application id and leaves it unchanged", () => {
    const filename = join(directory, "empty-foreign.db");
    const setup = new Database(filename);
    setup.pragma("application_id = 1234");
    setup.close();

    expect(() => SqliteAdapter.open(filename)).toThrow(/not a CromDB database \(application_id 1234\)/);

    const raw = new Database(filename, { readonly: true });
    try {
      expect(raw.prepare("SELECT count(*) FROM sqlite_master").pluck().get()).toBe(0);
      expect(raw.pragma("journal_mode", { simple: true })).toBe("delete");
      expect(raw.pragma("application_id", { simple: true })).toBe(1234);
      expect(raw.pragma("user_version", { simple: true })).toBe(0);
    } finally {
      raw.close();
    }
  });

  it("refuses a file with the right format version but a different application id", () => {
    const filename = join(directory, "foreign.db");
    const raw = new Database(filename);
    raw.pragma("application_id = 1234");
    raw.pragma("user_version = 1");
    raw.close();

    expect(() => SqliteAdapter.open(filename)).toThrow(/not a CromDB database/);
  });

  it("reopens a CromDB file", () => {
    const filename = join(directory, "data.db");
    SqliteAdapter.open(filename).close();
    SqliteAdapter.open(filename).close();
    const adapter = SqliteAdapter.open(filename);
    try {
      expect(adapter.getDocument("missing")).toBeUndefined();
    } finally {
      adapter.close();
    }
  });
});
