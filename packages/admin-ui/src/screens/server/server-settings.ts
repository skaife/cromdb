// The server settings form: from the settings as saved to the fields on the
// page and back. HTTPS is one choice on the page for two settings: tls (the
// server serves HTTPS with these files) and trustProxy (a reverse proxy in
// front says who the client is and whether it used HTTPS).

import type { Schemas } from "../../api/schema.ts";

export type ServerSettings = Schemas["ServerSettings"];
export type SettingsView = Schemas["ServerSettingsView"];
export type SettingKey = keyof ServerSettings;

export type Https = "server" | "proxy" | "off";

export interface Form {
  readonly serverName: string;
  readonly publicUrl: string;
  readonly listen: string;
  readonly https: Https;
  readonly certFile: string;
  readonly keyFile: string;
  readonly oidcIssuer: string;
  readonly oidcClientId: string;
  readonly sessionIdleMinutes: string;
  readonly sessionMaxDays: string;
  readonly maintenanceHour: string;
  /** Empty: the server's own time zone. */
  readonly maintenanceTimeZone: string;
  readonly serverDbPurgeAfterDays: string;
  readonly backupKeep: string;
  readonly syncIntervalSeconds: string;
  readonly updateCheck: boolean;
  /** The apps on other addresses, one per row as typed; empty rows are left out when saving. */
  readonly allowedOrigins: readonly string[];
}

export type FieldName = keyof Form;

/** The most addresses allowedOrigins may list (the server's limit). */
export const MAX_ALLOWED_ORIGINS = 50;

export function httpsOf(settings: Pick<ServerSettings, "tls" | "trustProxy">): Https {
  if (settings.tls !== null) return "server";
  return settings.trustProxy ? "proxy" : "off";
}

export function formOf(settings: ServerSettings): Form {
  return {
    serverName: settings.serverName,
    publicUrl: settings.publicUrl,
    listen: settings.listen,
    https: httpsOf(settings),
    certFile: settings.tls?.certFile ?? "",
    keyFile: settings.tls?.keyFile ?? "",
    oidcIssuer: settings.oidcIssuer,
    oidcClientId: settings.oidcClientId,
    sessionIdleMinutes: String(settings.sessionIdleMinutes),
    sessionMaxDays: String(settings.sessionMaxDays),
    maintenanceHour: String(settings.maintenanceHour),
    maintenanceTimeZone: settings.maintenanceTimeZone ?? "",
    serverDbPurgeAfterDays: String(settings.serverDbPurgeAfterDays),
    backupKeep: String(settings.backupKeep),
    syncIntervalSeconds: String(settings.syncIntervalSeconds),
    updateCheck: settings.updateCheck,
    allowedOrigins: [...settings.allowedOrigins],
  };
}

/** A whole number as typed, or NaN, which the server refuses with its own message. */
function whole(text: string): number {
  return /^\s*\d+\s*$/.test(text) ? Number(text) : Number.NaN;
}

/**
 * The settings to save. A server that serves HTTPS itself keeps the
 * trustProxy it had (a proxy may still be in front of it); the other two
 * choices set it.
 */
export function settingsOf(form: Form, saved: ServerSettings): ServerSettings {
  return {
    serverName: form.serverName,
    publicUrl: form.publicUrl.trim(),
    listen: form.listen.trim(),
    tls: form.https === "server" ? { certFile: form.certFile.trim(), keyFile: form.keyFile.trim() } : null,
    trustProxy: form.https === "server" ? saved.tls !== null && saved.trustProxy : form.https === "proxy",
    oidcIssuer: form.oidcIssuer.trim(),
    oidcClientId: form.oidcClientId.trim(),
    sessionIdleMinutes: whole(form.sessionIdleMinutes),
    sessionMaxDays: whole(form.sessionMaxDays),
    maintenanceHour: whole(form.maintenanceHour),
    maintenanceTimeZone: form.maintenanceTimeZone.trim() === "" ? null : form.maintenanceTimeZone.trim(),
    serverDbPurgeAfterDays: whole(form.serverDbPurgeAfterDays),
    updateCheck: form.updateCheck,
    backupKeep: whole(form.backupKeep),
    syncIntervalSeconds: whole(form.syncIntervalSeconds),
    allowedOrigins: savedOrigins(form.allowedOrigins),
  };
}

/** Numbers the page can tell are wrong before asking the server: each field's problem. */
export function formProblems(form: Form): ReadonlyMap<FieldName, string> {
  const problems = new Map<FieldName, string>();
  const range = (field: FieldName, text: string, min: number, max: number) => {
    const value = whole(text);
    if (!(value >= min && value <= max)) problems.set(field, `Give a whole number from ${min} to ${max}.`);
  };
  range("sessionIdleMinutes", form.sessionIdleMinutes, 5, 43_200);
  range("sessionMaxDays", form.sessionMaxDays, 1, 365);
  range("serverDbPurgeAfterDays", form.serverDbPurgeAfterDays, 1, 3650);
  range("backupKeep", form.backupKeep, 1, 365);
  range("syncIntervalSeconds", form.syncIntervalSeconds, 10, 3600);
  if (form.serverName.trim() === "") problems.set("serverName", "Give the server a name.");
  if (form.https === "server") {
    if (form.certFile.trim() === "") problems.set("certFile", "Give the certificate file's path on the server.");
    if (form.keyFile.trim() === "") problems.set("keyFile", "Give the key file's path on the server.");
  }
  return problems;
}

