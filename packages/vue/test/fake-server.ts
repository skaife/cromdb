// An in-memory stand-in for a CromDB Server, behind a fetch: just enough of
// the API for the composables' tests, answering as the server does (paths,
// If-Match, 401, 404, 412, error bodies). Tests change its state directly.

export interface FakeDocument {
  id: string;
  version: string;
  content: Record<string, unknown>;
  createdAt: string;
  readers?: string[];
  writers?: string[];
  fieldTypes?: Record<string, "datetime">;
  parentId?: string;
  /** Default: everything. */
  access?: { read: boolean; update: boolean; delete: boolean };
  /** Default "alice". */
  createdBy?: string;
  /** Default: createdBy. */
  updatedBy?: string;
  /** Default: createdAt. */
  updatedAt?: string;
}

export interface FakeConflict {
  version: string;
  versionIds: string[];
  /** A version's own content and who saved it, by its ID; default: the document's. */
  versions?: Record<string, { content?: Record<string, unknown>; updatedBy?: string; readers?: string[]; writers?: string[]; deleted?: boolean; authorized?: boolean }>;
}

export interface Request {
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly body: unknown;
  readonly ifMatch: string | undefined;
}

type Answer = { status: number; json?: unknown; headers?: Record<string, string> };

export class FakeServer {
  /** Who is signed in; null answers 401 to everything but about. */
  person: { personId: string; displayName: string | null } | null = { personId: "alice", displayName: "Alice" };
  /** Display names by person ID; IDs not here are unknown. */
  people = new Map<string, string | null>([["alice", "Alice"]]);
  databases = new Map<string, FakeDocument[]>([["db1", []]]);
  conflicts = new Map<string, FakeConflict>();
  /** Answers given before the real one, in order (a 503, say): for any request, or only for path. */
  readonly interruptions: (Answer & { path?: string })[] = [];
  readonly requests: Request[] = [];
  /** Whether the person may make documents (the database's access). */
  canCreate = true;
  private versions = 1;
  /** While set, every answer waits for it. */
  hold: Promise<void> | undefined;
  /** Out of reach: every request fails as fetch fails when no answer comes. */
  down = false;

