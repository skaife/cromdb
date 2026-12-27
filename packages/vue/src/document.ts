// Editing a document. useDocument hands out a draft (the working copy):
// edits change only the draft until save(). The same document used twice in
// one app shares one state, so a form and its fields see the same draft.
//
// Someone else saved first (412): theirs (the version saved meanwhile) is
// loaded into the draft; mine (the person's unsaved version) is kept
// read-only with base (the version they started from), in stale, until they
// deal with it. They put their value back field by field with restore();
// nothing is merged for them. If theirs was deleted, or they can no longer
// read it, mine stays in the draft so nothing is lost, and saveAsNew() makes
// a new document of it. A deleted document is never brought back under its
// old ID.
//
// While a document is open, its version is checked in the background (every
// checkEvery seconds while the tab is in view, and when it comes back);
// changedElsewhere says what was found. The draft is never touched by that,
// unless reloadWhenClean asks for it on a draft with no changes. On a server
// (rendering a page) there are no checks.
//
// A caller that already has the document (a list's row) gives it as
// document: it is shown at once, with no first GET, and a newer one given
// later (the list refreshed) replaces it while there is no unsaved work.
//
// Unsaved work is kept in the tab's storage (see drafts.ts): 300 ms after
// the last change, and at once when the page is hidden or left, or a call
// finds the session ended. Opened again (after a refresh, or coming back
// from the login page), the document gets its draft back and draftRestored
// says so; if someone saved meanwhile, the "someone saved first" flow starts
// at once. A save, discard() and logout remove it.
//
// A save refused because someone saved first, where every field the person
// changed already holds their value in the version saved meanwhile (they
// made the same change), writes nothing: that version is loaded, the save
// counts as done (true), and alreadyMade says so. Fields the app computes
// don't count as the person's changes. Without base (it couldn't be kept),
// nothing is guessed: the "someone saved first" flow starts as usual.

import { CromDBError, type DocumentAccess, type StoredDocument } from "@cromdb/client";
import { computed, effectScope, ref, shallowRef, toValue, watch, type ComputedRef, type EffectScope, type MaybeRefOrGetter, type Ref } from "vue";
import {
  changesBetween,
  copyValue,
  hasField,
  isPlainObject,
  pendingChanges,
  putValue,
  sameValue,
  type ChangeRules,
  type FieldChange,
  type FieldOf,
  type Snapshot,
} from "./fields.js";
import { draftKey, draftRoom, readDraft, removeDraft, warnBeforeLeaving, writeDraft } from "./drafts.js";
import { sharedState, useCromDBContext, type CromDBContext } from "./plugin.js";
import { sessionState } from "./session.js";
import { asError, inPage, latestOnly, onEnd, onTabReturn, tabHidden, type ComposableError } from "./util.js";

export interface DocumentOptions {
  /** Fields the app computes from others (as JSON Pointers): not counted as the person's changes. */
  readonly computed?: readonly string[];
  /** Fields restore() refuses to put back. */
  readonly noRestore?: readonly string[];
  /** Seconds between background checks while the tab is in view; false: never. Default 60. */
  readonly checkEvery?: number | false;
  /** Check when the tab comes back into view or the window gets focus. Default true. */
  readonly checkOnFocus?: boolean;
  /** When a check finds a newer version and the draft has no changes, load it. Default false. */
  readonly reloadWhenClean?: boolean;
  /** Keep unsaved work in the tab's storage. Default true (unless the app's drafts option is false). The first user of a document decides. */
  readonly draft?: boolean;
  /** Ask before the page is left (closed, reloaded, navigated away) while there is unsaved work. Default true. */
  readonly warnOnUnload?: boolean;
  /**
   * The document, when the caller already has it (a list's row): shown at
   * once, with no first GET. Given again with another version (the list
   * refreshed), it replaces the one shown, unless there is unsaved work, a
   * save, or someone else's save being looked at. Used only when its ID is
   * the one asked for.
   */
  readonly document?: MaybeRefOrGetter<StoredDocument<object> | null | undefined>;
}

/**
 * A save found the person's changes already made: every field they changed
 * holds the same value in the version saved meanwhile. Nothing was written.
 */
export interface AlreadyMade<T extends object> {
  /** The version saved meanwhile, now the document and the draft; its updatedBy made the change. */
  readonly theirs: StoredDocument<T>;
  /** The fields the person changed, each the same in theirs. */
  readonly changes: readonly FieldChange[];
}

/** The "someone else saved first" state. */
export interface Stale<T extends object> {
  /** changed: someone saved a newer version. gone: it was deleted, or the person can no longer read it. */
  readonly reason: "changed" | "gone";
  /** The person's unsaved version, read-only. */
  readonly mine: Snapshot<T>;
  /** The version they started from; null if it couldn't be kept. */
  readonly base: Snapshot<T> | null;
  /** The version saved meanwhile, now in the draft; null when gone. */
  readonly theirs: StoredDocument<T> | null;
  /** Every field the person changed, against theirs. Empty when gone. */
  readonly changes: readonly FieldChange[];
  /** The changes still to look at: actively changed, not restored, not already the same in theirs. */
  readonly pending: readonly FieldChange[];
  /** When gone: whether the person may make documents in this database; null until known. */
  readonly canSaveAsNew: boolean | null;
}

