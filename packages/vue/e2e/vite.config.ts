// Builds the test app (e2e/app) and serves it with "vite preview", sending
// /api and /auth on to a cromdb-server, as an app served beside the server
// does. The server's public URL is this address, so Origin, cookies and the
// login's way back all pass as the browser sent them. CROMDB_SERVER names
// the server (default http://127.0.0.1:5221, where playwright.config.ts
// starts one).

import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const target = process.env["CROMDB_SERVER"] ?? "http://127.0.0.1:5221";
const proxy = { "/api": { target }, "/auth": { target } };

export default defineConfig({
  root: fileURLToPath(new URL("app", import.meta.url)),
  build: { outDir: "dist", emptyOutDir: true },
  preview: { host: "127.0.0.1", port: 5222, strictPort: true, proxy },
  server: { host: "127.0.0.1", port: 5222, strictPort: true, proxy },
});
