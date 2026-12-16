import { describe, expect, it } from "vitest";
import { checkAllowedOrigins, isOriginList, originListProblem, MAX_ALLOWED_ORIGINS, originWarnings, parseAllowedOrigins, parseOrigin, siteOf } from "../src/auth/origins.js";
import { openToApps } from "../src/http/cors.js";
import { appsMayCall } from "../src/http/route.js";
import { ROUTES } from "../src/http/routes.js";

describe("an allowed origin", () => {
  it("is kept as a browser sends it in Origin", () => {
    expect(parseOrigin(" https://App.Example.org ")).toEqual({ ok: true, value: "https://app.example.org" });
    expect(parseOrigin("https://app.example.org/")).toEqual({ ok: true, value: "https://app.example.org" });
    expect(parseOrigin("https://app.example.org:443")).toEqual({ ok: true, value: "https://app.example.org" });
    expect(parseOrigin("http://localhost:5173")).toEqual({ ok: true, value: "http://localhost:5173" });
    expect(parseOrigin("http://[::1]:5173")).toEqual({ ok: true, value: "http://[::1]:5173" });
    expect(parseOrigin("https://bücher.example")).toEqual({ ok: true, value: "https://xn--bcher-kva.example" });
  });

  it("is never a pattern, a path, or anything but http and https", () => {
    for (const bad of [
      "*",
      "https://*.example.org",
      "null",
      "",
      "app.example.org",
      "https://app.example.org/app",
      "https://app.example.org/?x",
      "https://app.example.org#x",
      "https://user@app.example.org",
      "https://user:pw@app.example.org",
      "ftp://app.example.org",
      "file:///tmp",
      "https://app.example.org.",
    ]) {
      expect(parseOrigin(bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("the list", () => {
  it("is read from commas, spaces or lines, and empty text is an empty list", () => {
    expect(parseAllowedOrigins("https://a.example.org, https://b.example.org\nhttp://localhost:5173")).toEqual({
      ok: true,
      value: ["https://a.example.org", "https://b.example.org", "http://localhost:5173"],
    });
    expect(parseAllowedOrigins("  ")).toEqual({ ok: true, value: [] });
  });

  it("refuses repeats, however written, and more than the most", () => {
    expect(checkAllowedOrigins(["https://a.example.org", "HTTPS://A.example.org:443/"]).ok).toBe(false);
    const many = Array.from({ length: MAX_ALLOWED_ORIGINS + 1 }, (_, i) => `https://a${i}.example.org`);
    expect(checkAllowedOrigins(many.slice(0, MAX_ALLOWED_ORIGINS)).ok).toBe(true);
    expect(checkAllowedOrigins(many).ok).toBe(false);
  });

  it("as stored must already be in browser form", () => {
    expect(isOriginList([])).toBe(true);
    expect(isOriginList(["https://a.example.org"])).toBe(true);
    expect(isOriginList(["https://A.example.org"])).toBe(false);
    expect(isOriginList(["https://a.example.org", 5])).toBe(false);
    expect(isOriginList("https://a.example.org")).toBe(false);
    expect(isOriginList(["*"])).toBe(false);
  });
});

describe("a problem in the list", () => {
  it("names the entry it is about", () => {
    const server = "https://db.example.org";
    expect(originListProblem(["https://a.example.org", "https://b.example.org"], server)).toBeUndefined();
    expect(originListProblem(["https://a.example.org", "https://a.example.org/x"], server)?.index).toBe(1);
    expect(originListProblem(["https://a.example.org", "HTTPS://A.example.org"], server)).toEqual({ index: 1, problem: "allowedOrigins lists https://a.example.org twice" });
    expect(originListProblem(["https://db.example.org:443"], server)?.index).toBe(0);
    expect(originListProblem(["https://db.example.org:443"], server)?.problem).toContain("this server's own address");
    const many = Array.from({ length: MAX_ALLOWED_ORIGINS + 1 }, (_, i) => `https://a${i}.example.org`);
    expect(originListProblem(many, server)).toEqual({ problem: `allowedOrigins may list at most ${MAX_ALLOWED_ORIGINS} addresses` });
  });
});

describe("the site of an address", () => {
  it("is the scheme and the registrable domain, as browsers judge it", () => {
    expect(siteOf("https://app.home.example.org")).toBe("https://example.org");
    expect(siteOf("https://db.home.example.org:8443")).toBe("https://example.org");
    expect(siteOf("https://app.example.co.uk")).toBe("https://example.co.uk");
    expect(siteOf("https://a.github.io")).toBe("https://a.github.io");
    expect(siteOf("http://app.cromdb.localhost:5173")).toBe("http://cromdb.localhost");
    expect(siteOf("http://app.localhost")).toBe("http://app.localhost");
  });

  it("is the whole host for an IP address or a name with no suffix", () => {
    expect(siteOf("http://192.168.1.5:3000")).toBe("http://192.168.1.5");
    expect(siteOf("http://[::1]:3000")).toBe("http://::1");
    expect(siteOf("http://localhost:5173")).toBe("http://localhost");
  });
});

describe("the warnings", () => {
  const reasons = (publicUrl: string, origins: string[]) => originWarnings(publicUrl, origins).map((warning) => `${warning.origin} ${warning.reason}`);

  it("say nothing for an app on the same site and scheme", () => {
    expect(reasons("https://db.home.example.org", ["https://app.home.example.org", "https://example.org", "https://x.example.org:8443"])).toEqual([]);
    expect(reasons("http://localhost:8080", ["http://localhost:5173"])).toEqual([]);
    expect(reasons("http://192.168.1.5:8080", ["http://192.168.1.5:3000"])).toEqual(["http://192.168.1.5:3000 plainHttp"]);
  });

  it("name another site, and http next to https", () => {
    expect(reasons("https://db.home.example.org", ["https://shop.example.com", "http://app.home.example.org", "https://a.github.io"])).toEqual([
      "https://shop.example.com otherSite",
      "http://app.home.example.org plainHttp",
      "https://a.github.io otherSite",
    ]);
    expect(reasons("http://localhost:8080", ["https://app.example.org"])).toEqual(["https://app.example.org plainHttp"]);
    expect(reasons("https://192.168.1.5", ["https://192.168.1.6"])).toEqual(["https://192.168.1.6 otherSite"]);
  });

  it("say plainly why", () => {
    const [warning] = originWarnings("https://db.example.org", ["https://shop.example.com"]);
    expect(warning?.message).toContain("browsers don't send this server's cookie");
  });
});

describe("which routes apps may call", () => {
  const open = openToApps(ROUTES);

  it("the API's routes but the server-admin and peer ones, and logging out", () => {
    for (const route of ROUTES) {
      const peerPath = route.path.startsWith("/api/v0/peer/");
      const expected = route.auth !== "serverAdmin" && route.auth !== "peer" && !peerPath && (route.path.startsWith("/api/v0/") || route.operationId === "logout");
      expect(appsMayCall(route), `${route.method} ${route.path}`).toBe(expected);
    }
  });

  it("matched by method and path as Express matches them", () => {
    expect(open("GET", "/api/v0/me")).toBe(true);
    expect(open("HEAD", "/api/v0/me")).toBe(true);
    expect(open("GET", "/api/v0/databases")).toBe(true);
    expect(open("POST", "/api/v0/databases")).toBe(false);
    expect(open("PUT", "/api/v0/databases/abc/documents/def")).toBe(true);
    for (const path of ["/api/v0/server/settings", "/api/v0/server/settings/", "/API/V0/SERVER/SETTINGS", "/Api/v0/Server/Settings/"]) {
      expect(open("GET", path), path).toBe(false);
      expect(open("PUT", path), path).toBe(false);
    }
    expect(open("GET", "/api/v0/people/abc/details")).toBe(false);
    expect(open("GET", "/api/v0/people/abc")).toBe(true);
    expect(open("GET", "/api/v0/peer/hello")).toBe(false);
    expect(open("GET", "/API/V0/PEER/hello")).toBe(false);
    expect(open("GET", "/auth/login")).toBe(false);
    expect(open("GET", "/")).toBe(false);
    // A path no route answers: open, so the app can read the 404.
    expect(open("GET", "/api/v0/nothing-here")).toBe(true);
  });
});
