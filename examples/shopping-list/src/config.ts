// The CromDB server's address, when the app isn't served from it. In order:
//
// - VITE_CROMDB_SERVER, set when the app is built or run with Vite (see
//   vite.config.ts).
// - config.json beside the app (public/config.json, copied into the build):
//   { "server": "http://localhost:18080" }. One build can then be served
//   for different servers, as the try setup in docker/try does. The one in
//   public names none.
// - Neither: the page's own address, for an app served by the server or
//   through a proxy to it.

/** The server's address, or undefined for the page's own. */
export async function serverAddress(): Promise<string | undefined> {
  const built = import.meta.env.VITE_CROMDB_SERVER;
  if (built !== undefined && built !== "") return built;
  return await configured();
}

async function configured(): Promise<string | undefined> {
  try {
    const response = await fetch("/config.json", { headers: { accept: "application/json" }, cache: "no-store" });
    // A server with no such file may answer with the app's own page.
    if (!response.ok || !(response.headers.get("content-type") ?? "").includes("json")) return undefined;
    const config: unknown = await response.json();
    if (typeof config !== "object" || config === null || !("server" in config)) return undefined;
    const server = config.server;
    return typeof server === "string" && server !== "" ? server : undefined;
  } catch {
    return undefined;
  }
}
