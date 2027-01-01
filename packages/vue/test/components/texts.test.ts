import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { h } from "vue";
import { CromPersonName, CromSessionBar, englishTexts } from "../../src/components/index.js";
import { formatText, placeholders, templates, type TextKey } from "../../src/components/texts.js";
import { FakeServer } from "../fake-server.js";
import { show, unmountShown } from "./helpers.js";

afterEach(() => unmountShown());

const SOURCE = join(import.meta.dirname, "..", "..", "src", "components");
const KEYS = Object.keys(englishTexts) as TextKey[];

/** Every call of a texts function in the components' source: its key, the params it passes, and whether the form fills in {thing}. */
function calls(): { file: string; key: string; params: string[]; thing: boolean }[] {
  const found = [];
  for (const file of readdirSync(SOURCE).filter((name) => /\.(ts|vue)$/.test(name))) {
    const text = readFileSync(join(SOURCE, file), "utf8");
    for (const match of text.matchAll(/\b((?:[\w.]+\.)?texts)\(\s*"([\w.]+)"\s*(?:,\s*\{([^}]*)\})?/g)) {
      const params = (match[3] ?? "").split(",").map((part) => part.trim().split(/[\s:]/)[0] ?? "").filter((name) => name !== "");
      // The form's texts (form.texts, field.texts, view.texts, doc.texts, and form.ts's own, which others.ts is given) fill in {thing}, as do a list's, a table's and the resolver's, and errors.ts is only given those.
      const thing = ["form.texts", "field.texts", "view.texts", "doc.texts", "list.texts", "table.texts", "resolver.texts"].includes(match[1] ?? "") || ((file === "form.ts" || file === "others.ts" || file === "errors.ts") && match[1] === "texts");
      found.push({ file, key: match[2] as string, params, thing });
    }
  }
  return found;
}

describe("the texts", () => {
  it("are each used in the components, and every text used is in the list", () => {
    const used = new Set(calls().map((call) => call.key));
    expect([...used].filter((key) => !KEYS.includes(key as TextKey))).toEqual([]);
    expect(KEYS.filter((key) => !used.has(key))).toEqual([]);
  });

  it("get a value for every placeholder wherever they are used", () => {
    const missing = [];
    for (const call of calls()) {
      const given = new Set([...call.params, ...(call.thing ? ["thing"] : [])]);
      for (const template of templates(englishTexts[call.key as TextKey])) {
        for (const name of placeholders(template)) if (!given.has(name)) missing.push(`${call.file}: ${call.key} {${name}}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("use no third-person pronouns", () => {
    for (const key of KEYS) {
      for (const template of templates(englishTexts[key])) expect(template).not.toMatch(/\b(he|she|they|him|her|his|hers|them|their)\b/i);
    }
  });

  it("fill every placeholder with its value as it is, and leave none", async () => {
    const value = fc.string({ maxLength: 12 }).filter((text) => !/[{}]/.test(text));
    await fc.assert(
      fc.property(fc.constantFrom(...KEYS), fc.dictionary(fc.constantFrom<string>("thing", "name", "creator", "saver", "when", "value"), value), (key, params) => {
        const text = englishTexts[key];
        const needed = templates(text).flatMap(placeholders);
        const all: Record<string, string> = { thing: "task", name: "Ana", creator: "Ana", saver: "Bob", when: "today", names: "Bob and Carol", value: "x", label: "Groceries", page: "2", n: "2", count: "3", ...params };
        const out = formatText(text, all, "en-US");
        expect(out).not.toMatch(/\{[A-Za-z]\w*\}/);
        for (const name of needed) expect(out).toContain(all[name]);
      }),
    );
  });

  it("put braces in a value in as they are, not as placeholders", () => {
    expect(formatText("{a} and {b}", { a: "{b}", b: "B" }, "en")).toBe("{b} and B");
  });

  it("choose a plural by count, in the locale's rules: Russian", () => {
    // A test-only Russian text: Russian has one, few, many and other.
    const items = { one: "{count} предмет", few: "{count} предмета", many: "{count} предметов", other: "{count} предмета" };
    const counts = [1, 2, 5, 11, 21, 22, 25];
    expect(counts.map((count) => formatText(items, { count }, "ru"))).toEqual([
      "1 предмет",
      "2 предмета",
      "5 предметов",
      "11 предметов",
      "21 предмет",
      "22 предмета",
      "25 предметов",
    ]);
    expect(formatText(items, { count: 1.5 }, "ru")).toBe("1,5 предмета");
    expect(formatText({ one: "one item", other: "{count} items" }, { count: 1000 }, "en-US")).toBe("1,000 items");
  });

  it("come from the component's texts, then the app's texts, then translate(), then English", async () => {
    const translate = (key: string, _params: unknown, english: string) => (key === "person.unknown" || key === "session.signIn" ? `[${english}]` : undefined);
    const server = new FakeServer();
    server.person = null;
    const { root } = await show(
      () => [
        h(CromPersonName, { id: "nobody", texts: { "person.unknown": "Not known" } }),
        h(CromPersonName, { id: "nobody" }),
        h(CromSessionBar, { appName: "Tasks" }),
      ],
      { server, plugin: { texts: { "person.unknown": "Unknown person" }, translate } },
    );
    const names = [...root.querySelectorAll(".crom-person-name")].map((name) => name.textContent);
    expect(names).toEqual(["Not known", "Unknown person"]);
    expect(root.querySelector(".crom-session-bar button")?.textContent).toBe("[Sign in]");
  });
});
