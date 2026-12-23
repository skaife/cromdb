// How the fields show values in read mode.

/** No value: missing, null, an empty string or an empty list. */
export function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);
}

/** A value as plain text: strings as they are, anything else as JSON. */
export function plainText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * A date ("2026-12-30") in the locale's way ("Dec 30, 2026"). The date has
 * no time zone, so it is the same day everywhere. Anything else as text.
 */
export function formatDate(value: unknown, locale: string): string {
  if (typeof value !== "string") return plainText(value);
  const parts = DATE.exec(value);
  if (parts === null) return value;
  const time = Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]));
  if (Number.isNaN(time)) return value;
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(time);
}

/** A moment (an ISO 8601 string or a Date) in the locale's way, in the viewer's time zone. */
export function formatMoment(value: string | Date, locale: string): string {
  const time = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(time.getTime())) return String(value);
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(time);
}
