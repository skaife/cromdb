// Builds the components' test app (app/) and serves it with "vite preview"
// on http://127.0.0.1:5292, sending /api and /auth on to the cromdb-server
// playwright.components.config.ts starts (CROMDB_SERVER, default
// http://127.0.0.1:5291). The app is written as an app's developer would:
// .vue files, importing @cromdb/vue and @cromdb/vue/components as built.

import vue from "@vitejs/plugin-vue";
import { fileURLToPath } from "node:url";
import { defineConfig, type ProxyOptions } from "vite";

export const APP_PORT = 5292;
export const SERVER_PORT = 5291;

const target = process.env["CROMDB_SERVER"] ?? `http://127.0.0.1:${SERVER_PORT}`;
const proxy: Record<string, ProxyOptions> = { "/api": { target }, "/auth": { target } };

export default defineConfig({
  root: fileURLToPath(new URL("app", import.meta.url)),
  plugins: [vue()],
  build: { outDir: "dist", emptyOutDir: true },
  preview: { host: "127.0.0.1", port: APP_PORT, strictPort: true, proxy },
  server: { host: "127.0.0.1", port: APP_PORT, strictPort: true, proxy },
});
