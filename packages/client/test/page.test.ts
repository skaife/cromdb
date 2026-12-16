// @vitest-environment jsdom
// What needs a page: the default address, signing in and out, from the
// server's own origin and from another.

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
    createClient({ fetch }).logout();
    const form = document.querySelector("form");
    expect(form?.method).toBe("post");
    expect(form?.action).toBe(`${window.location.origin}/auth/logout`);
    expect(submit).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("in a page on another origin than the server", () => {
  const SERVER = "https://db.cromdb.example";

  function cookieSent(baseUrl: string): Promise<RequestCredentials | undefined> {
    let credentials: RequestCredentials | undefined;
    const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      credentials = init?.credentials;
      return new Response(JSON.stringify({ serverName: "Main" }), { status: 200 });
    });
    return createClient({ baseUrl, fetch }).getServerName().then(() => credentials);
  }

  it("sends the cookie with every call when the server's origin isn't the page's, and to the same origin only when it is", async () => {
    const here = new URL(window.location.origin);
    const otherPort = new URL(here.href);
    otherPort.port = String(Number(here.port || "80") + 1);
    expect(await cookieSent(SERVER)).toBe("include");
    expect(await cookieSent(otherPort.origin)).toBe("include");
    expect(await cookieSent(`${here.origin}/`)).toBe("same-origin");
    expect(await cookieSent(`${here.origin}/cromdb`)).toBe("same-origin");
    expect(await cookieSent("/cromdb")).toBe("same-origin");
  });

  it("signs in and comes back to the full address of the current page, or of the path given", () => {
    window.history.replaceState(null, "", "/orders/42?tab=lines#total");
    const client = createClient({ baseUrl: SERVER });
    const back = (url: string) => new URL(url).searchParams.get("returnTo");
    expect(client.loginUrl().startsWith(`${SERVER}/auth/login?returnTo=`)).toBe(true);
    expect(back(client.loginUrl())).toBe(`${window.location.origin}/orders/42?tab=lines#total`);
    expect(back(client.loginUrl("/home"))).toBe(`${window.location.origin}/home`);
    expect(back(client.loginUrl("lines"))).toBe(`${window.location.origin}/orders/lines`);
    expect(back(client.loginUrl("https://app.cromdb.example/x"))).toBe("https://app.cromdb.example/x");
  });

  it("leaves the page to sign in, to come back to it", () => {
    const assign = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, origin: "https://app.cromdb.example", href: "https://app.cromdb.example/a?b=1", assign });
    createClient({ baseUrl: SERVER }).login();
    expect(assign).toHaveBeenCalledWith(`${SERVER}/auth/login?returnTo=${encodeURIComponent("https://app.cromdb.example/a?b=1")}`);
  });

  it("signs out with a form whose address carries the full address to come back to", () => {
    const submit = vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(() => undefined);
    window.history.replaceState(null, "", "/orders/42");
    const client = createClient({ baseUrl: SERVER });
    client.logout();
    client.logout("/bye");
    const actions = [...document.querySelectorAll("form")].map((form) => form.action);
    expect(actions).toEqual([
      `${SERVER}/auth/logout?returnTo=${encodeURIComponent(`${window.location.origin}/orders/42`)}`,
      `${SERVER}/auth/logout?returnTo=${encodeURIComponent(`${window.location.origin}/bye`)}`,
    ]);
    expect(submit).toHaveBeenCalledTimes(2);
  });

  it("on the server's own origin, sends returnTo only when it is given", () => {
    vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(() => undefined);
    const client = createClient();
    client.logout("/orders/?view=all");
    client.logout();
    expect([...document.querySelectorAll("form")].map((form) => form.action)).toEqual([
      `${window.location.origin}/auth/logout?returnTo=${encodeURIComponent("/orders/?view=all")}`,
      `${window.location.origin}/auth/logout`,
    ]);
  });
});