export interface EditedDocument<T extends object> {
  /** The document as last loaded or saved. */
  readonly document: Readonly<Ref<StoredDocument<T> | null>>;
  /** The draft: the content as the person edits it. null until loaded. */
  readonly draft: Ref<T | null>;
  /** The draft's readers. */
  readonly readers: Ref<string[]>;
  /** The draft's writers. */
  readonly writers: Ref<string[]>;
  readonly loading: Readonly<Ref<boolean>>;
  readonly saving: Readonly<Ref<boolean>>;
  readonly error: Readonly<Ref<ComposableError | null>>;
  /** The draft differs from the document. */
  readonly dirty: ComputedRef<boolean>;
  /** The document is in a replication conflict (see useConflict). */
  readonly inConflict: Readonly<Ref<boolean>>;
  /** What the person may do with the document. */
  readonly access: Readonly<Ref<DocumentAccess | null>>;
  /** What a background check found: a newer version, or the document gone. */
  readonly changedElsewhere: Readonly<Ref<false | "changed" | "gone">>;
  /** Someone else saved first, or the document went: see Stale. */
  readonly stale: Readonly<Ref<Stale<T> | null>>;
  /**
   * The last save (or saveChange) found the person's changes already made by
   * whoever saved meanwhile: nothing was written, it returned true, and that
   * version is loaded. null again at the next save, load, edit or dismiss().
   */
  readonly alreadyMade: Readonly<Ref<AlreadyMade<T> | null>>;
  /** Unsaved work: the draft has changes, or stale has changes still to look at. */
  readonly unsavedWork: ComputedRef<boolean>;
  /** The draft came back from the tab's storage ("Unsaved changes restored"). False again after a save or discard(). */
  readonly draftRestored: Readonly<Ref<boolean>>;
  /** Unsaved work is being kept in the tab's storage. False when there is none, it is turned off, or the draft is too big. */
  readonly draftKept: Readonly<Ref<boolean>>;
  /** Saves the draft. True when saved, or when the person's changes were already made (see alreadyMade). */
  save(): Promise<boolean>;
  /** Puts the draft back to the document, and ends stale. A document that went stays gone (changedElsewhere). */
  discard(): void;
  /** Loads the document again, replacing the draft. */
  reload(): Promise<void>;
  /** Deletes the document. True when deleted. */
  remove(): Promise<boolean>;
  /** Puts the person's own value of a field back into the draft, as typing would. */
  restore(field: FieldOf<T>): void;
  /** Marks a field as typed by the person (components do this; then only marked fields count). */
  markEdited(field: FieldOf<T>): void;
  /**
   * When gone: saves mine (the draft) as a new document, under the old
   * document's parent by default (none if it had none). parentId chooses
   * another parent; null makes it top-level. If the parent can't be read
   * either, error is PARENT_GONE (the server's error as its cause) and the
   * draft stays.
   */
  saveAsNew(options?: { readonly parentId?: string | null }): Promise<StoredDocument<T> | null>;
  /** Ends stale (and alreadyMade) without changing the draft. */
  dismiss(): void;
  /**
   * Saves one field at once, for a control that saves as soon as it is
   * changed: the document as last loaded, with that field set to value,
   * over its version. True when saved; the draft follows. Nothing is merged:
   * if someone saved meanwhile (412), the document is loaded again (the
   * draft too), error is STALE_VERSION, and it returns false, with no stale
   * state; unless that version already has value for field, when it returns
   * true and alreadyMade says so. Refused (false, error unchanged) while the draft has changes,
   * while someone else's save is being looked at, or while saving.
   * also: other fields that go with the change, by pointer, or readers and
   * writers (values computed from it, say), set in the same save.
   */
  saveChange(field: FieldOf<T>, value: unknown, also?: Readonly<Partial<Record<FieldOf<T>, unknown>>>): Promise<boolean>;
}

/** One document's shared state. */
interface DocumentState<T extends object> {
  readonly document: Ref<StoredDocument<T> | null>;
  readonly draft: Ref<T | null>;
  readonly readers: Ref<string[]>;
  readonly writers: Ref<string[]>;
  readonly loading: Ref<boolean>;
  readonly saving: Ref<boolean>;
  readonly error: Ref<ComposableError | null>;
  readonly dirty: ComputedRef<boolean>;
  readonly inConflict: Ref<boolean>;
  readonly access: Ref<DocumentAccess | null>;
  readonly changedElsewhere: Ref<false | "changed" | "gone">;
  readonly stale: Ref<Stale<T> | null>;
  readonly alreadyMade: Ref<AlreadyMade<T> | null>;
  readonly unsavedWork: ComputedRef<boolean>;
  readonly draftRestored: Ref<boolean>;
  readonly draftKept: Ref<boolean>;
  readonly options: { computed: string[]; noRestore: string[] };
  /** A copy of the document from elsewhere (a list): shown when it is another version and nothing unsaved would be lost. */
  offer(document: StoredDocument<T>): void;
  readonly actions: Pick<EditedDocument<T>, "save" | "discard" | "reload" | "remove" | "restore" | "markEdited" | "saveAsNew" | "dismiss" | "saveChange">;
}

interface Held {
  state: DocumentState<object>;
  scope: EffectScope;
  users: number;
}

/** saveAsNew's parent was refused: the server's error is kept as the cause. */
function parentGoneError(parentId: string, cause: CromDBError): CromDBError {
  const error = new CromDBError(
    cause.status,
    "PARENT_GONE",
    "The parent document was deleted, or you can no longer read it. Your version is still in the draft.",
    { ...cause.details, parentId },
  );
  error.cause = cause;
  return error;
}

