// Checks the package installs and works the way an app would get it: packs it
// and @cromdb/client (its tarball goes in too, so the check uses the client in
// this repository, not the one on npm), checks what the tarball holds,
// installs both and the oldest Vue the peer range allows into a new project in
// a temporary directory, and runs a small script there that uses the
// composables in an app's context. Then it typechecks and builds the "Your
// first app" tutorial's app (e2e/first-app/src) there, as a project made by
// `npm create vue` with TypeScript does: vue-tsc and vite, with
// @vitejs/plugin-vue. Then the components (@cromdb/vue/components): a script
// renders them with the app's plugin, which they only find when they share the
// app's one copy of the composables; an app made of .vue files uses them, and
// is typechecked by vue-tsc (on TypeScript 6) and built by Vite with the CSS;
// and a plain .ts file uses their types under TypeScript 7. The .d.ts files
// must pass both. Then it installs the newest Vue 3.5 and runs the typechecks
// again.
// Run `npm run build` first.
//
// Usage: node scripts/check-package.mjs (from packages/vue)

import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

// Renders the components on the server (no page needed) in an app with the
// plugin from "@cromdb/vue". They find the plugin, and its texts, only if
// they import the same copy of the composables as the app: a second copy
// would have its own injection key, and throw "CromDB isn't set up here".
const COMPONENTS_CHECK = `import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { createCromDB } from "@cromdb/vue";
import { CromForm, CromPersonName, CromTextField } from "@cromdb/vue/components";

const fetch = async (url) => {
  const path = new URL(url).pathname;
  if (path === "/api/v0/me") return new Response(JSON.stringify({ error: { code: "UNAUTHENTICATED", message: "Not signed in" } }), { status: 401 });
  return new Response(JSON.stringify({ people: [] }), { status: 200 });
};
const app = createSSRApp({
  render: () => [
    h(CromPersonName, { id: "someone" }),
    h(CromForm, { db: "db1", id: "t1" }, { default: () => h(CromTextField, { name: "/title", label: "Title" }) }),
  ],
});
app.use(createCromDB({ baseUrl: "https://cromdb.example", fetch, texts: { "person.unknown": "Nobody known", "form.loading": "Loading the task" } }));
const html = await renderToString(app);
if (!html.includes("Nobody known") || !html.includes("Loading the task")) throw new Error("The components didn't find the app's plugin: " + html);
for (const css of [
  "@cromdb/vue/components/base.css",
  "@cromdb/vue/components/themes/clean.css",
  "@cromdb/vue/components/themes/compact.css",
  "@cromdb/vue/components/themes/high-contrast.css",
  "@cromdb/vue/components/starter-page.css",
]) {
  if (!existsSync(fileURLToPath(import.meta.resolve(css)))) throw new Error(css + " isn't in the package");
}
console.log("@cromdb/vue/components: they use the app's plugin, and the CSS is there");
`;

