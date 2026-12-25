// Vite serves the app on http://localhost:5173 (APP_HOST and APP_PORT
// change that). Two ways to reach a CromDB server:
//
// - VITE_CROMDB_SERVER, the server's address: the app calls it from the
//   browser, as an app on another address of the same site. A server admin
//   lists the app's origin in the server's allowedOrigins.
// - CROMDB_SERVER: vite sends /api and /auth on to that server, so the app
//   and the API share one address. The browser tests use this, with the
//   test server's public URL set to the app's address.
//
// A built copy served on its own can name its server in config.json
// instead (see src/config.ts), as the try setup in docker/try does.

import vue from "@vitejs/plugin-vue";
import { defineConfig, type ProxyOptions } from "vite";

const host = process.env["APP_HOST"] ?? "localhost";
const port = Number(process.env["APP_PORT"] ?? 5173);
const target = process.env["CROMDB_SERVER"];
const proxy: Record<string, ProxyOptions> = target === undefined ? {} : { "/api": { target }, "/auth": { target } };

export default defineConfig({
  plugins: [vue()],
  server: { host, port, strictPort: true, proxy },
  preview: { host, port, strictPort: true, proxy },
});
