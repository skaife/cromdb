// The client: one object for an app to talk to a CromDB Server over its HTTP
// API. Plain calls that each return once; no framework.
//
// Credentials are set in one place, authorize(): the person's session cookie.
// An app on the server's own origin sends it to that origin only. An app on
// another origin sends it with every call ("include"); the browser does so
// only when the app is on the same site as the server, and the server
// answers only apps on the origins it lists. A 503 the server gives while it
// syncs, restores or joins is tried again after Retry-After, for up to
// retryFor in all; those are refused before anything is written, so trying
// again never writes twice. Nothing else is tried again.

import { decodeContent, encodeContent, encodeWhere } from "./datetimes.js";
import { CromDBError, CROSS_SITE, errorFromAnswer, parseRetryAfter, TEMPORARY_CODES } from "./errors.js";
import { OPERATIONS, type Operations, type Schemas } from "./schema.js";

export type { Schemas };
export type OperationId = keyof Operations;
type Op<Id extends OperationId> = Operations[Id];
type Success<Id extends OperationId> = Op<Id>["responses"][Extract<keyof Op<Id>["responses"], 200 | 201 | 202 | 204>];

/** What an operation takes: only the parts it has. */
export type Input<Id extends OperationId> = (Op<Id>["params"] extends Record<string, never> ? { params?: undefined } : { params: Op<Id>["params"] }) &
  (Op<Id>["query"] extends Record<string, never> ? { query?: undefined } : { query?: Op<Id>["query"] }) &
  (Op<Id>["body"] extends undefined ? { body?: undefined } : { body: Op<Id>["body"] }) &
  (Op<Id>["ifMatch"] extends true ? { ifMatch: string } : { ifMatch?: undefined });

/** What call() returns. */
export interface Result<T> {
  readonly status: number;
  readonly data: T;
  /** The ETag's version, without quotes, when the server sent one: send it as ifMatch to change the same thing. */
  readonly version: string | undefined;
}

export interface CallOptions {
  /** Stops the call, and any wait before trying again. The call then throws the signal's reason. */
  readonly signal?: AbortSignal;
}

export interface ClientOptions {
  /** Where the server is. Default: the page's own origin. On another origin, the server must list the page's origin in allowedOrigins. */
  readonly baseUrl?: string;
  /** Milliseconds to keep trying a call the server answers with a temporary 503. Default 30 000; 0 tries once. */
  readonly retryFor?: number;
  /** The fetch to use. Default: the global fetch. */
  readonly fetch?: typeof fetch;
}

export type Me = Schemas["Me"];
export type Database = Schemas["Database"];
export type DatabaseAccess = Schemas["Access"];
export type UnavailableDatabase = Schemas["UnavailableDatabase"];
export type DocumentAccess = Schemas["DocumentAccess"];

/** A document as the server holds it, with content as the app uses it: datetimes are Dates. */
export type StoredDocument<T extends object = Record<string, unknown>> = Omit<Schemas["Document"], "content"> & { readonly content: T };

export interface DocumentInput<T extends object> {
  readonly content: T;
  /** Who may read it. Default for a new document: "*", everyone with access to the database. */
  readonly readers?: readonly string[];
  /** Who may change it. Default for a new document: "*". You are always among the writers. */
  readonly writers?: readonly string[];
}

export interface NewDocumentInput<T extends object> extends DocumentInput<T> {
  /** The document this one answers or belongs to. */
  readonly parentId?: string;
}

export interface SavedDocument<T extends object> {
  readonly document: StoredDocument<T>;
  /** The document was in conflict, and stays so. */
  readonly editedThroughConflict: boolean;
}

export type WhereValue = string | number | boolean | null | Date;

export interface FindFilter {
  readonly parentId?: string;
  readonly topLevel?: boolean;
  readonly orphaned?: boolean;
  readonly inConflict?: boolean;
  /** Top-level fields that must equal these values. A Date matches a datetime field at the same instant. */
  readonly where?: Readonly<Record<string, WhereValue>>;
}

export interface FindOptions extends CallOptions {
  /** Documents in the page: default 50, at most 1000. */
  readonly limit?: number;
  /** Where the page starts: the next of the page before. */
  readonly after?: string;
}

