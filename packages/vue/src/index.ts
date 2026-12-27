// @cromdb/vue: Vue 3 composables on @cromdb/client.

export { createCromDB, useCromDBClient, type CromDBOptions, type CromText, type CromTextParams } from "./plugin.js";
export { useSession, type Session } from "./session.js";
export { useDatabases, type Databases } from "./databases.js";
export { ASK_AGAIN_SECONDS, ASK_AGAIN_TIMES, usePersonName, type PersonName } from "./names.js";
export { useFind, type FindListOptions, type FoundDocuments } from "./find.js";
export { useConflict, type DocumentConflict } from "./conflict.js";
export type { ComposableError } from "./util.js";
export {
  useDocument,
  useNewDocument,
  type DocumentOptions,
  type EditedDocument,
  type NewDocument,
  type NewDocumentOptions,
  type AlreadyMade,
  type Stale,
} from "./document.js";
export type { Field, FieldChange, FieldOf, Presence, Snapshot } from "./fields.js";
