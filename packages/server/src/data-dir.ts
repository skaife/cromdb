// The server's data directory: /data in the container, --data outside it.

import { chmodSync, closeSync, fsyncSync, openSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

export interface DataPaths {
  readonly root: string;
  /** The server database: identity, settings, secrets, the database registry. */
  readonly serverDb: string;
  /** The directory of people. */
  readonly directory: string;
  /** One file per database the server serves; the server database lists which file holds which database. */
  readonly databases: string;
  /** Where each database's file was when last looked at (bookmarks.ts): apart from the files, so one put back shows. */
  readonly bookmarks: string;
}

export function dataPaths(dataDir: string): DataPaths {
  const root = resolve(dataDir);
  return {
    root,
    serverDb: join(root, "server.cromdb"),
    directory: join(root, "directory.cromdb"),
    databases: join(root, "databases"),
    bookmarks: join(root, "bookmarks"),
  };
}

/**
 * Only the owner may read the data directory and the files that hold
 * secrets. Windows has no POSIX modes; there the directory's own access
 * control applies.
 */
export function restrict(path: string, mode: 0o700 | 0o600): void {
  if (process.platform !== "win32") {
    chmodSync(path, mode);
  }
}

/**
 * Waits until what was written to a file, or the names in a folder, are on
 * the disk, so a power cut can't take them back. For files written here:
 * SQLite does this itself for a database it has open. Windows can't open a
 * folder for this, and NTFS keeps its names in a journal of its own.
 */
export function flush(path: string): void {
  const folder = statSync(path).isDirectory();
  if (folder && process.platform === "win32") return;
  const fd = openSync(path, folder ? "r" : "r+");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
