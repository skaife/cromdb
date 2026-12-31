// Three servers as three real cromdb-server processes, the built program,
// on every OS the tests run on: a second and a third join the first, the
// second links to the third as well, and a database made on the first is
// on all three, with a change made on each reaching the others. Then one
// server stops and starts again, and one is lost and removed, its home
// taken over.
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { main } from "../src/cli/main.js";
import { fakeHarness, PUBLIC_URL, TestBrowser, type LoginHarness } from "./harness.js";
import { scriptedIo, tempDir } from "./helpers.js";

const program = fileURLToPath(new URL("../dist/cli/main.js", import.meta.url));

interface Running {
  readonly name: string;
  readonly child: ChildProcess;
  readonly url: string;
  output(): string;
  readonly exited: Promise<number | null>;
}

let harness: LoginHarness;
let dir: ReturnType<typeof tempDir>;
const running: Running[] = [];

beforeAll(async () => {
  harness = await fakeHarness();
  dir = tempDir();
});
afterEach(async () => {
  for (const server of running.splice(0)) {
    if (server.child.exitCode === null && server.child.signalCode === null) {
      server.child.kill("SIGKILL");
      await server.exited;
    }
  }
});
afterAll(() => {
  dir.remove();
  return harness.close();
});

/** Sets up a data directory: a new deployment, or one that joins the server at join. */
let setUps = 0;
async function setUp(name: string, join?: string): Promise<string> {
  const data = dir.join(`${name}-${++setUps}`);
  const io = scriptedIo({ env: { CROMDB_CLIENT_SECRET: harness.client.secret } });
  const flags = ["setup", "--data", data, "--server-name", name, "--public-url", PUBLIC_URL, "--trust-proxy", "no", "--listen", "127.0.0.1:0"];
  const status = await main(
    join === undefined
      ? [...flags, "--deployment", "new", "--issuer", harness.issuer, "--client-id", harness.client.clientId, "--admin-email", harness.users.admin.email]
      : [...flags, "--deployment", "join", "--join", join],
    io,
  );
  if (status !== 0) throw new Error(`setup of ${name} failed with ${status}: ${io.text()}`);
  return data;
}

/** Starts the program on a data directory and waits until it listens (on a free port, or at listen). */
async function start(name: string, data: string, listen = "127.0.0.1:0"): Promise<Running> {
  const env = { ...process.env };
  delete env["CROMDB_RESTART_ON_EXIT"];
  const child = spawn(process.execPath, [program, "start", "--data", data, "--listen", listen], { stdio: ["ignore", "pipe", "pipe"], env });
  let output = "";
  const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  child.stderr?.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  const url = await new Promise<string>((resolve, reject) => {
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      const match = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(output);
      if (match?.[1] !== undefined) resolve(match[1]);
    });
    void exited.then(() => reject(new Error(`${name} exited early: ${output}`)));
  });
  const server = { name, child, url, output: () => output, exited };
  running.push(server);
  return server;
}

