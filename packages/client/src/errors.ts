// What a call throws when the server refuses it, or can't be reached.

/** The 503 answers that pass by themselves: the client tries again after Retry-After. */
export const TEMPORARY_CODES: ReadonlySet<string> = new Set(["SYNC_PENDING", "DATABASE_RESTORING", "JOINING"]);

/**
 * The code for the server's 401 UNAUTHENTICATED with details.reason CROSS_SITE:
 * the app is on an allowed origin that is another site than the server, so
 * the browser sends no session cookie. Signing in again can't help.
 */
export const CROSS_SITE = "CROSS_SITE";

export class CromDBError extends Error {
  /** The HTTP status; 0 when the server couldn't be reached. */
  readonly status: number;
  /** The server's error code, such as NOT_FOUND or STALE_VERSION; NETWORK when there was no answer; CROSS_SITE for an app on another site. */
  readonly code: string;
  /** More about the error, as the server gave it. */
  readonly details: Readonly<Record<string, unknown>> | undefined;
  /** Seconds the server asked to wait before trying again (Retry-After), when it said. */
  readonly retryAfter: number | undefined;

  constructor(status: number, code: string, message: string, details?: Readonly<Record<string, unknown>>, retryAfter?: number) {
    super(message);
    this.name = "CromDBError";
    this.status = status;
    this.code = code;
    this.details = details;
    this.retryAfter = retryAfter;
  }
}

/** Retry-After in seconds, when it is a number of seconds. */
export function parseRetryAfter(header: string | null): number | undefined {
  if (header === null || !/^\s*\d+\s*$/.test(header)) return undefined;
  return Number(header);
}

/** The error for an answer that isn't 2xx, from its JSON body when it has the server's shape. */
export function errorFromAnswer(status: number, body: unknown, retryAfter: number | undefined): CromDBError {
  const error = typeof body === "object" && body !== null && Object.hasOwn(body, "error") ? (body as { error: unknown }).error : undefined;
  if (typeof error === "object" && error !== null && Object.hasOwn(error, "code") && Object.hasOwn(error, "message")) {
    const { code, message } = error as { code: unknown; message: unknown };
    const details = Object.hasOwn(error, "details") ? (error as { details: unknown }).details : undefined;
    if (typeof code === "string" && typeof message === "string") {
      const detailsObject = typeof details === "object" && details !== null ? (details as Record<string, unknown>) : undefined;
      // The server's 401 for an app on another site gets a code of its own.
      const ownCode = status === 401 && code === "UNAUTHENTICATED" && detailsObject?.["reason"] === "CROSS_SITE" ? CROSS_SITE : code;
      return new CromDBError(status, ownCode, message, detailsObject, retryAfter);
    }
  }
  return new CromDBError(status, status >= 500 ? "INTERNAL" : "UNKNOWN", `The server answered ${status}`, undefined, retryAfter);
}