/** The person's changes, when they changed something and every change is already the same in theirs; null otherwise. */
function madeAlready(changes: readonly FieldChange[]): FieldChange[] | null {
  const edited = changes.filter((change) => change.edited);
  return edited.length > 0 && edited.every((change) => change.sameAsTheirs) ? edited : null;
}

const goneError = () => new CromDBError(404, "GONE", "The document was deleted, or you can no longer read it. Your version is still in the draft.");

function snapshotOf<T extends object>(document: StoredDocument<T>): Snapshot<T> {
  return { content: copyValue(document.content), readers: [...document.readers], writers: [...document.writers] };
}

/** A document's draft as kept in the tab's storage. */
interface KeptDraft {
  readonly savedAt: string;
  /** The version the draft was edited on (theirs, while someone saved first); null when it was gone. */
  readonly baseVersion: string | null;
  /** That version, for comparing; null when it had to be dropped to fit. */
  readonly base: Snapshot<object> | null;
  readonly parentId: string | null;
  readonly draft: Snapshot<object>;
  readonly marked: string[];
  readonly markedAny: boolean;
  readonly stale?: { readonly reason: "changed" | "gone"; readonly mine: Snapshot<object>; readonly base: Snapshot<object> | null; readonly changes: FieldChange[] };
}

const isSnapshot = (value: unknown): value is Snapshot<object> =>
  isPlainObject(value) && isPlainObject(value["content"]) && Array.isArray(value["readers"]) && Array.isArray(value["writers"]);

/** A kept draft, if value is one. */
function asKeptDraft(value: unknown): KeptDraft | null {
  if (!isPlainObject(value) || !isSnapshot(value["draft"]) || !Array.isArray(value["marked"])) return null;
  if (value["base"] !== null && !isSnapshot(value["base"])) return null;
  const stale = value["stale"];
  if (stale !== undefined && !(isPlainObject(stale) && isSnapshot(stale["mine"]) && Array.isArray(stale["changes"]))) return null;
  return value as unknown as KeptDraft;
}