// An app's .vue file using the components, typechecked by vue-tsc and
// built by Vite with the CSS, beside the tutorial's app.
const COMPONENTS_APP = `<script setup lang="ts">
import { ref } from "vue";
import type { StoredDocument } from "@cromdb/client";
import {
  CromCheckbox,
  CromComboBox,
  CromDateField,
  CromDateTimeField,
  CromField,
  CromForm,
  CromFormGroup,
  CromMultiSelect,
  CromNumberField,
  CromPersonField,
  CromPersonName,
  CromRadioGroup,
  CromSelect,
  CromSessionBar,
  CromTagInput,
  CromTextArea,
  CromTextField,
  CromTimeField,
  CromCheckboxGroup,
  CromConflictResolver,
  CromList,
  CromTable,
  type AccessRule,
  type DocumentSaveResult,
  type ListGroup,
  type PersonOption,
  type SelectOption,
  type TableColumn,
} from "@cromdb/vue/components";
import ColorField from "./ColorField.vue";

const props = defineProps<{ db: string; id: string | null }>();
const statuses: SelectOption[] = ["Open", { value: 2, label: "Done" }];
const family: PersonOption[] = [{ id: "p1", name: "Ana Reyes" }];
const access: AccessRule = (content) => ({ writers: [String((content["assignee"] as PersonOption | null)?.id ?? "p1")] });
const groupSaved = (results: Record<string, DocumentSaveResult>) => Object.values(results).every((result) => result === true);
const savedId = ref<string | null>(null);
const shopping: ListGroup[] = [{ key: "get", label: "To get" }, { key: "got", label: "Got" }];
const columns: TableColumn[] = [{ field: "/title", label: "Title", sortable: true }, { field: "/due", label: "Due", format: (value) => String(value ?? "") }];
const saved = (document: StoredDocument) => {
  savedId.value = document.id;
};
</script>

<template>
  <CromSessionBar app-name="Tasks" />
  <CromForm :db="props.db" :id="props.id" thing="task" title="/title" allow-delete after-save="stay" parent-gone="top-level" :conflict-link="(id: string) => \`/conflicts/\${id}\`" :texts="{ 'action.save': 'Save the task' }" @saved="saved">
    <template #banner="{ state, title, actions }">
      <p v-if="state === 'stale'">{{ title }} <button type="button" @click="actions.dismiss()">OK</button></p>
    </template>
    <CromTextField name="/title" label="Title" />
    <CromDateField name="/due" label="Due" min="2026-01-01" />
    <CromSelect name="/status" label="Status" :options="statuses" save-on-change />
    <CromTextArea name="/notes" label="Notes" :rows="4" no-restore />
    <ColorField name="/color" label="Color" />
    <CromNumberField name="/share" label="Share" percent :decimals="1" />
    <CromNumberField name="/price" label="Price" currency="EUR" :derive="(content) => Number(content['count'] ?? 0) * 2" />
    <CromCheckbox name="/done" label="Done" save-on-change :default="false" />
    <CromRadioGroup name="/size" label="Size" :options="statuses" />
    <CromComboBox name="/store" label="Store" :options="['Market']" />
    <CromCheckboxGroup name="/days" label="Days" :options="['Mon', 'Tue']" />
    <CromMultiSelect name="/items" label="Items" :options="statuses" />
    <CromTagInput name="/tags" label="Tags" :options="['paint']" />
    <CromTimeField name="/at" label="At" min="08:00" />
    <CromDateTimeField name="/starts" label="Starts" time-zone="Europe/Madrid" />
    <CromPersonField name="/assignee" label="Assignee" :options="family" />
    <CromPersonField name="/helpers" label="Helpers" :options="family" multiple />
    <CromField type="date" name="/when" label="When" />
    <!-- @vue-expect-error: rows is a number -->
    <CromTextArea name="/more" label="More" rows="many" />
    <!-- @vue-expect-error: options are { id, name } -->
    <CromPersonField name="/bad" label="Bad" :options="['Ana']" />
    <CromList :db="props.db" children thing="item" title="/text">
      <template #add><CromForm :db="props.db" thing="item" after-save="reset"><CromTextField name="/text" label="Item" /></CromForm></template>
    </CromList>
  </CromForm>
  <CromList :db="props.db" :filter="{ where: { kind: 'item' } }" mode="all" sort-by="/text" :group-by="(document) => (document.content['got'] === true ? 'got' : 'get')" :groups="shopping" label="Shopping">
    <template #row="{ document }">
      <CromForm :db="props.db" :id="document.id" :action-bar="false"><CromCheckbox name="/got" :label="String(document.content['text'])" save-on-change /></CromForm>
    </template>
    <template #group-header="{ group, count }"><h3>{{ group.label }}: {{ count }}</h3></template>
    <template #footer="{ refreshedAt, refresh }"><button type="button" @click="refresh()">{{ refreshedAt?.toISOString() }}</button></template>
  </CromList>
  <CromTable :db="props.db" :columns="columns" mode="all" caption="Tasks" selectable @selection-changed="(ids: string[]) => ids.length">
    <template #cell-title="{ document, value }">{{ document.id }} {{ value }}</template>
  </CromTable>
  <CromConflictResolver :db="props.db" id="t1" thing="task" @resolved="(how) => how === 'kept'" />
  <CromForm :db="props.db" :access="access" />
  <CromFormGroup :documents="{ task: [props.db, props.id], notes: [props.db, null] }" :things="{ notes: 'note' }" @saved="groupSaved">
    <CromTextField name="/title" label="Title" />
    <CromTextArea name="/text" label="Notes" doc="notes" />
  </CromFormGroup>
  <CromPersonName :id="savedId" fallback="Someone" />
</template>
`;

// An app's own field: useCromField and CromFieldShell.
const COMPONENTS_FIELD = `<script setup lang="ts">
import { CromFieldShell, useCromField } from "@cromdb/vue/components";

const props = defineProps<{ name: string; label: string }>();
const field = useCromField<string>({ name: props.name });
</script>

<template>
  <CromFieldShell v-slot="{ describedby }" :field="field" :label="label">
    <input :id="field.id" v-model="field.value.value" type="color" :disabled="!field.editable.value" :aria-describedby="describedby" />
  </CromFieldShell>
</template>
`;

