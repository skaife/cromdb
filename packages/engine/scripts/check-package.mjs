// Checks the package installs and works the way a user would get it: packs
// it, installs the .tgz into a new project in a temporary directory, and runs
// a small script there that imports from "cromdb". Run `npm run build` first.
//
// Usage: node scripts/check-package.mjs (from packages/engine)

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// The script the new project runs.
const CHECK = `import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Session, SqliteAdapter, VERSION } from "cromdb";

const dir = mkdtempSync(join(tmpdir(), "cromdb-check-db-"));
try {
  const adapter = SqliteAdapter.open(join(dir, "check.db"));
  const db = await Session.withId("alice").openDatabase(adapter);
  const created = await db.create({ hello: "world" });
  const read = await db.get(created.id);
  if (read === undefined || read.content.hello !== "world") {
    throw new Error("the document did not read back");
  }
  console.log(\`cromdb \${VERSION}: \${JSON.stringify(read.content)}\`);
  adapter.close();
} finally {
  rmSync(dir, { recursive: true, force: true });
}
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

const project = mkdtempSync(join(tmpdir(), "cromdb-check-"));
try {
  const tarball = JSON.parse(run(root, true, "npm", "pack", "--json"))[0].filename;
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
