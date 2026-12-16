import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createClient, CromDBError, CROSS_SITE, type CromDBClient } from "../src/index.js";

interface Sent {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
  readonly credentials: RequestCredentials | undefined;
}

interface Answer {
  readonly status?: number;
  readonly json?: unknown;
  readonly text?: string;
  readonly headers?: Record<string, string>;
}

/** A fetch that records each request and answers from the function given. */
function fakeFetch(answer: (sent: Sent, index: number) => Answer | Promise<Answer>) {
  const sent: Sent[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request: Sent = {
      url: String(input),
      method: init?.method ?? "GET",
      headers: { ...(init?.headers as Record<string, string>) },
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      credentials: init?.credentials,
    };
    sent.push(request);
    init?.signal?.throwIfAborted();
    const reply = await answer(request, sent.length - 1);
    const text = reply.text ?? (reply.json === undefined ? "" : JSON.stringify(reply.json));
    return new Response(text === "" ? null : text, { status: reply.status ?? 200, headers: reply.headers ?? {} });
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, sent };
}

const BASE = "https://cromdb.example";

function clientWith(answer: (sent: Sent, index: number) => Answer | Promise<Answer>, retryFor?: number): { client: CromDBClient; sent: Sent[] } {
  const { fetch, sent } = fakeFetch(answer);
  return { client: createClient({ baseUrl: `${BASE}/`, fetch, ...(retryFor === undefined ? {} : { retryFor }) }), sent };
}

function serverError(status: number, code: string, headers: Record<string, string> = {}): Answer {
  return { status, json: { error: { code, message: `${code} happened`, details: { why: "test" } } }, headers };
}

const DOCUMENT = {
  id: "doc1",
  parentId: "doc1",
  version: "v1",
  deleted: false,
  content: { title: "Order", due: "2026-12-24T09:00:00.000Z" },
  fieldTypes: { "/due": "datetime" },
  readers: ["*"],
  writers: ["*"],
  createdAt: "2026-12-01T00:00:00.000Z",
  createdBy: "alice",
  updatedAt: "2026-12-01T00:00:00.000Z",
  updatedBy: "alice",
  updatedOn: "server1",
  inConflict: false,
  access: { read: true, update: true, delete: true },
};

afterEach(() => {
  vi.useRealTimers();
});