const COMPONENTS_MAIN = `import { createApp, h } from "vue";
import { createCromDB } from "@cromdb/vue";
import "@cromdb/vue/components/base.css";
import "@cromdb/vue/components/themes/clean.css";
import Tasks from "./Tasks.vue";

createApp({ render: () => h(Tasks, { db: "db1", id: null }) })
  .use(createCromDB({ locale: "en-GB", texts: { "form.loading": "Loading" } }))
  .mount("#app");
`;

const COMPONENTS_HTML = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Tasks</title></head>
  <body><div id="app"></div><script type="module" src="/components/main.ts"></script></body>
</html>
`;

const COMPONENTS_TSCONFIG = JSON.stringify(
  {
    extends: "./tsconfig.json",
    include: ["env.d.ts", "components/**/*"],
    // The package's .d.ts files are checked too.
    compilerOptions: { skipLibCheck: false },
  },
  null,
  2,
);

const COMPONENTS_VITE = `import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

export default defineConfig({ plugins: [vue()], build: { outDir: "dist-components", rollupOptions: { input: "components.html" } } });
`;

// A plain .ts file using the components' types, for TypeScript 7 with
// NodeNext, the .d.ts files included.
const TS7_CHECK = `import { createApp, h } from "vue";
import { createCromDB } from "@cromdb/vue";
import {
  CromForm,
  CromFormGroup,
  CromNumberField,
  CromPersonField,
  CromTextField,
  CromSelect,
  englishTexts,
  useCromField,
  type CromFieldState,
  type CromFieldOptions,
  type FieldProps,
  type BannerState,
  type TextKey,
  type TextsProp,
} from "@cromdb/vue/components";

