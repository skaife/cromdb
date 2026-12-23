// Checks the package installs and works the way an app would get it: packs
// it, checks what the tarball holds, installs it into a new project in a
// temporary directory, and runs a small script there that imports from
// "@cromdb/client" and makes a call. Run `npm run build` first.
//
// Usage: node scripts/check-package.mjs (from packages/client)

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// The script the new project runs: a call to a fetch that answers here.
const CHECK = `import { createClient, CromDBError } from "@cromdb/client";

const fetch = async (url) => {
  if (url !== "https://cromdb.example/api/v0/databases/db1/documents/doc1") throw new Error("unexpected " + url);
  return new Response(JSON.stringify({
    id: "doc1", parentId: "doc1", version: "v1", deleted: false,
    content: { due: "2026-12-24T09:00:00.000Z" }, fieldTypes: { "/due": "datetime" },
    readers: ["*"], writers: ["*"], createdAt: "", createdBy: "", updatedAt: "", updatedBy: "", updatedOn: "",
    inConflict: false, access: { read: true, update: true, delete: true },
  }), { status: 200 });
};
const client = createClient({ baseUrl: "https://cromdb.example", fetch });
const document = await client.getDocument("db1", "doc1");
if (!(document.content.due instanceof Date)) throw new Error("the datetime did not come back as a Date");
if (typeof CromDBError !== "function") throw new Error("CromDBError is missing");
console.log("@cromdb/client: read " + document.id + ", due " + document.content.due.toISOString());
`;

/** The folder of the npm that comes with this node: beside node.exe on Windows, in ../lib elsewhere. */
function npmBin() {
  const home = dirname(process.execPath);
  const dir = [join(home, "node_modules", "npm", "bin"), join(home, "..", "lib", "node_modules", "npm", "bin")].find((path) => existsSync(join(path, "npm-cli.js")));
  if (dir === undefined) throw new Error(`npm isn't installed beside ${process.execPath}`);
  return dir;
}

/** Runs a command in cwd, showing its output unless quiet, and returns its stdout. Throws if it fails. */
function run(cwd, quiet, command, ...args) {
  console.log(`> ${[command, ...args].join(" ")}`);
  // npm and npx run as this node with their own JavaScript, never through a
  // shell, so every argument arrives as written: on Windows they are .cmd
  // files, and cmd.exe takes the ^ in a range like "^8.0.0" as its escape
  // character.
  const [file, fileArgs] =
    command === "npm" || command === "npx" ? [process.execPath, [join(npmBin(), `${command}-cli.js`), ...args]] : command === "node" ? [process.execPath, args] : [command, args];
  const result = spawnSync(file, fileArgs, { cwd, encoding: "utf8" });
  if (!quiet || result.status !== 0) {
    process.stdout.write(result.stdout ?? "");
  }
  process.stderr.write(result.stderr ?? "");
  if (result.status !== 0) {
    throw new Error(`${command} failed with ${result.error ?? `exit code ${result.status}`}`);
  }
  return result.stdout;
}

/** What the tarball may hold: the build, the README, the changelog, package.json. */
function allowed(path) {
  return ["package.json", "README.md", "CHANGELOG.md"].includes(path) || /^dist\/[a-z-]+\.(js|d\.ts|js\.map)$/.test(path);
}

const project = mkdtempSync(join(tmpdir(), "cromdb-client-check-"));
try {
  const [packed] = JSON.parse(run(root, true, "npm", "pack", "--json"));
  const tarball = packed.filename;
  const files = packed.files.map((file) => file.path);
  const wrong = files.filter((path) => !allowed(path));
  const missing = ["package.json", "README.md", "CHANGELOG.md", "dist/index.js", "dist/index.d.ts"].filter((path) => !files.includes(path));
  if (wrong.length > 0 || missing.length > 0) {
    rmSync(join(root, tarball));
    throw new Error(`The tarball is wrong. Not wanted: ${wrong.join(", ") || "none"}. Missing: ${missing.join(", ") || "none"}.`);
  }
  console.log(`${tarball}: ${files.length} files`);
  copyFileSync(join(root, tarball), join(project, tarball));
  rmSync(join(root, tarball));

  run(project, true, "npm", "init", "-y");
  run(project, false, "npm", "pkg", "set", "type=module");
  run(project, false, "npm", "install", `./${tarball}`);
  writeFileSync(join(project, "check.mjs"), CHECK);
  run(project, false, "node", "check.mjs");
} finally {
  rmSync(project, { recursive: true, force: true });
}
