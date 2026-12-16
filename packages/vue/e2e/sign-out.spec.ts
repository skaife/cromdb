// Signing out of an app served beside the server, back to the page it was
// on: through the login service's logout and /auth/logged-out. A plain
// sign-out still ends at the server's home page.

import { expect, test } from "@playwright/test";
import { addressBook, signIn, unique } from "./helpers.ts";

test("signs out back to the page, by /auth/logged-out", async ({ page }, info) => {
  await signIn(page, "ada");
  const db = await addressBook(page, unique(info, "Sign out"));
  await page.goto(`/${encodeURIComponent(db)}`);
  const visited: string[] = [];
  page.on("request", (request) => visited.push(new URL(request.url()).pathname));
  await page.getByRole("button", { name: "Sign out and come back" }).click();
  await expect(page).toHaveURL((url) => url.pathname === `/${encodeURIComponent(db)}`);
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  expect(visited).toContain("/auth/logged-out");
});

test("a plain sign-out ends at the server's home page", async ({ page }) => {
  await signIn(page, "ada");
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/" && url.search === "");
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
});
