// Proves the contract suite catches a misbehaving driver: each mutant wraps
// the level-4 driver with one deliberate fault, and the named check must fail
// for it. The unchanged wrapper passes every check.

import { afterAll, describe, expect, it } from "vitest";
import { DriverError, SCHEMAS, isOperationName, type Driver, type DriverInfo } from "@cromdb/driver";
import { runContractChecks } from "@cromdb/driver/contract";
import { contractOptions, tempDir } from "./helpers.js";

type Next = (op: string, input: unknown) => Promise<unknown>;
type Around = (op: string, input: unknown, next: Next) => Promise<unknown>;

function mutate(around: Around) {
  return (driver: Driver): Driver => {
    const callByName = (op: string, input: unknown) => around(op, input, (o, i) => driver.callByName(o, i));
    return { call: callByName as Driver["call"], callByName, shutdown: () => driver.shutdown() };
  };
}

type Record_ = Record<string, unknown>;
const record = (value: unknown) => value as Record_;

async function codeOf(promise: Promise<unknown>): Promise<{ code?: string; value?: unknown }> {
  try {
    return { value: await promise };
  } catch (error) {
    return { code: (error as DriverError).code };
  }
}

/** Sets the value at a JSON Pointer to a Date. */
function dateAt(content: Record_, pointer: string): void {
  const segments = pointer.split("/").slice(1).map((s) => s.replaceAll("~1", "/").replaceAll("~0", "~"));
  const last = segments.pop();
  let at: unknown = content;
  for (const segment of segments) at = record(at)[segment];
  if (last !== undefined && typeof at === "object" && at !== null) {
    const holder = record(at);
    holder[last] = new Date(String(holder[last]));
  }
}

