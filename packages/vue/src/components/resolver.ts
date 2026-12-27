// A conflict as CromConflictResolver shows it (pure): one column per version
// the person can read, one row per field found in any of them, and which
// rows differ among the versions that keep the document. Values compare as
// JSON with object keys in any order; a date compares by its instant.
//
// The form's fields come first, with their labels and values as the form
// shows them; then everything else in the content, by name, as text, an ISO
// date or JSON. Nothing that differs is left out: a field inside an object
// ("/address/city") leaves the object's other fields as rows of their own.
// Two versions that differ never read the same: when a field would write
// both alike (a number rounded, two options with one label), its row shows
// the values as they are stored.
//
// Then the editor for new content: which of the form's fields can hold
// their value and are edited with their own control, and the rest as text (a
// text value), a date (ISO 8601) or JSON (anything else), and back.

import { joinPointer, parsePointer, type ConflictVersion } from "@cromdb/client";
import { copyValue, hasField, isPlainObject, leaves, putValue, valueAt } from "@cromdb/vue/internal";
import { isEmpty } from "./format.js";

type Content = Record<string, unknown>;
type Version = ConflictVersion<Content>;

/** JSON with every object's keys sorted, so key order doesn't count as a difference; a date as its instant. */
export function canonical(value: unknown): string {
  if (value instanceof Date) return `date:${value.toISOString()}`;
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

/** A value as the editor and the table write it: text as it is, a date in ISO 8601, anything else as JSON. Dates inside JSON are written as their ISO text. */
export function valueText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Date) return value.toISOString();
  return JSON.stringify(value) ?? "";
}

export interface ResolverCell {
  /** absent: the version has no such field; empty: null; unset: a form's field with nothing in it; deleted: the version deletes the document. */
  readonly kind: "value" | "absent" | "empty" | "unset" | "deleted";
  readonly text: string;
  /** JSON (shown in monospace). */
  readonly json: boolean;
}

export interface ResolverRow {
  /** The field, as a JSON Pointer. */
  readonly pointer: string;
  /** The form's label, or the field's name. */
  readonly field: string;
  /** field is the form's label. */
  readonly labelled: boolean;
  readonly cells: readonly ResolverCell[];
  readonly differs: boolean;
}

/** A form's field, as the rows use it. */
export interface ShownField {
  /** The field, as a JSON Pointer. */
  readonly pointer: string;
  readonly label: string;
  /** The value as the form shows it; null: the field can't show it. Not asked about empty values. */
  readonly format: (value: unknown) => string | null;
}

/** The primary first, then the others in the order the server gave. */
export function orderVersions<T extends Version>(versions: readonly T[]): T[] {
  return [...versions].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
}

/** Every top-level field in any version that keeps the document: the first's in its order, then the others' new ones in theirs. */
export function conflictFields(versions: readonly Version[]): string[] {
  const seen = new Set<string>();
  for (const version of versions) {
    if (version.deleted) continue;
    for (const field of Object.keys(version.document.content)) seen.add(field);
  }
  return [...seen];
}

/** Whether a differs from b as stored, for a field each may lack. */
const storedAs = (version: Version, pointer: string) => (hasField(version.document.content, pointer) ? canonical(valueAt(version.document.content, pointer)) : "absent");

const DELETED: ResolverCell = { kind: "deleted", text: "", json: false };

/** Whether two versions that differ here would read the same. */
function readsAlike(versions: readonly Version[], pointer: string, cells: readonly ResolverCell[]): boolean {
  const stored = new Map<string, string>();
  return versions.some((version, index) => {
    const cell = cells[index];
    if (version.deleted || cell === undefined) return false;
    const now = storedAs(version, pointer);
    const before = stored.get(cell.text);
    stored.set(cell.text, now);
    return before !== undefined && before !== now;
  });
}

