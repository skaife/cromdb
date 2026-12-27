// Checks how the workspace packages depend on each other. Run after npm ci or
// npm install, from anywhere in the repository.
//
// Every dependency of one workspace package on another (cromdb, @cromdb/*)
// must be an exact version, equal to that package's current version, and must
// resolve to the workspace itself, not to a copy npm installed from the
// registry. npm falls back to the registry quietly when the versions stop
// matching, for example after the engine's version is raised; this makes that
// fail instead, so the pin is raised on purpose, with the driver's tests run
// against the new engine. Every workspace package but the published ones (the
// engine, the client and the Vue composables) must be private, and the
// published ones must not be.
//
// It also checks that every script runs TypeScript 7 by its path
// (node ../../node_modules/typescript/bin/tsc), never as "tsc": @cromdb/vue
// has TypeScript 6 too, for vue-tsc, both packages come with a "tsc" command,
// and npm links whichever it likes. The two write different source maps.

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PUBLISHED = new Set(["cromdb", "@cromdb/client", "@cromdb/vue"]);

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

const workspaces = readJson(join(root, "package.json")).workspaces.map((dir) => {
  const pkg = readJson(join(root, dir, "package.json"));
  return { dir, name: pkg.name, version: pkg.version, private: pkg.private === true, pkg };
});
const byName = new Map(workspaces.map((workspace) => [workspace.name, workspace]));

const problems = [];
for (const workspace of workspaces) {
  if (!PUBLISHED.has(workspace.name) && !workspace.private) {
    problems.push(`${workspace.name} must be private`);
  }
  if (PUBLISHED.has(workspace.name) && workspace.private) {
    problems.push(`${workspace.name} is published, so it must not be private`);
  }
  for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
    for (const [name, spec] of Object.entries(workspace.pkg[field] ?? {})) {
      const target = byName.get(name);
      if (target === undefined) {
        continue;
      }
      const where = `${workspace.name} ${field} ${name}`;
      if (spec !== target.version) {
        problems.push(`${where} is ${JSON.stringify(spec)}; it must be exactly ${target.version}, the workspace's version`);
      }
      const nested = join(root, workspace.dir, "node_modules", name);
      if (existsSync(nested)) {
        problems.push(`${where} resolves to ${nested}, a copy from the registry, not the workspace`);
        continue;
      }
      const hoisted = join(root, "node_modules", name);
      if (!existsSync(hoisted)) {
        problems.push(`${where} is not installed; run npm ci`);
      } else if (realpathSync(hoisted) !== realpathSync(join(root, target.dir))) {
        problems.push(`${where} resolves to ${realpathSync(hoisted)}, not the workspace ${target.dir}`);
      }
    }
  }
}

// TypeScript: the one the scripts name is there, once, and is version 7.
for (const dir of [...workspaces.map((workspace) => workspace.dir), "demo", "compat"]) {
  const { scripts = {} } = readJson(join(root, dir, "package.json"));
  for (const [name, script] of Object.entries(scripts)) {
    if (/(^|[\s;&|])tsc(\s|$)/.test(script)) problems.push(`${dir}'s script "${name}" runs "tsc", whichever npm linked; name it by its path, node_modules/typescript/bin/tsc`);
  }
}
const typescript = join(root, "node_modules", "typescript", "package.json");
const compiler = existsSync(typescript) ? readJson(typescript).version : null;
if (compiler === null || !compiler.startsWith("7.")) problems.push(`node_modules/typescript is ${compiler ?? "not installed"}; the builds need TypeScript 7`);
for (const { dir } of workspaces) {
  if (existsSync(join(root, dir, "node_modules", "typescript"))) problems.push(`${dir} has a TypeScript of its own in node_modules, which its scripts don't use`);
}

if (problems.length > 0) {
  console.error(`Workspace pins are wrong:\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log(`Workspace pins are exact and resolve to the workspaces (${workspaces.map((w) => `${w.name} ${w.version}`).join(", ")}). TypeScript is ${compiler}.`);
