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
// unless reloadWhenClean asks for it on a draft with no changes.

import { CromDBError, type CromDBClient, type DocumentAccess, type StoredDocument } from "@cromdb/client";
import { computed, effectScope, ref, shallowRef, toValue, watch, type ComputedRef, type EffectScope, type MaybeRefOrGetter, type Ref } from "vue";
import {
  changesBetween,
  copyValue,
  pendingChanges,
  putValue,
  sameValue,
  type ChangeRules,
  type FieldChange,
  type FieldOf,
  type Snapshot,
} from "./fields.js";
import { sharedState, useCromDBContext, type CromDBContext } from "./plugin.js";
import { asError, latestOnly, onEnd, onTabReturn, tabHidden, type ComposableError } from "./util.js";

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
  /** Unsaved work: the draft has changes, or stale has changes still to look at. */
  readonly unsavedWork: ComputedRef<boolean>;
  /** Saves the draft. True when saved. */
  save(): Promise<boolean>;
  /** Puts the draft back to the document, and ends stale. */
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
  /** Ends stale without changing the draft. */
  dismiss(): void;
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
  readonly unsavedWork: ComputedRef<boolean>;
  readonly options: { computed: string[]; noRestore: string[] };
  readonly actions: Pick<EditedDocument<T>, "save" | "discard" | "reload" | "remove" | "restore" | "markEdited" | "saveAsNew" | "dismiss">;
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

const goneError = () => new CromDBError(404, "GONE", "The document was deleted, or you can no longer read it. Your version is still in the draft.");

function snapshotOf<T extends object>(document: StoredDocument<T>): Snapshot<T> {
  return { content: copyValue(document.content), readers: [...document.readers], writers: [...document.writers] };
}