function makeState<T extends object>(context: CromDBContext, db: string, id: string, options: DocumentOptions): DocumentState<T> {
  const client = context.client;
  const document = shallowRef<StoredDocument<T> | null>(null);
  const draft = ref<T | null>(null) as Ref<T | null>;
  const readers = ref<string[]>([]);
  const writers = ref<string[]>([]);
  const loading = ref(false);
  const saving = ref(false);
  const error = shallowRef<ComposableError | null>(null);
  const inConflict = ref(false);
  const access = shallowRef<DocumentAccess | null>(null);
  const changedElsewhere = ref<false | "changed" | "gone">(false);
  const stale = shallowRef<Stale<T> | null>(null);
  const alreadyMade = shallowRef<AlreadyMade<T> | null>(null);
  const merged = { computed: [...(options.computed ?? [])], noRestore: [...(options.noRestore ?? [])] };
  /** Fields the app marked as typed; markedAny once it has marked any. */
  const marked = new Set<string>();
  let markedAny = false;
  /** Fields restored since the last stale state began. */
  const restoredSince = new Set<string>();
  const loads = latestOnly();
  const checks = latestOnly();
  const session = sessionState(context);
  const room = draftRoom(context);
  const keeping = room.storage !== null && options.draft !== false;
  const draftRestored = ref(false);
  const draftKept = ref(keeping);
  /** The parent a document had when it was gone before this page could load it (from its kept draft). */
  let keptParent: string | null = null;
  /** The load finished: the document is here, or gone. */
  let loaded = false;
  /** The tab's storage was looked at for a draft: until then nothing is written over it. */
  let lookedForDraft = false;
  const key = computed(() => {
    const person = session.person.value;
    return keeping && person !== null ? draftKey(room, person.personId, db, { id }) : null;
  });

  const dirty = computed(() => {
    const current = document.value;
    if (current === null || draft.value === null) return draft.value !== null && stale.value?.reason === "gone";
    return !sameValue(draft.value, current.content) || !sameValue([...readers.value].sort(), [...current.readers].sort()) || !sameValue([...writers.value].sort(), [...current.writers].sort());
  });
  const unsavedWork = computed(() => dirty.value || (stale.value?.pending.length ?? 0) > 0);
  // The person changed something again: what was already made is old news.
  watch(dirty, (now) => {
    if (now) alreadyMade.value = null;
  });

  function show(loaded: StoredDocument<T>): void {
    alreadyMade.value = null;
    document.value = loaded;
    draft.value = copyValue(loaded.content);
    readers.value = [...loaded.readers];
    writers.value = [...loaded.writers];
    inConflict.value = loaded.inConflict;
    access.value = loaded.access;
    changedElsewhere.value = false;
  }

  function draftSnapshot(): Snapshot<T> {
    return { content: copyValue(draft.value ?? ({} as T)), readers: [...readers.value], writers: [...writers.value] };
  }

  function rules(): ChangeRules {
    return { marked, markedAny, restoredBefore: restoredSince, computed: merged.computed, noRestore: merged.noRestore };
  }

  async function load(): Promise<void> {
    const signal = loads.start();
    loading.value = true;
    try {
      const found = await client.getDocument<T>(db, id, { signal });
      if (!loads.current(signal)) return;
      show(found);
      stale.value = null;
      error.value = null;
      loadDone();
    } catch (thrown) {
      if (!loads.current(signal)) return;
      error.value = asError(thrown);
      if (thrown instanceof CromDBError && thrown.status === 404) {
        document.value = null;
        draft.value = null;
        alreadyMade.value = null;
        loadDone();
      }
    } finally {
      if (loads.current(signal)) loading.value = false;
    }
  }

  async function goneFlow(mine: Snapshot<T>, base: Snapshot<T> | null = document.value === null ? null : snapshotOf(document.value)): Promise<void> {
    stale.value = { reason: "gone", mine, base, theirs: null, changes: [], pending: [], canSaveAsNew: null };
    alreadyMade.value = null;
    changedElsewhere.value = "gone";
    error.value = goneError();
    try {
      const database = await client.getDatabase(db);
      if (stale.value?.reason === "gone") stale.value = { ...stale.value, canSaveAsNew: database.access.create };
    } catch {
      if (stale.value?.reason === "gone") stale.value = { ...stale.value, canSaveAsNew: false };
    }
  }

  /**
   * Someone saved first. On a save (saving), when every field the person
   * changed is already the same in theirs, theirs is loaded and alreadyMade
   * set instead of stale: true then.
   */
  function changedFlow(mine: Snapshot<T>, theirs: StoredDocument<T>, base: Snapshot<T> | null = document.value === null ? null : snapshotOf(document.value), saving = false): boolean {
    const changes = changesBetween(base, mine, snapshotOf(theirs), rules());
    restoredSince.clear();
    show(theirs);
    error.value = null;
    const made = saving && base !== null ? madeAlready(changes) : null;
    if (made !== null) {
      stale.value = null;
      alreadyMade.value = { theirs, changes: made };
      return true;
    }
    stale.value = { reason: "changed", mine, base, theirs, changes, pending: pendingChanges(changes), canSaveAsNew: null };
    return false;
  }

  async function save(): Promise<boolean> {
    const current = document.value;
    if (saving.value || draft.value === null) return false;
    if (stale.value?.reason === "gone" || current === null) {
      error.value = goneError();
      return false;
    }
    saving.value = true;
    alreadyMade.value = null;
    const sent = draftSnapshot();
    try {
      const saved = await client.saveDocument<T>(db, id, current.version, { content: sent.content, readers: sent.readers, writers: sent.writers });
      const typedMeanwhile = !sameValue(draftSnapshot(), sent);
      document.value = saved.document;
      inConflict.value = saved.document.inConflict;
      access.value = saved.document.access;
      if (!typedMeanwhile) show(saved.document);
      stale.value = null;
      changedElsewhere.value = false;
      restoredSince.clear();
      error.value = null;
      return true;
    } catch (thrown) {
      if (thrown instanceof CromDBError && thrown.status === 404) {
        await goneFlow(draftSnapshot());
      } else if (thrown instanceof CromDBError && thrown.code === "STALE_VERSION") {
        // Mine is the draft as it is now: clicking Save means the person finished with it.
        const mine = draftSnapshot();
        try {
          if (changedFlow(mine, await client.getDocument<T>(db, id), undefined, true)) return true;
        } catch (again) {
          if (again instanceof CromDBError && again.status === 404) await goneFlow(mine);
          else error.value = asError(again);
        }
      } else {
        error.value = asError(thrown);
      }
      return false;
    } finally {
      saving.value = false;
    }
  }

  function restore(field: string): void {
    const current = stale.value;
    if (current === null || current.reason !== "changed") throw new Error("restore() is for a document someone else saved first");
    const change = current.changes.find((candidate) => candidate.field === field);
    if (change === undefined) throw new Error(`${field} isn't among the changed fields`);
    if (!change.restorable) throw new Error(`${field} can't be restored`);
    if (field === "readers" || field === "writers") {
      (field === "readers" ? readers : writers).value = [...current.mine[field]];
    } else if (draft.value !== null) {
      putValue(draft.value as Record<string, unknown>, field, copyValue(change.mine));
    }
    restoredSince.add(field);
    const changes = current.changes.map((candidate) => (candidate.field === field ? { ...candidate, restored: true } : candidate));
    stale.value = { ...current, changes, pending: pendingChanges(changes) };
  }

  async function check(): Promise<void> {
    const current = document.value;
    if (current === null || loading.value || saving.value || stale.value?.reason === "gone" || session.sessionEnded.value) return;
    const signal = checks.start();
    try {
      const latest = await client.getDocument<T>(db, id, { signal });
      if (!checks.current(signal) || document.value !== current) return;
      inConflict.value = latest.inConflict;
      access.value = latest.access;
      if (latest.version === current.version) return;
      if (options.reloadWhenClean === true && !dirty.value && stale.value === null) show(latest);
      else changedElsewhere.value = "changed";
    } catch (thrown) {
      if (checks.current(signal) && thrown instanceof CromDBError && thrown.status === 404) changedElsewhere.value = "gone";
    }
  }

  function putDraft(snapshot: Snapshot<T>): void {
    draft.value = copyValue(snapshot.content);
    readers.value = [...snapshot.readers];
    writers.value = [...snapshot.writers];
  }

  function parentOf(): string | null {
    const old = document.value;
    // The old document's parent, unless it was top-level (its own parent).
    if (old !== null) return old.parentId !== old.id ? old.parentId : null;
    return keptParent;
  }

  function loadDone(): void {
    loaded = true;
    restoreDraft();
  }

  /** Once the document is loaded (or gone) and the person known: brings a kept draft back. */
  function restoreDraft(): void {
    const where = key.value;
    if (lookedForDraft || !loaded || where === null) return;
    lookedForDraft = true;
    const kept = asKeptDraft(readDraft(room, where));
    // Typed before the draft could be looked at: what was typed now wins.
    if (kept === null || dirty.value || stale.value !== null) return;
    const mine = kept.draft as Snapshot<T>;
    const base = kept.base as Snapshot<T> | null;
    marked.clear();
    for (const field of kept.marked) marked.add(field);
    markedAny = kept.markedAny;
    const current = document.value;
    if (current === null) {
      keptParent = kept.parentId;
      putDraft(mine);
      void goneFlow(mine, (kept.stale?.base ?? base) as Snapshot<T> | null);
    } else if (current.version !== kept.baseVersion) {
      changedFlow(mine, current, base);
    } else {
      putDraft(mine);
      if (kept.stale?.reason === "changed") {
        const changes = kept.stale.changes;
        restoredSince.clear();
        for (const change of changes) if (change.restored) restoredSince.add(change.field);
        stale.value = { reason: "changed", mine: kept.stale.mine as Snapshot<T>, base: kept.stale.base as Snapshot<T> | null, theirs: current, changes, pending: pendingChanges(changes), canSaveAsNew: null };
      }
    }
    draftRestored.value = true;
  }

  function keptDraft(whole: boolean): KeptDraft {
    const current = document.value;
    const now = stale.value;
    return {
      savedAt: new Date().toISOString(),
      baseVersion: current?.version ?? null,
      base: whole && current !== null ? snapshotOf(current) : null,
      parentId: parentOf(),
      draft: draftSnapshot(),
      marked: [...marked],
      markedAny,
      ...(now === null ? {} : { stale: { reason: now.reason, mine: now.mine, base: whole ? now.base : null, changes: [...now.changes] } }),
    };
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Writes the draft to the tab's storage now, or removes it when there is nothing unsaved. */
  function persist(): void {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    const where = key.value;
    if (where === null || !lookedForDraft) return;
    if (unsavedWork.value) {
      draftKept.value = writeDraft(room, where, keptDraft(true), () => keptDraft(false));
    } else {
      removeDraft(room, where);
      draftKept.value = !room.closed;
    }
  }

  if (keeping) {
    watch(key, restoreDraft);
    watch([draft, readers, writers, stale, document], () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(persist, 300);
    }, { deep: true });
    onEnd(room.addFlusher(persist));
    // Written at once when the last user goes (a route change), not 300 ms later.
    onEnd(persist);
  }
  onEnd(
    room.addPersonSwitch(() => {
      // Another person's work is never shown: start again as them.
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      stale.value = null;
      alreadyMade.value = null;
      restoredSince.clear();
      marked.clear();
      markedAny = false;
      keptParent = null;
      draftRestored.value = false;
      loaded = false;
      lookedForDraft = false;
      document.value = null;
      draft.value = null;
      void load();
    }),
  );

  const checkEvery = options.checkEvery ?? 60;
  // Only in the browser: on a server the document is read once, for the page.
  if (checkEvery !== false && checkEvery > 0 && inPage()) {
    const timer = setInterval(() => {
      if (!tabHidden()) void check();
    }, checkEvery * 1000);
    onEnd(() => clearInterval(timer));
  }
  if (options.checkOnFocus !== false) onEnd(onTabReturn(() => void check()));

  /** Shows a document the caller had, as a load would. */
  function offer(given: StoredDocument<T>): void {
    if (given.id !== id) return;
    const current = document.value;
    if (current !== null && current.version === given.version) {
      // The version shown, as the caller has it now: whether it is in
      // conflict, and what the person may do, can have changed meanwhile (a
      // conflict arrived, or was resolved elsewhere; access changed). Taken
      // as a check takes them; the draft and stale are not touched. A save
      // on its way brings its own.
      if (!saving.value) {
        inConflict.value = given.inConflict;
        access.value = given.access;
      }
      return;
    }
    if (loaded && (current === null || saving.value || dirty.value || stale.value !== null || changedElsewhere.value === "gone")) return;
    // A load on its way would only bring the same: it is stopped.
    loads.stop();
    loading.value = false;
    show(given);
    error.value = null;
    if (!loaded) loadDone();
  }

  const given = toValue(options.document) as StoredDocument<T> | null | undefined;
  if (given !== null && given !== undefined && given.id === id) offer(given);
  else void load();

  return {
    document,
    draft,
    readers,
    writers,
    loading,
    saving,
    error,
    dirty,
    inConflict,
    access,
    changedElsewhere,
    stale,
    alreadyMade,
    unsavedWork,
    draftRestored,
    draftKept,
    options: merged,
    offer,
    actions: {
      async save() {
        const saved = await save();
        if (saved) {
          draftRestored.value = false;
          persist();
        }
        return saved;
      },
      discard() {
        // A document that went is still gone: the old copy comes back to the draft, not the document's state.
        const wasGone = changedElsewhere.value === "gone";
        if (document.value !== null) show(document.value);
        else draft.value = null;
        if (wasGone) changedElsewhere.value = "gone";
        stale.value = null;
        restoredSince.clear();
        error.value = null;
        draftRestored.value = false;
        persist();
      },
      reload: load,
      async remove() {
        const current = document.value;
        if (current === null) return false;
        try {
          await client.deleteDocument(db, id, current.version);
          document.value = null;
          draft.value = null;
          stale.value = null;
          alreadyMade.value = null;
          error.value = null;
          draftRestored.value = false;
          persist();
          return true;
        } catch (thrown) {
          error.value = asError(thrown);
          if (thrown instanceof CromDBError && thrown.code === "STALE_VERSION") changedElsewhere.value = "changed";
          if (thrown instanceof CromDBError && thrown.status === 404) changedElsewhere.value = "gone";
          return false;
        }
      },
      restore: (field) => restore(field),
      markEdited(field) {
        markedAny = true;
        marked.add(field);
      },
      async saveAsNew(saveOptions = {}) {
        const current = stale.value;
        if (current === null || current.reason !== "gone" || saving.value) return null;
        saving.value = true;
        const parentId = saveOptions.parentId === undefined ? parentOf() : saveOptions.parentId;
        try {
          const mine = draftSnapshot();
          const created = await client.createDocument<T>(db, {
            content: mine.content,
            readers: mine.readers,
            writers: mine.writers,
            ...(parentId === null ? {} : { parentId }),
          });
          stale.value = null;
          document.value = null;
          draft.value = null;
          error.value = null;
          draftRestored.value = false;
          persist();
          return created;
        } catch (thrown) {
          const parentRefused =
            parentId !== null && thrown instanceof CromDBError && thrown.code === "INVALID_INPUT" && thrown.details?.["path"] === "/parentId";
          error.value = parentRefused ? parentGoneError(parentId, thrown) : asError(thrown);
          return null;
        } finally {
          saving.value = false;
        }
      },
      dismiss() {
        stale.value = null;
        alreadyMade.value = null;
        restoredSince.clear();
        if (changedElsewhere.value !== "gone") error.value = null;
      },
      async saveChange(field, value, also) {
        const current = document.value;
        if (current === null || saving.value || dirty.value || stale.value !== null) return false;
        saving.value = true;
        alreadyMade.value = null;
        const next = { content: copyValue(current.content), readers: [...current.readers], writers: [...current.writers] };
        const changes: [string, unknown][] = [[field, value], ...Object.entries(also ?? {})];
        for (const [changed, changedValue] of changes) {
          if (changed === "readers" || changed === "writers") next[changed] = Array.isArray(changedValue) ? changedValue.map(String) : [];
          else putValue(next.content as Record<string, unknown>, changed, copyValue(changedValue));
        }
        try {
          const saved = await client.saveDocument<T>(db, id, current.version, next);
          // Typed into meanwhile (another form on the same document): the draft is kept.
          if (dirty.value) {
            document.value = saved.document;
            inConflict.value = saved.document.inConflict;
            access.value = saved.document.access;
          } else {
            show(saved.document);
          }
          error.value = null;
          return true;
        } catch (thrown) {
          error.value = asError(thrown);
          if (thrown instanceof CromDBError && thrown.code === "STALE_VERSION") {
            const kept = error.value;
            await load();
            const latest = document.value;
            if (latest === null) {
              changedElsewhere.value = "gone";
              return false;
            }
            // Only the field counts as the person's change: what goes with it (also) is worked out by the app.
            const changes = changesBetween(snapshotOf(current), next as Snapshot<T>, snapshotOf(latest), {
              marked: new Set([field]),
              markedAny: true,
              restoredBefore: new Set(),
              computed: [],
              noRestore: merged.noRestore,
            });
            const made = madeAlready(changes);
            if (made !== null) {
              alreadyMade.value = { theirs: latest, changes: made };
              return true;
            }
            // The load clears error; the person still needs to know the change wasn't saved.
            error.value = kept;
          } else if (thrown instanceof CromDBError && thrown.status === 404) {
            changedElsewhere.value = "gone";
          }
          return false;
        } finally {
          saving.value = false;
        }
      },
    },
  };
}