const plugin = createCromDB({
  baseUrl: "https://cromdb.example",
  locale: "ru",
  texts: { "form.loading": { one: "{count}", other: "{count}" } },
  translate: (key, _params, english) => (key === "action.save" ? english : undefined),
  fields: { color: CromTextField },
});
const app = createApp({
  render: () =>
    h(CromForm, { db: "db1", id: "t1", thing: "task", allowDelete: true, onSaved: (document) => document.version }, {
      default: () => [h(CromTextField, { name: "/title", label: "Title" }), h(CromSelect, { name: "/status", label: "Status", options: ["Open", { value: 2, label: "Done" }] })],
    }),
});
// @ts-expect-error: db is a string
h(CromForm, { db: 1 });
h(CromNumberField, { name: "/share", label: "Share", percent: true, derive: (content) => content["a"] });
h(CromPersonField, { name: "/assignee", label: "Assignee", options: [{ id: "p1", name: "Ana Reyes" }], multiple: true });
h(CromFormGroup, { documents: { task: ["db1", "t1"] }, onSaved: (results) => results["task"] === true });
const props: FieldProps = { name: "/title", label: "Title", doc: "task", default: "" };
const key: TextKey = "form.meta.saved";
const texts: TextsProp = { [key]: "Saved" };
const options: CromFieldOptions = { name: "/color", mode: "read", noRestore: true, saveOnChange: true };
const state: BannerState = "gone";
export function useColor(): CromFieldState<string> {
  return useCromField<string>(options);
}
export const used = [plugin, app, texts, state, props, englishTexts["action.save"]];
`;

const TS7_TSCONFIG = JSON.stringify(
  {
    compilerOptions: { target: "ES2022", lib: ["ES2022", "DOM"], module: "NodeNext", moduleResolution: "NodeNext", strict: true, noEmit: true, skipLibCheck: false, types: [] },
    files: ["ts7-check.ts"],
  },
  null,
  2,
);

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
// TypeScript 7 beside it, under another name, for the plain .ts check.
const TS7 = "typescript7@npm:typescript@^7.0.2";

// The typechecks run with the oldest Vue the peer range allows, then with the
// newest 3.5. The components' .d.ts files come from vue-tsc, which writes out
// every type argument of Vue's DefineComponent as the repository's Vue has
// them: 20 since Vue 3.5.2, which added one (3.5.0 and 3.5.1 take 19). If a
// later Vue adds another and the repository moves to it, the step with the
// oldest Vue fails here, and the peer range's floor goes up again.
const peerRange = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).peerDependencies.vue;
const OLDEST_VUE = /^\^(\d+\.\d+\.\d+)$/.exec(peerRange)?.[1];
if (OLDEST_VUE === undefined) throw new Error(`The check reads the oldest Vue from a peer range like ^3.5.2, not ${peerRange}`);
const NEWEST_VUE = "vue@~3.5.0";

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

/** Shows which Vue, TypeScript (6 and 7) and vue-tsc the project has. npm ls fails when one isn't there yet, which is fine here. */
function versions(cwd) {
  console.log("> npm ls vue typescript typescript7 vue-tsc");
  const result = spawnSync(process.execPath, [join(npmBin(), "npm-cli.js"), "ls", "vue", "typescript", "typescript7", "vue-tsc"], { cwd, encoding: "utf8" });
  process.stdout.write(result.stdout ?? "");
}

/** Typechecks the tutorial's app and the components' app with vue-tsc (TypeScript 6), and the plain .ts file with TypeScript 7. */
function typecheck(project) {
  run(project, false, "npx", "vue-tsc", "-p", "tsconfig.json");
  run(project, false, "npx", "vue-tsc", "-p", "tsconfig.components.json");
  run(project, false, "node", join("node_modules", "typescript7", "bin", "tsc"), "-p", "tsconfig.ts7.json");
}

/** What the tarball may hold: the build, the README, the changelog, package.json. */
function allowed(path) {
  return (
    ["package.json", "README.md", "CHANGELOG.md"].includes(path) ||
    /^dist\/[a-z-]+\.(js|d\.ts|js\.map)$/.test(path) ||
    /^dist\/components\/(index\.js|index\.js\.map|[A-Za-z-]+(\.vue)?\.d\.ts)$/.test(path) ||
    /^dist\/styles\/(themes\/)?[a-z-]+\.css$/.test(path)
  );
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
  const missing = [
    "package.json",
    "README.md",
    "CHANGELOG.md",
    "dist/index.js",
    "dist/index.d.ts",
    "dist/internal.js",
    "dist/components/index.js",
    "dist/components/index.d.ts",
    "dist/components/CromForm.vue.d.ts",
    "dist/styles/base.css",
    "dist/styles/themes/clean.css",
  ].filter((path) => !files.includes(path));
  if (wrong.length > 0 || missing.length > 0) {
    throw new Error(`The tarball is wrong. Not wanted: ${wrong.join(", ") || "none"}. Missing: ${missing.join(", ") || "none"}.`);
  }
  console.log(`${tarball}: ${files.length} files`);
  const client = pack(clientRoot, project);

  run(project, true, "npm", "init", "-y");
  run(project, false, "npm", "pkg", "set", "type=module");
  // Exactly this Vue, kept when the tools are installed after it.
  run(project, false, "npm", "install", "--save-exact", `./${client.tarball}`, `./${tarball}`, `vue@${OLDEST_VUE}`);
  versions(project);
  writeFileSync(join(project, "check.mjs"), CHECK);
  run(project, false, "node", "check.mjs");
  writeFileSync(join(project, "check-components.mjs"), COMPONENTS_CHECK);
  run(project, false, "node", "check-components.mjs");

  run(project, false, "npm", "install", "--save-dev", ...TUTORIAL_TOOLS, TS7);
  versions(project);
  const tutorial = join(root, "e2e", "first-app");
  copyFileSync(join(tutorial, "index.html"), join(project, "index.html"));
  cpSync(join(tutorial, "src"), join(project, "src"), { recursive: true });
  writeFileSync(join(project, "tsconfig.json"), TUTORIAL_TSCONFIG);
  writeFileSync(join(project, "env.d.ts"), TUTORIAL_ENV);
  writeFileSync(join(project, "vite.config.mjs"), TUTORIAL_VITE);
  mkdirSync(join(project, "components"));
  writeFileSync(join(project, "components", "Tasks.vue"), COMPONENTS_APP);
  writeFileSync(join(project, "components", "ColorField.vue"), COMPONENTS_FIELD);
  writeFileSync(join(project, "components", "main.ts"), COMPONENTS_MAIN);
  writeFileSync(join(project, "components.html"), COMPONENTS_HTML);
  writeFileSync(join(project, "tsconfig.components.json"), COMPONENTS_TSCONFIG);
  writeFileSync(join(project, "vite.components.mjs"), COMPONENTS_VITE);
  writeFileSync(join(project, "ts7-check.ts"), TS7_CHECK);
  writeFileSync(join(project, "tsconfig.ts7.json"), TS7_TSCONFIG);

  typecheck(project);
  run(project, false, "npx", "vite", "build");
  run(project, false, "npx", "vite", "build", "-c", "vite.components.mjs");
  console.log(`@cromdb/vue: with Vue ${OLDEST_VUE}, the tutorial's app and an app's .vue files using the components typecheck with vue-tsc (TypeScript 6) and build; the components' types check with TypeScript 7`);

  run(project, false, "npm", "install", "--save-exact", NEWEST_VUE);
  versions(project);
  typecheck(project);
  console.log("@cromdb/vue: with the newest Vue 3.5, the same typechecks pass");
} finally {
  rmSync(project, { recursive: true, force: true });
}