describe("calls", () => {
  it("go to the operation's path with each parameter encoded, the cookie sent to the same origin only", async () => {
    const { client, sent } = clientWith(() => ({ json: DOCUMENT }));
    await client.getDocument("db 1", "a/b?c");
    expect(sent[0]).toMatchObject({
      url: `${BASE}/api/v0/databases/db%201/documents/a%2Fb%3Fc`,
      method: "GET",
      headers: { accept: "application/json" },
      credentials: "same-origin",
    });
  });

  it("read a document's datetimes as Dates", async () => {
    const { client } = clientWith(() => ({ json: DOCUMENT }));
    const document = await client.getDocument<{ title: string; due: Date }>("db1", "doc1");
    expect(document.content.due).toEqual(new Date("2026-12-24T09:00:00.000Z"));
    expect(document.content.title).toBe("Order");
    expect(document.version).toBe("v1");
  });

  it("save with the version in If-Match, quoted, and every Date named in fieldTypes", async () => {
    const { client, sent } = clientWith(() => ({ json: { document: { ...DOCUMENT, version: "v2" }, editedThroughConflict: false }, headers: { etag: '"v2"' } }));
    const saved = await client.saveDocument("db1", "doc1", "v1", { content: { title: "Order", due: new Date("2026-12-25T09:00:00.000Z") }, readers: ["alice"] });
    expect(sent[0]).toMatchObject({
      method: "PUT",
      headers: { "if-match": '"v1"', "content-type": "application/json" },
      body: { content: { title: "Order", due: "2026-12-25T09:00:00.000Z" }, fieldTypes: { "/due": "datetime" }, readers: ["alice"] },
    });
    expect(saved.document.version).toBe("v2");
    expect(saved.document.content["due"]).toBeInstanceOf(Date);
  });

  it("create with the parent, and delete with the version", async () => {
    const { client, sent } = clientWith((request) => (request.method === "POST" ? { status: 201, json: DOCUMENT } : { json: { editedThroughConflict: false } }));
    await client.createDocument("db1", { content: { title: "Reply" }, parentId: "doc0" });
    await client.deleteDocument("db1", "doc1", "v1");
    expect(sent[0]).toMatchObject({ method: "POST", url: `${BASE}/api/v0/databases/db1/documents`, body: { content: { title: "Reply" }, fieldTypes: {}, parentId: "doc0" } });
    expect(sent[1]).toMatchObject({ method: "DELETE", headers: { "if-match": '"v1"' } });
    expect(sent[1]?.body).toBeUndefined();
  });

  it("find with a Date in where sent as a datetime", async () => {
    const { client, sent } = clientWith(() => ({ json: { documents: [DOCUMENT], next: "c1" } }));
    const page = await client.find("db1", { where: { due: new Date("2026-12-24T09:00:00.000Z"), status: "open" }, topLevel: true }, { limit: 10 });
    expect(sent[0]?.body).toEqual({
      filter: { topLevel: true, where: { due: "2026-12-24T09:00:00.000Z", status: "open" }, whereTypes: { due: "datetime" } },
      limit: 10,
    });
    expect(page.next).toBe("c1");
    expect(page.documents[0]?.content["due"]).toBeInstanceOf(Date);
  });

  it("findAll follows next to the last page, asking each page as it is needed", async () => {
    const { client, sent } = clientWith((request) => {
      const after = (request.body as { after?: string }).after;
      if (after === undefined) return { json: { documents: [{ ...DOCUMENT, id: "a" }, { ...DOCUMENT, id: "b" }], next: "p2" } };
      return { json: { documents: [{ ...DOCUMENT, id: "c" }], next: null } };
    });
    const ids: string[] = [];
    for await (const document of client.findAll("db1", undefined, { pageSize: 2 })) {
      ids.push(document.id);
      if (ids.length === 1) expect(sent).toHaveLength(1);
    }
    expect(ids).toEqual(["a", "b", "c"]);
    expect(sent.map((request) => request.body)).toEqual([{ limit: 2 }, { limit: 2, after: "p2" }]);
  });

  it("read and resolve a conflict with its version", async () => {
    const { client, sent } = clientWith((request) =>
      request.method === "GET"
        ? { json: { primaryId: "doc1", version: "c1", versions: [{ document: DOCUMENT, isPrimary: true, authorized: true, deleted: false }] } }
        : { json: { editedThroughConflict: false } },
    );
    const conflict = await client.getConflict("db1", "doc1");
    expect(conflict.versions[0]?.document.content["due"]).toBeInstanceOf(Date);
    await client.resolveConflict("db1", "doc1", conflict.version, { content: { at: new Date(0) } });
    await client.resolveConflict("db1", "doc1", conflict.version, { chooseId: "doc1" });
    await client.resolveConflict("db1", "doc1", conflict.version, { delete: true });
    expect(sent.slice(1).map((request) => [request.headers["if-match"], request.body])).toEqual([
      ['"c1"', { content: { at: "1970-01-01T00:00:00.000Z" }, fieldTypes: { "/at": "datetime" } }],
      ['"c1"', { chooseId: "doc1" }],
      ['"c1"', { delete: true }],
    ]);
  });

  it("ask for names in calls of at most 100 IDs, each ID once", async () => {
    const { client, sent } = clientWith((request) => {
      const ids = new URL(request.url).searchParams.get("ids")?.split(",") ?? [];
      return { json: { people: ids.filter((id) => id !== "nobody").map((personId) => ({ personId, displayName: personId === "p0" ? null : `Name ${personId}` })) } };
    });
    const ids = [...Array.from({ length: 250 }, (_, index) => `p${index}`), "p1", "", "nobody"];
    const names = await client.getPersonCards(ids);
    expect(sent).toHaveLength(3);
    expect(sent.map((request) => new URL(request.url).searchParams.get("ids")?.split(",").length)).toEqual([100, 100, 51]);
    expect(names.size).toBe(250);
    expect(names.get("p0")).toBeNull();
    expect(names.get("p249")).toBe("Name p249");
    expect(names.has("nobody")).toBe(false);
  });

  it("reach any other operation through call, with the version from ETag", async () => {
    const { client, sent } = clientWith(() => ({ json: { admins: [], creators: [], writers: [], readers: [], noAccess: [], version: "a1" }, headers: { etag: '"a1"' } }));
    const result = await client.call("getAcl", { params: { databaseId: "db1" } });
    expect(result.version).toBe("a1");
    expect(result.status).toBe(200);
    expect(sent[0]?.url).toBe(`${BASE}/api/v0/databases/db1/acl`);
  });

  it("return the simple values the named calls promise", async () => {
    const { client } = clientWith((request) => {
      if (request.url.endsWith("/server/about")) return { json: { serverName: "Main" } };
      if (request.url.endsWith("/me")) return { json: { personId: "alice", displayName: "Alice", email: "a@x", serverAdmin: false, serverName: "Main" } };
      return { json: { databases: [], unavailable: [] } };
    });
    expect(await client.getServerName()).toBe("Main");
    expect((await client.getMe()).personId).toBe("alice");
    expect(await client.getDatabases()).toEqual({ databases: [], unavailable: [] });
  });
});

