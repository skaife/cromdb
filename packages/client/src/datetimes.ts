// Datetimes both ways. The server keeps a datetime as its ISO string and
// names it in fieldTypes by JSON Pointer; an app works with Date. Reading
// turns each named string into a Date; writing turns every Date anywhere in
// content into its ISO string and names it, so fieldTypes is made afresh on
// each write and can't go out of step with the content.
//
// Pure: the content given is never changed. Keys are read as own properties
// only, so "__proto__" and the like are ordinary keys.

import { escapeSegment } from "./pointer.js";

export type FieldTypes = Readonly<Record<string, "datetime">>;

function isPlainObject(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function where(pointer: string): string {
  return pointer === "" ? "the content" : `content ${pointer}`;
}

function encodeValue(value: unknown, pointer: string, dates: string[]): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError(`${where(pointer)} is ${value}, which JSON can't hold`);
    return value;
  }
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new RangeError(`${where(pointer)} is an invalid Date`);
    dates.push(pointer);
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    const items: unknown[] = [];
    for (let index = 0; index < value.length; index++) {
      const item: unknown = value[index];
      if (item === undefined) throw new TypeError(`${where(`${pointer}/${index}`)} is undefined, which JSON can't hold in a list`);
      items.push(encodeValue(item, `${pointer}/${index}`, dates));
    }
    return items;
  }
  if (typeof value === "object" && isPlainObject(value)) return encodeObject(value as Record<string, unknown>, pointer, dates);
  throw new TypeError(`${where(pointer)} is a ${typeof value === "object" ? "non-plain object" : typeof value}, which JSON can't hold`);
}

function encodeObject(value: Record<string, unknown>, pointer: string, dates: string[]): Record<string, unknown> {
  const entries: [string, unknown][] = [];
  for (const key of Object.keys(value)) {
    const property: unknown = value[key];
    // As JSON.stringify does: a property that is undefined is left out.
    if (property !== undefined) entries.push([key, encodeValue(property, `${pointer}/${escapeSegment(key)}`, dates)]);
  }
  return Object.fromEntries(entries);
}

/** Content as the server takes it: each Date as its ISO string, named in fieldTypes. */
export function encodeContent(content: object): { content: Record<string, unknown>; fieldTypes: Record<string, "datetime"> } {
  if (typeof content !== "object" || content === null || Array.isArray(content) || !isPlainObject(content)) {
    throw new TypeError("Content must be a plain object");
  }
  const dates: string[] = [];
  const encoded = encodeObject(content as Record<string, unknown>, "", dates);
  return { content: encoded, fieldTypes: Object.fromEntries(dates.map((pointer) => [pointer, "datetime" as const])) };
}

/** The Date for an exact toISOString() string, else undefined. */
function dateOf(value: unknown): Date | undefined {
  if (typeof value !== "string") return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) || date.toISOString() !== value ? undefined : date;
}

function decodeValue(value: unknown, pointer: string, datetimes: ReadonlySet<string>): unknown {
  if (datetimes.has(pointer)) {
    // A value that isn't a datetime string is left as it is: a page shows it
    // rather than fail. The server never sends one.
    return dateOf(value) ?? value;
  }
  if (Array.isArray(value)) return value.map((item: unknown, index) => decodeValue(item, `${pointer}/${index}`, datetimes));
  if (typeof value === "object" && value !== null) {
    const object = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(object).map((key) => [key, decodeValue(object[key], `${pointer}/${escapeSegment(key)}`, datetimes)]));
  }
  return value;
}

/** Content as an app uses it: each value fieldTypes names as a datetime is a Date. */
export function decodeContent(content: Readonly<Record<string, unknown>>, fieldTypes: FieldTypes): Record<string, unknown> {
  const datetimes = new Set(Object.keys(fieldTypes).filter((pointer) => fieldTypes[pointer] === "datetime"));
  if (datetimes.size === 0) return { ...content };
  return decodeValue(content, "", datetimes) as Record<string, unknown>;
}

/** A find filter's where, as the server takes it: each Date as its ISO string, named in whereTypes. */
export function encodeWhere(where: Readonly<Record<string, string | number | boolean | null | Date>>): {
  where: Record<string, string | number | boolean | null>;
  whereTypes: Record<string, "datetime">;
} {
  const values: [string, string | number | boolean | null][] = [];
  const types: [string, "datetime"][] = [];
  for (const key of Object.keys(where)) {
    const value = where[key];
    if (value instanceof Date) {
      if (Number.isNaN(value.getTime())) throw new RangeError(`where ${JSON.stringify(key)} is an invalid Date`);
      values.push([key, value.toISOString()]);
      types.push([key, "datetime"]);
    } else if (value !== undefined) {
      values.push([key, value]);
    }
  }
  return { where: Object.fromEntries(values), whereTypes: Object.fromEntries(types) };
}
