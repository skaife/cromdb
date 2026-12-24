// Builds @cromdb/vue/components: the .vue files in src/components to one
// ES module, dist/components/index.js, and copies styles/ to dist/styles.
// The composables stay outside it: "@cromdb/vue" (and @cromdb/vue/internal)
// is imported from the package's own main entry, so an app has one copy of
// them, and one plugin for the components and its own code. Vue and
// @cromdb/client are the app's too. The .d.ts files are vue-tsc's
// (scripts/components-types.mjs). Run after tsc: "npm run build" does both.

import vue from "@vitejs/plugin-vue";
import { cpSync, existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

const copyStyles: Plugin = {
  name: "cromdb-copy-styles",
  closeBundle() {
    rmSync(here("dist/styles"), { recursive: true, force: true });
    cpSync(here("styles"), here("dist/styles"), { recursive: true });
  },
};

export default defineConfig({
  // The fields' props are a type from field.ts: Vue's compiler reads that file itself (TypeScript 7 gives it no way to).
  plugins: [vue({ script: { fs: { fileExists: existsSync, readFile: (file) => readFileSync(file, "utf8"), realpath: realpathSync } } }), copyStyles],
  build: {
    outDir: here("dist/components"),
    emptyOutDir: true,
    minify: false,
    sourcemap: true,
    lib: { entry: here("src/components/index.ts"), formats: ["es"], fileName: () => "index.js" },
    rolldownOptions: { external: (id) => id === "vue" || id === "@cromdb/client" || id === "@cromdb/vue" || id.startsWith("@cromdb/vue/") },
  },
});