describe("errors", () => {
  it("carry the server's status, code, message and details", async () => {
    const { client } = clientWith(() => serverError(412, "STALE_VERSION"));
    const error = await client.saveDocument("db1", "doc1", "v0", { content: {} }).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(CromDBError);
    expect(error).toMatchObject({ status: 412, code: "STALE_VERSION", message: "STALE_VERSION happened", details: { why: "test" } });
  });

  it("say INTERNAL or UNKNOWN when the answer isn't the server's error shape", async () => {
    const { client } = clientWith((_request, index) => (index === 0 ? { status: 502, text: "<html>Bad gateway</html>" } : { status: 418, json: { nope: 1 } }));
    await expect(client.getMe()).rejects.toMatchObject({ status: 502, code: "INTERNAL" });
    await expect(client.getMe()).rejects.toMatchObject({ status: 418, code: "UNKNOWN" });
  });

  it("say NETWORK, status 0, when there is no answer, and don't try again", async () => {
    let calls = 0;
    const client = createClient({
      baseUrl: BASE,
      fetch: () => {
        calls++;
        return Promise.reject(new TypeError("Failed to fetch"));
      },
    });
    await expect(client.createDocument("db1", { content: {} })).rejects.toMatchObject({ status: 0, code: "NETWORK" });
    expect(calls).toBe(1);
  });

  it("refuse content JSON can't hold before sending anything", async () => {
    const { client, sent } = clientWith(() => ({ json: DOCUMENT }));
    await expect(client.createDocument("db1", { content: { at: new Date(Number.NaN) } })).rejects.toThrow("content /at is an invalid Date");
    expect(sent).toHaveLength(0);
  });
});

describe("a session that ended", () => {
  it("tells every listener on any 401, with the operation, and still throws", async () => {
    const { client } = clientWith(() => serverError(401, "UNAUTHENTICATED"));
    const heard: string[] = [];
    const stop = client.onSessionEnded((event) => heard.push(`one ${event.operationId} ${event.error.code}`));
    client.onSessionEnded((event) => heard.push(`two ${event.operationId}`));
    await expect(client.getDocument("db1", "doc1")).rejects.toMatchObject({ status: 401 });
    stop();
    await expect(client.getMe()).rejects.toMatchObject({ status: 401 });
    expect(heard).toEqual(["one getDocument UNAUTHENTICATED", "two getDocument", "two me"]);
  });

  it("isn't told for other refusals", async () => {
    const { client } = clientWith(() => serverError(403, "ACCESS_DENIED"));
    const listener = vi.fn();
    client.onSessionEnded(listener);
    await expect(client.getDocument("db1", "doc1")).rejects.toMatchObject({ status: 403 });
    expect(listener).not.toHaveBeenCalled();
  });

  it("tells the other listeners, and throws the call's error, when one listener throws", async () => {
    const { client } = clientWith(() => serverError(401, "UNAUTHENTICATED"));
    const reported: unknown[] = [];
    const microtask = vi.spyOn(globalThis, "queueMicrotask").mockImplementation((task) => {
      try {
        task();
      } catch (thrown) {
        reported.push(thrown);
      }
    });
    const second = vi.fn();
    client.onSessionEnded(() => {
      throw new Error("listener broke");
    });
    client.onSessionEnded(second);
    await expect(client.getMe()).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    expect(second).toHaveBeenCalledOnce();
    expect(reported).toEqual([new Error("listener broke")]);
    microtask.mockRestore();
  });
});

