// Runs vue-tsc on TypeScript 6, with the arguments given: the type check of
// the components (src/components, templates included) and their .d.ts
// files. Nothing else in the repository uses TypeScript 6.
//
// Why TypeScript 6: vue-tsc runs on TypeScript's JavaScript compiler, which
// TypeScript 7 no longer has, so vue-tsc can't run on 7 yet (vue-tsc 3.4.4
// fails with ERR_PACKAGE_PATH_NOT_EXPORTED on typescript/lib/tsc). So
// package.json has TypeScript 6 as "typescript6" (npm:typescript@~6.0.3),
// and this hands its compiler to vue-tsc. The root package.json's override
// ("typescript": "^7.0.2") keeps every other "typescript" in the tree on 7:
// without it npm puts TypeScript 6 at the root for vue-tsc's own parts
// (@volar/typescript asks for typescript below 7), and the other packages
// lose 7.
//
// When to drop it: once a vue-tsc release runs on TypeScript 7. Check at each
// release of @cromdb/vue. Then remove "typescript6", this file and the
// override, and run vue-tsc itself.
//
// Usage: node scripts/vue-tsc.mjs -p tsconfig.components.json [vue-tsc options]

import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
require("vue-tsc").run(require.resolve("typescript6/lib/tsc"));
