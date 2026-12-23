// Fields of a document and how two versions of it differ: the pure part of
// the "someone else saved first" flow.
//
// A field is a JSON Pointer into content ("/city", "/address/city"), or one
// of the two names "readers" and "writers". Plain objects are compared field
// by field down to their leaves; a list, a Date or a primitive is one value.
// An empty object holds no fields. Keys are own properties only.

import { joinPointer, parsePointer } from "@cromdb/client";

/** A field of a document: a JSON Pointer into content, or "readers" or "writers". */
export type Field = `/${string}` | "readers" | "writers";

/** A field of a T, with its top-level fields offered by the editor. */
export type FieldOf<T> = `/${Extract<keyof T, string>}` | (`/${string}` & Record<never, never>) | "readers" | "writers";

/** A document's version as the person edits it: content and the two lists. */
export interface Snapshot<T extends object> {
  readonly content: T;
  readonly readers: readonly string[];
  readonly writers: readonly string[];
}

/** Where a changed field is now. */
export type Presence = "both" | "mineOnly" | "theirsOnly" | "baseOnly";

/** One field the person changed (base to mine), and how it stands against theirs. */
export interface FieldChange {
  readonly field: Field;
  /** The value in the version the person started from; undefined if it wasn't there. */
  readonly base: unknown;
  /** The person's unsaved value; undefined if they removed it. */
  readonly mine: unknown;
  /** The value in the version saved meanwhile; undefined if it isn't there. */
  readonly theirs: unknown;
  /** Which of mine and theirs have the field. */
  readonly presence: Presence;
  /** The person actively changed it (not a field the app computed). */
  readonly edited: boolean;
  /** restore() may put mine back. */
  readonly restorable: boolean;
  /** Put back with restore(). */
  readonly restored: boolean;
  /** Theirs already has the person's value: nothing to do. */
  readonly sameAsTheirs: boolean;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Equal as JSON content: Dates by instant, lists item by item, objects by own keys. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a instanceof Date || b instanceof Date) return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item: unknown, index) => sameValue(item, b[index]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && sameValue(a[key], b[key]));
  }
  return false;
}

/** A deep copy of content: plain objects, lists and Dates copied, nothing shared. Works on Vue's reactive proxies. */
export function copyValue<V>(value: V): V {
  if (value instanceof Date) return new Date(value.getTime()) as V;
  if (Array.isArray(value)) return value.map((item: unknown) => copyValue(item)) as V;
  if (isPlainObject(value)) return Object.fromEntries(Object.keys(value).map((key) => [key, copyValue(value[key])])) as V;
  return value;
}

/** Each field (leaf) of content and its value. */
export function leaves(content: unknown): Map<string, unknown> {
  const found = new Map<string, unknown>();
  const walk = (value: unknown, keys: string[]) => {
    if (isPlainObject(value) && (keys.length === 0 || Object.keys(value).length > 0)) {
      for (const key of Object.keys(value)) walk(value[key], [...keys, key]);
    } else if (!(isPlainObject(value) && keys.length > 0)) {
      found.set(joinPointer(keys), value);
    }
  };
  walk(content, []);
  found.delete("");
  return found;
}

/**
 * Whether an object has key as its own. Asks with "in" first because Vue
 * tracks "in" on reactive content and not Object.hasOwn(): without it, code
 * that found a field missing wasn't run again when the field was added.
 */
function hasOwnKey(object: Record<string, unknown>, key: string): boolean {
  return key in object && Object.hasOwn(object, key);
}

/** The value at a field of content, or undefined when it isn't there. */
export function valueAt(content: unknown, field: string): unknown {
  let here = content;
  for (const key of parsePointer(field)) {
    if (!isPlainObject(here) || !hasOwnKey(here, key)) return undefined;
    here = here[key];
  }
  return here;
}

/** Whether content has the field. */
export function hasField(content: unknown, field: string): boolean {
  let here = content;
  for (const key of parsePointer(field)) {
    if (!isPlainObject(here) || !hasOwnKey(here, key)) return false;
    here = here[key];
  }
  return true;
}

/**
 * Puts value at a field of content, in place, making objects on the way
 * where there are none; undefined removes the field. In place, so Vue sees
 * the change as it sees typing.
 */
