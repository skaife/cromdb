// The generator that writes src/schema.ts here and src/api/schema.ts in the
// admin UI, and this package's copy: it must be what the route table gives
// today. After changing a route, run "npm run gen:api -w @cromdb/client".
// Needs the server built.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CLIENT_OPTIONS, generate, typeOf, type JsonObject } from "../scripts/api-types.ts";
import { serverOpenApi } from "../scripts/server-openapi.ts";

describe("the API types", () => {
  it("are what the server's route table gives", async () => {
    const committed = readFileSync(join(import.meta.dirname, "..", "src", "schema.ts"), "utf8");
    expect(generate(await serverOpenApi(), CLIENT_OPTIONS), 'src/schema.ts is out of date: run "npm run gen:api -w @cromdb/client"').toBe(committed);
  });

  it("leave out the operations between servers", () => {
    const committed = readFileSync(join(import.meta.dirname, "..", "src", "schema.ts"), "utf8");
    expect(committed).not.toContain('path: "/api/v0/peer/');
    expect(committed).toContain('path: "/api/v0/databases/{databaseId}/documents/{documentId}"');
  });

  it("write each kind of schema as its type", () => {
    expect(typeOf({ type: ["string", "null"] }, 0, "x")).toBe("string | null");
    expect(typeOf({ enum: ["a", "b"] }, 0, "x")).toBe('"a" | "b"');
    expect(typeOf({ const: true }, 0, "x")).toBe("true");
    expect(typeOf({ type: "array", items: { $ref: "#/components/schemas/Person" } }, 0, "x")).toBe('Schemas["Person"][]');
    expect(typeOf({ type: "array", items: { type: ["string", "null"] } }, 0, "x")).toBe("(string | null)[]");
    expect(typeOf({ type: "object" }, 0, "x")).toBe("{\n  [key: string]: unknown;\n}");
    expect(typeOf({ type: "object", properties: { "a-b": { type: "integer" } }, required: [], additionalProperties: false }, 0, "x")).toBe('{\n  "a-b"?: number;\n}');
  });

  it("refuse a schema they can't express", () => {
    expect(() => typeOf({ type: "string", allOf: [] }, 0, "#/x")).toThrow('#/x: the keyword "allOf" is not handled');
    expect(() => typeOf({ $ref: "https://elsewhere" }, 0, "#/x")).toThrow("is not a named schema");
  });

  it("name the command that writes the file again, and leave out the paths asked", () => {
    const document: JsonObject = {
      components: { schemas: {} },
      paths: {
        "/api/v0/a": { get: { operationId: "a", responses: {} } },
        "/api/v0/peer/b": { get: { operationId: "b", responses: {} } },
      },
    };
    const all = generate(document);
    expect(all).toContain('run "npm run gen:api -w @cromdb/admin-ui"');
    expect(all).toContain("  b: {");
    const some = generate(document, { command: "make it", leaveOut: ["/api/v0/peer/"] });
    expect(some).toContain('run "make it"');
    expect(some).toContain("  a: {");
    expect(some).not.toContain("  b: {");
  });
});