/** The cells as the values are stored; strings in quotes when another version's value would read the same (5 and "5"). */
function storedCells(versions: readonly Version[], pointer: string): ResolverCell[] {
  const cells = (quoted: boolean) =>
    versions.map((version): ResolverCell => {
      if (version.deleted) return DELETED;
      if (!hasField(version.document.content, pointer)) return { kind: "absent", text: "", json: false };
      const value = valueAt(version.document.content, pointer);
      if (value === null) return { kind: "empty", text: "", json: false };
      if (typeof value === "string") return { kind: "value", text: quoted ? JSON.stringify(value) : value, json: quoted };
      return { kind: "value", text: valueText(value), json: !(value instanceof Date) };
    });
  const plain = cells(false);
  const values = versions.filter((_version, index) => plain[index]?.kind === "value");
  return readsAlike(values, pointer, plain.filter((cell) => cell.kind === "value")) ? cells(true) : plain;
}

/** The cells as the form's field shows them; null when it can't show them all, or not apart. */
function fieldCells(versions: readonly Version[], field: ShownField, notSet: string): ResolverCell[] | null {
  const cells: ResolverCell[] = [];
  for (const version of versions) {
    if (version.deleted) {
      cells.push(DELETED);
      continue;
    }
    const value = valueAt(version.document.content, field.pointer);
    const text = isEmpty(value) ? notSet : field.format(value);
    if (text === null || text.trim() === "") return null;
    cells.push({ kind: isEmpty(value) ? "unset" : "value", text, json: false });
  }
  return readsAlike(versions, field.pointer, cells) ? null : cells;
}

/** Whether pointer is field, or inside it. */
const within = (field: string, pointer: string) => pointer === field || pointer.startsWith(`${field}/`);

/** Content's fields that none of the form's cover: top-level ones whole, and what is left of an object the form shows a part of. */
function uncovered(content: Content, key: string, fields: readonly string[]): string[] {
  const top = joinPointer([key]);
  if (fields.includes(top)) return [];
  if (!fields.some((field) => within(top, field))) return [top];
  return [...leaves({ [key]: content[key] }).keys()].filter((leaf) => !fields.some((field) => within(field, leaf)));
}

/**
 * A row for each of the form's fields that a version has, in the form's
 * order, then for everything else. A row differs when the versions that
 * keep the document disagree on it (a missing field differs from any value).
 */
export function conflictRows(versions: readonly Version[], fields: readonly ShownField[] = [], notSet = ""): ResolverRow[] {
  const kept = versions.filter((version) => !version.deleted);
  const differs = (pointer: string) => new Set(kept.map((version) => storedAs(version, pointer))).size > 1;
  const rows: ResolverRow[] = [];
  for (const field of fields) {
    if (!kept.some((version) => hasField(version.document.content, field.pointer))) continue;
    rows.push({ pointer: field.pointer, field: field.label, labelled: true, cells: fieldCells(versions, field, notSet) ?? storedCells(versions, field.pointer), differs: differs(field.pointer) });
  }
  const byName = (pointer: string): ResolverRow => ({ pointer, field: parsePointer(pointer).join("/"), labelled: false, cells: storedCells(versions, pointer), differs: differs(pointer) });
  const pointers = fields.map((field) => field.pointer);
  for (const key of conflictFields(versions)) {
    const left = new Set(kept.filter((version) => Object.hasOwn(version.document.content, key)).flatMap((version) => uncovered(version.document.content, key, pointers)));
    for (const pointer of left) rows.push(byName(pointer));
    // What no row shows (an empty object in one version, none in another): the whole field.
    const top = joinPointer([key]);
    if (differs(top) && !rows.some((row) => row.differs && within(top, row.pointer))) rows.push(byName(top));
  }
  return rows;
}

/** Whether two lists name the same people, in any order. */
export function sameNames(a: readonly string[], b: readonly string[]): boolean {
  return canonical([...a].sort()) === canonical([...b].sort());
}

/** One field in the editor, edited as text. */
export interface EditorRow {
  /** The field, as a JSON Pointer. */
  readonly pointer: string;
  /** The form's label, or the field's name. */
  readonly field: string;
  readonly labelled: boolean;
  /** How it is edited: text (a text value), date (ISO 8601) or json (anything else). */
  readonly kind: "text" | "date" | "json";
  /** Text with a line break, edited in a text area. */
  readonly multiline: boolean;
  /** The text it started with: a row left as it was changes nothing. */
  readonly was: string;
  text: string;
}

