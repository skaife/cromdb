// One document in a form: what CromForm shows, and what CromFormGroup holds
// once per document. It opens the document (or starts a new one), keeps the
// person's draft, works out the banner, and gives the fields and buttons
// inside their FormContext. The mode is shared: a group's documents go into
// edit mode together.

import { computed, ref, shallowReactive, shallowRef, watch, type ComputedRef, type Ref } from "vue";
import type { DocumentAccess, StoredDocument } from "@cromdb/client";
import { useDocument, useNewDocument, usePersonName, useSession, type EditedDocument, type FieldChange, type Stale } from "@cromdb/vue";
import { addComputedFields, addDefaultValue, copyValue, putValue, sameValue, valueAt } from "@cromdb/vue/internal";
import { useTexts, type BannerActions, type BannerState, type ConfirmOptions, type FormContext, type FormMode, type SaveAs, type SaveChangeResult, type Texts } from "./context.js";
import { useFieldRegistry, type DescribedField } from "./described.js";
import { errorText, unreachable } from "./errors.js";
import { formatMoment } from "./format.js";
import type { KeptAlreadyMade } from "./list.js";
import { useOtherVersions, type KeptOthers } from "./others.js";
import type { TextsProp } from "./texts.js";

type Content = Record<string, unknown>;

/**
 * Computed access: the readers and writers a document should have, worked
 * out from its content (an assignee who may change it, say), and the
 * document as last saved (null for a new one). Applied before each save;
 * a list left out stays as it is.
 */
export type AccessRule = (content: Content, document: StoredDocument | null) => { readonly readers?: readonly string[]; readonly writers?: readonly string[] };

export interface FormDocumentOptions {
  readonly db: () => string;
  /** The document's ID; null for a new one. */
  readonly id: () => string | null;
  readonly thing: () => string;
  readonly texts: () => TextsProp | undefined;
  readonly parentId?: string | undefined;
  readonly initial?: (() => Content) | undefined;
  readonly checkEvery: number | false;
  readonly checkOnFocus: boolean;
  /** The document, when the form's list already has it (a row): shown with no GET. */
  readonly document?: (() => StoredDocument | null) | undefined;
  readonly allowDelete: () => boolean;
  readonly afterSave: () => "read" | "stay" | "reset";
  readonly parentGone: () => "ask" | "top-level" | "keep";
  readonly conflictLink: () => ((id: string) => string) | undefined;
  /** The app gave a conflict slot. */
  readonly hasConflictSlot: () => boolean;
  readonly access: () => AccessRule | undefined;
  /** The mode the person chose; shared by a group's documents. */
  readonly chosenMode: Ref<FormMode>;
  readonly setMode: (mode: FormMode) => void;
  /** Asks the person (CromConfirmDialog). */
  readonly ask: (question: ConfirmOptions) => Promise<boolean>;
  /** A document was saved: the form's saved event, for a save that changes one field at once. */
  readonly onChangeSaved: (document: StoredDocument) => void;
  /** The form's Save and Cancel (a group's act on all its documents), for the buttons, Enter and the banner. */
  readonly controls: () => { save(): Promise<boolean>; cancel(): Promise<boolean> };
  /** Where the "already made" banner is kept, when the form's list keeps it (a row, drawn again when it moves to another group). */
  readonly alreadyMade?: Ref<KeptAlreadyMade | null> | undefined;
  /** Where who made the other versions of a document in conflict is kept, the same way. */
  readonly otherVersions?: Ref<KeptOthers | null> | undefined;
}

/**
 * How saving one document went: saved (also when someone else had already
 * made the same changes, so nothing needed saving); false, someone saved
 * first or it went (the form shows it); or the error.
 */
export type DocumentSaveResult = true | false | Error;

/** What the banner shows, for CromFormBanner and the banner slot. */
export interface BannerView {
  readonly state: ComputedRef<BannerState | null>;
  readonly title: ComputedRef<string>;
  readonly text: ComputedRef<string>;
  readonly message: ComputedRef<string | null>;
  readonly role: ComputedRef<"alert" | "status">;
  readonly className: ComputedRef<string>;
  readonly conflictHref: ComputedRef<string | null>;
  readonly hasConflictLink: ComputedRef<boolean>;
  /** The conflict button's or link's text: Resolve the conflict, or See the versions for someone who may not change the document. */
  readonly conflictAction: ComputedRef<string>;
  readonly currentId: Readonly<Ref<string | null>>;
  readonly actions: BannerActions;
  readonly texts: Texts;
}

