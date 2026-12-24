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
  "crom-list--children",
  "crom-table__row--conflict",
  "crom-table__sort-mark",
  "crom-resolver__row",
  "crom-list__group-header",
  "crom-list__title",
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

  const THEMES = readdirSync(join(STYLES, "themes")).filter((name) => name.endsWith(".css"));
  const starter = read(join(STYLES, "starter-page.css"));
  const usedVariables = new Set([...`${base}${starter}`.matchAll(/var\((--crom-[a-z0-9-]+)\)/g)].map((match) => match[1] as string));
  /** A theme's variables: light (outside the dark block) and dark, by name. */
  function themeValues(file: string): { light: Map<string, string>; dark: Map<string, string> } {
    const [light, dark] = read(join(STYLES, "themes", file)).split("@media (prefers-color-scheme: dark)");
    const values = (block: string | undefined) => new Map([...(block ?? "").matchAll(/(--crom-[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((match) => [match[1] as string, (match[2] as string).trim()]));
    return { light: values(light), dark: values(dark) };
  }

  it("are the Clean, Compact and High contrast themes", () => {
    expect(THEMES.sort()).toEqual(["clean.css", "compact.css", "high-contrast.css"]);
  });

  it.each(THEMES)("are given every variable they use by %s, light, and every color dark too", (file) => {
    const { light, dark } = themeValues(file);
    expect([...usedVariables].filter((name) => !light.has(name))).toEqual([]);
    expect([...light.keys()].filter((name) => !usedVariables.has(name))).toEqual([]);
    expect([...light.keys()].filter((name) => name.startsWith("--crom-color-") && !dark.has(name))).toEqual([]);
    expect([...dark.keys()].filter((name) => !name.startsWith("--crom-color-"))).toEqual([]);
  });

  it("set the same variables in every theme", () => {
    const names = THEMES.map((file) => [...themeValues(file).light.keys()].sort());
    for (const list of names) expect(list).toEqual(names[0]);
  });

  it("make Compact's controls 32 px high, with Clean's colors", () => {
    const clean = themeValues("clean.css");
    const compact = themeValues("compact.css");
    expect(compact.light.get("--crom-control-height")).toBe("32px");
    for (const scheme of ["light", "dark"] as const) {
      for (const [name, value] of clean[scheme]) if (name.startsWith("--crom-color-")) expect(compact[scheme].get(name), `${scheme} ${name}`).toBe(value);
    }
  });

  /** WCAG's contrast ratio of two #rrggbb colors. */
  function contrast(a: string, b: string): number {
    const luminance = (hex: string) => {
      const [r, g, bl] = [1, 3, 5].map((at) => {
        const channel = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
        return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      }) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
    };
    const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m) as [number, number];
    return (x + 0.05) / (y + 0.05);
  }

  it("give High contrast text 7:1 or more against what it is on, light and dark", () => {
    const pairs = [
      ["text", "page"],
      ["text", "surface"],
      ["text", "input"],
      ["text", "hover"],
      ["text-muted", "surface"],
      ["text-muted", "page"],
      ["accent", "surface"],
      ["accent-hover", "surface"],
      ["on-accent", "accent"],
      ["on-accent", "accent-hover"],
      ["warning-text", "warning-bg"],
      ["danger-text", "danger-bg"],
      ["on-danger", "danger-text"],
      ["info-text", "info-bg"],
      ["disabled-text", "disabled-bg"],
      ["text", "info-bg"],
      ["text", "warning-bg"],
    ];
    const { light, dark } = themeValues("high-contrast.css");
    for (const [scheme, values] of [["light", light], ["dark", new Map([...light, ...dark])]] as const) {
      for (const [front, back] of pairs) {
        const a = values.get(`--crom-color-${front}`) ?? "";
        const b = values.get(`--crom-color-${back}`) ?? "";
        expect(contrast(a, b), `${scheme}: ${front} on ${back} (${a} on ${b})`).toBeGreaterThanOrEqual(7);
      }
      // Every control has a border: the quiet ones too.
      expect(values.get("--crom-color-quiet-border"), scheme).toBe("currentColor");
      expect(contrast(values.get("--crom-color-input-border") ?? "", values.get("--crom-color-surface") ?? ""), scheme).toBeGreaterThanOrEqual(7);
    }
  });

  it("leave the page alone in base.css and the themes: only starter-page.css styles its elements, at no weight", () => {
    for (const selector of starter.matchAll(/(^|\})\s*([^{}@]+)\{/g)) {
      // Commas inside :where() don't part selectors.
      for (const part of (selector[2] ?? "").split(/,(?![^(]*\))/)) if (part.trim() !== "") expect(part.trim(), part).toMatch(/^:where\(/);
    }
  });
});