describe("an app on another site", () => {
  const crossSite: Answer = { status: 401, json: { error: { code: "UNAUTHENTICATED", message: "another site", details: { reason: "CROSS_SITE" } } } };

  it("gets CROSS_SITE for the server's 401 with that reason, with the server's message and details", async () => {
    const { client } = clientWith(() => crossSite);
    await expect(client.getMe()).rejects.toMatchObject({ status: 401, code: CROSS_SITE, message: "another site", details: { reason: "CROSS_SITE" } });
    expect(CROSS_SITE).toBe("CROSS_SITE");
  });

  it("isn't told as a session that ended, as signing in again can't help", async () => {
    const { client } = clientWith(() => crossSite);
    const listener = vi.fn();
    client.onSessionEnded(listener);
    await expect(client.getDocument("db1", "doc1")).rejects.toMatchObject({ code: CROSS_SITE });
    expect(listener).not.toHaveBeenCalled();
  });

  it("keeps the server's code for any other reason, or any other status", async () => {
    const answers: Answer[] = [
      { status: 401, json: { error: { code: "UNAUTHENTICATED", message: "m", details: { reason: "OTHER" } } } },
      { status: 403, json: { error: { code: "ACCESS_DENIED", message: "m", details: { reason: "CROSS_SITE" } } } },
      { status: 401, json: { error: { code: "SOMETHING_ELSE", message: "m", details: { reason: "CROSS_SITE" } } } },
      { status: 401, json: { error: { code: "UNAUTHENTICATED", message: "m" } } },
    ];
    const { client } = clientWith((_request, index) => answers[index] ?? crossSite);
    const listener = vi.fn();
    client.onSessionEnded(listener);
    const codes: string[] = [];
    for (let index = 0; index < answers.length; index++) codes.push(await client.getMe().then(() => "none", (thrown: CromDBError) => thrown.code));
    expect(codes).toEqual(["UNAUTHENTICATED", "ACCESS_DENIED", "SOMETHING_ELSE", "UNAUTHENTICATED"]);
    expect(listener).toHaveBeenCalledTimes(3);
  });
});