/** The documents open in an app, each held while something uses it. */
function heldDocuments(context: CromDBContext): Map<string, Held> {
  return sharedState(context, "documents", () => new Map<string, Held>());
}

/** @internal Takes a document's shared state, making it for the first user; the release function lets it go. */
export function holdDocument<T extends object>(context: CromDBContext, db: string, id: string, options: DocumentOptions): { state: DocumentState<T>; release: () => void } {
  const held = heldDocuments(context);
  const key = JSON.stringify([db, id]);
  let entry = held.get(key);
  if (entry === undefined) {
    const scope = context.scope.run(() => effectScope()) as EffectScope;
    const state = scope.run(() => makeState<T>(context, db, id, options)) as DocumentState<T>;
    entry = { state: state as unknown as DocumentState<object>, scope, users: 0 };
    held.set(key, entry);
  } else {
    // A later user's computed and noRestore fields count too.
    for (const field of options.computed ?? []) if (!entry.state.options.computed.includes(field)) entry.state.options.computed.push(field);
    for (const field of options.noRestore ?? []) if (!entry.state.options.noRestore.includes(field)) entry.state.options.noRestore.push(field);
  }
  entry.users++;
  const taken = entry;
  let released = false;
  return {
    state: taken.state as unknown as DocumentState<T>,
    release() {
      if (released) return;
      released = true;
      taken.users--;
      if (taken.users === 0) {
        taken.scope.stop();
        held.delete(key);
      }
    },
  };
}

