// @cromdb/client: talks to a CromDB Server over its HTTP API.

export {
  createClient,
  type CallOptions,
  type ClientOptions,
  type Conflict,
  type ConflictVersion,
  type CromDBClient,
  type Database,
  type DatabaseAccess,
  type DocumentAccess,
  type DocumentInput,
  type DocumentPage,
  type FindFilter,
  type FindOptions,
  type Input,
  type Me,
  type NewDocumentInput,
  type OperationId,
  type Resolution,
  type Result,
  type SavedDocument,
  type Schemas,
  type SessionEndedListener,
  type StoredDocument,
  type UnavailableDatabase,
  type WhereValue,
} from "./client.js";
export { decodeContent, encodeContent, type FieldTypes } from "./datetimes.js";
export { CromDBError, CROSS_SITE, TEMPORARY_CODES } from "./errors.js";
export { escapeSegment, joinPointer, parsePointer } from "./pointer.js";
