// Builds the "Your first app" tutorial's app (docs/first-app.md) for its
// browser test (../first-app.spec.ts), from the very files the tutorial
// shows: src/main.ts and src/App.vue.
//
// The tutorial's two placeholders are swapped as the app is built: the
// server's address in main.ts for the test server's, and the database ID in
// App.vue for window.cromdbFirstAppDatabase, which the test sets before the
// page loads. The build fails if either is missing, so the tutorial and the
// test can't drift apart.

import vue from "@vitejs/plugin-vue";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

export const SERVER = "http://localhost:5271";
export const APP_PORT = 5272;

const SWAPS: { file: string; from: string; to: string }[] = [
  { file: "/src/main.ts", from: '"http://localhost:8080"', to: JSON.stringify(SERVER) },
  { file: "/src/App.vue", from: '"PASTE-YOUR-DATABASE-ID-HERE"', to: "(window as unknown as { cromdbFirstAppDatabase: string }).cromdbFirstAppDatabase" },
];

const swapPlaceholders: Plugin = {
  name: "first-app-placeholders",
  enforce: "pre",
  transform(code, id) {
    const swap = SWAPS.find((s) => id.endsWith(s.file));
    if (swap === undefined) return null;
    if (code.split(swap.from).length !== 2) throw new Error(`${swap.file} must hold ${swap.from} exactly once, as the tutorial shows it`);
    return code.replace(swap.from, swap.to);
  },
};

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [swapPlaceholders, vue()],
  build: { outDir: "dist", emptyOutDir: true },
  preview: { host: "127.0.0.1", port: APP_PORT, strictPort: true },
});
