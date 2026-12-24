import vue from "@vitejs/plugin-vue";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  // As in vite.components.config.ts: Vue's compiler reads the fields' props type from field.ts itself.
  plugins: [vue({ script: { fs: { fileExists: existsSync, readFile: (file) => readFileSync(file, "utf8"), realpath: realpathSync } } })],
  resolve: {
    // The components import the composables by the package's name, as an
    // app does. In the tests that name is the source, so the tests and the
    // components share one copy (and one plugin).
    alias: [
      { find: /^@cromdb\/vue$/, replacement: here("src/index.ts") },
      { find: /^@cromdb\/vue\/internal$/, replacement: here("src/internal.ts") },
    ],
  },
  test: {
    environment: "jsdom",
    include: ["test/**/*.test.ts"],
  },
});