export function useDocument<T extends object = Record<string, unknown>>(
  databaseId: MaybeRefOrGetter<string | null | undefined>,
  documentId: MaybeRefOrGetter<string | null | undefined>,
  options: DocumentOptions = {},
): EditedDocument<T> {
  const context = useCromDBContext();
  const current = shallowRef<DocumentState<T> | null>(null);
  /** Computed fields added later (addComputedFields): they count for every document this one opens. */
  const laterComputed: string[] = [];
  const target = computed(() => {
    const db = toValue(databaseId);
    const id = toValue(documentId);
    return db === null || db === undefined || db === "" || id === null || id === undefined || id === "" ? null : JSON.stringify([db, id]);
  });
  watch(
    target,
    (key, _before, onCleanup) => {
      if (key === null) {
        current.value = null;
        return;
      }
      const [db, id] = JSON.parse(key) as [string, string];
      const { state, release } = holdDocument<T>(context, db, id, { ...options, computed: [...(options.computed ?? []), ...laterComputed] });
      // Already open elsewhere: the copy given here may be newer.
      const given = toValue(options.document) as StoredDocument<T> | null | undefined;
      if (given !== null && given !== undefined) state.offer(given);
      current.value = state;
      onCleanup(release);
    },
    { immediate: true },
  );

  /** A ref that follows the current document's state. */
  const follow = <V>(pick: (state: DocumentState<T>) => Ref<V>, empty: V): Ref<V> =>
    computed({
      get: () => (current.value === null ? empty : pick(current.value).value),
      set: (value) => {
        if (current.value !== null) pick(current.value).value = value;
      },
    }) as Ref<V>;
  const act =
    <K extends keyof DocumentState<T>["actions"]>(name: K): DocumentState<T>["actions"][K] =>
    ((...args: unknown[]) => {
      const state = current.value;
      if (state === null) {
        if (name === "restore") throw new Error("restore() is for a document someone else saved first");
        return name === "discard" || name === "markEdited" || name === "dismiss" ? undefined : Promise.resolve(name === "saveAsNew" ? null : name === "reload" ? undefined : false);
      }
      return (state.actions[name] as (...a: unknown[]) => unknown)(...args);
    }) as DocumentState<T>["actions"][K];

  const edited: EditedDocument<T> = {
    document: follow((state) => state.document, null),
    draft: follow((state) => state.draft, null),
    readers: follow((state) => state.readers, []),
    writers: follow((state) => state.writers, []),
    loading: follow((state) => state.loading, false),
    saving: follow((state) => state.saving, false),
    error: follow((state) => state.error, null),
    dirty: computed(() => current.value?.dirty.value ?? false),
    inConflict: follow((state) => state.inConflict, false),
    access: follow((state) => state.access, null),
    changedElsewhere: follow((state) => state.changedElsewhere, false),
    stale: follow((state) => state.stale, null),
    alreadyMade: follow((state) => state.alreadyMade, null),
    unsavedWork: computed(() => current.value?.unsavedWork.value ?? false),
    draftRestored: follow((state) => state.draftRestored, false),
    draftKept: follow((state) => state.draftKept, false),
    save: act("save"),
    discard: act("discard"),
    reload: act("reload"),
    remove: act("remove"),
    restore: act("restore"),
    markEdited: act("markEdited"),
    saveAsNew: act("saveAsNew"),
    dismiss: act("dismiss"),
    saveChange: act("saveChange"),
  };
  if (options.document !== undefined) {
    watch(
      () => toValue(options.document),
      (given) => {
        if (given !== null && given !== undefined) current.value?.offer(given as StoredDocument<T>);
      },
    );
  }
  if (options.warnOnUnload !== false) warnBeforeLeaving(draftRoom(context), edited.unsavedWork, edited.draftKept);
  laterRules.set(edited, (fields) => {
    for (const field of fields) {
      if (!laterComputed.includes(field)) laterComputed.push(field);
      const state = current.value;
      if (state !== null && !state.options.computed.includes(field)) state.options.computed.push(field);
    }
  });
  return edited;
}

