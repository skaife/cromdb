// A smoke test of the Docker image, run in CI after "docker build" and by
// hand before a release. Linux only: it runs the container on the host's
// network, so 127.0.0.1 is the same address for this script, the fake login
// provider and the server, and port 8080 must be free. The two servers that
// sync run on a Docker network of their own instead, their ports published
// on 127.0.0.1 (8081 and 8082 must be free too), with a second fake provider
// listening on that network's gateway, an address both they and this script
// reach.
//
// Usage: node scripts/docker-smoke.ts IMAGE
//
// It starts the fake provider (test/fake-provider.ts), runs the image on an
// empty named volume with the setup variables and a backups volume, waits
// for Docker to call it healthy, logs the admin in, makes a database and a
// document, backs up from the API and checks the set in the backups volume,
// restarts the server from the API and checks it comes back with both,
// stops it and checks it stopped cleanly, backs the stopped server up with
// the backup command, restores the first set into a new volume and starts a
// server there (the document back, the old session ended), then checks that
// a first start with a variable missing names it and writes nothing. Then
// two servers sync: a second container joins the first (CROMDB_JOIN), a
// database made on the first is added to the second, a document written on
// each reaches the other, and after both are stopped and started again with
// their volumes, both documents are still there and a change on each still
// reaches the other. It prints the image's size, and removes its
// containers, volumes and network whatever happens.

import { spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { fakeProvider } from "../test/fake-provider.ts";

function imageArgument(): string {
  const given = process.argv[2];
  if (given === undefined || given.startsWith("-")) {
    console.error("Usage: node scripts/docker-smoke.ts IMAGE");
    process.exit(2);
  }
  return given;
}
const image = imageArgument();

const PUBLIC_URL = "http://localhost:8080";
const SERVER = "http://127.0.0.1:8080";
const run = `cromdb-smoke-${process.pid}`;
const CLIENT = { clientId: "cromdb", secret: "smoke-secret" };
const ADMIN = { username: "admin", sub: "sub-admin", email: "admin@example.com", emailVerified: true, name: "Ada Admin" };

function step(text: string): void {
  console.log(`- ${text}`);
}

function fail(text: string): never {
  throw new Error(text);
}

function check(condition: boolean, text: string): void {
  if (!condition) fail(text);
}

function docker(args: string[], options: { allowFail?: boolean } = {}): { status: number; stdout: string; stderr: string } {
  const result = spawnSync("docker", args, { encoding: "utf8" });
  if (result.error !== undefined) fail(`docker ${args[0]}: ${result.error.message}`);
  const out = { status: result.status ?? 1, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
  if (out.status !== 0 && options.allowFail !== true) {
    fail(`docker ${args.join(" ")} exited ${out.status}: ${out.stderr || out.stdout}`);
  }
  return out;
}

function inspect(container: string, format: string): string {
  return docker(["inspect", "-f", format, container]).stdout;
}

async function waitFor(what: string, seconds: number, done: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    if (await done()) return;
    if (Date.now() > deadline) fail(`${what}: not after ${seconds} s`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

async function portFree(port: number): Promise<boolean> {
  const probe = createServer();
  return new Promise((resolve) => {
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });
}

/** A browser that knows the server as PUBLIC_URL but reaches it at SERVER, keeping cookies by name. */
class Browser {
  readonly #cookies = new Map<string, string>();
  readonly #server: string;
  readonly #publicUrl: string;

  constructor(server = SERVER, publicUrl = PUBLIC_URL) {
    this.#server = server;
    this.#publicUrl = publicUrl;
  }

  cookies(): ReadonlyMap<string, string> {
    return this.#cookies;
  }

  async request(path: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; location: string | null; body: any }> {
    const method = init.method ?? "GET";
    const headers: Record<string, string> = {};
    if (this.#cookies.size > 0) headers["cookie"] = [...this.#cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    if (method !== "GET") headers["origin"] = new URL(this.#publicUrl).origin;
    if (init.body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${this.#server}${path}`, {
      method,
      headers,
      redirect: "manual",
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    for (const header of response.headers.getSetCookie()) {
      const [pair = ""] = header.split(";");
      const equals = pair.indexOf("=");
      const name = pair.slice(0, equals).trim();
      if (/Max-Age=0/i.test(header)) this.#cookies.delete(name);
      else this.#cookies.set(name, pair.slice(equals + 1).trim());
    }
    const text = await response.text();
    let body: unknown = text;
    try {
      body = text === "" ? undefined : JSON.parse(text);
    } catch {
      // Not JSON: kept as text.
    }
    return { status: response.status, location: response.headers.get("location"), body };
  }

  async login(): Promise<void> {
    const start = await this.request("/auth/login?returnTo=%2F");
    check(start.status === 302 && start.location !== null, `/auth/login answered ${start.status}`);
    const authorized = await fetch(start.location ?? "", { headers: { "x-fake-login": ADMIN.username }, redirect: "manual" });
    const back = authorized.headers.get("location");
    check(authorized.status === 302 && back !== null, `the provider answered ${authorized.status}`);
    const callback = new URL(back ?? "");
    check(callback.origin === new URL(this.#publicUrl).origin, `the provider sent the browser to ${callback.origin}`);
    const done = await this.request(callback.pathname + callback.search);
    check(done.status === 302, `/auth/callback answered ${done.status}: ${JSON.stringify(done.body)}`);
  }
}

const containers: string[] = [];
const volumes: string[] = [];
const networks: string[] = [];

function cleanUp(): void {
  for (const container of containers) docker(["rm", "-f", container], { allowFail: true });
  for (const volume of volumes) docker(["volume", "rm", "-f", volume], { allowFail: true });
  for (const network of networks) docker(["network", "rm", network], { allowFail: true });
}

/** The -e arguments for a first start, without the one named in leaveOut. */
function setupVariables(issuer: string, leaveOut?: string): string[] {
  const variables: Record<string, string> = {
    CROMDB_SERVER_NAME: "Smoke Server",
    CROMDB_PUBLIC_URL: PUBLIC_URL,
    CROMDB_ISSUER: issuer,
    CROMDB_CLIENT_ID: CLIENT.clientId,
    CROMDB_CLIENT_SECRET: CLIENT.secret,
    CROMDB_ADMIN_EMAIL: ADMIN.email,
  };
  return Object.entries(variables).flatMap(([name, value]) => (name === leaveOut ? [] : ["-e", `${name}=${value}`]));
}

async function smoke(): Promise<void> {
  check(await portFree(8080), "Port 8080 on this machine is taken; the container listens there on the host's network");
  const provider = await fakeProvider([
    {
      name: "cromdb",
      clients: [{ ...CLIENT, redirectUris: [`${PUBLIC_URL}/auth/callback`], postLogoutRedirectUris: [`${PUBLIC_URL}/`] }],
      users: [ADMIN],
    },
  ]);
  try {
    const issuer = provider.issuer("cromdb");
    const volume = `${run}-data`;
    const backups = `${run}-backups`;
    const container = `${run}-server`;
    volumes.push(volume, backups);
    containers.push(container);
    const backupMounts = ["-v", `${backups}:/backups`, "-e", "CROMDB_BACKUPS=/backups"];
    /** The sets in the backups volume, each as "name: files", read inside the image as its own user. */
    const sets = () =>
      docker(["run", "--rm", "--entrypoint", "sh", "-v", `${backups}:/backups:ro`, image, "-c", 'cd /backups && for s in *; do echo "$s: $(cd "$s" && find . -type f | sort | tr "\\n" " ")"; done'])
        .stdout.split("\n")
        .filter((line) => line !== "" && !line.startsWith("*") && !line.startsWith("bookmarks: "));

    step(`starting ${image} on an empty volume, with a backups volume`);
    docker(["volume", "create", volume]);
    docker(["volume", "create", backups]);
    docker(["run", "-d", "--name", container, "--network", "host", "--restart", "unless-stopped", "-v", `${volume}:/data`, ...backupMounts, ...setupVariables(issuer), image]);
    await waitFor("Docker's health check to pass", 120, () => {
      const state = inspect(container, "{{.State.Status}} {{.State.Health.Status}}");
      if (state.startsWith("exited")) fail(`the container exited:\n${docker(["logs", container], { allowFail: true }).stdout}`);
      return state === "running healthy";
    });
    const health = await fetch(`${SERVER}/api/v0/health`);
    check(health.status === 200, `health answered ${health.status}`);
    const firstLogs = docker(["logs", container]).stdout;
    check(firstLogs.includes("setting up from the CROMDB_* variables"), "the log doesn't say it set up");
    check(firstLogs.includes("Redirect URI:              http://localhost:8080/auth/callback"), "the log doesn't show the redirect URI");
    check(firstLogs.includes("Smoke Server is listening on http://0.0.0.0:8080"), "the log doesn't say where it listens");
    check(!firstLogs.includes(CLIENT.secret), "the log shows the client secret");
    check(firstLogs.includes("Backups are saved in /backups, the newest 7 kept"), "the log doesn't say where backups go");

    step("logging the admin in, making a database and a document");
    const admin = new Browser();
    await admin.login();
    const me = await admin.request("/api/v0/me");
    check(me.status === 200 && me.body?.serverAdmin === true, `/api/v0/me answered ${me.status}: ${JSON.stringify(me.body)}`);
    const database = await admin.request("/api/v0/databases", { method: "POST", body: { name: "Smoke" } });
    check(database.status === 201, `making a database answered ${database.status}`);
    const databaseId: string = database.body.databaseId;
    const document = await admin.request(`/api/v0/databases/${databaseId}/documents`, { method: "POST", body: { content: { title: "Kept" } } });
    check(document.status === 201, `making a document answered ${document.status}`);
    const documentId: string = document.body.id;

    step("backing up from the API");
    const backup = await admin.request("/api/v0/server/backups", { method: "POST" });
    check(backup.status === 202 && backup.body?.running === true, `Back up now answered ${backup.status}: ${JSON.stringify(backup.body)}`);
    let listed: { status: number; body: any } = { status: 0, body: undefined };
    await waitFor("the backup to finish", 60, async () => {
      listed = await admin.request("/api/v0/server/backups");
      return listed.status === 200 && listed.body?.running === false;
    });
    check(listed.body?.last?.ok === true && listed.body?.last?.name === backup.body.name, `the backup ended with ${JSON.stringify(listed.body?.last)}`);
    check(listed.body?.sets?.[0]?.databases === 1, `the set holds ${JSON.stringify(listed.body?.sets?.[0])}`);
    const madeNow = sets();
    check(madeNow.length === 1 && madeNow[0]?.startsWith(`${backup.body.name}: `) === true, `the backups volume holds ${JSON.stringify(madeNow)}`);
    for (const file of ["./manifest.json", "./server.cromdb", "./directory.cromdb", "./databases/"]) {
      check(madeNow[0]?.includes(file) === true, `the set has no ${file}: ${madeNow[0]}`);
    }

    step("restarting from the API");
    const restart = await admin.request("/api/v0/server/restart", { method: "POST" });
    check(restart.status === 202 && restart.body?.restarting === true, `restart answered ${restart.status}: ${JSON.stringify(restart.body)}`);
    await waitFor("Docker to start it again", 60, () => Number(inspect(container, "{{.RestartCount}}")) >= 1);
    await waitFor("health after the restart", 120, () => inspect(container, "{{.State.Status}} {{.State.Health.Status}}") === "running healthy");
    const again = await admin.request("/api/v0/me");
    check(again.status === 200, `the session didn't last the restart: /api/v0/me answered ${again.status}`);
    const read = await admin.request(`/api/v0/databases/${databaseId}/documents/${documentId}`);
    check(read.status === 200 && read.body?.content?.title === "Kept", `the document didn't last the restart: ${read.status}`);
    const restartLogs = docker(["logs", container]).stdout;
    check(restartLogs.includes("Restart asked for: stopping"), "the log doesn't show the restart");
    check(restartLogs.includes("is set up, so"), "the second start didn't say the setup variables aren't used");

    step("stopping");
    docker(["stop", container]);
    const exitCode = inspect(container, "{{.State.ExitCode}}");
    check(exitCode === "0", `docker stop: exit code ${exitCode}`);
    const stopped = docker(["logs", container]);
    check(stopped.stdout.includes("SIGTERM: stopping"), "the log doesn't show SIGTERM");
    check(!/failed/i.test(stopped.stdout + stopped.stderr), `the log shows a failure:\n${stopped.stdout}\n${stopped.stderr}`);

    step("backing up the stopped server with the backup command");
    const command = docker(["run", "--rm", "--network", "host", "-v", `${volume}:/data`, ...backupMounts, image, "backup"], { allowFail: true });
    check(command.status === 0, `the backup command exited ${command.status}:\n${command.stdout}\n${command.stderr}`);
    check(/Backed up to \/backups\/\S+: 1 database, /.test(command.stdout), `the backup command said:\n${command.stdout}`);
    check(sets().length === 2, `the backups volume holds ${JSON.stringify(sets())}`);

    step("restoring the first set into a new volume, and starting a server on it");
    const restoredVolume = `${run}-restored`;
    const restoredContainer = `${run}-restored`;
    volumes.push(restoredVolume);
    containers.push(restoredContainer);
    docker(["volume", "create", restoredVolume]);
    const set = `/backups/${backup.body.name}`;
    const checked = docker(["run", "--rm", "-v", `${backups}:/backups:ro`, image, "restore", "--check", "--from", set], { allowFail: true });
    check(checked.status === 0 && checked.stdout.includes("is whole and restores"), `restore --check said:\n${checked.stdout}\n${checked.stderr}`);
    const restored = docker(["run", "--rm", "-v", `${restoredVolume}:/data`, "-v", `${backups}:/backups:ro`, image, "restore", "--from", set], { allowFail: true });
    check(restored.status === 0 && restored.stdout.includes(`Restored /data from the set ${backup.body.name}`), `restore said:\n${restored.stdout}\n${restored.stderr}`);
    docker(["run", "-d", "--name", restoredContainer, "--network", "host", "-v", `${restoredVolume}:/data`, image]);
    await waitFor("the restored server's health check to pass", 120, () => {
      const state = inspect(restoredContainer, "{{.State.Status}} {{.State.Health.Status}}");
      if (state.startsWith("exited")) fail(`the restored container exited:\n${docker(["logs", restoredContainer], { allowFail: true }).stdout}`);
      return state === "running healthy";
    });
    const ended = await admin.request("/api/v0/me");
    check(ended.status === 401, `the session from before the backup still works on the restored server: ${ended.status}`);
    const back = new Browser();
    await back.login();
    const kept = await back.request(`/api/v0/databases/${databaseId}/documents/${documentId}`);
    check(kept.status === 200 && kept.body?.content?.title === "Kept", `the restored server doesn't have the document: ${kept.status}`);
    docker(["stop", restoredContainer]);

    step("a first start with CROMDB_ISSUER missing");
    const emptyVolume = `${run}-empty`;
    const refused = `${run}-refused`;
    volumes.push(emptyVolume);
    containers.push(refused);
    docker(["volume", "create", emptyVolume]);
    const result = docker(["run", "--name", refused, "--network", "host", "-v", `${emptyVolume}:/data`, ...setupVariables(issuer, "CROMDB_ISSUER"), image], {
      allowFail: true,
    });
    check(result.status === 1, `exited ${result.status}, not 1`);
    check(result.stderr.includes("CROMDB_ISSUER is needed: the login provider's issuer URL."), `it didn't name the variable:\n${result.stderr}`);
    check(result.stderr.includes("Nothing was written."), "it didn't say nothing was written");
    const left = docker(["run", "--rm", "--entrypoint", "ls", "-v", `${emptyVolume}:/data`, image, "-A", "/data"]).stdout;
    check(left === "", `the volume isn't empty: ${left}`);

    await twoServers();

    const bytes = Number(docker(["image", "inspect", "-f", "{{.Size}}", image]).stdout);
    step(`passed. The image is ${(bytes / 1_000_000).toFixed(0)} MB.`);
  } finally {
    await provider.close();
  }
}

/** Waits until a container is running and healthy, failing at once if it exits. */
async function healthy(container: string, what: string): Promise<void> {
  await waitFor(what, 120, () => {
    const state = inspect(container, "{{.State.Status}} {{.State.Health.Status}}");
    if (state.startsWith("exited")) fail(`${container} exited:\n${docker(["logs", container], { allowFail: true }).stdout}`);
    return state === "running healthy";
  });
}

/** Two containers on a network of their own: the second joins the first, and they sync one database both ways. */
async function twoServers(): Promise<void> {
  for (const port of [8081, 8082]) check(await portFree(port), `Port ${port} on this machine is taken; a server that syncs is published there`);
  const network = `${run}-net`;
  networks.push(network);
  docker(["network", "create", network]);
  const gateway = docker(["network", "inspect", "-f", "{{(index .IPAM.Config 0).Gateway}}", network]).stdout;
  check(/^\d+\.\d+\.\d+\.\d+$/.test(gateway), `the network's gateway is ${JSON.stringify(gateway)}`);
  const servers = {
    alpha: { container: `${run}-alpha`, volume: `${run}-alpha-data`, port: 8081, name: "Smoke Alpha" },
    beta: { container: `${run}-beta`, volume: `${run}-beta-data`, port: 8082, name: "Smoke Beta" },
  };
  const publicUrl = (port: number) => `http://localhost:${port}`;
  const provider = await fakeProvider(
    [
      {
        name: "cromdb",
        clients: [{ ...CLIENT, redirectUris: [8081, 8082].map((port) => `${publicUrl(port)}/auth/callback`), postLogoutRedirectUris: [8081, 8082].map((port) => `${publicUrl(port)}/`) }],
        users: [ADMIN],
      },
    ],
    { host: gateway },
  );
  try {
    const browserOf = (port: number) => new Browser(`http://127.0.0.1:${port}`, publicUrl(port));
    const start = (server: typeof servers.alpha, variables: Record<string, string>) => {
      volumes.push(server.volume);
      containers.push(server.container);
      docker(["volume", "create", server.volume]);
      const env = { CROMDB_SERVER_NAME: server.name, CROMDB_PUBLIC_URL: publicUrl(server.port), CROMDB_ALLOW_PLAIN_HTTP: "yes", CROMDB_CLIENT_SECRET: CLIENT.secret, ...variables };
      docker(["run", "-d", "--name", server.container, "--network", network, "--publish", `127.0.0.1:${server.port}:8080`, "-v", `${server.volume}:/data`, ...Object.entries(env).flatMap(([name, value]) => ["-e", `${name}=${value}`]), image]);
    };

    step("two servers that sync: starting the first on a network of their own");
    start(servers.alpha, { CROMDB_ISSUER: provider.issuer("cromdb"), CROMDB_CLIENT_ID: CLIENT.clientId, CROMDB_ADMIN_EMAIL: ADMIN.email });
    await healthy(servers.alpha.container, "the first server's health check to pass");
    const onAlpha = browserOf(servers.alpha.port);
    await onAlpha.login();
    const made = await onAlpha.request("/api/v0/databases", { method: "POST", body: { name: "Both ways" } });
    check(made.status === 201, `making a database answered ${made.status}`);
    const databaseId: string = made.body.databaseId;

    step("the second joins the first, by the first's name on the network");
    start(servers.beta, { CROMDB_JOIN: `http://${servers.alpha.container}:8080` });
    let requestId = "";
    await waitFor("the join request on the first server", 60, async () => {
      const view = await onAlpha.request("/api/v0/server/servers");
      const request = (view.body?.joinRequests ?? []).find((entry: { name: string }) => entry.name === servers.beta.name);
      requestId = request?.requestId ?? "";
      return requestId !== "";
    });
    const approved = await onAlpha.request(`/api/v0/server/join-requests/${requestId}/approve`, { method: "POST" });
    check(approved.status === 200, `approving the join answered ${approved.status}: ${JSON.stringify(approved.body)}`);
    await waitFor("the second server to join", 60, () => docker(["logs", servers.beta.container]).stdout.includes(`Joined the deployment through ${servers.alpha.name}`));
    await healthy(servers.beta.container, "the second server's health check to pass");
    const onBeta = browserOf(servers.beta.port);
    await onBeta.login();
    const alphaId: string = (await onBeta.request("/api/v0/server/servers")).body.servers.find((server: { name: string }) => server.name === servers.alpha.name).serverId;
    const sync = async () => {
      const round = await onBeta.request(`/api/v0/server/servers/${alphaId}/sync`, { method: "POST" });
      check(round.status === 200 && round.body?.error === null, `a round with the first server answered ${round.status}: ${JSON.stringify(round.body)}`);
    };
    await sync();
    const added = await onBeta.request(`/api/v0/server/databases/${databaseId}/add-here`, { method: "POST" });
    check(added.status === 200, `adding the database to the second server answered ${added.status}: ${JSON.stringify(added.body)}`);

    step("a document written on each reaches the other");
    const write = async (browser: Browser, title: string) => {
      const document = await browser.request(`/api/v0/databases/${databaseId}/documents`, { method: "POST", body: { content: { title } } });
      check(document.status === 201, `writing "${title}" answered ${document.status}: ${JSON.stringify(document.body)}`);
      return document.body.id as string;
    };
    const title = async (browser: Browser, documentId: string) => (await browser.request(`/api/v0/databases/${databaseId}/documents/${documentId}`)).body?.content?.title;
    const both = async (documents: Record<string, string>) => {
      for (const [documentId, expected] of Object.entries(documents)) {
        for (const [name, browser] of [["first", onAlpha], ["second", onBeta]] as const) {
          const found = await title(browser, documentId);
          check(found === expected, `the ${name} server has ${JSON.stringify(found)}, not "${expected}"`);
        }
      }
    };
    const fromAlpha = await write(onAlpha, "Written on the first");
    const fromBeta = await write(onBeta, "Written on the second");
    await sync();
    await both({ [fromAlpha]: "Written on the first", [fromBeta]: "Written on the second" });

    step("stopping both and starting them again with their volumes");
    for (const server of [servers.beta, servers.alpha]) {
      docker(["stop", server.container]);
      const exitCode = inspect(server.container, "{{.State.ExitCode}}");
      check(exitCode === "0", `docker stop ${server.name}: exit code ${exitCode}`);
    }
    for (const server of [servers.alpha, servers.beta]) docker(["start", server.container]);
    for (const server of [servers.alpha, servers.beta]) await healthy(server.container, `${server.name}'s health check after the start`);
    await sync();
    await both({ [fromAlpha]: "Written on the first", [fromBeta]: "Written on the second" });
    const laterAlpha = await write(onAlpha, "After the start, on the first");
    const laterBeta = await write(onBeta, "After the start, on the second");
    await sync();
    await both({ [laterAlpha]: "After the start, on the first", [laterBeta]: "After the start, on the second" });
    for (const server of [servers.alpha, servers.beta]) {
      const logs = docker(["logs", server.container]);
      check(!/failed|Error:/.test(logs.stdout + logs.stderr), `${server.name}'s log shows a failure:\n${logs.stdout}\n${logs.stderr}`);
    }
    for (const server of [servers.alpha, servers.beta]) docker(["stop", server.container]);
  } finally {
    await provider.close();
  }
}

try {
  await smoke();
} catch (error) {
  console.error(`Docker smoke test failed: ${(error as Error).message}`);
  for (const container of containers) {
    const logs = docker(["logs", container], { allowFail: true });
    if (logs.stdout !== "" || logs.stderr !== "") console.error(`--- ${container}\n${logs.stdout}\n${logs.stderr}`);
  }
  process.exitCode = 1;
} finally {
  cleanUp();
}
