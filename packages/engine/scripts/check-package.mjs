// Checks the package installs and works the way a user would get it: packs
// it, installs the .tgz into a new project in a temporary directory, and runs
// a small script there that imports from "cromdb". Then it follows the
// README's quick start as written, from an empty folder, with the .tgz in
// place of the package on npm. Run `npm run build` first.
//
// Usage: node scripts/check-package.mjs (from packages/engine)

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

/** The code blocks between two headings of the README, as { language, code }. */
function readmeBlocks(from, to) {
  // Git may check files out with CRLF line endings (on Windows, for one).
  const readme = readFileSync(join(root, "..", "..", "README.md"), "utf8").replaceAll("\r\n", "\n");
  const start = readme.indexOf(`\n## ${from}\n`);
  const end = readme.indexOf(`\n## ${to}\n`);
  if (start === -1 || end < start) throw new Error(`the README has no "${from}" before "${to}"`);
  return [...readme.slice(start, end).matchAll(/^```(\w*)\n([\s\S]*?)^```$/gm)].map((match) => ({ language: match[1], code: match[2] }));
}

/** IDs differ from run to run. */
const withoutIds = (text) => text.replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "ID").trim();

/** Follows the quick start in empty, and checks it prints what the README says; then the replication example beside it. */
function quickStart(empty, tarball) {
  const blocks = readmeBlocks("Quick start", "Replication");
  let folder = empty;
  let installed = false;
  for (const line of blocks.filter(({ language }) => language === "sh").flatMap(({ code }) => code.trim().split("\n"))) {
    const [command, ...args] = line.split(" ");
    if (command === "mkdir") {
      mkdirSync(join(folder, args[0]));
    } else if (command === "cd") {
      folder = join(folder, args[0]);
    } else if (line === "npm install cromdb") {
      run(folder, true, "npm", "install", tarball);
      installed = true;
    } else {
      run(folder, true, command, ...args);
    }
  }
  if (!installed) throw new Error("the quick start doesn't install cromdb");
  const code = (list) => list.filter(({ language }) => language === "ts").map((block) => block.code).join("\n");
  writeFileSync(join(folder, "notes.mts"), code(blocks));
  const printed = withoutIds(run(folder, false, "node", "notes.mts"));
  const promised = blocks.filter(({ language }) => language === "").map((block) => withoutIds(block.code));
  if (promised.length !== 1 || printed !== promised[0]) {
    throw new Error(`the quick start printed\n${printed}\nand the README says\n${promised.join("\n")}`);
  }
  // Again, on the file the first run left.
  run(folder, true, "node", "notes.mts");

  const [replication] = readmeBlocks("Replication", "Concepts").filter(({ language }) => language === "ts");
  writeFileSync(join(folder, "sync.mts"), replication.code);
  run(folder, false, "node", "sync.mts");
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

  const empty = join(project, "empty");
  mkdirSync(empty);
  quickStart(empty, join(project, tarball));
} finally {
  rmSync(project, { recursive: true, force: true });
}