export interface DocumentPage<T extends object> {
  readonly documents: StoredDocument<T>[];
  /** For after, to get the next page; null after the last. */
  readonly next: string | null;
}

export interface ConflictVersion<T extends object> {
  readonly document: StoredDocument<T>;
  readonly isPrimary: boolean;
  readonly authorized: boolean;
  readonly deleted: boolean;
}

export interface Conflict<T extends object> {
  readonly primaryId: string;
  /** The conflict's version: give it to resolveConflict. */
  readonly version: string;
  readonly versions: ConflictVersion<T>[];
}

export type Resolution<T extends object> = { readonly chooseId: string } | DocumentInput<T> | { readonly delete: true };

/** Told when a call is refused because the person isn't signed in (401), but not for CROSS_SITE. */
export type SessionEndedListener = (event: { readonly operationId: OperationId; readonly error: CromDBError }) => void;

/** At most this many people per people/cards call. */
const CARDS_PER_CALL = 100;
/** Retry-After is kept between these, in seconds. */
const WAIT_MIN = 1;
const WAIT_MAX = 10;

export interface CromDBClient {
  /** The person signed in. 401 UNAUTHENTICATED when no one is. */
  getMe(options?: CallOptions): Promise<Me>;
  /** The server's name. Works before signing in. */
  getServerName(options?: CallOptions): Promise<string>;
  /** The databases this person can see, and those that can't be opened now. */
  getDatabases(options?: CallOptions): Promise<{ databases: Database[]; unavailable: UnavailableDatabase[] }>;
  getDatabase(databaseId: string, options?: CallOptions): Promise<Database>;
  getDocument<T extends object = Record<string, unknown>>(databaseId: string, documentId: string, options?: CallOptions): Promise<StoredDocument<T>>;
  createDocument<T extends object = Record<string, unknown>>(databaseId: string, input: NewDocumentInput<T>, options?: CallOptions): Promise<StoredDocument<T>>;
  /** Saves over the version given; 412 STALE_VERSION if the document has moved on since. */
  saveDocument<T extends object = Record<string, unknown>>(
    databaseId: string,
    documentId: string,
    version: string,
    input: DocumentInput<T>,
    options?: CallOptions,
  ): Promise<SavedDocument<T>>;
  /** Deletes the version given; 412 STALE_VERSION if the document has moved on since. */
  deleteDocument(databaseId: string, documentId: string, version: string, options?: CallOptions): Promise<{ editedThroughConflict: boolean }>;
  /** One page of the documents this person can read that match, oldest first. */
  find<T extends object = Record<string, unknown>>(databaseId: string, filter?: FindFilter, options?: FindOptions): Promise<DocumentPage<T>>;
  /** Every document that matches, page by page as they are needed. */
  findAll<T extends object = Record<string, unknown>>(databaseId: string, filter?: FindFilter, options?: CallOptions & { readonly pageSize?: number }): AsyncIterable<StoredDocument<T>>;
  /** A document's conflict: every version this person can read. 404 when it isn't in conflict. */
  getConflict<T extends object = Record<string, unknown>>(databaseId: string, documentId: string, options?: CallOptions): Promise<Conflict<T>>;
  /** Resolves a conflict with one of its versions, new content, or by deleting the document. */
  resolveConflict<T extends object = Record<string, unknown>>(
    databaseId: string,
    documentId: string,
    conflictVersion: string,
    resolution: Resolution<T>,
    options?: CallOptions,
  ): Promise<{ editedThroughConflict: boolean }>;
  /** Display names by person ID (null when a person has none yet). IDs that name nobody are left out. */
  getPersonCards(personIds: Iterable<string>, options?: CallOptions): Promise<Map<string, string | null>>;
  /** Any other operation of the API, by its operationId. */
  call<Id extends OperationId>(operationId: Id, input: Input<Id>, options?: CallOptions): Promise<Result<Success<Id>>>;
  /**
   * The address that signs the person in and comes back to returnTo (default: the current page).
   * On the server's own origin returnTo is a path. From another origin it is made a full address
   * against the page, and the server must list that origin.
   */
  loginUrl(returnTo?: string): string;
  /** Goes to sign in, and back to returnTo afterwards (default: the current page). The page is left. */
  login(returnTo?: string): void;
  /**
   * Ends the session: the page is left, for the login service's own logout. From another origin
   * the browser then comes back to returnTo (default: the current page). On the server's own
   * origin it comes back to returnTo, a path, when one is given; without one it ends at the
   * server's home page.
   */
  logout(returnTo?: string): void;
  /** Listens for any call refused because the person isn't signed in (401), but not for CROSS_SITE, as signing in again can't help there. Returns what stops listening. */
  onSessionEnded(listener: SessionEndedListener): () => void;
}

