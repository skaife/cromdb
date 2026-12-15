// An in-memory stand-in for a CromDB Server, behind a fetch: just enough of
// the API for the composables' tests, answering as the server does (paths,
// If-Match, 401, 404, 412, error bodies). Tests change its state directly.

export interface FakeDocument {
  id: string;
  version: string;
  content: Record<string, unknown>;
  createdAt: string;
}

export interface FakeConflict {
  version: string;
  versionIds: string[];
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
  /** While set, every answer waits for it. */
  hold: Promise<void> | undefined;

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

  static error(status: number, code: string, headers?: Record<string, string>): Answer {
    return { status, json: { error: { code, message: `${code} (fake)` } }, ...(headers === undefined ? {} : { headers }) };
  }

  private documentJson(document: FakeDocument) {
    return {
      id: document.id,
      parentId: document.id,
      version: document.version,
      deleted: false,
      content: document.content,
      fieldTypes: {},
      readers: ["*"],
      writers: ["*"],
      createdAt: document.createdAt,
      createdBy: "alice",
      updatedAt: document.createdAt,
      updatedBy: "alice",
      updatedOn: "server1",
      inConflict: this.conflicts.has(document.id),
      access: { read: true, update: true, delete: true },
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
      const body = request.body as { filter?: { where?: Record<string, unknown> }; limit?: number; after?: string };
      const where = body.filter?.where ?? {};
      const matching = list.filter((document) => Object.keys(where).every((name) => document.content[name] === where[name]));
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
        const versions = found.versionIds.map((versionId, index) => ({
          document: this.documentJson({ ...document, id: versionId }),
          isPrimary: index === 0,
          authorized: true,
          deleted: false,
        }));
        return { status: 200, json: { primaryId: id, version: found.version, versions }, headers: { etag: `"${found.version}"` } };
      }
      if (request.ifMatch !== found.version) return FakeServer.error(412, "STALE_VERSION");
      this.conflicts.delete(id);
      return { status: 200, json: { editedThroughConflict: false } };
    }
    return FakeServer.error(404, "NOT_FOUND");
  }
}
