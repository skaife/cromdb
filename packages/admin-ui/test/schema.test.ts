// @vitest-environment node
// src/api/schema.ts must be what the route table gives today: after changing
// a route, run "npm run gen:api -w @cromdb/admin-ui". Needs the server built.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { generate } from "../../client/scripts/api-types.ts";
import { serverOpenApi } from "../../client/scripts/server-openapi.ts";

describe("the API types", () => {
  it("are what the server's route table gives", async () => {
    const committed = readFileSync(join(import.meta.dirname, "..", "src", "api", "schema.ts"), "utf8");
    expect(generate(await serverOpenApi()), 'src/api/schema.ts is out of date: run "npm run gen:api -w @cromdb/admin-ui"').toBe(committed);
  });
});
