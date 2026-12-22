// The "Your first app" tutorial (docs/first-app.md) shows the very files its
// browser test runs (e2e/first-app): each code block marked with a file
// comment must be that file, character for character.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const page = readFileSync(join(root, "docs", "first-app.md"), "utf8");
const MARKED = /<!-- file: (\S+) -->\n```[a-z]*\n([\s\S]*?)```\n/g;
const blocks = [...page.matchAll(MARKED)].map((match) => ({ file: match[1] ?? "", code: match[2] ?? "" }));

describe("the first app tutorial", () => {
  it("shows main.ts and App.vue", () => {
    expect(blocks.map((block) => block.file)).toEqual(["e2e/first-app/src/main.ts", "e2e/first-app/src/App.vue"]);
  });

  it.each(blocks)("shows $file as it is", ({ file, code }) => {
    expect(code).toBe(readFileSync(join(root, file), "utf8"));
  });
});