export interface FormDocument {
  /** What the fields and buttons inside use. */
  readonly context: FormContext;
  readonly banner: BannerView;
  /** The form's fields for this document, as they describe themselves, for the conflict resolver. */
  readonly fields: ComputedRef<readonly DescribedField[]>;
  /** The document as last loaded or saved (or just made). */
  readonly shownDocument: ComputedRef<StoredDocument<Content> | null>;
  readonly mode: ComputedRef<FormMode>;
  readonly isNew: ComputedRef<boolean>;
  readonly content: ComputedRef<Content | null>;
  readonly dirty: ComputedRef<boolean>;
  readonly unsavedWork: ComputedRef<boolean>;
  readonly saving: ComputedRef<boolean>;
  readonly access: ComputedRef<DocumentAccess | null>;
  readonly gone: ComputedRef<boolean>;
  readonly goneEmpty: ComputedRef<boolean>;
  readonly stale: Readonly<Ref<Stale<Content> | null>>;
  readonly texts: Texts;
  readonly locale: string;
  /** Who made it and who saved it last, for the line under the fields. */
  readonly meta: ComputedRef<string>;
  /** Saves the document, if it has anything to save; does not change the mode. null: nothing to save. */
  saveDocument(): Promise<{ readonly result: DocumentSaveResult; readonly document: StoredDocument | null } | null>;
  /** Puts the draft back, without asking. */
  discardDocument(): void;
  /** The document went: saves the person's version as a new document; does not change the mode. */
  saveAsNew(onItsOwn?: boolean): Promise<StoredDocument | null>;
  remove(): Promise<boolean>;
  dismiss(): void;
  /** Ends a failure the banner shows. */
  clearFailure(): void;
  /** Loads the document again (after its conflict was resolved). */
  reload(): Promise<void>;
}

