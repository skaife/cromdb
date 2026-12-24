import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..", "..");
const STYLES = join(ROOT, "styles");
const SOURCE = join(ROOT, "src", "components");

const cssFiles = readdirSync(STYLES, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".css"));
const read = (path: string) => readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const base = read(join(STYLES, "base.css"));

/** Classes the components put on for an app's own styles, with nothing in base.css. */
const HOOKS = new Set([
  "crom-form--read",
  "crom-form--edit",
  "crom-field--read",
  "crom-field--edit",
  "crom-field--edited",
  "crom-field--saves-on-change",
  "crom-field--text",
  "crom-field--select",
  "crom-field--date",
  "crom-field--number",
  "crom-field--radio",
  "crom-field--combobox",
  "crom-field--checkbox-group",
  "crom-field--multi-select",
  "crom-field--tags",
  "crom-field--time",
  "crom-field--datetime",
  "crom-field--person",
  "crom-form--group",
  "crom-session-bar__person",
  "crom-session-bar__checking",
]);

describe("the styles", () => {
  it("use logical properties only, so right to left works", () => {
    const physical =
      /(^|[\s;{])(margin|padding|border|inset)-(left|right|top|bottom)\b|(^|[\s;{])(left|right|top|bottom|width|height|min-width|max-width|min-height|max-height)\s*:|border-(top|bottom)-(left|right)-radius|text-align\s*:\s*(left|right)|float\s*:\s*(left|right)|clear\s*:\s*(left|right)/m;
    expect(cssFiles.length).toBeGreaterThan(1);
    for (const file of cssFiles) {
      const found = physical.exec(read(join(STYLES, file)));
      expect(found?.[0] ?? null, file).toBeNull();
    }
  });

  it("style only crom- classes: nothing on the page's own elements", () => {
    for (const selector of base.matchAll(/(^|\})\s*([^{}@]+)\{/g)) {
      for (const part of (selector[2] ?? "").split(",")) {
        expect(part.trim(), part).toMatch(/^(textarea)?\.crom-[a-z_-]+/);
      }
    }
  });

  it("style every class the components use, but those left for apps", () => {
    const used = new Set<string>();
    for (const file of readdirSync(SOURCE)) {
      for (const match of readFileSync(join(SOURCE, file), "utf8").matchAll(/\bcrom-[a-z]+(?:-[a-z]+)*(?:__[a-z]+(?:-[a-z]+)*)?(?:--[a-z]+(?:-[a-z]+)*)?\b/g)) used.add(match[0]);
    }
    // Made from a name in the source: crom-field--${type}, crom-form--${mode}.
    const types = ["text", "textarea", "select", "date", "number", "checkbox", "radio", "combobox", "checkbox-group", "multi-select", "tags", "time", "datetime", "person"];
    for (const made of ["crom-form--read", "crom-form--edit", "crom-field--read", "crom-field--edit", ...types.map((type) => `crom-field--${type}`)]) used.add(made);
    const unstyled = [...used].filter((name) => !HOOKS.has(name) && !new RegExp(`\\.${name}(?![\\w-])`).test(base));
    expect(unstyled).toEqual([]);
  });

  it("are given every variable they use by the Clean theme, light and dark", () => {
    const usedVariables = new Set([...base.matchAll(/var\((--crom-[a-z0-9-]+)\)/g)].map((match) => match[1]));
    const theme = read(join(STYLES, "themes", "clean.css"));
    const [light, dark] = theme.split("@media (prefers-color-scheme: dark)");
    const set = (block: string | undefined) => new Set([...(block ?? "").matchAll(/(--crom-[a-z0-9-]+)\s*:/g)].map((match) => match[1]));
    const lightSet = set(light);
    const darkSet = set(dark);
    expect([...usedVariables].filter((name) => !lightSet.has(name))).toEqual([]);
    expect([...lightSet].filter((name) => name?.startsWith("--crom-color-") === true && !darkSet.has(name))).toEqual([]);
  });
});
