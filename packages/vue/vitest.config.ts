import vue from "@vitejs/plugin-vue";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  plugins: [vue()],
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