function defaultBaseUrl(): string {
  const origin = globalThis.location?.origin;
  if (origin === undefined || origin === "null") {
    throw new TypeError("baseUrl is needed where there is no page to take the origin from");
  }
  return origin;
}

/** The path with its parameters filled in, each encoded. */
export function fillPath(path: string, params: Readonly<Record<string, string>> | undefined): string {
  return path.replace(/\{([A-Za-z0-9_]+)\}/g, (_match, name: string) => {
    const value = params !== undefined && Object.hasOwn(params, name) ? params[name] : undefined;
    if (value === undefined) throw new TypeError(`No value for {${name}} in ${path}`);
    return encodeURIComponent(value);
  });
}

function queryString(query: Readonly<Record<string, unknown>> | undefined): string {
  if (query === undefined) return "";
  const search = new URLSearchParams();
  for (const name of Object.keys(query)) {
    const value = query[name];
    if (value !== undefined) search.set(name, String(value));
  }
  const text = search.toString();
  return text === "" ? "" : `?${text}`;
}

/**
 * The one place credentials are set: the session cookie. Sent to the same
 * origin only, unless the server is on another origin than the page.
 */
function authorize(init: RequestInit, crossOrigin: boolean): RequestInit {
  return { ...init, credentials: crossOrigin ? "include" : "same-origin" };
}

/** The page's origin, or undefined where there is no page (or it has no origin of its own). */
function pageOrigin(): string | undefined {
  const origin = globalThis.location?.origin;
  return origin === undefined || origin === "null" ? undefined : origin;
}

function aborted(signal: AbortSignal | undefined): unknown {
  return signal?.reason ?? new DOMException("The call was stopped", "AbortError");
}

