// Checks the package installs and works the way an app would get it: packs it
// and @cromdb/client (its tarball goes in too, so the check uses the client in
// this repository, not the one on npm), checks what the tarball holds,
// installs both and Vue into a new project in a temporary directory, and runs
// a small script there that uses the composables in an app's context. Then
// it typechecks and builds the "Your first app" tutorial's app
// (e2e/first-app/src) there, as a project made by `npm create vue` with
// TypeScript does: vue-tsc and vite, with @vitejs/plugin-vue. Run
// `npm run build` first.
//
// Usage: node scripts/check-package.mjs (from packages/vue)

import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const clientRoot = join(root, "..", "client");

// The script the new project runs: an app that never mounts, with a fetch
// that answers here.
const CHECK = `import { createApp, nextTick } from "vue";
import { createCromDB, useDatabases, useFind } from "@cromdb/vue";

const fetch = async (url) => {
  const path = new URL(url).pathname;
  if (path === "/api/v0/databases") return new Response(JSON.stringify({ databases: [{ databaseId: "db1", name: "One" }], unavailable: [] }), { status: 200 });
  if (path === "/api/v0/databases/db1/find") return new Response(JSON.stringify({ documents: [], next: null }), { status: 200 });
  throw new Error("unexpected " + path);
};
const app = createApp({});
app.use(createCromDB({ baseUrl: "https://cromdb.example", fetch }));
const { databases, found } = app.runWithContext(() => ({ databases: useDatabases().databases, found: useFind("db1") }));
for (let round = 0; round < 10; round++) {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
}
if (databases.value[0]?.name !== "One") throw new Error("useDatabases did not load");
if (found.loading.value || found.error.value !== null) throw new Error("useFind did not load");
console.log("@cromdb/vue: databases " + databases.value.map((database) => database.name).join(", "));
`;

// The tutorial's project, as `npm create vue` with TypeScript makes it:
// its tsconfig for the app's files, and a Vite config with the Vue plugin.
const TUTORIAL_TSCONFIG = JSON.stringify(
  {
    extends: "@vue/tsconfig/tsconfig.dom.json",
    include: ["env.d.ts", "src/**/*", "src/**/*.vue"],
    compilerOptions: { noUncheckedIndexedAccess: true, noEmit: true },
  },
  null,
  2,
);
const TUTORIAL_ENV = `/// <reference types="vite/client" />
`;
const TUTORIAL_VITE = `import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

export default defineConfig({ plugins: [vue()] });
`;
const TUTORIAL_TOOLS = ["vite@^8", "@vitejs/plugin-vue@^6", "vue-tsc@^3", "typescript@~6.0.0", "@vue/tsconfig@^0.9"];

/** Runs a command in cwd, showing its output unless quiet, and returns its stdout. Throws if it fails. */
function run(cwd, quiet, command, ...args) {
  console.log(`> ${[command, ...args].join(" ")}`);
  // npm is a .cmd file on Windows, which needs a shell. No argument here has
  // spaces or quotes, so none needs escaping.
  const result = spawnSync(command, args, { cwd, encoding: "utf8", shell: process.platform === "win32" });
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

/** Packs the package in dir into project; returns the tarball's name and the files it holds. */
function pack(dir, project) {
  const [packed] = JSON.parse(run(dir, true, "npm", "pack", "--json"));
  copyFileSync(join(dir, packed.filename), join(project, packed.filename));
  rmSync(join(dir, packed.filename));
  return { tarball: packed.filename, files: packed.files.map((file) => file.path) };
}

const project = mkdtempSync(join(tmpdir(), "cromdb-vue-check-"));
try {
  const { tarball, files } = pack(root, project);
  const wrong = files.filter((path) => !allowed(path));
  const missing = ["package.json", "README.md", "CHANGELOG.md", "dist/index.js", "dist/index.d.ts"].filter((path) => !files.includes(path));
  if (wrong.length > 0 || missing.length > 0) {
    throw new Error(`The tarball is wrong. Not wanted: ${wrong.join(", ") || "none"}. Missing: ${missing.join(", ") || "none"}.`);
  }
  console.log(`${tarball}: ${files.length} files`);
  const client = pack(clientRoot, project);

  run(project, true, "npm", "init", "-y");
  run(project, false, "npm", "pkg", "set", "type=module");
  run(project, false, "npm", "install", `./${client.tarball}`, `./${tarball}`, "vue@^3.5.0");
  writeFileSync(join(project, "check.mjs"), CHECK);
  run(project, false, "node", "check.mjs");

  run(project, false, "npm", "install", "--save-dev", ...TUTORIAL_TOOLS);
  const tutorial = join(root, "e2e", "first-app");
  copyFileSync(join(tutorial, "index.html"), join(project, "index.html"));
  cpSync(join(tutorial, "src"), join(project, "src"), { recursive: true });
  writeFileSync(join(project, "tsconfig.json"), TUTORIAL_TSCONFIG);
  writeFileSync(join(project, "env.d.ts"), TUTORIAL_ENV);
  writeFileSync(join(project, "vite.config.mjs"), TUTORIAL_VITE);
  run(project, false, "npx", "vue-tsc", "-p", "tsconfig.json");
  run(project, false, "npx", "vite", "build");
  console.log("@cromdb/vue: the tutorial's app typechecks and builds");
} finally {
  rmSync(project, { recursive: true, force: true });
}