export function useFormDocument(options: FormDocumentOptions): FormDocument {
  const own = useTexts(options.texts);
  const texts: Texts = (key, params = {}) => own.texts(key, { thing: options.thing(), ...params });
  const session = useSession();

  /** The document shown: the id given, or the one a new document became. */
  const currentId = ref<string | null>(options.id());
  watch(options.id, (id) => {
    currentId.value = id;
  });
  const isNew = computed(() => currentId.value === null);

  const given = options.document;
  const existing: EditedDocument<Content> = useDocument<Content>(options.db, currentId, {
    checkEvery: options.checkEvery,
    checkOnFocus: options.checkOnFocus,
    ...(given === undefined ? {} : { document: () => given() }),
  });
  const fresh = useNewDocument<Content>(() => (isNew.value ? options.db() : null), {
    ...(options.parentId === undefined ? {} : { parentId: options.parentId }),
    ...(options.initial === undefined ? {} : { initial: options.initial }),
  });
  // Readers and writers come from the access rule, so they are never the person's own change.
  if (options.access() !== undefined) addComputedFields(existing as EditedDocument<object>, ["readers", "writers"]);

  /** A document this form just made, shown until it has loaded under its ID. */
  const made = shallowRef<StoredDocument<Content> | null>(null);
  const shownDocument = computed(() => existing.document.value ?? (made.value !== null && made.value.id === currentId.value ? made.value : null));
  const access = computed<DocumentAccess | null>(() => (isNew.value ? null : (existing.access.value ?? shownDocument.value?.access ?? null)));
  const errorCode = computed(() => {
    const error = existing.error.value;
    return error !== null && "code" in error ? error.code : null;
  });

  /** The document went and the person's version is kept: stale with reason gone. */
  const goneState = computed(() => (!isNew.value && existing.stale.value?.reason === "gone" ? existing.stale.value : null));
  /** The document went while the person had work: kept, or found by a check before a save. */
  const gone = computed(() => !isNew.value && (goneState.value !== null || (existing.changedElsewhere.value === "gone" && existing.unsavedWork.value)));
  /** The document went and there is nothing of the person's to keep. */
  const goneEmpty = computed(() => !isNew.value && !gone.value && existing.changedElsewhere.value === "gone");
  /** Saving it as a new document was refused because its parent went too. */
  const parentGone = computed(() => goneState.value !== null && errorCode.value === "PARENT_GONE");

  // Unsaved work that came back from the tab's storage is shown where it can be saved.
  watch(
    () => existing.draftRestored.value,
    (restored) => {
      if (restored) options.setMode("edit");
    },
    { immediate: true },
  );
  watch(goneEmpty, (now) => {
    if (now) options.setMode("read");
  });
  const mode = computed<FormMode>(() => {
    if (isNew.value || gone.value) return "edit";
    if (goneEmpty.value) return "read";
    if (options.chosenMode.value === "edit" && access.value?.update !== true) return "read";
    return options.chosenMode.value;
  });

  /** The draft the person edits: the new document's, or the document's. */
  const draft = (): Content | null => (isNew.value ? fresh.draft.value : existing.draft.value);
  const content = computed<Content | null>(() => {
    if (isNew.value) return fresh.draft.value;
    if (goneEmpty.value) return null;
    if (mode.value === "edit") return existing.draft.value;
    return shownDocument.value?.content ?? null;
  });
  const dirty = computed(() => (isNew.value ? fresh.dirty.value : existing.dirty.value));
  const unsavedWork = computed(() => (isNew.value ? fresh.dirty.value : existing.unsavedWork.value));
  const saving = computed(() => (isNew.value ? fresh.saving.value : existing.saving.value));
  const pending = computed<readonly FieldChange[]>(() => (isNew.value ? [] : (existing.stale.value?.pending ?? [])));
  const restored = computed(() => (isNew.value ? fresh.draftRestored.value : existing.draftRestored.value));

  // Stored derived values (a field's derive): written into the draft when what they are made from changes, and before each save.
  const derived = shallowReactive(new Map<string, (content: Content) => unknown>());
  /** Brings every derived field in content up to date; the fields that changed, with their values. */
  function deriveInto(content: Content): Map<string, unknown> {
    const changed = new Map<string, unknown>();
    for (const [field, derive] of derived) {
      const value = derive(content);
      if (sameValue(value, valueAt(content, field))) continue;
      putValue(content, field, copyValue(value));
      changed.set(field, value);
    }
    return changed;
  }
  function applyDerived(): void {
    const target = draft();
    if (target !== null) deriveInto(target);
  }
  watch(
    () => {
      const target = mode.value === "edit" ? draft() : null;
      return target === null ? null : [...derived].map(([field, derive]) => [field, derive(target)]);
    },
    (now, before) => {
      // Not on going into edit mode: a document saved under older rules changes only when its inputs do, or when saved.
      // Nor when another version is loaded with the same inputs (someone saved first): its stored values stay as they are.
      if (now !== null && before !== null && before !== undefined && !sameValue(now, before)) applyDerived();
    },
  );

  /** The readers and writers the access rule gives content; a list the rule leaves out is absent. */
  function accessFor(content: Content): { readers?: string[]; writers?: string[] } {
    const rule = options.access();
    if (rule === undefined) return {};
    const wanted = rule(content, isNew.value ? null : shownDocument.value);
    return {
      ...(wanted.readers === undefined ? {} : { readers: [...wanted.readers] }),
      ...(wanted.writers === undefined ? {} : { writers: [...wanted.writers] }),
    };
  }
  function applyAccess(): void {
    const target = draft();
    if (target === null) return;
    const wanted = accessFor(target);
    const lists = isNew.value ? fresh : existing;
    if (wanted.readers !== undefined) lists.readers.value = wanted.readers;
    if (wanted.writers !== undefined) lists.writers.value = wanted.writers;
  }

  const saveAs = computed<SaveAs | null>(() => {
    const now = goneState.value;
    if (now === null) return "save";
    if (parentGone.value) return options.parentGone() === "keep" ? null : "newOnItsOwn";
    // Not known yet whether the person may make documents here: nothing to offer for a moment.
    return now.canSaveAsNew === true ? "new" : null;
  });

  /** What failed last, until the next try or edit. */
  const failed = ref<"saveFailed" | "deleteFailed" | null>(null);
  /** The failure's text, when the form says it in its own words. */
  const failedText = ref<string | null>(null);
  function fail(what: "saveFailed" | "deleteFailed" | null, text: string | null = null): void {
    failed.value = what;
    failedText.value = text;
  }

  /**
   * A save found the person's changes already made: who made them, how
   * many, and the version they are in. Shown while that version is. (A
   * save-on-change says it in the field's note instead.)
   */
  const madeKept = options.alreadyMade ?? shallowRef<KeptAlreadyMade | null>(null);
  // The person goes back to editing, or changes something: it is old news.
  watch(mode, (now, before) => {
    if (now === "edit" && before === "read" && madeKept.value !== null) {
      madeKept.value = null;
      existing.dismiss();
    }
  });
  watch(dirty, (now) => {
    if (now) madeKept.value = null;
  });
  const alreadyMade = computed(() => {
    const made = madeKept.value;
    return made !== null && !isNew.value && shownDocument.value?.version === made.version ? made : null;
  });

  const bannerState = computed<BannerState | null>(() => {
    if (session.sessionEnded.value) return "sessionEnded";
    if (failed.value !== null) return failed.value;
    if (gone.value || goneEmpty.value) return "gone";
    if (!isNew.value && shownDocument.value === null) return existing.error.value !== null ? "openFailed" : "loading";
    if (!isNew.value && existing.stale.value?.reason === "changed") return "stale";
    if (alreadyMade.value !== null) return "alreadyMade";
    if (restored.value) return "restored";
    if (!isNew.value && existing.inConflict.value) return "conflict";
    return null;
  });

  const message = computed(() => {
    const state = bannerState.value;
    if (state !== "openFailed" && state !== "saveFailed" && state !== "deleteFailed") return null;
    return (isNew.value ? fresh.error.value : existing.error.value)?.message ?? null;
  });

  /** Whoever saved the version now in the form, after someone else saved first. */
  const theirs = usePersonName(() => existing.stale.value?.theirs?.updatedBy);
  /** Whoever already made the person's changes. */
  const madeBy = usePersonName(() => alreadyMade.value?.by);
  /** Who made the versions of a conflict that aren't shown. */
  const conflictText = useOtherVersions({
    db: options.db,
    document: () => (isNew.value || !existing.inConflict.value ? null : shownDocument.value),
    texts,
    locale: own.locale,
    kept: options.otherVersions,
  });
  const hasConflictLink = computed(() => options.hasConflictSlot() || options.conflictLink() !== undefined);

  const bannerTitle = computed(() => {
    switch (bannerState.value) {
      case "openFailed":
        return texts("form.openFailed.title");
      case "saveFailed":
        return texts("form.saveFailed.title");
      case "deleteFailed":
        return texts("form.deleteFailed.title");
      case "sessionEnded":
        return texts("form.session.title");
      case "gone":
        return texts("form.gone.title");
      case "stale": {
        if (theirs.isYou.value) return texts("form.stale.you.title");
        const name = theirs.name.value;
        return name === null ? texts("form.stale.someone.title") : texts("form.stale.title", { name });
      }
      case "alreadyMade": {
        const count = alreadyMade.value?.count ?? 1;
        if (madeBy.isYou.value) return texts("form.alreadyMade.you.title", { count });
        const name = madeBy.name.value;
        return name === null ? texts("form.alreadyMade.someone.title", { count }) : texts("form.alreadyMade.title", { name, count });
      }
      case "restored":
        return texts("form.restored.title");
      case "conflict":
        return texts("form.conflict.title");
      default:
        return "";
    }
  });

  const bannerText = computed(() => {
    switch (bannerState.value) {
      case "openFailed":
      case "saveFailed":
      case "deleteFailed":
        return failedText.value ?? errorText(
            isNew.value ? fresh.error.value : existing.error.value,
            texts,
            bannerState.value === "saveFailed" ? "change" : bannerState.value === "deleteFailed" ? "delete" : undefined,
          ) ?? "";
      case "sessionEnded": {
        if (!unsavedWork.value) return texts("form.session.text");
        const kept = isNew.value ? fresh.draftKept.value : existing.draftKept.value;
        return kept ? texts("form.session.kept") : texts("form.session.notKept");
      }
      case "gone": {
        if (goneEmpty.value) return texts("form.gone.empty");
        const more = parentGone.value
          ? options.parentGone() === "keep"
            ? texts("form.parentGone.keep")
            : texts("form.parentGone.text")
          : goneState.value?.canSaveAsNew === false
            ? texts("form.gone.noCreate")
            : null;
        return more === null ? texts("form.gone.text") : `${texts("form.gone.text")} ${more}`;
      }
      case "stale": {
        if (theirs.isYou.value) return texts("form.stale.you.text");
        const name = theirs.name.value;
        return name === null ? texts("form.stale.someone.text") : texts("form.stale.text", { name });
      }
      case "alreadyMade":
        return texts("form.alreadyMade.text");
      case "restored":
        return texts("form.restored.text");
      case "conflict":
        return conflictText.value ?? texts("form.conflict.text");
      default:
        return "";
    }
  });

  /** Gone, and the session ended, are said at once (alert); the others politely (status). */
  const bannerRole = computed(() =>
    bannerState.value === "stale" || bannerState.value === "alreadyMade" || bannerState.value === "restored" || bannerState.value === "conflict" ? "status" : "alert",
  );
  const bannerClass = computed(() => {
    switch (bannerState.value) {
      case "sessionEnded":
        return "crom-banner--session";
      case "gone":
        return "crom-banner--gone";
      case "stale":
        return "crom-banner--stale";
      case "alreadyMade":
        return "crom-banner--already-made";
      case "restored":
        return "crom-banner--restored";
      case "conflict":
        return "crom-banner--conflict";
      default:
        return "crom-banner--error";
    }
  });

  const creator = usePersonName(() => shownDocument.value?.createdBy);
  const saver = usePersonName(() => shownDocument.value?.updatedBy);
  const meta = computed(() => {
    const document = shownDocument.value;
    if (document === null) return "";
    const someone = texts("person.unknown");
    const creatorName = creator.name.value ?? someone;
    if (document.updatedAt === document.createdAt) return texts("form.meta.created", { creator: creatorName, when: formatMoment(document.createdAt, own.locale) });
    return texts("form.meta.saved", { creator: creatorName, saver: saver.name.value ?? someone, when: formatMoment(document.updatedAt, own.locale) });
  });

  function set(field: string, value: unknown): void {
    fail(null);
    if (isNew.value) {
      putValue(fresh.draft.value, field, value);
      return;
    }
    const target = existing.draft.value;
    if (target === null) return;
    putValue(target, field, value);
    existing.markEdited(field as `/${string}`);
  }

  async function saveAsNew(onItsOwn = false): Promise<StoredDocument | null> {
    if (goneState.value === null || saving.value || session.sessionEnded.value) return null;
    fail(null);
    applyDerived();
    applyAccess();
    const created = await existing.saveAsNew(onItsOwn ? { parentId: null } : {});
    if (created === null) {
      if (parentGone.value) {
        if (!onItsOwn && options.parentGone() === "top-level") return saveAsNew(true);
      } else {
        fail("saveFailed");
      }
      return null;
    }
    made.value = created;
    currentId.value = created.id;
    return created;
  }

  async function saveDocument(): Promise<{ readonly result: DocumentSaveResult; readonly document: StoredDocument | null } | null> {
    if (saving.value || session.sessionEnded.value) return null;
    if (goneState.value !== null) {
      if (saveAs.value === null) return null;
      const created = await saveAsNew(saveAs.value === "newOnItsOwn");
      return { result: created === null ? (existing.error.value ?? false) : true, document: created };
    }
    if (!dirty.value) return null;
    fail(null);
    applyDerived();
    applyAccess();
    if (isNew.value) {
      const document = await fresh.save();
      if (document === null) {
        fail("saveFailed");
        return { result: fresh.error.value ?? new Error("not saved"), document: null };
      }
      if (options.afterSave() !== "reset") {
        made.value = document;
        currentId.value = document.id;
      }
      return { result: true, document };
    }
    madeKept.value = null;
    const saved = await existing.save();
    const already = existing.alreadyMade.value;
    if (saved && already !== null) madeKept.value = { by: already.theirs.updatedBy, count: already.changes.length, version: already.theirs.version };
    if (!saved) {
      // Someone else saving first, and the document going, are states of their own, not failures.
      if (existing.stale.value !== null) return { result: false, document: null };
      if (!session.sessionEnded.value) fail("saveFailed");
      return { result: existing.error.value ?? false, document: null };
    }
    return { result: true, document: existing.document.value };
  }

  function discardDocument(): void {
    fail(null);
    if (isNew.value) fresh.discard();
    else existing.discard();
  }

  async function remove(): Promise<boolean> {
    if (isNew.value || !options.allowDelete() || access.value?.delete !== true) return false;
    const yes = await options.ask({
      title: texts("confirm.delete.title"),
      text: texts("confirm.delete.text"),
      confirm: texts("confirm.delete.confirm"),
      danger: true,
    });
    if (!yes) return false;
    fail(null);
    if (await existing.remove()) return true;
    if (errorCode.value === "STALE_VERSION") {
      // Someone saved it meanwhile: the person sees that version before deciding again.
      await existing.reload();
      fail("deleteFailed", texts("form.deleteFailed.stale"));
    } else if (existing.changedElsewhere.value !== "gone") {
      fail("deleteFailed");
    }
    return false;
  }

  const canSaveChange = computed(
    () => !isNew.value && mode.value === "read" && !goneEmpty.value && !session.sessionEnded.value && shownDocument.value !== null && access.value?.update === true,
  );

  /**
   * What a normal save would also change with field set to value: derived
   * fields and the access rule's readers and writers, worked out from the
   * document as loaded. Only values that differ from it.
   */
  function alsoChanged(field: string, value: unknown): Record<string, unknown> {
    const document = shownDocument.value;
    if (document === null || field === "readers" || field === "writers") return {};
    const content = copyValue(document.content) as Content;
    putValue(content, field, copyValue(value));
    const also: Record<string, unknown> = Object.fromEntries(deriveInto(content));
    const wanted = accessFor(content);
    if (wanted.readers !== undefined && !sameValue(wanted.readers, document.readers)) also["readers"] = wanted.readers;
    if (wanted.writers !== undefined && !sameValue(wanted.writers, document.writers)) also["writers"] = wanted.writers;
    return also;
  }

  async function saveChange(field: string, value: unknown): Promise<SaveChangeResult> {
    if (!canSaveChange.value || existing.unsavedWork.value || existing.saving.value) return "refused";
    fail(null);
    if (await existing.saveChange(field as `/${string}`, value, alsoChanged(field, value))) {
      const document = existing.document.value;
      if (document !== null) options.onChangeSaved(document);
      return existing.alreadyMade.value !== null ? "alreadyMade" : "saved";
    }
    if (errorCode.value === "STALE_VERSION") return "stale";
    if (existing.unsavedWork.value) return "refused";
    const error = existing.error.value;
    if (unreachable(error)) return "unreachable";
    return error !== null && "status" in error && error.status === 403 ? "denied" : "failed";
  }

  function edit(): void {
    if (!isNew.value && !goneEmpty.value && access.value?.update === true) options.setMode("edit");
  }

  /** Asks before throwing changes away; true when the person says so, or there are none. */
  async function confirmDiscard(): Promise<boolean> {
    if (!unsavedWork.value) return true;
    return options.ask({
      title: texts("confirm.discard.title"),
      text: texts("confirm.discard.text"),
      confirm: texts("confirm.discard.confirm"),
      cancel: texts("confirm.discard.keep"),
      danger: true,
    });
  }

  const actions: BannerActions = {
    signIn: () => session.login(),
    dismiss: () => existing.dismiss(),
    discard: () => options.controls().cancel(),
    saveAsNew: async () => (await saveAsNew(false)) !== null,
    saveAsNewOnItsOwn: async () => (await saveAsNew(true)) !== null,
    // CromForm opens its resolver dialog.
    resolveConflict: () => undefined,
  };

  const registry = useFieldRegistry();
  const context: FormContext = {
    addField: registry.add,
    mode,
    isNew,
    content,
    document: shownDocument,
    access,
    dirty,
    saving,
    pending,
    set,
    saved: (field) => (isNew.value ? undefined : valueAt(shownDocument.value?.content, field)),
    restore: (field) => existing.restore(field as `/${string}`),
    texts,
    locale: own.locale,
    allowDelete: computed(() => options.allowDelete()),
    edit,
    save: () => options.controls().save(),
    cancel: () => options.controls().cancel(),
    remove,
    gone,
    sessionEnded: session.sessionEnded,
    saveAs,
    canSaveChange,
    saveChange,
    addDerived(field, derive) {
      derived.set(field, derive);
      addComputedFields(existing as EditedDocument<object>, [field]);
      return () => {
        if (derived.get(field) === derive) derived.delete(field);
      };
    },
    addDefault(field, value) {
      addDefaultValue(fresh as never, field, value);
    },
    confirmDiscard,
  };

  return {
    context,
    fields: registry.fields,
    banner: {
      state: bannerState,
      title: bannerTitle,
      text: bannerText,
      message,
      role: bannerRole,
      className: bannerClass,
      conflictHref: computed(() => {
        const link = options.conflictLink();
        return link === undefined || currentId.value === null ? null : link(currentId.value);
      }),
      hasConflictLink,
      conflictAction: computed(() => (access.value?.update === true ? texts("form.conflict.link") : texts("form.conflict.see"))),
      currentId,
      actions,
      texts,
    },
    shownDocument,
    mode,
    isNew,
    content,
    dirty,
    unsavedWork,
    saving,
    access,
    gone,
    goneEmpty,
    stale: existing.stale,
    texts,
    locale: own.locale,
    meta,
    saveDocument,
    discardDocument,
    saveAsNew,
    remove,
    dismiss: () => existing.dismiss(),
    clearFailure: () => fail(null),
    reload: () => existing.reload(),
  };
}
