// A conflict as CromConflictResolver shows it (pure): one column per version
// the person can read, one row per top-level field found in any of them,
// and which rows differ among the versions that keep the document. Values
// compare as JSON with object keys in any order; a date compares by its
// instant. Then the editor for new content: each field as text (a text
// value), a date (ISO 8601) or JSON (anything else), and back.

import type { ConflictVersion } from "@cromdb/client";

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
  /** absent: the version has no such field; empty: null; deleted: the version deletes the document. */
  readonly kind: "value" | "absent" | "empty" | "deleted";
  readonly text: string;
  /** JSON (shown in monospace). */
  readonly json: boolean;
}

export interface ResolverRow {
  readonly field: string;
  readonly cells: readonly ResolverCell[];
  readonly differs: boolean;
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

function cellOf(version: Version, field: string): ResolverCell {
  const content = version.document.content;
  if (version.deleted) return { kind: "deleted", text: "", json: false };
  if (!Object.hasOwn(content, field)) return { kind: "absent", text: "", json: false };
  const value = content[field];
  if (value === null) return { kind: "empty", text: "", json: false };
  const json = typeof value !== "string" && !(value instanceof Date);
  return { kind: "value", text: valueText(value), json };
}

/** A row differs when the versions that keep the document disagree on it (a missing field differs from any value). */
export function conflictRows(versions: readonly Version[]): ResolverRow[] {
  const kept = versions.filter((version) => !version.deleted);
  return conflictFields(versions).map((field) => {
    const keys = kept.map((version) => (Object.hasOwn(version.document.content, field) ? canonical(version.document.content[field]) : "absent"));
    return { field, cells: versions.map((version) => cellOf(version, field)), differs: new Set(keys).size > 1 };
  });
}

/** Whether two lists name the same people, in any order. */
export function sameNames(a: readonly string[], b: readonly string[]): boolean {
  return canonical([...a].sort()) === canonical([...b].sort());
}

/** One field in the editor. */
export interface EditorRow {
  readonly field: string;
  /** How it is edited: text (a text value), date (ISO 8601) or json (anything else). */
  readonly kind: "text" | "date" | "json";
  /** Text with a line break, edited in a text area. */
  readonly multiline: boolean;
  text: string;
}

/** The editor's rows for a version's content, every field in the order given. */
export function editorRows(content: Content, fields: readonly string[] = Object.keys(content)): EditorRow[] {
  return fields
    .filter((field) => Object.hasOwn(content, field))
    .map((field) => {
      const value = content[field];
      const kind = typeof value === "string" ? "text" : value instanceof Date ? "date" : "json";
      const text = valueText(value);
      return { field, kind, multiline: kind === "json" || text.includes("\n"), text };
    });
}

/** An ISO 8601 date and time, as the server keeps them, with its time zone. */
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * The content the editor's rows make, or the fields that need fixing (JSON
 * that doesn't parse, a date that isn't ISO 8601), by field. A field named
 * like "__proto__" is an ordinary field.
 */
export function editorContent(rows: readonly EditorRow[]): { readonly ok: true; readonly content: Content } | { readonly ok: false; readonly problems: ReadonlyMap<string, "badJson" | "badDate"> } {
  const content: Content = {};
  const problems = new Map<string, "badJson" | "badDate">();
  for (const row of rows) {
    let value: unknown;
    if (row.kind === "text") value = row.text;
    else if (row.kind === "date") {
      const text = row.text.trim();
      const date = new Date(text);
      if (!ISO.test(text) || Number.isNaN(date.getTime())) {
        problems.set(row.field, "badDate");
        continue;
      }
      value = date;
    } else {
      try {
        value = JSON.parse(row.text) as unknown;
      } catch {
        problems.set(row.field, "badJson");
        continue;
      }
    }
    Object.defineProperty(content, row.field, { value, enumerable: true, writable: true, configurable: true });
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