/** A form's field, as the editor uses it. */
export interface EditedField {
  readonly pointer: string;
  /** null: it has none. */
  readonly label: string | null;
  /** Its own control can hold this value. Not asked about null or a missing value. */
  readonly edits: (value: unknown) => boolean;
}

/** What the editor shows: the form's field at an index, edited with its own control; or a row of text. */
export type EditorItem = { readonly field: number } | { readonly row: EditorRow };

function editorRow(content: Content, pointer: string, label: string | null): EditorRow {
  const value = valueAt(content, pointer);
  const kind = typeof value === "string" ? "text" : value instanceof Date ? "date" : "json";
  const text = valueText(value);
  return { pointer, field: label ?? parsePointer(pointer).join("/"), labelled: label !== null, kind, multiline: kind === "json" || /[\r\n]/.test(text), was: text, text };
}

/** Whether something on the way to a field isn't an object, so the field can't be there. */
function blocked(content: Content, pointer: string): boolean {
  const keys = parsePointer(pointer);
  return keys.some((_key, depth) => {
    const above = joinPointer(keys.slice(0, depth));
    return depth > 0 && hasField(content, above) && !isPlainObject(valueAt(content, above));
  });
}

/**
 * The editor for a version's content: the form's fields in the form's
 * order, each with its own control when that can hold the value (also one
 * the version doesn't have), else as text; then everything else as text.
 */
export function editorItems(content: Content, fields: readonly EditedField[] = []): EditorItem[] {
  const items: EditorItem[] = [];
  fields.forEach((field, index) => {
    if (blocked(content, field.pointer)) return;
    const value = valueAt(content, field.pointer);
    if (field.edits(value)) items.push({ field: index });
    else if (hasField(content, field.pointer)) items.push({ row: editorRow(content, field.pointer, field.label) });
  });
  const pointers = fields.map((field) => field.pointer);
  for (const key of Object.keys(content)) for (const pointer of uncovered(content, key, pointers)) items.push({ row: editorRow(content, pointer, null) });
  return items;
}

/** An ISO 8601 date and time, as the server keeps them, with its time zone. */
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * The content being edited with the rows the person changed put in, or the
 * fields that need fixing (JSON that doesn't parse, a date that isn't ISO
 * 8601), by JSON Pointer. A row left as it was keeps its value exactly. A
 * field named like "__proto__" is an ordinary field.
 */
export function editorContent(draft: Content, rows: readonly EditorRow[]): { readonly ok: true; readonly content: Content } | { readonly ok: false; readonly problems: ReadonlyMap<string, "badJson" | "badDate"> } {
  const content = copyValue(draft);
  const problems = new Map<string, "badJson" | "badDate">();
  for (const row of rows) {
    if (row.text === row.was) continue;
    let value: unknown;
    if (row.kind === "text") value = row.text;
    else if (row.kind === "date") {
      const text = row.text.trim();
      const date = new Date(text);
      if (!ISO.test(text) || Number.isNaN(date.getTime())) {
        problems.set(row.pointer, "badDate");
        continue;
      }
      value = date;
    } else {
      try {
        value = JSON.parse(row.text) as unknown;
      } catch {
        problems.set(row.pointer, "badJson");
        continue;
      }
    }
    putValue(content, row.pointer, value);
  }
  return problems.size > 0 ? { ok: false, problems } : { ok: true, content };
}

/**
 * Whether an access list admits the person, as the server's databases match
 * it: "anonymous" admits everyone, "*" everyone signed in, and an ID that
 * person. personId null: nobody signed in.
 */
export function listAdmits(list: readonly string[], personId: string | null): boolean {
  if (list.includes("anonymous")) return true;
  if (personId === null) return false;
  return list.includes("*") || list.includes(personId);
}