function wait(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(aborted(signal));
      return;
    }
    const stop = () => {
      clearTimeout(timer);
      reject(aborted(signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

function stored<T extends object>(document: Schemas["Document"]): StoredDocument<T> {
  return { ...document, content: decodeContent(document.content, document.fieldTypes) as T };
}

function documentBody<T extends object>(input: DocumentInput<T>): Schemas["DocumentChange"] {
  const { content, fieldTypes } = encodeContent(input.content);
  return {
    content,
    fieldTypes,
    ...(input.readers === undefined ? {} : { readers: [...input.readers] }),
    ...(input.writers === undefined ? {} : { writers: [...input.writers] }),
  };
}

function filterBody(filter: FindFilter | undefined): Schemas["FindRequest"]["filter"] {
  if (filter === undefined) return undefined;
  const { where, ...rest } = filter;
  if (where === undefined) return { ...rest };
  const encoded = encodeWhere(where);
  return { ...rest, where: encoded.where, ...(Object.keys(encoded.whereTypes).length === 0 ? {} : { whereTypes: encoded.whereTypes }) };
}

function currentPath(): string {
  const location = globalThis.location;
  if (location === undefined) return "/";
  return `${location.pathname}${location.search}${location.hash}`;
}

/** returnTo as a full address, made against the page (default: the page itself). */
function absoluteReturnTo(returnTo: string | undefined): string {
  const here = globalThis.location?.href;
  if (here === undefined) throw new TypeError("A full returnTo is made against the page, and there is none");
  return new URL(returnTo ?? here, here).href;
}

export function createClient(options: ClientOptions = {}): CromDBClient {
  const base = (options.baseUrl ?? defaultBaseUrl()).replace(/\/+$/, "");
  const retryFor = options.retryFor ?? 30_000;
  const fetchImpl: typeof fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const listeners = new Set<SessionEndedListener>();
  // Worked out once: the server on another origin than the page.
  const page = pageOrigin();
  const crossOrigin = page !== undefined && new URL(base, page).origin !== page;

  function sessionEnded(operationId: OperationId, error: CromDBError): void {
    for (const listener of [...listeners]) {
      try {
        listener({ operationId, error });
      } catch (thrown) {
        // One listener's fault mustn't stop the others, or the call; it is still reported.
        queueMicrotask(() => {
          throw thrown;
        });
      }
    }
  }

  async function once<Id extends OperationId>(operationId: Id, input: Input<Id>, signal: AbortSignal | undefined): Promise<Result<Success<Id>>> {
    const operation = OPERATIONS[operationId];
    const { params, query, body, ifMatch } = input as { params?: Record<string, string>; query?: Record<string, unknown>; body?: unknown; ifMatch?: string };
    const headers: Record<string, string> = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (ifMatch !== undefined) headers["if-match"] = `"${ifMatch}"`;
    let response: Response;
    try {
      response = await fetchImpl(
        `${base}${fillPath(operation.path, params)}${queryString(query)}`,
        authorize({
          method: operation.method,
          headers,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          ...(signal === undefined ? {} : { signal }),
        }, crossOrigin),
      );
    } catch (error) {
      if (signal?.aborted === true) throw aborted(signal);
      throw new CromDBError(0, "NETWORK", `The server can't be reached: ${error instanceof Error ? error.message : String(error)}`);
    }
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = text === "" ? undefined : JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    if (!response.ok) {
      const error = errorFromAnswer(response.status, parsed, parseRetryAfter(response.headers.get("retry-after")));
      // CROSS_SITE isn't a session that ended: signing in again comes back to the same answer.
      if (response.status === 401 && error.code !== CROSS_SITE) sessionEnded(operationId, error);
      throw error;
    }
    const etag = response.headers.get("etag");
    const match = etag === null ? null : /^"([^"]*)"$/.exec(etag);
    return { status: response.status, data: parsed as Success<Id>, version: match?.[1] };
  }

  async function call<Id extends OperationId>(operationId: Id, input: Input<Id>, callOptions: CallOptions = {}): Promise<Result<Success<Id>>> {
    const { signal } = callOptions;
    const started = Date.now();
    for (;;) {
      try {
        return await once(operationId, input, signal);
      } catch (error) {
        if (!(error instanceof CromDBError) || error.status !== 503 || !TEMPORARY_CODES.has(error.code)) throw error;
        const ms = Math.min(WAIT_MAX, Math.max(WAIT_MIN, error.retryAfter ?? WAIT_MIN)) * 1000;
        if (Date.now() + ms - started > retryFor) throw error;
        await wait(ms, signal);
      }
    }
  }

  const client: CromDBClient = {
    async getMe(callOptions) {
      return (await call("me", {}, callOptions)).data;
    },
    async getServerName(callOptions) {
      return (await call("about", {}, callOptions)).data.serverName;
    },
    async getDatabases(callOptions) {
      const { data } = await call("listDatabases", {}, callOptions);
      return { databases: data.databases, unavailable: data.unavailable };
    },
    async getDatabase(databaseId, callOptions) {
      return (await call("getDatabase", { params: { databaseId } }, callOptions)).data;
    },
    async getDocument<T extends object>(databaseId: string, documentId: string, callOptions?: CallOptions) {
      return stored<T>((await call("getDocument", { params: { databaseId, documentId } }, callOptions)).data);
    },
    async createDocument<T extends object>(databaseId: string, input: NewDocumentInput<T>, callOptions?: CallOptions) {
      const body: Schemas["NewDocument"] = { ...documentBody(input), ...(input.parentId === undefined ? {} : { parentId: input.parentId }) };
      return stored<T>((await call("createDocument", { params: { databaseId }, body }, callOptions)).data);
    },
    async saveDocument<T extends object>(databaseId: string, documentId: string, version: string, input: DocumentInput<T>, callOptions?: CallOptions) {
      const { data } = await call("saveDocument", { params: { databaseId, documentId }, body: documentBody(input), ifMatch: version }, callOptions);
      return { document: stored<T>(data.document), editedThroughConflict: data.editedThroughConflict };
    },
    async deleteDocument(databaseId, documentId, version, callOptions) {
      const { data } = await call("deleteDocument", { params: { databaseId, documentId }, ifMatch: version }, callOptions);
      return { editedThroughConflict: data.editedThroughConflict };
    },
    async find<T extends object>(databaseId: string, filter?: FindFilter, findOptions: FindOptions = {}) {
      const encoded = filterBody(filter);
      const body: Schemas["FindRequest"] = {
        ...(encoded === undefined ? {} : { filter: encoded }),
        ...(findOptions.limit === undefined ? {} : { limit: findOptions.limit }),
        ...(findOptions.after === undefined ? {} : { after: findOptions.after }),
      };
      const { data } = await call("findDocuments", { params: { databaseId }, body }, findOptions);
      return { documents: data.documents.map((document) => stored<T>(document)), next: data.next };
    },
    findAll<T extends object>(databaseId: string, filter?: FindFilter, findOptions: CallOptions & { readonly pageSize?: number } = {}) {
      return {
        async *[Symbol.asyncIterator]() {
          let after: string | undefined;
          do {
            const page = await client.find<T>(databaseId, filter, {
              ...(findOptions.pageSize === undefined ? {} : { limit: findOptions.pageSize }),
              ...(after === undefined ? {} : { after }),
              ...(findOptions.signal === undefined ? {} : { signal: findOptions.signal }),
            });
            yield* page.documents;
            after = page.next ?? undefined;
          } while (after !== undefined);
        },
      };
    },
    async getConflict<T extends object>(databaseId: string, documentId: string, callOptions?: CallOptions) {
      const { data } = await call("getConflict", { params: { databaseId, documentId } }, callOptions);
      return {
        primaryId: data.primaryId,
        version: data.version,
        versions: data.versions.map((version) => ({ ...version, document: stored<T>(version.document) })),
      };
    },
    async resolveConflict<T extends object>(databaseId: string, documentId: string, conflictVersion: string, resolution: Resolution<T>, callOptions?: CallOptions) {
      const body: Schemas["Resolution"] = "content" in resolution ? documentBody(resolution) : { ...resolution };
      const { data } = await call("resolveConflict", { params: { databaseId, documentId }, body, ifMatch: conflictVersion }, callOptions);
      return { editedThroughConflict: data.editedThroughConflict };
    },
    async getPersonCards(personIds, callOptions) {
      const ids = [...new Set(personIds)].filter((id) => id !== "");
      const batches: string[][] = [];
      for (let start = 0; start < ids.length; start += CARDS_PER_CALL) batches.push(ids.slice(start, start + CARDS_PER_CALL));
      const pages = await Promise.all(batches.map((batch) => call("getPersonCards", { query: { ids: batch.join(",") } }, callOptions)));
      const names = new Map<string, string | null>();
      for (const page of pages) for (const card of page.data.people) names.set(card.personId, card.displayName);
      return names;
    },
    call,
    loginUrl(returnTo) {
      const back = crossOrigin ? absoluteReturnTo(returnTo) : (returnTo ?? currentPath());
      return `${base}/auth/login?returnTo=${encodeURIComponent(back)}`;
    },
    login(returnTo) {
      if (globalThis.location === undefined) throw new TypeError("login() needs a page to leave");
      globalThis.location.assign(client.loginUrl(returnTo));
    },
    logout(returnTo) {
      // A form, not fetch: the server answers with a redirect to the login
      // service, another origin, which the page itself must follow.
      if (globalThis.document === undefined) throw new TypeError("logout() needs a page to leave");
      const form = globalThis.document.createElement("form");
      form.method = "post";
      // On the server's own origin, only a returnTo given is sent: a plain
      // logout needs nothing more registered at the login service.
      const back = crossOrigin ? absoluteReturnTo(returnTo) : returnTo;
      form.action = back === undefined ? `${base}/auth/logout` : `${base}/auth/logout?returnTo=${encodeURIComponent(back)}`;
      form.style.display = "none";
      globalThis.document.body.append(form);
      form.submit();
    },
    onSessionEnded(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return client;
}
