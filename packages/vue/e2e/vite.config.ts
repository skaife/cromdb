// Builds the test app (e2e/app) and serves it with "vite preview".
//
// By default it sends /api and /auth on to a cromdb-server, as an app served
// beside the server does. The server's public URL is this address, so
// Origin, cookies and the login's way back all pass as the browser sent
// them. CROMDB_SERVER names the server (default http://127.0.0.1:5221,
// where playwright.config.ts starts one).
//
// With CROMDB_BASE_URL, the app is on another address than the server
// instead: nothing is sent on, and the app's client calls the server at
// CROMDB_BASE_URL itself (the browser tests in e2e/origins). The page gets
// it from /cromdb-server.js. CROMDB_TLS_CERT and CROMDB_TLS_KEY serve HTTPS.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Connect, type Plugin, type ProxyOptions } from "vite";

const target = process.env["CROMDB_SERVER"] ?? "http://127.0.0.1:5221";
const baseUrl = process.env["CROMDB_BASE_URL"];
const proxy: Record<string, ProxyOptions> = baseUrl === undefined ? { "/api": { target }, "/auth": { target } } : {};
const certFile = process.env["CROMDB_TLS_CERT"];
const keyFile = process.env["CROMDB_TLS_KEY"];
const https = certFile === undefined || keyFile === undefined ? undefined : { cert: readFileSync(certFile), key: readFileSync(keyFile) };

/** /cromdb-server.js: where the app's client calls, or null for the page's own origin. */
const serverAddress: Connect.NextHandleFunction = (_req, res) => {
  res.setHeader("content-type", "text/javascript");
  res.setHeader("cache-control", "no-store");
  res.end(`window.cromdbServer = ${JSON.stringify(baseUrl ?? null)};\n`);
};

const addressPlugin: Plugin = {
  name: "cromdb-server-address",
  configureServer: (server) => void server.middlewares.use("/cromdb-server.js", serverAddress),
  configurePreviewServer: (server) => void server.middlewares.use("/cromdb-server.js", serverAddress),
};

export default defineConfig({
  root: fileURLToPath(new URL("app", import.meta.url)),
  plugins: [addressPlugin],
  build: { outDir: "dist", emptyOutDir: true },
  preview: { host: "127.0.0.1", port: 5222, strictPort: true, proxy, ...(https === undefined ? {} : { https }) },
  server: { host: "127.0.0.1", port: 5222, strictPort: true, proxy, ...(https === undefined ? {} : { https }) },
});
