// The themes in real browsers: the task form in Compact and in High
// contrast, light and dark, and the test app's page styled by
// starter-page.css. Each checked by axe (WCAG 2.1 A and AA; High contrast
// is held to 7:1 by the unit tests).

import { expect, test } from "@playwright/test";
import { ada, checkScreen, taskIn } from "./screens.ts";

for (const theme of ["compact", "high-contrast"] as const) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`the task form in the ${theme} theme, ${colorScheme}`, async ({ browser }, info) => {
      const { context, page, problems } = await ada(browser, { colorScheme });
      const { path } = await taskIn(page, info);
      await page.goto(`${path}?theme=${theme}`);
      await page.getByRole("button", { name: "Edit" }).click();
      const title = page.getByLabel("Title");
      await expect(title).toHaveValue("Paint the porch");
      const style = await title.evaluate((element) => {
        const computed = getComputedStyle(element);
        return { height: element.getBoundingClientRect().height, border: computed.borderTopWidth, scheme: getComputedStyle(document.documentElement).getPropertyValue("--crom-color-scheme").trim() };
      });
      expect(style.scheme).toBe(colorScheme);
      if (theme === "compact") expect(style.height).toBe(32);
      else expect(style.height).toBeGreaterThanOrEqual(44);
      if (theme === "high-contrast") {
        // A border on a quiet control too: Save, disabled with nothing to save yet.
        const save = await page.getByRole("button", { name: "Save" }).evaluate((element) => getComputedStyle(element).borderTopColor);
        const background = await page.getByRole("button", { name: "Save" }).evaluate((element) => getComputedStyle(element).backgroundColor);
        expect(save).not.toBe(background);
      }
      await checkScreen(page, info, `theme-${theme}-${colorScheme}`, problems);
      await context.close();
    });
  }
}

test("the page styled by starter-page.css", async ({ browser }, info) => {
  const { context, page, problems } = await ada(browser);
  const { path } = await taskIn(page, info);
  await page.goto(`${path}?starter`);
  await expect(page.getByRole("heading", { name: "Paint the porch" })).toBeVisible();
  const body = await page.evaluate(() => {
    const style = getComputedStyle(document.body);
    const content = document.querySelector(".crom-page-content");
    return { font: style.fontFamily, margin: style.marginTop, width: content === null ? 0 : content.getBoundingClientRect().width };
  });
  expect(body.font).toContain("Inter");
  expect(body.margin).toBe("0px");
  // 48rem at most.
  expect(body.width).toBeLessThanOrEqual(768);
  await checkScreen(page, info, "starter", problems);
  await context.close();
});
