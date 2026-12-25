// Installs @cromdb/client and @cromdb/vue from this repository's build in
// place of the ones from npm, as packed tarballs: the files a release would
// publish, never the repository's sources. CI runs it after "npm ci", so the
// app is checked against the packages of the same commit. It changes
// neither package.json nor package-lock.json.
//
// Run "npm run build" at the repository's root first.
//
// Usage: npm run use-packed (from examples/shopping-list)

import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const app = join(dirname(fileURLToPath(import.meta.url)), "..");
const packages = join(app, "..", "..", "packages");
const packed = join(app, "packed");

function run(cwd, ...args) {
  const done = spawnSync("npm", args, { cwd, encoding: "utf8", shell: process.platform === "win32", stdio: ["ignore", "pipe", "inherit"] });
  if (done.status !== 0) throw new Error(`npm ${args.join(" ")} failed in ${cwd}`);
  return done.stdout;
}

rmSync(packed, { recursive: true, force: true });
mkdirSync(packed);
const tarballs = ["client", "vue"].map((name) => {
  const [answer] = JSON.parse(run(join(packages, name), "pack", "--json", "--pack-destination", packed));
  return join(packed, answer.filename);
});
run(app, "install", "--no-save", "--no-audit", "--no-fund", ...tarballs);
console.log(`Installed ${tarballs.map((tarball) => tarball.slice(packed.length + 1)).join(" and ")}`);