/** Waits until check passes, or fails after a while. */
async function until(check: () => boolean | Promise<boolean>, what: string, ms = 60_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Stops a server the way a service manager does, and checks it stopped cleanly. */
async function stop(server: Running): Promise<void> {
  server.child.kill("SIGTERM");
  const code = await server.exited;
  // Windows has no signals: kill ends the process at once.
  if (process.platform !== "win32") expect(code, server.output()).toBe(0);
}

async function admin(server: Running): Promise<TestBrowser> {
  const browser = new TestBrowser(server.url, PUBLIC_URL);
  const login = await browser.login(harness, harness.users.admin);
  expect(login.status, login.text).toBe(302);
  return browser;
}

/** Sets a server up to join first's deployment, starts it, and approves it on first. */
async function joined(name: string, first: Running, firstAdmin: TestBrowser): Promise<Running> {
  const server = await start(name, await setUp(name, first.url));
  await until(async () => (await firstAdmin.api("GET", "/api/v0/server/servers")).body.joinRequests.some((request: { name: string }) => request.name === name), `${name}'s join request`);
  const [request] = (await firstAdmin.api("GET", "/api/v0/server/servers")).body.joinRequests.filter((entry: { name: string }) => entry.name === name);
  const approved = await firstAdmin.api("POST", `/api/v0/server/join-requests/${request.requestId}/approve`);
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  await until(() => server.output().includes("Joined the deployment through Alpha"), `${name} joining`);
  return server;
}

const serverId = async (browser: TestBrowser, name: string): Promise<string> =>
  (await browser.api("GET", "/api/v0/server/servers")).body.servers.find((server: { name: string }) => server.name === name).serverId;

describe("three cromdb-server processes", () => {
  it("join one deployment, link, and sync one database, each change reaching the other two", async () => {
    const alpha = await start("Alpha", await setUp("Alpha"));
    const onAlpha = await admin(alpha);
    const beta = await joined("Beta", alpha, onAlpha);
    const gamma = await joined("Gamma", alpha, onAlpha);
    const onBeta = await admin(beta);
    const onGamma = await admin(gamma);
    const alphaId = await serverId(onAlpha, "Alpha");
    // Beta learns of Gamma, which joined through Alpha, in its next round with Alpha.
    await onBeta.api("POST", `/api/v0/server/servers/${alphaId}/sync`);
    const ids = { alpha: alphaId, gamma: await serverId(onBeta, "Gamma") };

    // Beta links to Gamma too, at the address it listens on.
    const link = await onBeta.api("POST", `/api/v0/server/servers/${ids.gamma}/link`, { address: gamma.url });
    expect(link.status, JSON.stringify(link.body)).toBe(200);
    expect(link.body).toMatchObject({ reachable: true, error: null });

    // A database made on Alpha, added to Beta and Gamma.
    const made = await onAlpha.api("POST", "/api/v0/databases", { name: "Shared" });
    expect(made.status).toBe(201);
    const id: string = made.body.databaseId;
    for (const browser of [onBeta, onGamma]) {
      await browser.api("POST", `/api/v0/server/servers/${ids.alpha}/sync`);
      const added = await browser.api("POST", `/api/v0/server/databases/${id}/add-here`);
      expect(added.status, JSON.stringify(added.body)).toBe(200);
    }

    // A change on each server reaches the other two.
    const write = async (browser: TestBrowser, title: string) => {
      const document = await browser.api("POST", `/api/v0/databases/${id}/documents`, { content: { title } });
      expect(document.status, JSON.stringify(document.body)).toBe(201);
      return document.body.id as string;
    };
    const title = async (browser: TestBrowser, documentId: string) => (await browser.api("GET", `/api/v0/databases/${id}/documents/${documentId}`)).body?.content?.title;
    const syncAll = async () => {
      await onBeta.api("POST", `/api/v0/server/servers/${ids.alpha}/sync`);
      await onGamma.api("POST", `/api/v0/server/servers/${ids.alpha}/sync`);
      await onBeta.api("POST", `/api/v0/server/servers/${ids.gamma}/sync`);
    };
    const fromAlpha = await write(onAlpha, "From Alpha");
    const fromBeta = await write(onBeta, "From Beta");
    const fromGamma = await write(onGamma, "From Gamma");
    await syncAll();
    await syncAll();
    for (const browser of [onAlpha, onBeta, onGamma]) {
      expect([await title(browser, fromAlpha), await title(browser, fromBeta), await title(browser, fromGamma)]).toEqual(["From Alpha", "From Beta", "From Gamma"]);
    }

    // Each lists the other two.
    for (const browser of [onAlpha, onBeta, onGamma]) {
      const names = (await browser.api("GET", "/api/v0/server/servers")).body.servers.map((server: { name: string }) => server.name).sort();
      expect(names).toEqual(["Alpha", "Beta", "Gamma"]);
    }
    for (const server of [alpha, beta, gamma]) expect(server.output()).not.toMatch(/ failed|Error:/);
  }, 180_000);

  it("take a restarted server's changes at once, hold its people's until it syncs, and take over the home of one that's lost", async () => {
    const alphaData = await setUp("Alpha");
    let alpha = await start("Alpha", alphaData);
    let onAlpha = await admin(alpha);
    const beta = await joined("Beta", alpha, onAlpha);
    const gammaData = await setUp("Gamma", alpha.url);
    let gamma = await start("Gamma", gammaData);
    await until(async () => (await onAlpha.api("GET", "/api/v0/server/servers")).body.joinRequests.length === 1, "Gamma's join request");
    const [request] = (await onAlpha.api("GET", "/api/v0/server/servers")).body.joinRequests;
    expect((await onAlpha.api("POST", `/api/v0/server/join-requests/${request.requestId}/approve`)).status).toBe(200);
    await until(() => gamma.output().includes("Joined the deployment through Alpha"), "Gamma joining");
    const onBeta = await admin(beta);
    let onGamma = await admin(gamma);
    const ids = { alpha: await serverId(onAlpha, "Alpha"), beta: await serverId(onAlpha, "Beta"), gamma: await serverId(onAlpha, "Gamma") };
    const sync = async (browser: TestBrowser, to: string) => {
      const round = await browser.api("POST", `/api/v0/server/servers/${to}/sync`);
      expect(round.status, JSON.stringify(round.body)).toBe(200);
      expect(round.body.error, JSON.stringify(round.body)).toBeNull();
    };
    const write = async (browser: TestBrowser, id: string, title: string) => {
      const document = await browser.api("POST", `/api/v0/databases/${id}/documents`, { content: { title } });
      expect(document.status, JSON.stringify(document.body)).toBe(201);
      return document.body.id as string;
    };
    const title = async (browser: TestBrowser, id: string, documentId: string) => (await browser.api("GET", `/api/v0/databases/${id}/documents/${documentId}`)).body?.content?.title;

    // "Shared" made on Alpha, and "Gamma's notes" made on Gamma, its home; both on all three.
    const shared: string = (await onAlpha.api("POST", "/api/v0/databases", { name: "Shared" })).body.databaseId;
    const notes: string = (await onGamma.api("POST", "/api/v0/databases", { name: "Gamma's notes" })).body.databaseId;
    await sync(onGamma, ids.alpha);
    await sync(onBeta, ids.alpha);
    for (const browser of [onBeta, onGamma]) expect((await browser.api("POST", `/api/v0/server/databases/${shared}/add-here`)).status).toBe(200);
    // Gamma runs the link to Alpha, so it delivers its database there; Beta adds it from Alpha.
    expect((await onGamma.api("POST", `/api/v0/server/databases/${notes}/add`, { serverId: ids.alpha })).body).toEqual({ delivery: "delivered" });
    await sync(onGamma, ids.alpha);
    await sync(onBeta, ids.alpha);
    const added = await onBeta.api("POST", `/api/v0/server/databases/${notes}/add-here`);
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    await sync(onGamma, ids.alpha);
    await sync(onBeta, ids.alpha);
    expect((await onAlpha.api("GET", `/api/v0/databases/${notes}`)).body.home).toMatchObject({ serverId: ids.gamma, here: false });

    // Gamma stops. A change made on Alpha meanwhile waits for it.
    const address = new URL(gamma.url).host;
    await stop(gamma);
    const whileDown = await write(onAlpha, shared, "While Gamma was down");
    // Alpha, the one server Gamma syncs with, stops too until Gamma's checks are done:
    // a started server syncs at once, and that would end the wait for the directory.
    const alphaAddress = new URL(alpha.url).host;
    await stop(alpha);
    gamma = await start("Gamma", gammaData, address);
    onGamma = await admin(gamma);
    // Back, with nobody to reach, Gamma takes changes to its databases; those to people wait until it has synced.
    expect((await onGamma.api("GET", `/api/v0/databases/${shared}`)).body.syncPending).toBe(false);
    const alone = await write(onGamma, shared, "Before any sync");
    const held = await onGamma.api("POST", "/api/v0/invitations", { email: "pat@example.com" });
    expect(held.status).toBe(503);
    expect(held.body.error.code).toBe("SYNC_PENDING");
    alpha = await start("Alpha", alphaData, alphaAddress);
    onAlpha = await admin(alpha);
    await sync(onGamma, ids.alpha);
    expect(await title(onGamma, shared, whileDown)).toBe("While Gamma was down");
    const fromGamma = await write(onGamma, shared, "Gamma is back");
    const gammaNote = await write(onGamma, notes, "Written on Gamma");
    await sync(onGamma, ids.alpha);
    await sync(onBeta, ids.alpha);
    expect(await title(onBeta, shared, fromGamma)).toBe("Gamma is back");
    expect(await title(onBeta, shared, alone)).toBe("Before any sync");
    expect(await title(onBeta, notes, gammaNote)).toBe("Written on Gamma");

    // Gamma is lost for good: removed on Alpha, which takes over the home of Gamma's notes.
    await stop(gamma);
    const removal = await onAlpha.api("POST", `/api/v0/server/servers/${ids.gamma}/remove`);
    expect(removal.status, JSON.stringify(removal.body)).toBe(200);
    expect(removal.body.databases).toEqual([{ databaseId: notes, name: "Gamma's notes", heldHere: true, holders: expect.arrayContaining([ids.alpha, ids.beta]) }]);
    const taken = await onAlpha.api("POST", `/api/v0/server/databases/${notes}/home/take-over`);
    expect(taken.body.home, JSON.stringify(taken.body)).toMatchObject({ serverId: ids.alpha, state: "pending", waitingFor: [ids.beta] });
    // Beta acknowledges in its next round with Alpha, and Alpha is the home.
    await until(async () => {
      await sync(onBeta, ids.alpha);
      return (await onAlpha.api("GET", `/api/v0/databases/${notes}`)).body.home?.state === "home";
    }, "Alpha becoming the home of Gamma's notes");
    expect(alpha.output()).toContain(`This server is the home of database "Gamma's notes" now`);
    // As the home, Alpha changes its name; the change and a new note reach Beta.
    const settings = await onAlpha.api("GET", `/api/v0/databases/${notes}/settings`);
    const renamed = await onAlpha.api("PUT", `/api/v0/databases/${notes}/settings`, { name: "Notes", purgeAfterDays: settings.body.purgeAfterDays }, { "if-match": settings.headers.get("etag") ?? "" });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    const fromAlpha = await write(onAlpha, notes, "Written on Alpha");
    await sync(onBeta, ids.alpha);
    expect((await onBeta.api("GET", `/api/v0/databases/${notes}`)).body).toMatchObject({ name: "Notes", home: { serverId: ids.alpha, here: false } });
    expect(await title(onBeta, notes, fromAlpha)).toBe("Written on Alpha");
    expect(await title(onBeta, notes, gammaNote)).toBe("Written on Gamma");
    for (const server of [alpha, beta]) expect(server.output()).not.toMatch(/Error:/);
  }, 180_000);
});