function makeState<T extends object>(client: CromDBClient, db: string, id: string, options: DocumentOptions): DocumentState<T> {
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
  const merged = { computed: [...(options.computed ?? [])], noRestore: [...(options.noRestore ?? [])] };
  /** Fields the app marked as typed; markedAny once it has marked any. */
  const marked = new Set<string>();
  let markedAny = false;
  /** Fields restored since the last stale state began. */
  const restoredSince = new Set<string>();
  const loads = latestOnly();
  const checks = latestOnly();

  const dirty = computed(() => {
    const current = document.value;
    if (current === null || draft.value === null) return draft.value !== null && stale.value?.reason === "gone";
    return !sameValue(draft.value, current.content) || !sameValue([...readers.value].sort(), [...current.readers].sort()) || !sameValue([...writers.value].sort(), [...current.writers].sort());
  });
  const unsavedWork = computed(() => dirty.value || (stale.value?.pending.length ?? 0) > 0);

  function show(loaded: StoredDocument<T>): void {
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
      const loaded = await client.getDocument<T>(db, id, { signal });
      if (!loads.current(signal)) return;
      show(loaded);
      stale.value = null;
      error.value = null;
    } catch (thrown) {
      if (!loads.current(signal)) return;
      error.value = asError(thrown);
      if (thrown instanceof CromDBError && thrown.status === 404) {
        document.value = null;
        draft.value = null;
      }
    } finally {
      if (loads.current(signal)) loading.value = false;
    }
  }

  async function goneFlow(mine: Snapshot<T>): Promise<void> {
    const base = document.value === null ? null : snapshotOf(document.value);
    stale.value = { reason: "gone", mine, base, theirs: null, changes: [], pending: [], canSaveAsNew: null };
    changedElsewhere.value = "gone";
    error.value = goneError();
    try {
      const database = await client.getDatabase(db);
      if (stale.value?.reason === "gone") stale.value = { ...stale.value, canSaveAsNew: database.access.create };
    } catch {
      if (stale.value?.reason === "gone") stale.value = { ...stale.value, canSaveAsNew: false };
    }
  }

  function changedFlow(mine: Snapshot<T>, theirs: StoredDocument<T>): void {
    const base = document.value === null ? null : snapshotOf(document.value);
    const changes = changesBetween(base, mine, snapshotOf(theirs), rules());
    restoredSince.clear();
    show(theirs);
    stale.value = { reason: "changed", mine, base, theirs, changes, pending: pendingChanges(changes), canSaveAsNew: null };
    error.value = null;
  }

  async function save(): Promise<boolean> {
    const current = document.value;
    if (saving.value || draft.value === null) return false;
    if (stale.value?.reason === "gone" || current === null) {
      error.value = goneError();
      return false;
    }
    saving.value = true;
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
          changedFlow(mine, await client.getDocument<T>(db, id));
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
    if (current === null || loading.value || saving.value || stale.value?.reason === "gone") return;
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

  const checkEvery = options.checkEvery ?? 60;
  if (checkEvery !== false && checkEvery > 0) {
    const timer = setInterval(() => {
      if (!tabHidden()) void check();
    }, checkEvery * 1000);
    onEnd(() => clearInterval(timer));
  }
  if (options.checkOnFocus !== false) onEnd(onTabReturn(() => void check()));

  void load();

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
    unsavedWork,
    options: merged,
    actions: {
      save,
      discard() {
        if (document.value !== null) show(document.value);
        stale.value = null;
        restoredSince.clear();
        error.value = null;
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
          error.value = null;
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
        const old = document.value;
        // The old document's parent, unless it was top-level (its own parent).
        const kept = old !== null && old.parentId !== old.id ? old.parentId : null;
        const parentId = saveOptions.parentId === undefined ? kept : saveOptions.parentId;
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
        restoredSince.clear();
        if (changedElsewhere.value !== "gone") error.value = null;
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
    const state = scope.run(() => makeState<T>(context.client, db, id, options)) as DocumentState<T>;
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
      const { state, release } = holdDocument<T>(context, db, id, options);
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

  return {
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
    unsavedWork: computed(() => current.value?.unsavedWork.value ?? false),
    save: act("save"),
    discard: act("discard"),
    reload: act("reload"),
    remove: act("remove"),
    restore: act("restore"),
    markEdited: act("markEdited"),
    saveAsNew: act("saveAsNew"),
    dismiss: act("dismiss"),
  };
}

export interface NewDocumentOptions<T extends object> {
  /** The document this one answers or belongs to. */
  readonly parentId?: string;
  /** The draft to start with. Default: empty content. */
  readonly initial?: () => T;
  readonly readers?: readonly string[];
  readonly writers?: readonly string[];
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
  /** Makes the document. The new document, or null when refused. */
  save(): Promise<StoredDocument<T> | null>;
  /** Puts the draft back to how it started. */
  discard(): void;
}

export function useNewDocument<T extends object = Record<string, unknown>>(
  databaseId: MaybeRefOrGetter<string | null | undefined>,
  options: NewDocumentOptions<T> = {},
): NewDocument<T> {
  const { client } = useCromDBContext();
  const start = (): T => copyValue(options.initial?.() ?? ({} as T));
  const initial = start();
  const draft = ref(start()) as Ref<T>;
  const readers = ref<string[] | undefined>(options.readers === undefined ? undefined : [...options.readers]);
  const writers = ref<string[] | undefined>(options.writers === undefined ? undefined : [...options.writers]);
  const saving = ref(false);
  const error = shallowRef<ComposableError | null>(null);
  const created = shallowRef<StoredDocument<T> | null>(null);
  const dirty = computed(() => !sameValue(draft.value, initial));

  return {
    draft,
    readers,
    writers,
    dirty,
    saving,
    error,
    created,
    unsavedWork: dirty,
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
        return document;
      } catch (thrown) {
        error.value = asError(thrown);
        return null;
      } finally {
        saving.value = false;
      }
    },
    discard() {
      draft.value = start();
      readers.value = options.readers === undefined ? undefined : [...options.readers];
      writers.value = options.writers === undefined ? undefined : [...options.writers];
      error.value = null;
    },
  };
}