/** How addComputedFields reaches a useDocument's state. */
const laterRules = new WeakMap<object, (fields: readonly string[]) => void>();

/**
 * @internal Adds fields the app computes to what useDocument was given
 * (computed), for parts that come later than the useDocument call: a form's
 * fields, mounted after the form. For the components only.
 */
export function addComputedFields(edited: EditedDocument<object>, fields: readonly string[]): void {
  laterRules.get(edited)?.(fields);
}

export interface NewDocumentOptions<T extends object> {
  /** The document this one answers or belongs to. */
  readonly parentId?: string;
  /** The draft to start with. Default: empty content. */
  readonly initial?: () => T;
  readonly readers?: readonly string[];
  readonly writers?: readonly string[];
  /** Names this form's kept draft, when a page has more than one new document in one database. Default: parentId, or none. */
  readonly draftKey?: string;
  /** Keep unsaved work in the tab's storage. Default true (unless the app's drafts option is false). */
  readonly draft?: boolean;
  /** Ask before the page is left while there is unsaved work. Default true. */
  readonly warnOnUnload?: boolean;
}

export interface NewDocument<T extends object> {
  readonly draft: Ref<T>;
  readonly readers: Ref<string[] | undefined>;
  readonly writers: Ref<string[] | undefined>;
  readonly dirty: ComputedRef<boolean>;
  readonly saving: Readonly<Ref<boolean>>;
  readonly error: Readonly<Ref<ComposableError | null>>;
  /** The document made by the last save. */
  readonly created: Readonly<Ref<StoredDocument<T> | null>>;
  readonly unsavedWork: ComputedRef<boolean>;
  /** The draft came back from the tab's storage. False again after a save or discard(). */
  readonly draftRestored: Readonly<Ref<boolean>>;
  /** Unsaved work is being kept in the tab's storage. */
  readonly draftKept: Readonly<Ref<boolean>>;
  /** Makes the document. The new document, or null when refused. */
  save(): Promise<StoredDocument<T> | null>;
  /** Puts the draft back to how it started. */
  discard(): void;
}

