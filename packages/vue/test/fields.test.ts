import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  changesBetween,
  copyValue,
  covers,
  editedBy,
  hasField,
  leaves,
  pendingChanges,
  putValue,
  sameValue,
  valueAt,
  type ChangeRules,
  type Snapshot,
} from "../src/fields.js";

/** Few keys, so base, mine and theirs share fields often. Specials included. */
const key = fc.constantFrom("a", "b", "c", "__proto__", "constructor", "x/y", "t~");
const value = fc.letrec<{ value: unknown }>((tie) => ({
  value: fc.oneof(
    { depthSize: "small" },
    fc.constant(null),
    fc.boolean(),
    fc.integer({ min: 0, max: 3 }),
    fc.constantFrom("p", "q"),
    fc.date({ min: new Date(0), max: new Date(5000), noInvalidDate: true }),
    fc.array(fc.integer({ min: 0, max: 2 }), { maxLength: 2 }),
    fc.dictionary(key, tie("value"), { maxKeys: 3 }),
  ),
})).value;
const content = fc.dictionary(key, value, { maxKeys: 4 });
const people = fc.uniqueArray(fc.constantFrom("*", "alice", "bob", "carol"), { maxLength: 3 });
const snapshot = fc.record({ content, readers: people, writers: people }) as fc.Arbitrary<Snapshot<Record<string, unknown>>>;

const plainRules: ChangeRules = { marked: new Set(), markedAny: false, restoredBefore: new Set(), computed: [], noRestore: [] };

describe("fields", () => {
  it("put and read back a value at any field, making objects on the way", async () => {
    await fc.assert(
      fc.property(content, fc.array(key, { minLength: 1, maxLength: 3 }), value, (start, keys, put) => {
        const target = copyValue(start);
        const field = keys.map((name) => `/${name.replaceAll("~", "~0").replaceAll("/", "~1")}`).join("");
        putValue(target, field, put);
        expect(hasField(target, field)).toBe(true);
        expect(sameValue(valueAt(target, field), put)).toBe(true);
        expect(Object.getPrototypeOf(target)).toBe(Object.prototype);
        putValue(target, field, undefined);
        expect(hasField(target, field)).toBe(false);
      }),
    );
  });

  it("are the leaves: objects opened, lists and Dates whole, empty objects holding nothing", () => {
    const at = new Date(0);
    expect([...leaves({ a: { b: 1, c: {} }, d: [1, { e: 2 }], f: at, "x/y": null })]).toEqual([
      ["/a/b", 1],
      ["/d", [1, { e: 2 }]],
      ["/f", at],
      ["/x~1y", null],
    ]);
  });

  it("copy deeply, Dates included, and compare Dates by instant", () => {
    const original = { a: { b: [new Date(5)] } };
    const copy = copyValue(original);
    expect(copy).not.toBe(original);
    expect(copy.a.b[0]).not.toBe(original.a.b[0]);
    expect(sameValue(copy, original)).toBe(true);
    expect(sameValue({ a: new Date(5) }, { a: new Date(6) })).toBe(false);
    expect(sameValue({ a: 1 }, { a: 1, b: undefined })).toBe(false);
  });

  it("name a field covered by a field that holds it, or that it holds", () => {
    expect(covers("/address", "/address/city")).toBe(true);
    expect(covers("/address/city", "/address")).toBe(true);
    expect(covers("/address", "/addresses")).toBe(false);
  });
});

