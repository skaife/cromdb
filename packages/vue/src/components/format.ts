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

/** A date as CromDateField stores it, of a day there is. */
export function isDate(value: unknown): boolean {
  if (typeof value !== "string" || !DATE.test(value)) return false;
  const time = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(time.getTime()) && time.toISOString().startsWith(value);
}

/** A moment (an ISO 8601 string or a Date) in the locale's way, in the viewer's time zone. */
export function formatMoment(value: string | Date, locale: string): string {
  const time = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(time.getTime())) return String(value);
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(time);
}

/** How a number is shown: decimals, a percent (0.25 is 25 %), or an amount of a currency ("EUR"). */
export interface NumberStyle {
  readonly decimals?: number | undefined;
  readonly percent?: boolean | undefined;
  readonly currency?: string | undefined;
}

/** The Intl options for a number's style. */
export function numberOptions(style: NumberStyle): Intl.NumberFormatOptions {
  const digits = style.decimals === undefined ? {} : { minimumFractionDigits: style.decimals, maximumFractionDigits: style.decimals };
  if (style.currency !== undefined) return { style: "currency", currency: style.currency, ...digits };
  if (style.percent === true) return { style: "percent", ...(style.decimals === undefined ? { maximumFractionDigits: 2 } : digits) };
  return style.decimals === undefined ? { maximumFractionDigits: 20 } : digits;
}

/** A number in the locale's way ("1,234.5"; "25%"; "€12.50"). Anything else as text. */
export function formatNumber(value: unknown, locale: string, style: NumberStyle = {}): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return plainText(value);
  return new Intl.NumberFormat(locale, numberOptions(style)).format(value);
}

const TIME = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;

/** A time of day ("14:30") in the locale's way ("2:30 PM"), with no time zone. Anything else as text. */
export function formatTime(value: unknown, locale: string): string {
  if (typeof value !== "string") return plainText(value);
  const parts = TIME.exec(value);
  if (parts === null) return value;
  const time = Date.UTC(2000, 0, 1, Number(parts[1]), Number(parts[2]), Number(parts[3] ?? 0));
  if (Number.isNaN(time)) return value;
  return new Intl.DateTimeFormat(locale, { timeStyle: parts[3] === undefined ? "short" : "medium", timeZone: "UTC" }).format(time);
}

/** A time as CromTimeField stores it, of a day's 24 hours. */
export function isTime(value: unknown): boolean {
  const parts = typeof value === "string" ? TIME.exec(value) : null;
  return parts !== null && Number(parts[1]) < 24 && Number(parts[2]) < 60 && Number(parts[3] ?? 0) < 60;
}

/** A datetime (a Date) in the locale's way, in timeZone (default: the viewer's), naming the zone when one is given. Anything else as text. */
export function formatDateTime(value: unknown, locale: string, timeZone?: string): string {
  if (!(value instanceof Date)) return plainText(value);
  if (Number.isNaN(value.getTime())) return plainText(value);
  if (timeZone === undefined) return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(value);
  const parts = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone }).format(value);
  return `${parts} (${zoneName(value, locale, timeZone)})`;
}

/** A time zone's short name at a moment ("CET", "GMT+1"). */
export function zoneName(at: Date, locale: string, timeZone: string): string {
  return new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: "short" }).formatToParts(at).find((part) => part.type === "timeZoneName")?.value ?? timeZone;
}

/** The local date and time ("2026-12-30T14:30") a moment is in timeZone (default: the viewer's). */
export function localDateTime(at: Date, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((found) => found.type === type)?.value ?? "00";
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}

const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/**
 * The moment a local date and time ("2026-12-30T14:30") is in timeZone
 * (default: the viewer's); null if it isn't one. A time a clock change
 * skips is moved on by the change; one it repeats is the first.
 */
export function momentOf(local: string, timeZone?: string): Date | null {
  const parts = LOCAL.exec(local);
  if (parts === null) return null;
  const asUtc = Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]), Number(parts[4]), Number(parts[5]));
  if (Number.isNaN(asUtc)) return null;
  // The zone's offset at a moment: what its clock shows, less the moment.
  const offset = (time: number) => {
    const shown = LOCAL.exec(localDateTime(new Date(time), timeZone));
    if (shown === null) return 0;
    return Date.UTC(Number(shown[1]), Number(shown[2]) - 1, Number(shown[3]), Number(shown[4]), Number(shown[5])) - Math.floor(time / 60_000) * 60_000;
  };
  const first = asUtc - offset(asUtc);
  const second = asUtc - offset(first);
  return new Date(Math.min(first, second));
}

/** Values as a list in the locale's way ("A, B, C"). */
export function formatList(values: readonly string[], locale: string): string {
  return new Intl.ListFormat(locale, { style: "short", type: "unit" }).format(values);
}
