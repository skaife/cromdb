import { afterEach, describe, expect, it } from "vitest";
import { h } from "vue";
import { CromPersonName, CromSessionBar } from "../../src/components/index.js";
import { FakeServer } from "../fake-server.js";
import { find, hasButton, show, unmountShown } from "./helpers.js";

afterEach(() => unmountShown());

describe("CromSessionBar", () => {
  it("shows the app's name, the person signed in and Sign out", async () => {
    const { root } = await show(() => h(CromSessionBar, { appName: "Family Tasks" }));
    expect(find(root, ".crom-session-bar__brand").textContent).toBe("Family Tasks");
    expect(find(root, ".crom-session-bar__person").textContent).toBe("Alice");
    expect(hasButton(root, "Sign out")).toBe(true);
  });

  it("offers Sign in to someone not signed in", async () => {
    const server = new FakeServer();
    server.person = null;
    const { root } = await show(() => h(CromSessionBar, { appName: "Family Tasks" }), { server });
    expect(hasButton(root, "Sign in")).toBe(true);
    expect(hasButton(root, "Sign out")).toBe(false);
  });

  it("says when the app is on a site the server can't serve, and offers no sign in", async () => {
    const server = new FakeServer();
    server.interruptions.push({ status: 401, json: { error: { code: "CROSS_SITE", message: "cross site" } }, path: "/api/v0/me" });
    const { root } = await show(() => h(CromSessionBar, { appName: "Family Tasks" }), { server });
    expect(find(root, ".crom-session-bar__problem").textContent).toBe("This app can't reach CromDB from where it is served.");
    expect(root.querySelectorAll(".crom-session-bar button")).toHaveLength(0);
  });

  it("takes the brand and more from its slots", async () => {
    const { root } = await show(() => h(CromSessionBar, null, { brand: () => h("img", { alt: "Logo" }), extra: () => h("a", { href: "/help" }, "Help") }));
    expect(find(root, ".crom-session-bar__brand img").getAttribute("alt")).toBe("Logo");
    expect(find(root, ".crom-session-bar__extra a").textContent).toBe("Help");
  });
});

describe("CromPersonName", () => {
  it("shows the person's name, then the fallback, then someone not known yet", async () => {
    const server = new FakeServer();
    server.people.set("bob", "Bob Baker");
    const { root } = await show(
      () => [h(CromPersonName, { id: "bob" }), h(CromPersonName, { id: "carol", fallback: "Carol C." }), h(CromPersonName, { id: "carol" })],
      { server },
    );
    expect([...root.querySelectorAll(".crom-person-name")].map((name) => name.textContent)).toEqual(["Bob Baker", "Carol C.", "Someone not known yet"]);
  });
});