const MUTANTS: readonly { readonly fault: string; readonly caughtBy: string; readonly around: Around }[] = [
  {
    fault: "ignores input keys it doesn't know",
    caughtBy: "database.create input is checked strictly",
    around: (op, input, next) => {
      if (isOperationName(op) && typeof input === "object" && input !== null && !Array.isArray(input)) {
        const known = Object.keys(record(SCHEMAS[op].input)["properties"] as Record_);
        return next(op, Object.fromEntries(Object.entries(input).filter(([key]) => known.includes(key))));
      }
      return next(op, input);
    },
  },
  {
    fault: "skips the ifVersion check on save",
    caughtBy: "documents are created, read, saved and deleted with versions",
    around: async (op, input, next) => {
      if (op === "documents.save") {
        const { handle, principal, id } = record(input);
        const current = record(await next("documents.get", { handle, principal, id }))["document"];
        if (current !== null) {
          return next(op, { ...record(input), ifVersion: record(current)["version"] });
        }
      }
      return next(op, input);
    },
  },
  {
    fault: "drops noAccess in acl.save, keeping the stored list",
    caughtBy: "the database's lists bound every document's, and noAccess overrides them",
    around: async (op, input, next) => {
      if (op === "acl.save") {
        const { handle, principal } = record(input);
        const stored = record(record(await next("acl.get", { handle, principal }))["acl"]);
        return next(op, { ...record(input), noAccess: stored["noAccess"] });
      }
      return next(op, input);
    },
  },
  {
    fault: "says every principal can see the database",
    caughtBy: "creators, readers and writers are enforced",
    around: async (op, input, next) => {
      const output = await next(op, input);
      return op === "access.mine" ? { ...record(output), visible: true } : output;
    },
  },
  {
    fault: "returns the old two-list ACL",
    caughtBy: "the ACL is read and saved with versions, by admins only",
    around: async (op, input, next) => {
      const output = await next(op, input);
      if (op === "acl.get" || op === "acl.save") {
        const { writers: _w, readers: _r, noAccess: _n, ...rest } = record(record(output)["acl"]);
        return { acl: rest };
      }
      return output;
    },
  },
  {
    fault: "opens storage without its exclusive option",
    caughtBy: "an exclusive database file keeps every other opener out until it closes",
    around: (op, input, next) => {
      const storage = record(record(input)["storage"] ?? {});
      if ((op === "database.create" || op === "database.open") && storage["exclusive"] === true) {
        const { exclusive: _, ...plain } = storage;
        return next(op, { ...record(input), storage: plain });
      }
      return next(op, input);
    },
  },
  {
    fault: "returns a Date in content",
    caughtBy: "datetimes and any content keys round-trip",
    around: async (op, input, next) => {
      const output = await next(op, input);
      const document = op === "documents.get" ? record(output)["document"] : undefined;
      if (document !== undefined && document !== null) {
        const [pointer] = Object.keys(record(record(document)["fieldTypes"]));
        if (pointer !== undefined) dateAt(record(record(document)["content"]), pointer);
      }
      return output;
    },
  },
  {
    fault: "reports a known engine code as INTERNAL",
    caughtBy: "documents are created, read, saved and deleted with versions",
    around: async (op, input, next) => {
      try {
        return await next(op, input);
      } catch (error) {
        if ((error as DriverError).code === "STALE_DOCUMENT") throw new DriverError("INTERNAL", (error as Error).message);
        throw error;
      }
    },
  },
  {
    fault: "turns NOT_SUPPORTED into an empty success",
    caughtBy: "an unknown operation is NOT_SUPPORTED",
    around: async (op, input, next) => {
      const result = await codeOf(next(op, input));
      if (result.code === "NOT_SUPPORTED") return {};
      if (result.code !== undefined) return next(op, input);
      return result.value;
    },
  },
  {
    fault: 'declares "tickets" but refuses replicas.register',
    caughtBy: "tickets are for admins and are checked",
    around: (op, input, next) => {
      if (op === "replicas.register") {
        throw new DriverError("NOT_SUPPORTED", "no tickets here", { capability: "tickets" });
      }
      return next(op, input);
    },
  },
  {
    fault: 'leaves "conflicts" undeclared but serves it',
    caughtBy: 'without "conflicts", its operations are NOT_SUPPORTED before the input is read',
    around: async (op, input, next) => {
      const output = await next(op, input);
      if (op === "driver.info") {
        const info = output as DriverInfo;
        return { ...info, capabilities: info.capabilities.filter((name) => name !== "conflicts") };
      }
      return output;
    },
  },
  {
    fault: "adds a field to its output",
    caughtBy: "documents are created, read, saved and deleted with versions",
    around: async (op, input, next) => {
      const output = await next(op, input);
      return op === "documents.get" ? { ...record(output), cached: true } : output;
    },
  },
  {
    fault: "find ignores where",
    caughtBy: "find filters by parent, top level, orphans and where",
    around: (op, input, next) => {
      if (op === "documents.find" && record(input)["filter"] !== undefined) {
        const { where: _where, whereTypes: _types, ...filter } = record(record(input)["filter"]);
        return next(op, { ...record(input), filter });
      }
      return next(op, input);
    },
  },
  {
    fault: "drops the last document of each page that has a next",
    caughtBy: "find pages through every document once",
    around: async (op, input, next) => {
      const output = await next(op, input);
      if (op === "documents.find" && record(output)["next"] !== null) {
        return { ...record(output), documents: (record(output)["documents"] as unknown[]).slice(0, -1) };
      }
      return output;
    },
  },
  {
    fault: "returns the old version after a save",
    caughtBy: "documents are created, read, saved and deleted with versions",
    around: async (op, input, next) => {
      const output = await next(op, input);
      if (op === "documents.save") {
        const document = { ...record(record(output)["document"]), version: record(input)["ifVersion"] };
        return { ...record(output), document };
      }
      return output;
    },
  },
  {
    fault: "lets a non-admin export changes",
    caughtBy: "sync is for admins, and the engine checks what arrives",
    around: async (op, input, next) => {
      const result = await codeOf(next(op, input));
      if (op === "sync.export" && result.code === "ACCESS_DENIED") return { batch: {} };
      if (result.code !== undefined) return next(op, input);
      return result.value;
    },
  },
  {
    fault: "database.open creates a database when there is none",
    caughtBy: "database.open never creates a database",
    around: async (op, input, next) => {
      const result = await codeOf(next(op, input));
      if (op === "database.open" && result.code === "NO_DATABASE") {
        return next("database.create", { storage: record(input)["storage"], principal: { id: "mutant" } });
      }
      if (result.code !== undefined) return next(op, input);
      return result.value;
    },
  },
  {
    fault: "returns every version from conflicts.get, readable or not",
    caughtBy: "unreadable conflict versions stay in conflict",
    around: (() => {
      // Reads each conflict with the rights of whoever made the database, an admin who reads everything here.
      const makers = new Map<unknown, unknown>();
      return async (op: string, input: unknown, next: Next) => {
        if (op === "conflicts.get") {
          return next(op, { ...record(input), principal: makers.get(record(input)["handle"]) ?? record(input)["principal"] });
        }
        const output = await next(op, input);
        if (op === "database.create" || op === "database.createFromTicket") {
          makers.set(record(output)["handle"], record(input)["principal"]);
        }
        return output;
      };
    })(),
  },
  {
    fault: "swaps purge's tombstone and entry counts",
    caughtBy: "purge removes superseded entries and keeps the latest versions",
    around: async (op, input, next) => {
      const output = await next(op, input);
      if (op !== "database.purge") return output;
      const { tombstones, entries, horizon } = record(output);
      return { tombstones: entries, entries: tombstones, horizon };
    },
  },
  {
    fault: "lets a reader purge, as the database's maker",
    caughtBy: "purge and settings.save are for admins; settings.get for anyone admitted",
    around: (() => {
      const makers = new Map<unknown, unknown>();
      return async (op: string, input: unknown, next: Next) => {
        if (op === "database.purge") {
          return next(op, { ...record(input), principal: makers.get(record(input)["handle"]) ?? record(input)["principal"] });
        }
        const output = await next(op, input);
        if (op === "database.create") {
          makers.set(record(output)["handle"], record(input)["principal"]);
        }
        return output;
      };
    })(),
  },
  {
    fault: "settings.save answers without saving",
    caughtBy: "settings are saved and read back, and checked",
    around: async (op, input, next) => (op === "settings.save" ? { settings: record(input)["settings"] } : next(op, input)),
  },
  {
    fault: "settings.get always answers the default",
    caughtBy: "settings are saved and read back, and checked",
    around: async (op, input, next) => (op === "settings.get" ? { settings: { purgeAfterDays: 90 } } : next(op, input)),
  },
  {
    fault: "sync.state answers for a principal the database doesn't admit",
    caughtBy: "a new database has nothing to purge and isn't stale",
    around: async (op, input, next) => (op === "sync.state" ? { stale: false, purgedThrough: 0 } : next(op, input)),
  },
  {
    fault: "replicas.list drops knownThrough",
    caughtBy: "replicas.list says how far each other replica is known",
    around: async (op, input, next) => {
      const output = await next(op, input);
      if (op !== "replicas.list") return output;
      return { replicas: (record(output)["replicas"] as Record_[]).map(({ knownThrough: _, ...rest }) => rest) };
    },
  },
  {
    fault: "refuses to compact while other calls run",
    caughtBy: "calls made while compact runs wait for it and succeed",
    around: (() => {
      let running = 0;
      return async (op: string, input: unknown, next: Next) => {
        if (op === "database.compact" && running > 0) {
          throw new DriverError("INTERNAL", "busy");
        }
        running++;
        try {
          return await next(op, input);
        } finally {
          running--;
        }
      };
    })(),
  },
  {
    fault: "answers compact on a closed handle",
    caughtBy: "compact on a closed handle is UNKNOWN_HANDLE",
    around: async (op, input, next) => (op === "database.compact" ? {} : next(op, input)),
  },
  {
    fault: "refuses to raise a database already at its level",
    caughtBy: "database.raise opens a database already at a level it serves, unchanged",
    around: async (op, input, next) => {
      const output = await next(op, input);
      if (op === "database.raise" && record(output)["raisedFrom"] === record(output)["level"]) {
        await next("database.close", { handle: record(output)["handle"] });
        throw new DriverError("NOT_SUPPORTED", "already raised", { level: record(output)["level"] as number });
      }
      return output;
    },
  },
  {
    fault: "always says it raised from level 3",
    caughtBy: "database.raise opens a database already at a level it serves, unchanged",
    around: async (op, input, next) => {
      const output = await next(op, input);
      return op === "database.raise" ? { ...record(output), raisedFrom: 3 } : output;
    },
  },
  {
    fault: "makes a database when database.raise finds none",
    caughtBy: "database.raise never creates a database, and checks its input",
    around: async (op, input, next) => {
      if (op !== "database.raise") return next(op, input);
      const { code, value } = await codeOf(next(op, input));
      if (code === "NO_DATABASE") {
        return { ...record(await next("database.create", input)), raisedFrom: 4 };
      }
      if (code !== undefined) throw new DriverError(code, "refused");
      return value;
    },
  },
  {
    fault: "declares raise but no levels to raise from",
    caughtBy: "driver.info describes the driver",
    around: async (op, input, next) => {
      const output = await next(op, input);
      return op === "driver.info" ? { ...(output as DriverInfo), raisesFrom: [] } : output;
    },
  },
  {
    fault: "never says a file went back",
    caughtBy: "database.inspect finds a file that went back, and database.adopt goes on with it as a new replica",
    around: async (op, input, next) => (op === "database.inspect" ? { ...record(await next(op, input)), wentBack: null } : next(op, input)),
  },
  {
    fault: "says every file with a bookmark went back",
    caughtBy: "database.inspect finds a file that went back, and database.adopt goes on with it as a new replica",
    around: async (op, input, next) =>
      op === "database.inspect" && record(input)["bookmark"] !== undefined ? { ...record(await next(op, input)), wentBack: { why: "always", forked: false } } : next(op, input),
  },
  {
    fault: "drops the bookmark database.adopt is given",
    caughtBy: "database.inspect finds a file that went back, and database.adopt goes on with it as a new replica",
    around: (op, input, next) => {
      if (op !== "database.adopt") return next(op, input);
      const { bookmark: _dropped, ...rest } = record(input);
      return next(op, rest);
    },
  },
  {
    fault: "opens an old file to join instead of joining",
    caughtBy: "database.join gives an old file the ticket's identity, keeps what it holds, and syncs both ways",
    around: (op, input, next) => (op === "database.join" ? next("database.open", { storage: record(input)["storage"] }) : next(op, input)),
  },
  {
    fault: "drops the access lists a joined file had",
    caughtBy: "database.join gives an old file the ticket's identity, keeps what it holds, and syncs both ways",
    around: async (op, input, next) => (op === "acl.differences" ? { differences: [], ...(await next(op, input), {}) } : next(op, input)),
  },
  {
    fault: "says it introduced a replica and doesn't",
    caughtBy: "sync.introduce lets in a replica a ticket made, and not one that made its own identity",
    around: (op, input, next) => (op === "sync.introduce" ? Promise.resolve({ introduced: true }) : next(op, input)),
  },
  {
    fault: "makes an empty replica where the storage to join is missing",
    caughtBy: "database.join refuses a used ticket, another database and missing storage, and leaves the storage as it was",
    around: async (op, input, next) => {
      if (op !== "database.join") return next(op, input);
      const { peer: _peer, ...rest } = record(input);
      return next(op, input).catch((error: { code?: string }) => (error.code === "NO_DATABASE" ? next("database.createFromTicket", rest) : Promise.reject(error)));
    },
  },
  {
    fault: "database.close leaves the handle open",
    caughtBy: "database.close ends the handle",
    around: (op, input, next) => (op === "database.close" ? Promise.resolve({}) : next(op, input)),
  },
];

const dir = tempDir();
afterAll(() => dir.remove());

describe("the contract suite", () => {
  it("passes the level-4 driver through an unchanged wrapper", async () => {
    const results = await runContractChecks(contractOptions(dir, mutate((op, input, next) => next(op, input)), 5));
    expect(results.filter((result) => result.error !== undefined).map((result) => result.name)).toEqual([]);
  }, 60_000);

  for (const mutant of MUTANTS) {
    it(`catches a driver that ${mutant.fault}`, async () => {
      const results = await runContractChecks(contractOptions(dir, mutate(mutant.around), 5));
      const failed = results.filter((result) => result.error !== undefined).map((result) => result.name);
      expect(failed).toContain(mutant.caughtBy);
    }, 60_000);
  }
});
