// @vitest-environment jsdom
// What needs a page: the default address, signing in and out.

import { afterEach, describe, expect, it, vi } from "vitest";
import { createClient } from "../src/index.js";

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
  document.body.innerHTML = "";
});

describe("in a page", () => {
  it("talks to the page's own origin by default", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ serverName: "Main" }), { status: 200 }));
    await createClient({ fetch }).getServerName();
    expect(fetch).toHaveBeenCalledWith(`${window.location.origin}/api/v0/server/about`, expect.objectContaining({ credentials: "same-origin" }));
  });

  it("signs in and comes back to the current page, or the path given", () => {
    window.history.replaceState(null, "", "/orders/42?tab=lines#total");
    const client = createClient();
    expect(client.loginUrl()).toBe(`${window.location.origin}/auth/login?returnTo=%2Forders%2F42%3Ftab%3Dlines%23total`);
    expect(client.loginUrl("/home")).toBe(`${window.location.origin}/auth/login?returnTo=%2Fhome`);
  });

  it("leaves the page to sign in", () => {
    const assign = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, origin: "https://cromdb.example", pathname: "/a", search: "", hash: "", assign });
    createClient().login();
    expect(assign).toHaveBeenCalledWith("https://cromdb.example/auth/login?returnTo=%2Fa");
  });

  it("signs out with a form the page posts, not a fetch", () => {
    const submit = vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(() => undefined);
    const fetch = vi.fn();
    createClient({ baseUrl: "https://cromdb.example", fetch }).logout();
    const form = document.querySelector("form");
    expect(form?.method).toBe("post");
    expect(form?.action).toBe("https://cromdb.example/auth/logout");
    expect(submit).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
  });
});