describe("temporary 503s", () => {
  it("are tried again after Retry-After, for each temporary code, until the call goes through", async () => {
    vi.useFakeTimers();
    for (const code of ["SYNC_PENDING", "DATABASE_RESTORING", "JOINING"]) {
      const { client, sent } = clientWith((_request, index) => (index < 2 ? serverError(503, code, { "retry-after": "2" }) : { json: { document: DOCUMENT, editedThroughConflict: false } }));
      const done = client.saveDocument("db1", "doc1", "v1", { content: {} });
      await vi.advanceTimersByTimeAsync(1999);
      expect(sent).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(sent).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(2000);
      await expect(done).resolves.toMatchObject({ document: { id: "doc1" } });
      expect(sent).toHaveLength(3);
      // The same request each time, If-Match included.
      expect(new Set(sent.map((request) => JSON.stringify(request)))).toHaveLength(1);
    }
  });

  it("keep Retry-After between 1 and 10 seconds", async () => {
    vi.useFakeTimers();
    for (const [header, ms] of [["0", 1000], ["60", 10_000], ["soon", 1000], [undefined, 1000]] as const) {
      const { client, sent } = clientWith((_request, index) => (index === 0 ? serverError(503, "SYNC_PENDING", header === undefined ? {} : { "retry-after": header }) : { json: DOCUMENT }));
      const done = client.getDocument("db1", "doc1");
      await vi.advanceTimersByTimeAsync(ms - 1);
      expect(sent).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      await done;
      expect(sent).toHaveLength(2);
    }
  });

  it("reach the app with the server's code once retryFor would pass", async () => {
    vi.useFakeTimers();
    const { client, sent } = clientWith(() => serverError(503, "SYNC_PENDING", { "retry-after": "10" }), 30_000);
    const done = client.getDocument("db1", "doc1").catch((thrown: unknown) => thrown);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await done).toMatchObject({ status: 503, code: "SYNC_PENDING", retryAfter: 10 });
    // At 0, 10, 20 and 30 seconds; another wait would end past 30.
    expect(sent).toHaveLength(4);
  });

  it("are not tried again with retryFor 0, nor for any other 503", async () => {
    const once = clientWith(() => serverError(503, "SYNC_PENDING", { "retry-after": "1" }), 0);
    await expect(once.client.getMe()).rejects.toMatchObject({ code: "SYNC_PENDING" });
    expect(once.sent).toHaveLength(1);
    const other = clientWith(() => serverError(503, "UNAVAILABLE", { "retry-after": "1" }));
    await expect(other.client.getMe()).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(other.sent).toHaveLength(1);
  });

  it("stop waiting when the call is stopped", async () => {
    vi.useFakeTimers();
    const { client, sent } = clientWith(() => serverError(503, "JOINING", { "retry-after": "5" }));
    const controller = new AbortController();
    const done = client.getMe({ signal: controller.signal }).catch((thrown: unknown) => thrown);
    await vi.advanceTimersByTimeAsync(1000);
    controller.abort(new Error("left the page"));
    expect(await done).toEqual(new Error("left the page"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sent).toHaveLength(1);
  });

  it("never wait longer in all than retryFor, whatever the server says", async () => {
    vi.useFakeTimers();
    await fc.assert(
      fc.asyncProperty(fc.array(fc.integer({ min: 0, max: 30 }), { minLength: 1, maxLength: 12 }), fc.integer({ min: 0, max: 40_000 }), async (waits, retryFor) => {
        const { client, sent } = clientWith(
          (_request, index) => (index < waits.length ? serverError(503, "SYNC_PENDING", { "retry-after": String(waits[index]) }) : { json: DOCUMENT }),
          retryFor,
        );
        const done = client.getDocument("db1", "doc1").then(
          () => "ok",
          (thrown: unknown) => (thrown as CromDBError).code,
        );
        await vi.advanceTimersByTimeAsync(600_000);
        const outcome = await done;
        if (outcome === "ok") expect(sent).toHaveLength(waits.length + 1);
        else expect(outcome).toBe("SYNC_PENDING");
        // Each wait taken was 1 to 10 s, and all of them fit in retryFor.
        const taken = waits.slice(0, sent.length - 1).map((seconds) => Math.min(10, Math.max(1, seconds)) * 1000);
        expect(taken.reduce((sum, ms) => sum + ms, 0)).toBeLessThanOrEqual(retryFor);
      }),
      { numRuns: 50 },
    );
  });
});

describe("stopping a call", () => {
  it("throws the signal's reason, not NETWORK", async () => {
    const controller = new AbortController();
    controller.abort(new Error("stopped"));
    const { client } = clientWith(() => ({ json: DOCUMENT }));
    await expect(client.getDocument("db1", "doc1", { signal: controller.signal })).rejects.toEqual(new Error("stopped"));
  });
});

describe("where the server is", () => {
  it("must be given where there is no page", () => {
    expect(() => createClient()).toThrow("baseUrl is needed");
  });

  it("may have a path in front of the API", async () => {
    const { fetch, sent } = fakeFetch(() => ({ json: { serverName: "x" } }));
    await createClient({ baseUrl: "https://example.org/cromdb//", fetch }).getServerName();
    expect(sent[0]?.url).toBe("https://example.org/cromdb/api/v0/server/about");
  });
});