export function putValue(content: Record<string, unknown>, field: string, value: unknown): void {
  const keys = parsePointer(field);
  const last = keys.pop();
  if (last === undefined) return;
  let here: Record<string, unknown> = content;
  for (const key of keys) {
    const next = Object.hasOwn(here, key) ? here[key] : undefined;
    if (!isPlainObject(next)) {
      if (value === undefined) return;
      setOwn(here, key, {});
    }
    here = here[key] as Record<string, unknown>;
  }
  if (value === undefined) delete here[last];
  else setOwn(here, last, value);
}

/**
 * Sets an own property. Plain assignment, so a Vue reactive object sees it;
 * a key named "__proto__" can only be made with defineProperty (assignment
 * would change the prototype), which Vue doesn't see until the object is
 * read again.
 */
function setOwn(object: Record<string, unknown>, key: string, value: unknown): void {
  if (key === "__proto__") {
    Object.defineProperty(object, key, { value, writable: true, enumerable: true, configurable: true });
  } else {
    object[key] = value;
  }
}

/** Whether a field is the named one, inside it, or holds it ("/address" and "/address/city"). */
export function covers(named: string, field: string): boolean {
  return named === field || field.startsWith(`${named}/`) || named.startsWith(`${field}/`);
}

const sameList = (a: readonly string[], b: readonly string[]) => sameValue([...a].sort(), [...b].sort());

export interface ChangeRules {
  /** Fields the app has marked as typed by the person (markEdited). Used when markedAny. */
  readonly marked: ReadonlySet<string>;
  readonly markedAny: boolean;
  /** Fields put back by restore() since the last stale state: always actively changed. */
  readonly restoredBefore: ReadonlySet<string>;
  /** Fields the app computes. */
  readonly computed: readonly string[];
  readonly noRestore: readonly string[];
}

/** Whether the person actively changed a field, by the rules #128 set. */
export function editedBy(rules: ChangeRules, field: string): boolean {
  if ([...rules.restoredBefore].some((named) => covers(named, field))) return true;
  if (rules.markedAny) return [...rules.marked].some((named) => covers(named, field));
  return !rules.computed.some((named) => covers(named, field));
}

/** Every field where base and mine differ, against theirs. */
export function changesBetween<T extends object>(base: Snapshot<T> | null, mine: Snapshot<T>, theirs: Snapshot<T>, rules: ChangeRules): FieldChange[] {
  const result: FieldChange[] = [];
  const make = (field: Field, baseValue: unknown, mineValue: unknown, theirsValue: unknown, mineHas: boolean, theirsHas: boolean): FieldChange => ({
    field,
    base: baseValue,
    mine: mineValue,
    theirs: theirsValue,
    presence: mineHas ? (theirsHas ? "both" : "mineOnly") : theirsHas ? "theirsOnly" : "baseOnly",
    edited: editedBy(rules, field),
    restorable: !rules.noRestore.some((named) => covers(named, field)),
    restored: false,
    sameAsTheirs: mineHas === theirsHas && sameValue(mineValue, theirsValue),
  });
  for (const list of ["readers", "writers"] as const) {
    // Without base (it couldn't be kept), every difference from theirs counts.
    const from = base?.[list] ?? theirs[list];
    if (!sameList(from, mine[list])) result.push(make(list, base?.[list], [...mine[list]], [...theirs[list]], true, true));
  }
  const baseLeaves = leaves(base?.content ?? theirs.content);
  const mineLeaves = leaves(mine.content);
  const fields = new Set([...baseLeaves.keys(), ...mineLeaves.keys()]);
  for (const field of [...fields].sort()) {
    const baseValue = baseLeaves.get(field);
    const mineValue = mineLeaves.get(field);
    if (baseLeaves.has(field) === mineLeaves.has(field) && sameValue(baseValue, mineValue)) continue;
    const pointer = field as `/${string}`;
    result.push(
      make(
        pointer,
        base === null ? undefined : valueAt(base.content, pointer),
        valueAt(mine.content, pointer),
        valueAt(theirs.content, pointer),
        hasField(mine.content, pointer),
        hasField(theirs.content, pointer),
      ),
    );
  }
  return result;
}

/** The changes the person still has to look at. */
export function pendingChanges(changes: readonly FieldChange[]): FieldChange[] {
  return changes.filter((change) => change.edited && !change.restored && !change.sameAsTheirs);
}