export function useNewDocument<T extends object = Record<string, unknown>>(
  databaseId: MaybeRefOrGetter<string | null | undefined>,
  options: NewDocumentOptions<T> = {},
): NewDocument<T> {
  const context = useCromDBContext();
  const { client } = context;
  /** Values for fields a new document starts with when initial has none (addDefaultValue). */
  const defaults = new Map<string, unknown>();
  const start = (): T => {
    const content = copyValue(options.initial?.() ?? ({} as T)) as T & Record<string, unknown>;
    for (const [field, value] of defaults) if (!hasField(content, field)) putValue(content, field, copyValue(value));
    return content;
  };
  /** How the draft started: dirty compares with it. */
  const initial = shallowRef(start());
  const draft = ref(start()) as Ref<T>;
  const readers = ref<string[] | undefined>(options.readers === undefined ? undefined : [...options.readers]);
  const writers = ref<string[] | undefined>(options.writers === undefined ? undefined : [...options.writers]);
  const saving = ref(false);
  const error = shallowRef<ComposableError | null>(null);
  const created = shallowRef<StoredDocument<T> | null>(null);
  const dirty = computed(() => !sameValue(draft.value, initial.value));
  const session = sessionState(context);
  const room = draftRoom(context);
  const keeping = room.storage !== null && options.draft !== false;
  const draftRestored = ref(false);
  const draftKept = ref(keeping);
  const key = computed(() => {
    const db = toValue(databaseId);
    const person = session.person.value;
    if (!keeping || person === null || db === null || db === undefined || db === "") return null;
    return draftKey(room, person.personId, db, { newName: options.draftKey ?? options.parentId ?? "" });
  });
  /** The key whose kept draft was looked at: nothing is written over a key before that. */
  let lookedAt: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reset = () => {
    draft.value = start();
    readers.value = options.readers === undefined ? undefined : [...options.readers];
    writers.value = options.writers === undefined ? undefined : [...options.writers];
  };
  function persist(): void {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    const where = key.value;
    if (where === null || where !== lookedAt) return;
    if (dirty.value) {
      const kept = { savedAt: new Date().toISOString(), draft: copyValue(draft.value), readers: readers.value ?? null, writers: writers.value ?? null };
      draftKept.value = writeDraft(room, where, kept);
    } else {
      removeDraft(room, where);
      draftKept.value = !room.closed;
    }
  }
  if (keeping) {
    watch(
      key,
      (where) => {
        if (where === null || where === lookedAt) return;
        lookedAt = where;
        const kept: unknown = readDraft(room, where);
        if (dirty.value || !isPlainObject(kept) || !isPlainObject(kept["draft"])) return;
        draft.value = kept["draft"] as T;
        const list = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : undefined);
        readers.value = list(kept["readers"]) ?? readers.value;
        writers.value = list(kept["writers"]) ?? writers.value;
        draftRestored.value = true;
      },
      { immediate: true },
    );
    watch([draft, readers, writers], () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(persist, 300);
    }, { deep: true });
    onEnd(room.addFlusher(persist));
    onEnd(persist);
  }
  onEnd(
    room.addPersonSwitch(() => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      lookedAt = null;
      draftRestored.value = false;
      reset();
    }),
  );
  if (options.warnOnUnload !== false) warnBeforeLeaving(room, dirty, draftKept);

  const made: NewDocument<T> = {
    draft,
    readers,
    writers,
    dirty,
    saving,
    error,
    created,
    unsavedWork: dirty,
    draftRestored,
    draftKept,
    async save() {
      const db = toValue(databaseId);
      if (db === null || db === undefined || db === "" || saving.value) return null;
      saving.value = true;
      try {
        const document = await client.createDocument<T>(db, {
          content: copyValue(draft.value),
          ...(readers.value === undefined ? {} : { readers: [...readers.value] }),
          ...(writers.value === undefined ? {} : { writers: [...writers.value] }),
          ...(options.parentId === undefined ? {} : { parentId: options.parentId }),
        });
        created.value = document;
        draft.value = start();
        error.value = null;
        draftRestored.value = false;
        persist();
        return document;
      } catch (thrown) {
        error.value = asError(thrown);
        return null;
      } finally {
        saving.value = false;
      }
    },
    discard() {
      reset();
      error.value = null;
      draftRestored.value = false;
      persist();
    },
  };
  laterDefaults.set(made, (field, value) => {
    if (defaults.has(field)) return;
    defaults.set(field, copyValue(value));
    // Part of how the document started, not a change: in the draft, and in what dirty compares with.
    const wasDirty = dirty.value;
    const started = copyValue(initial.value) as T & Record<string, unknown>;
    if (!hasField(started, field)) {
      putValue(started, field, copyValue(value));
      initial.value = started;
    }
    if (!wasDirty && !hasField(draft.value, field)) putValue(draft.value as Record<string, unknown>, field, copyValue(value));
  });
  return made;
}

/** How addDefaultValue reaches a useNewDocument's state. */
const laterDefaults = new WeakMap<object, (field: string, value: unknown) => void>();

/**
 * @internal Gives a new document a field's value when it has none: part of
 * how it starts (not a change, so the draft isn't dirty), also after a save
 * or discard() starts it again. For a form's fields, mounted after the
 * form. For the components only.
 */
export function addDefaultValue(made: NewDocument<object>, field: string, value: unknown): void {
  laterDefaults.get(made)?.(field, value);
}
