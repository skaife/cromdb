// Writes src/schema.ts from the built server's route table (run
// "npm run build" at the root first). The operations between servers
// (/api/v0/peer/) are left out: a browser app has no use for them.
// Usage: node scripts/gen-api.ts

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { serverOpenApi } from "./server-openapi.ts";
import { CLIENT_OPTIONS, generate } from "./api-types.ts";

const target = join(import.meta.dirname, "..", "src", "schema.ts");
writeFileSync(target, generate(await serverOpenApi(), CLIENT_OPTIONS));
console.log(`Wrote ${target}`);
