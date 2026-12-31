import type { Bookmark } from "./bookmark.js";
import { ANONYMOUS, validatePrincipalName } from "./acl.js";
import { Database } from "./database.js";
import type { SyncHello } from "./handshake.js";
import { validatePrincipalId } from "./principals.js";
import type { StorageAdapter } from "./storage/adapter.js";
import type { ReplicaTicket } from "./ticket.js";
import { ENGINE_UNICODE_VERSION } from "./unicode/version.js";

/** How a session identifies its user. */
export type SessionKind = "id" | "named" | "anonymous";

export class Session {
  /** The ID as given, the NFKC form of the name, or "anonymous". */
  readonly principal: string;
  readonly kind: SessionKind;

  private constructor(principal: string, kind: SessionKind) {
    this.principal = principal;
    this.kind = kind;
  }

  /**
   * For a user identified by ID, as in every database this engine creates
   * (level 3) and those 0.4.0 and 0.5.0 created (level 2). An ID is 1 to 512 characters from U+0021 to U+007E: ASCII
   * letters, digits and punctuation, no spaces. It is stored as given and
   * compared exactly, so "Alice" and "alice" are different users. Reserved:
   * "*", anything starting with "[", and "system" and "anonymous" in any
   * case. INVALID_PRINCIPAL otherwise.
   */
  static withId(id: string): Session {
    return new Session(validatePrincipalId(id), "id");
  }

  /**
   * For a user identified by name, in a database made by 0.3.0 or earlier
   * (level 1). Names are compared without case after NFKC. Every character
   * must be assigned in this engine's Unicode version. A named session can't
   * create a database.
   */
  static named(principal: string): Session {
    return new Session(validatePrincipalName(principal, ENGINE_UNICODE_VERSION), "named");
  }

  /** For an app with no logged-in user. Opens a database at any level. */
  static anonymous(): Session {
    return new Session(ANONYMOUS, "anonymous");
  }

  /**
   * Opens the database in the adapter, initializing it on first open. The
   * adapter belongs to the caller; the Database doesn't close it.
   *
   * Only a session with an ID can create a database, at level 3, which
   * admits only that session until an admin changes its ACL. An existing
   * database at level 1 opens with a named or anonymous session, and one at
   * level 2 or 3 with an ID or anonymous session; another kind of session is
   * refused with INVALID_PRINCIPAL. An empty adapter opened anonymously is
   * refused with ACCESS_DENIED, and so is a session a level-3 database
   * doesn't admit: one in none of its ACL's lists, or in noAccess. A database
   * below level 3 admits everyone.
   *
   * replicaName names the first replica of a new database, with the rules of
   * Database.createReplica's name. It is only for the open that creates the
   * database: if the adapter already holds one, TypeError.
   *
   * replicaOf, a ticket from Database.registerReplica (possibly made on
   * another machine), makes the empty adapter that new replica. The ticket is
   * checked in full first: INVALID_TICKET if it is malformed or doesn't hold
   * together, UPGRADE_REQUIRED if its database needs a later engine. The
   * adapter must be empty (INVALID_DATABASE), the session of the kind the
   * database's level needs, and an admin in the ticket's ACL (ACCESS_DENIED),
   * since filling the replica needs an admin. A refused open writes nothing.
   * Not with replicaName (TypeError): the name is given to registerReplica.
   *
   * The replica opened from a ticket is complete but holds no documents yet:
   * sync it with the replica that wrote the ticket (the ticket's
   * introducedBy) to fill it. Until that first sync has pulled everything,
   * it is behind, like any replica that hasn't synced; opened is not the
   * same as caught up. It knows only that one replica at first, so its first
   * sync must be with it. A ticket is single-use: treat it like a database
   * file (see Database.registerReplica).
   *
   * adopt: true opens a backup (from Database.backup) as a new replica, for
   * when the backup is the only replica of the database left: it gets a new
   * instance ID, registers itself, retires the replica it is a backup of,
   * and then takes writes. Only for a backup (NOT_SUPPORTED otherwise), by
   * an admin of it (ACCESS_DENIED), at level 4 or higher. Replicas that are
   * still in use don't know the new replica, so they refuse it: while any
   * other replica is in use, make a new replica from a ticket and recover from
   * the backup instead.
   *
   * bookmark, from Database.bookmark when the replica was last open, checks
   * that the storage is still where it was, or further on: REWIND_DETECTED if
   * an old file was put in its place, if it holds another replica, or if it
   * is empty, and nothing is written. Writing on in an old file would give
   * changes positions and clocks others may already know for the changes that
   * were lost. Without a bookmark nothing is checked, and only a later sync may
   * show it. After replacing the storage on purpose (a restore, an adopted
   * backup, a new replica), open it once without the old bookmark. Not with
   * replicaName, and with replicaOf only to join (TypeError).
   *
   * To go on with an old file, open it with that bookmark and adopt: true, as
   * an admin, at level 4 or higher: it keeps its content, gets a new instance
   * ID, registers itself and retires its old one, and takes writes at once.
   * Replicas still in use refuse it, as they refuse an adopted backup, so
   * changes made on it stay there until it joins them, or a replica made from
   * a ticket recovers from it. Then make a new bookmark; if the app stops
   * before that, the old one still opens it.
   *
   * replicaOf with adopt: true joins a storage to the replicas in use with
   * what it holds: it takes the identity in the ticket and keeps its content,
   * in one transaction. The next syncs bring in what it lacks and take out
   * what only it had, and documents changed on both sides become ordinary
   * conflicts. An empty storage is the simple case of the same thing. It is
   * for an old file that went on as above, or a retired replica's storage;
   * not for a copied file of a storage that is still in use, since the identities it
   * had are retired everywhere. The database's access lists are the ticket's:
   * see Database.accessDifferences for what this storage's had. Refused, with
   * nothing written, for another database (SYNC_MISMATCH), another level or a
   * backup (NOT_SUPPORTED), a session that isn't an admin on both sides
   * (ACCESS_DENIED), a storage that was written to after it went back, before
   * that was noticed (REWIND_DETECTED), and one that was away longer than
   * deletions are kept (STALE_REPLICA): then make a new replica from the
   * ticket, which is still unused, and recover from this storage. peer, the
   * hello of the replica that made the ticket (its syncHello), is what shows
   * the last of these; without it, the first sync does.
   */
  async openDatabase(
    adapter: StorageAdapter,
    options: { now?: () => Date; replicaName?: string; replicaOf?: ReplicaTicket; adopt?: boolean; bookmark?: Bookmark; peer?: SyncHello } = {},
  ): Promise<Database> {
    return Database.open(
      this,
      adapter,
      options.now ?? (() => new Date()),
      ENGINE_UNICODE_VERSION,
      options.replicaName,
      options.replicaOf,
      options.adopt,
      options.bookmark,
      options.peer,
    );
  }
}