  readonly fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const ifMatch = headers["if-match"]?.replace(/^"|"$/g, "");
    const request: Request = {
      method: init?.method ?? "GET",
      path: url.pathname,
      query: url.searchParams,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      ifMatch,
    };
    this.requests.push(request);
    if (this.hold !== undefined) await this.hold;
    init?.signal?.throwIfAborted();
    if (this.down) throw new TypeError("Failed to fetch");
    const index = this.interruptions.findIndex((interruption) => interruption.path === undefined || interruption.path === request.path);
    const answer = index === -1 ? this.answer(request) : (this.interruptions.splice(index, 1)[0] as Answer);
    return new Response(answer.json === undefined ? null : JSON.stringify(answer.json), { status: answer.status, headers: answer.headers ?? {} });
  };

  /** The requests to a path. */
  to(path: string): Request[] {
    return this.requests.filter((request) => request.path === path);
  }

  addDocuments(db: string, count: number): FakeDocument[] {
    const list = this.databases.get(db) ?? [];
    for (let index = 0; index < count; index++) {
      const n = list.length;
      list.push({ id: `d${n}`, version: "v1", content: { n, status: n % 2 === 0 ? "open" : "done" }, createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString() });
    }
    this.databases.set(db, list);
    return list;
  }

  static error(status: number, code: string, headers?: Record<string, string>, details?: Record<string, unknown>): Answer {
    return {
      status,
      json: { error: { code, message: `${code} (fake)`, ...(details === undefined ? {} : { details }) } },
      ...(headers === undefined ? {} : { headers }),
    };
  }

  private documentJson(document: FakeDocument) {
    return {
      id: document.id,
      parentId: document.parentId ?? document.id,
      version: document.version,
      deleted: false,
      content: document.content,
      fieldTypes: document.fieldTypes ?? {},
      readers: document.readers ?? ["*"],
      writers: document.writers ?? ["*"],
      createdAt: document.createdAt,
      createdBy: document.createdBy ?? "alice",
      updatedAt: document.updatedAt ?? document.createdAt,
      updatedBy: document.updatedBy ?? document.createdBy ?? "alice",
      updatedOn: "server1",
      inConflict: this.conflicts.has(document.id),
      access: document.access ?? { read: true, update: true, delete: true },
    };
  }

  private answer(request: Request): Answer {
    if (request.path === "/api/v0/server/about") return { status: 200, json: { serverName: "Fake" } };
    if (this.person === null) return FakeServer.error(401, "UNAUTHENTICATED");
    if (request.path === "/api/v0/me") return { status: 200, json: { ...this.person, email: `${this.person.personId}@x`, serverAdmin: false, serverName: "Fake" } };
    if (request.path === "/api/v0/people/cards") {
      const ids = (request.query.get("ids") ?? "").split(",").filter((id) => id !== "");
      if (ids.length > 100) return FakeServer.error(400, "INVALID_INPUT");
      return { status: 200, json: { people: ids.filter((id) => this.people.has(id)).map((personId) => ({ personId, displayName: this.people.get(personId) ?? null })) } };
    }
    if (request.path === "/api/v0/databases") {
      return { status: 200, json: { databases: [...this.databases.keys()].map((databaseId) => ({ databaseId, name: databaseId })), unavailable: [] } };
    }
    const find = /^\/api\/v0\/databases\/([^/]+)\/find$/.exec(request.path);
    if (find !== null) {
      const list = this.databases.get(decodeURIComponent(find[1] ?? ""));
      if (list === undefined) return FakeServer.error(404, "NOT_FOUND");
      const body = request.body as { filter?: { where?: Record<string, unknown>; parentId?: string }; limit?: number; after?: string };
      const where = body.filter?.where ?? {};
      const parentId = body.filter?.parentId;
      // As the engine: parentId finds the children, never the parent itself.
      const matching = list.filter(
        (document) => Object.keys(where).every((name) => document.content[name] === where[name]) && (parentId === undefined || (document.parentId === parentId && document.id !== parentId)),
      );
      const start = body.after === undefined ? 0 : Number(body.after);
      const limit = body.limit ?? 50;
      const documents = matching.slice(start, start + limit);
      const next = start + limit < matching.length ? String(start + limit) : null;
      return { status: 200, json: { documents: documents.map((document) => this.documentJson(document)), next } };
    }
    const conflict = /^\/api\/v0\/databases\/([^/]+)\/documents\/([^/]+)\/conflict(\/resolve)?$/.exec(request.path);
    if (conflict !== null) {
      const db = this.databases.get(decodeURIComponent(conflict[1] ?? ""));
      const id = decodeURIComponent(conflict[2] ?? "");
      const found = this.conflicts.get(id);
      const document = db?.find((candidate) => candidate.id === id);
      if (db === undefined || found === undefined || document === undefined) return FakeServer.error(404, "NOT_FOUND");
      if (conflict[3] === undefined) {
        const versions = found.versionIds.map((versionId, index) => {
          const own = found.versions?.[versionId] ?? {};
          return {
            document: this.documentJson({
              ...document,
              id: versionId,
              ...(own.content === undefined ? {} : { content: own.content }),
              ...(own.updatedBy === undefined ? {} : { updatedBy: own.updatedBy }),
              ...(own.readers === undefined ? {} : { readers: own.readers }),
              ...(own.writers === undefined ? {} : { writers: own.writers }),
            }),
            isPrimary: index === 0,
            authorized: own.authorized ?? true,
            deleted: own.deleted ?? false,
          };
        });
        return { status: 200, json: { primaryId: id, version: found.version, versions }, headers: { etag: `"${found.version}"` } };
      }
      if (request.ifMatch !== found.version) return FakeServer.error(412, "STALE_VERSION");
      this.conflicts.delete(id);
      const resolution = request.body as { chooseId?: string; delete?: boolean; content?: Record<string, unknown>; readers?: string[]; writers?: string[] };
      if (resolution.delete === true) db.splice(db.indexOf(document), 1);
      else if (resolution.chooseId !== undefined) this.saveDocument(document, found.versions?.[resolution.chooseId]?.content ?? document.content);
      else if (resolution.content !== undefined) {
        this.saveDocument(document, resolution.content, { ...(resolution.readers === undefined ? {} : { readers: resolution.readers }), ...(resolution.writers === undefined ? {} : { writers: resolution.writers }) });
      }
      return { status: 200, json: { editedThroughConflict: false } };
    }
    const database = /^\/api\/v0\/databases\/([^/]+)$/.exec(request.path);
    if (database !== null) {
      const databaseId = decodeURIComponent(database[1] ?? "");
      if (!this.databases.has(databaseId)) return FakeServer.error(404, "NOT_FOUND");
      return { status: 200, json: { databaseId, name: databaseId, access: { visible: true, read: true, write: true, create: this.canCreate, admin: false } } };
    }
    const documents = /^\/api\/v0\/databases\/([^/]+)\/documents(?:\/([^/]+))?$/.exec(request.path);
    if (documents !== null) {
      const list = this.databases.get(decodeURIComponent(documents[1] ?? ""));
      if (list === undefined) return FakeServer.error(404, "NOT_FOUND");
      const body = request.body as { content: Record<string, unknown>; fieldTypes?: Record<string, "datetime">; readers?: string[]; writers?: string[]; parentId?: string };
      if (documents[2] === undefined) {
        if (request.method !== "POST") return FakeServer.error(404, "NOT_FOUND");
        if (!this.canCreate) return FakeServer.error(403, "ACCESS_DENIED");
        // As the server: a parent that isn't there (or can't be read) is refused.
        if (body.parentId !== undefined && !list.some((candidate) => candidate.id === body.parentId)) {
          return FakeServer.error(400, "INVALID_INPUT", undefined, { path: "/parentId" });
        }
        const made: FakeDocument = {
          id: `new${list.length}`,
          version: this.nextVersion(),
          content: body.content,
          createdAt: new Date(0).toISOString(),
          ...(body.fieldTypes === undefined ? {} : { fieldTypes: body.fieldTypes }),
          ...(body.readers === undefined ? {} : { readers: body.readers }),
          ...(body.writers === undefined ? {} : { writers: body.writers }),
          ...(body.parentId === undefined ? {} : { parentId: body.parentId }),
        };
        list.push(made);
        return { status: 201, json: this.documentJson(made), headers: { etag: `"${made.version}"` } };
      }
      const id = decodeURIComponent(documents[2]);
      const index = list.findIndex((candidate) => candidate.id === id);
      const document = list[index];
      if (document === undefined) return FakeServer.error(404, "NOT_FOUND");
      if (request.method === "GET") return { status: 200, json: this.documentJson(document), headers: { etag: `"${document.version}"` } };
      if (request.ifMatch !== document.version) return FakeServer.error(412, "STALE_VERSION");
      if (request.method === "DELETE") {
        list.splice(index, 1);
        return { status: 200, json: { editedThroughConflict: false } };
      }
      this.saveDocument(document, body.content, { ...(body.fieldTypes === undefined ? {} : { fieldTypes: body.fieldTypes }), ...(body.readers === undefined ? {} : { readers: body.readers }), ...(body.writers === undefined ? {} : { writers: body.writers }) });
      return { status: 200, json: { document: this.documentJson(document), editedThroughConflict: false }, headers: { etag: `"${document.version}"` } };
    }
    return FakeServer.error(404, "NOT_FOUND");
  }

  private nextVersion(): string {
    this.versions++;
    return `v${this.versions}`;
  }

  /** Saves a document as someone would, with a new version. */
  saveDocument(document: FakeDocument, content: Record<string, unknown>, more: Partial<Pick<FakeDocument, "readers" | "writers" | "fieldTypes">> = {}): void {
    document.content = content;
    document.version = this.nextVersion();
    Object.assign(document, more);
  }

  /** A document by database and ID. */
  document(db: string, id: string): FakeDocument | undefined {
    return this.databases.get(db)?.find((candidate) => candidate.id === id);
  }
}