describe("changes", () => {
  it("are none when mine is base", async () => {
    await fc.assert(
      fc.property(snapshot, snapshot, (base, theirs) => {
        expect(changesBetween(base, copyValue(base), theirs, plainRules)).toEqual([]);
      }),
    );
  });

  it("restoring every one into theirs gives mine at those fields, and theirs everywhere else", async () => {
    await fc.assert(
      fc.property(snapshot, snapshot, snapshot, (base, mine, theirs) => {
        const changes = changesBetween(base, mine, theirs, plainRules);
        const result = copyValue(theirs.content);
        for (const change of changes) if (change.field.startsWith("/")) putValue(result, change.field, copyValue(change.mine));
        for (const change of changes) {
          if (!change.field.startsWith("/")) continue;
          expect(hasField(result, change.field)).toBe(hasField(mine.content, change.field));
          expect(sameValue(valueAt(result, change.field), valueAt(mine.content, change.field))).toBe(true);
        }
        for (const [field, theirsValue] of leaves(theirs.content)) {
          if (changes.some((change) => covers(change.field, field))) continue;
          expect(sameValue(valueAt(result, field), theirsValue)).toBe(true);
        }
      }),
    );
  });

  it("each say truly where mine and theirs have the field, and whether theirs has mine already", async () => {
    await fc.assert(
      fc.property(snapshot, snapshot, snapshot, (base, mine, theirs) => {
        for (const change of changesBetween(base, mine, theirs, plainRules)) {
          if (!change.field.startsWith("/")) continue;
          const mineHas = hasField(mine.content, change.field);
          const theirsHas = hasField(theirs.content, change.field);
          expect(change.presence).toBe(mineHas ? (theirsHas ? "both" : "mineOnly") : theirsHas ? "theirsOnly" : "baseOnly");
          expect(change.sameAsTheirs).toBe(mineHas === theirsHas && sameValue(change.mine, change.theirs));
          expect(change.edited && !change.restored).toBe(true);
        }
      }),
    );
  });

  it("without base, are every difference from theirs", async () => {
    await fc.assert(
      fc.property(snapshot, snapshot, (mine, theirs) => {
        const changes = changesBetween(null, mine, theirs, plainRules);
        expect(changes.every((change) => change.base === undefined && !change.sameAsTheirs)).toBe(true);
        expect(changesBetween(null, theirs, theirs, plainRules)).toEqual([]);
      }),
    );
  });

  it("compare readers and writers as sets", () => {
    const base = { content: {}, readers: ["alice", "bob"], writers: ["*"] };
    expect(changesBetween(base, { ...base, readers: ["bob", "alice"] }, base, plainRules)).toEqual([]);
    const [change] = changesBetween(base, { ...base, readers: ["alice"] }, { ...base, readers: ["carol"] }, plainRules);
    expect(change).toMatchObject({ field: "readers", base: ["alice", "bob"], mine: ["alice"], theirs: ["carol"], presence: "both", sameAsTheirs: false });
  });

  it("count as actively changed by the rules: restored first, then marked, else all but computed", () => {
    const rules = (over: Partial<ChangeRules>): ChangeRules => ({ ...plainRules, ...over });
    expect(editedBy(rules({ computed: ["/zip"] }), "/zip")).toBe(false);
    expect(editedBy(rules({ computed: ["/zip"] }), "/city")).toBe(true);
    expect(editedBy(rules({ markedAny: true, marked: new Set(["/city"]) }), "/notes")).toBe(false);
    expect(editedBy(rules({ markedAny: true, marked: new Set(["/address"]) }), "/address/city")).toBe(true);
    expect(editedBy(rules({ markedAny: true, marked: new Set(), restoredBefore: new Set(["/zip"]), computed: ["/zip"] }), "/zip")).toBe(true);
  });

  it("still to look at are only the edited, unrestored ones theirs doesn't already have", () => {
    const base = { content: { city: "Oslo", zip: "0150", notes: "a", same: 1 }, readers: ["*"], writers: ["*"] };
    const mine = { content: { city: "Bergen", zip: "5003", notes: "b", same: 2 }, readers: ["*"], writers: ["*"] };
    const theirs = { content: { city: "Oslo", zip: "0150", notes: "c", same: 2 }, readers: ["*"], writers: ["*"] };
    const changes = changesBetween(base, mine, theirs, { ...plainRules, computed: ["/zip"], noRestore: ["/notes"] });
    expect(changes.map((change) => [change.field, change.edited, change.restorable, change.sameAsTheirs])).toEqual([
      ["/city", true, true, false],
      ["/notes", true, false, false],
      ["/same", true, true, true],
      ["/zip", false, true, false],
    ]);
    expect(pendingChanges(changes).map((change) => change.field)).toEqual(["/city", "/notes"]);
  });
});
