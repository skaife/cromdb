/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** The CromDB server's address, for an app on another address of the same site. Unset: the page's own. */
  readonly VITE_CROMDB_SERVER?: string;
}
