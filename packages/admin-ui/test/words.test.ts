// @vitest-environment node
// The words this project uses (see the server's README, "Words"): a replica
// is a database in one location, and a copy is a different database. So a
// replica, a backup or an old file is never called a copy in the pages.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const SRC = join(import.meta.dirname, "../src");

/** Where the word is right: copying something by hand, and a field of the API. */
const ALLOWED = [/ to copy\b/g, /Couldn't copy here; select the ID and copy it/g, /\bCopy the sets somewhere else\b/g, /^\s*Copy$/g, /\.copies\b/g, /\["copies"\]/g];

/** The lines with "copy" or "copies" where it isn't. */
function wrong(text: string): string[] {
  return text.split(/\r?\n/).filter((line) => /\bcop(y|ies)\b/i.test(ALLOWED.reduce((left, allowed) => left.replace(allowed, ""), line)));
}

it("calls no replica, backup or old file a copy", () => {
  const files = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((file) => /\.tsx?$/.test(file) && !file.endsWith("schema.ts"));
  expect(files.length).toBeGreaterThan(30);
  expect(files.flatMap((file) => wrong(readFileSync(join(SRC, file), "utf8")).map((line) => `${file}: ${line.trim()}`))).toEqual([]);
});

it("notices one that does", () => {
  expect(wrong("Synced with this copy\nyour edits are kept on screen to copy")).toEqual(["Synced with this copy"]);
});
