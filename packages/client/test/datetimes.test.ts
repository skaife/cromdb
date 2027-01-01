import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { decodeContent, encodeContent, encodeWhere } from "../src/datetimes.js";
import { joinPointer, parsePointer } from "../src/pointer.js";

const SPECIAL_KEYS = ["__proto__", "constructor", "toString", "a/b", "a~b", "~1", "~0", "", "0"];
const key = fc.oneof(fc.constantFrom(...SPECIAL_KEYS), fc.string({ maxLength: 6 }));
const date = fc.date({ min: new Date("0001-01-01T00:00:00.000Z"), max: new Date("9999-12-31T23:59:59.999Z"), noInvalidDate: true });

/** Content as an app may hold it: JSON values, with Dates anywhere. */
const value = fc.letrec<{ value: unknown }>((tie) => ({
  value: fc.oneof(
    { depthSize: "small" },
    fc.constant(null),
    fc.boolean(),
    fc.integer(),
    fc.string({ maxLength: 8 }),
    date,
    fc.array(tie("value"), { maxLength: 4 }),
    fc.dictionary(key, tie("value"), { maxKeys: 4, noNullPrototype: false }),
  ),
})).value;
const content = fc.dictionary(key, value, { maxKeys: 6 });

/** The same, with every Date as its time, so equality compares instants. */
function times(input: unknown): unknown {
  if (input instanceof Date) return { date: input.getTime() };
  if (Array.isArray(input)) return input.map(times);
  if (typeof input === "object" && input !== null) {
    const object = input as Record<string, unknown>;
    return Object.fromEntries(Object.keys(object).map((name) => [name, times(object[name])]));
  }
  return input;
}

function countDates(input: unknown): number {
  if (input instanceof Date) return 1;
  if (Array.isArray(input)) return input.reduce((sum: number, item) => sum + countDates(item), 0);
  if (typeof input === "object" && input !== null) {
    const object = input as Record<string, unknown>;
    return Object.keys(object).reduce((sum, name) => sum + countDates(object[name]), 0);
  }
  return 0;
}

/** The value at a pointer, by own keys only. */
function at(root: unknown, pointer: string): unknown {
  let here = root;
  for (const name of parsePointer(pointer)) {
    if (typeof here !== "object" || here === null || !Object.hasOwn(here, name)) return undefined;
    here = (here as Record<string, unknown>)[name];
  }
  return here;
}

describe("JSON Pointers", () => {
  it("give back the keys they were made from", async () => {
    await fc.assert(
      fc.property(fc.array(key, { maxLength: 5 }), (keys) => {
        expect(parsePointer(joinPointer(keys))).toEqual(keys);
      }),
    );
  });

  it("escape ~ and / as RFC 6901 says", () => {
    expect(joinPointer(["a/b", "c~d"])).toBe("/a~1b/c~0d");
    expect(parsePointer("/~01")).toEqual(["~1"]);
    expect(() => parsePointer("a")).toThrow('must start with "/"');
  });
});

describe("datetimes", () => {
  it("come back as the same instants after a write and a read", async () => {
    await fc.assert(
      fc.property(content, (input) => {
        const encoded = encodeContent(input);
        // What goes to the server is JSON alone.
        const sent = JSON.parse(JSON.stringify(encoded)) as typeof encoded;
        expect(times(decodeContent(sent.content, sent.fieldTypes))).toEqual(times(input));
      }),
    );
  });

  it("are each named once in fieldTypes, as an ISO string at that pointer", async () => {
    await fc.assert(
      fc.property(content, (input) => {
        const { content: sent, fieldTypes } = encodeContent(input);
        const pointers = Object.keys(fieldTypes);
        expect(pointers).toHaveLength(countDates(input));
        for (const pointer of pointers) {
          const original = at(input, pointer);
          expect(original).toBeInstanceOf(Date);
          expect(at(sent, pointer)).toBe((original as Date).toISOString());
        }
      }),
    );
  });

  it("never change the content given", async () => {
    await fc.assert(
      fc.property(content, (input) => {
        const before = times(input);
        const { content: sent, fieldTypes } = encodeContent(input);
        decodeContent(sent, fieldTypes);
        expect(times(input)).toEqual(before);
      }),
    );
  });

  it("are found nested and in lists", () => {
    const due = new Date("2026-12-14T10:00:00.000Z");
    const { content: sent, fieldTypes } = encodeContent({ due, items: [{ shippedAt: due }, "x"], "a/b": { at: due } });
    expect(fieldTypes).toEqual({ "/due": "datetime", "/items/0/shippedAt": "datetime", "/a~1b/at": "datetime" });
    expect(sent).toEqual({ due: "2026-12-14T10:00:00.000Z", items: [{ shippedAt: "2026-12-14T10:00:00.000Z" }, "x"], "a/b": { at: "2026-12-14T10:00:00.000Z" } });
  });

  it("keep __proto__ an ordinary key both ways", () => {
    const input = JSON.parse('{"__proto__": {"at": "2026-01-01T00:00:00.000Z"}}') as Record<string, unknown>;
    const decoded = decodeContent(input, { "/__proto__/at": "datetime" });
    expect(Object.hasOwn(decoded, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(decoded)).toBe(Object.prototype);
    const inner = Object.getOwnPropertyDescriptor(decoded, "__proto__")?.value as Record<string, unknown>;
    expect(inner["at"]).toBeInstanceOf(Date);
    const { fieldTypes } = encodeContent(decoded);
    expect(fieldTypes).toEqual({ "/__proto__/at": "datetime" });
  });

  it("leave a string that isn't an exact ISO datetime as it is", () => {
    expect(decodeContent({ a: "2026-01-01", b: 5, c: "2026-01-01T00:00:00.000Z" }, { "/a": "datetime", "/b": "datetime", "/c": "datetime", "/gone": "datetime" })).toEqual({
      a: "2026-01-01",
      b: 5,
      c: new Date("2026-01-01T00:00:00.000Z"),
    });
  });

  it("refuse what JSON can't hold, saying where", () => {
    expect(() => encodeContent({ a: { b: new Date(Number.NaN) } })).toThrow("content /a/b is an invalid Date");
    expect(() => encodeContent({ a: Number.POSITIVE_INFINITY })).toThrow("content /a is Infinity");
    expect(() => encodeContent({ a: new Map() })).toThrow("content /a is a non-plain object");
    expect(() => encodeContent({ a: [undefined] })).toThrow("content /a/0 is undefined");
    expect(() => encodeContent([] as unknown as object)).toThrow("Content must be a plain object");
    expect(encodeContent({ a: undefined, b: 1 }).content).toEqual({ b: 1 });
  });
});

describe("find filters", () => {
  it("send a Date in where as its ISO string, named in whereTypes", () => {
    const at = new Date("2026-12-14T10:00:00.000Z");
    expect(encodeWhere({ due: at, status: "open", n: 1, none: null })).toEqual({
      where: { due: "2026-12-14T10:00:00.000Z", status: "open", n: 1, none: null },
      whereTypes: { due: "datetime" },
    });
    expect(() => encodeWhere({ due: new Date(Number.NaN) })).toThrow('where "due" is an invalid Date');
  });
});