/** The rows to save: trimmed, empty ones left out. */
export function savedOrigins(rows: readonly string[]): string[] {
  return rows.map((row) => row.trim()).filter((row) => row !== "");
}

/**
 * The row a refusal of allowedOrigins is about, from its details.path
 * (/allowedOrigins/2 is the third address saved, which is the third
 * non-empty row); undefined when it is about the list as a whole.
 */
export function originRowOfPath(path: unknown, rows: readonly string[]): number | undefined {
  const match = typeof path === "string" ? /^\/allowedOrigins\/(\d+)$/.exec(path) : null;
  if (match?.[1] === undefined) return undefined;
  let entry = Number(match[1]);
  for (const [row, text] of rows.entries()) {
    if (text.trim() === "") continue;
    if (entry === 0) return row;
    entry -= 1;
  }
  return undefined;
}

/** A refusal of allowedOrigins in the page's words: the server's, without the setting's name. */
export function originProblemText(message: string): string {
  const twice = /^allowedOrigins lists (\S+) twice$/.exec(message);
  if (twice !== null) return `${twice[1]} is in the list already.`;
  if (/this server's own address/.test(message)) return "This is this server's own address, which is always allowed. Leave it out.";
  if (/^allowedOrigins may list at most/.test(message)) return `At most ${MAX_ALLOWED_ORIGINS} addresses can be listed.`;
  const rest = message.replace(/^allowedOrigins: /, "");
  return /[.!?]$/.test(rest) ? rest : `${rest}.`;
}

/** The field a server refusal is about, from its details.path. */
export function fieldOfPath(path: unknown): FieldName | undefined {
  switch (path) {
    case "/serverName":
    case "/publicUrl":
    case "/listen":
    case "/oidcIssuer":
    case "/oidcClientId":
    case "/sessionIdleMinutes":
    case "/sessionMaxDays":
    case "/maintenanceHour":
    case "/maintenanceTimeZone":
    case "/serverDbPurgeAfterDays":
    case "/backupKeep":
    case "/syncIntervalSeconds":
    case "/updateCheck":
    case "/allowedOrigins":
      return path.slice(1) as FieldName;
    case "/tls":
    case "/tls/certFile":
      return "certFile";
    case "/tls/keyFile":
      return "keyFile";
    case "/trustProxy":
      return "https";
    default:
      return typeof path === "string" && path.startsWith("/allowedOrigins/") ? "allowedOrigins" : undefined;
  }
}

/** The settings each field sets, to tag it "restart" and to tell when it waits for one. */
export const FIELD_SETTINGS: Readonly<Record<FieldName, readonly SettingKey[]>> = {
  serverName: ["serverName"],
  publicUrl: ["publicUrl"],
  listen: ["listen"],
  https: ["tls", "trustProxy"],
  certFile: ["tls"],
  keyFile: ["tls"],
  oidcIssuer: ["oidcIssuer"],
  oidcClientId: ["oidcClientId"],
  sessionIdleMinutes: ["sessionIdleMinutes"],
  sessionMaxDays: ["sessionMaxDays"],
  maintenanceHour: ["maintenanceHour"],
  maintenanceTimeZone: ["maintenanceTimeZone"],
  serverDbPurgeAfterDays: ["serverDbPurgeAfterDays"],
  backupKeep: ["backupKeep"],
  syncIntervalSeconds: ["syncIntervalSeconds"],
  updateCheck: ["updateCheck"],
  allowedOrigins: ["allowedOrigins"],
};

/**
 * The settings saved but not yet in effect: they wait for a restart. Not
 * listen when the server was started with --listen: a restart starts it
 * the same way, so the setting would wait forever.
 */
export function waitingForRestart(view: Pick<SettingsView, "saved" | "running"> & Partial<Pick<SettingsView, "listenFixed">>): readonly SettingKey[] {
  const fixed = view.listenFixed !== undefined && view.listenFixed !== null;
  return (Object.keys(view.saved) as SettingKey[]).filter((key) => !(fixed && key === "listen") && JSON.stringify(view.saved[key]) !== JSON.stringify(view.running[key]));
}

/** Whether anything waits for a restart: a setting, or a client secret replaced since the server started. */
export function anythingWaiting(view: Pick<SettingsView, "saved" | "running" | "clientSecretWaiting"> & Partial<Pick<SettingsView, "listenFixed">>): boolean {
  return view.clientSecretWaiting || waitingForRestart(view).length > 0;
}

/** A setting as people read it, for "running now: …". */
export function shownValue(settings: ServerSettings, key: SettingKey): string {
  switch (key) {
    case "tls":
      return settings.tls === null ? "no HTTPS of its own" : `${settings.tls.certFile} and ${settings.tls.keyFile}`;
    case "trustProxy":
      return settings.trustProxy ? "trusts a reverse proxy in front" : "no reverse proxy trusted";
    case "maintenanceTimeZone":
      return settings.maintenanceTimeZone ?? "the server's own time zone";
    case "updateCheck":
      return settings.updateCheck ? "on" : "off";
    default:
      return String(settings[key]);
  }
}

/** "03:00" for 3. */
export function hourLabel(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}
