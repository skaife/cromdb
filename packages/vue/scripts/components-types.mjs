// Writes the components' .d.ts files to dist/components with vue-tsc (on
// TypeScript 6, see vue-tsc.mjs), then makes their imports of the .vue
// files' types end in .vue.js: "./CromForm.vue" becomes "./CromForm.vue.js",
// which every TypeScript module resolution finds as CromForm.vue.d.ts,
// NodeNext's too, while "./CromForm.vue" works only where TypeScript may
// add an extension (Bundler).
//
// Usage: node scripts/components-types.mjs (from packages/vue, after the
// Vite build, which empties dist/components)

import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const result = spawnSync(process.execPath, [join(root, "scripts", "vue-tsc.mjs"), "-p", join(root, "tsconfig.components.json")], { cwd: root, stdio: "inherit" });
if (result.status !== 0) process.exit(result.status ?? 1);

const out = join(root, "dist", "components");
let files = 0;
for (const name of readdirSync(out, { recursive: true, encoding: "utf8" })) {
  if (!name.endsWith(".d.ts")) continue;
  const path = join(out, name);
  const text = readFileSync(path, "utf8");
  const fixed = text.replace(/(from\s+|import\(\s*)(["'])(\.{1,2}\/[^"']+\.vue)\2/g, "$1$2$3.js$2");
  if (fixed !== text) writeFileSync(path, fixed);
  files++;
}
if (files === 0) throw new Error("vue-tsc wrote no .d.ts files to dist/components");
