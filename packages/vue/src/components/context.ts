// What the components share: the app's settings (texts, locale) from the
// plugin, and the form context a CromForm gives the fields and buttons
// inside it.

import { computed, inject, toValue, type ComputedRef, type InjectionKey, type MaybeRefOrGetter, type Ref } from "vue";
import type { DocumentAccess, StoredDocument } from "@cromdb/client";
import type { CromTextParams, FieldChange } from "@cromdb/vue";
import { useCromDBContext } from "@cromdb/vue/internal";
import type { DescribedField } from "./described.js";
import { ENGLISH, formatText, type TextKey, type TextsProp } from "./texts.js";

/** Gives a built-in text by key, filled in. */
export type Texts = (key: TextKey, params?: CromTextParams) => string;

/**
 * The texts function for a component: its own texts prop first, then the
 * app's texts, then the app's translate(), then English.
 */
export function useTexts(own?: MaybeRefOrGetter<TextsProp | undefined>): { texts: Texts; locale: string } {
  const { settings } = useCromDBContext();
  const { locale } = settings;
  const texts: Texts = (key, params = {}) => {
    const mine = toValue(own)?.[key];
    if (mine !== undefined) return formatText(mine, params, locale);
    const app = Object.hasOwn(settings.texts, key) ? settings.texts[key] : undefined;
    if (app !== undefined) return formatText(app, params, locale);
    const english = formatText(ENGLISH[key], params, locale);
    return settings.translate?.(key, params, english) ?? english;
  };
  return { texts, locale };
}

/** What the person may do: read, or edit. */
export type FormMode = "read" | "edit";

/** What a CromForm gives what is inside it. */
export interface FormContext {
  /** The form's mode. */
  readonly mode: ComputedRef<FormMode>;
  /** A new document, not saved yet. */
  readonly isNew: ComputedRef<boolean>;
  /** The content shown: the document's in read mode, the draft's in edit mode. null while loading. */
  readonly content: ComputedRef<Record<string, unknown> | null>;
  /** The document as last loaded or saved; null for a new one. */
  readonly document: Readonly<Ref<StoredDocument | null>>;
  /** What the person may do with it; null for a new one, or while loading. */
  readonly access: Readonly<Ref<DocumentAccess | null>>;
  /** The draft differs from the document. */
  readonly dirty: ComputedRef<boolean>;
  readonly saving: Readonly<Ref<boolean>>;
  /** The changes someone else's save left to look at, by field. */
  readonly pending: ComputedRef<readonly FieldChange[]>;
  /** Puts a value in the draft, as the person's own change. */
  set(field: string, value: unknown): void;
  /** The value the document has, for a field ("edited" compares with it). */
  saved(field: string): unknown;
  /** Puts the person's own value back, after someone else saved first. */
  restore(field: string): void;
  /** The texts of the form, with its thing filled in. */
  readonly texts: Texts;
  readonly locale: string;
  /** Delete is offered. */
  readonly allowDelete: ComputedRef<boolean>;
  edit(): void;
  /** Saves; when the document went, saves the person's version as a new document. */
  save(): Promise<boolean>;
  cancel(): Promise<boolean>;
  remove(): Promise<boolean>;
  /** The document went (deleted, or no longer readable) while the person had work: the draft is their version. */
  readonly gone: ComputedRef<boolean>;
  /** The session ended: nothing can be saved until the person signs in again. */
  readonly sessionEnded: Readonly<Ref<boolean>>;
  /** What Save does now: save, save as a new document (the document went), or save it as a new one on its own (its parent went too); null: nothing can be saved. */
  readonly saveAs: ComputedRef<SaveAs | null>;
  /** A field may save on change now: the document is shown in read mode and the person may change it. */
  readonly canSaveChange: ComputedRef<boolean>;
  /** Saves one field at once (save-on-change). */
  saveChange(field: string, value: unknown): Promise<SaveChangeResult>;
  /** A field whose value is worked out from the content (derive): written into the draft when its inputs change, and before each save. Returns what removes it. */
  addDerived(field: string, derive: (content: Record<string, unknown>) => unknown): () => void;
  /** A field's value for a new document that has none (default). */
  addDefault(field: string, value: unknown): void;
  /** A field tells the form what it is, for the conflict resolver. Returns what removes it. */
  addField?(field: DescribedField): () => void;
  /** Asks before unsaved changes are thrown away; true when the person says so, or there are none. */
  confirmDiscard(): Promise<boolean>;
  /** The form is inside another (a list's row in a form): it is drawn as a group, not a form element, and Save is a plain button. */
  readonly nested?: boolean;
  /** Where a field keeps its save-on-change note, when the form's list keeps it (a row, drawn again when it moves to another group). */
  readonly fieldNote?: (field: string) => Ref<FieldNote | null>;
}

/** A save-on-change note: why a change wasn't saved, or who had already made it (a person ID). */
export type FieldNote = { readonly text: string } | { readonly alreadyMadeBy: string };

/** The documents of a CromFormGroup, by the names its fields give as doc. */
export interface FormGroupContext {
  /** The document's form context; throws, naming the known ones, for a name the group doesn't have. */
  document(name: string, component: string): FormContext;
}

/** What the banner shows. */
export type BannerState = "loading" | "openFailed" | "saveFailed" | "deleteFailed" | "sessionEnded" | "gone" | "stale" | "alreadyMade" | "restored" | "conflict";

/** What a replaced banner can do, for its buttons. */
export interface BannerActions {
  /** Session ended: sign in again (the person's work is kept in the tab). */
  signIn(): void;
  /** Someone else saved first: done looking at the person's own values. */
  dismiss(): void;
  /** Throws the person's changes away, asking first (restored changes, a document that went). */
  discard(): Promise<boolean>;
  /** The document went: saves the person's version as a new document. */
  saveAsNew(): Promise<boolean>;
  /** The document and its parent went: saves it as a new document on its own. */
  saveAsNewOnItsOwn(): Promise<boolean>;
  /** In conflict, with no conflictLink and no conflict slot: opens the form's resolver (CromConflictResolver) in a dialog. */
  resolveConflict(): void;
}

/** What the form's Save does. */
export type SaveAs = "save" | "new" | "newOnItsOwn";

/**
 * How a save-on-change went: saved; alreadyMade, someone saved first with
 * the same value, so nothing needed saving (the document was loaded again);
 * stale, someone saved first and nothing was merged (the document was
 * loaded again); refused, the document has
 * unsaved changes or can't be changed now; denied, the server refused it
 * for access (403); unreachable, no answer came from the server; failed,
 * any other error.
 */
export type SaveChangeResult = "saved" | "alreadyMade" | "stale" | "refused" | "denied" | "unreachable" | "failed";

/** A question for CromConfirmDialog's ask(). */
export interface ConfirmOptions {
  readonly title: string;
  readonly text?: string;
  /** The button that says yes. */
  readonly confirm: string;
  /** The button that says no. Default: the "dialog.cancel" text. */
  readonly cancel?: string;
  /** Yes destroys something: the yes button is drawn as a warning, and no has the focus. */
  readonly danger?: boolean;
}

export const FORM_KEY: InjectionKey<FormContext> = Symbol("cromdb-form");
export const FORM_GROUP_KEY: InjectionKey<FormGroupContext> = Symbol("cromdb-form-group");

/**
 * The form around a component; throws, naming the component, when there is
 * none. With doc, the document of that name in the CromFormGroup around it.
 */
export function useForm(component: string, doc?: string): FormContext {
  if (doc !== undefined) {
    const group = inject(FORM_GROUP_KEY, null);
    if (group === null) throw new Error(`${component} has doc="${doc}", so it must be inside a CromFormGroup`);
    return group.document(doc, component);
  }
  const form = inject(FORM_KEY, null);
  if (form === null) throw new Error(`${component} must be inside a CromForm or a CromFormGroup`);
  return form;
}

/** The buttons' shared rules. */
export function useButtons(component: string) {
  const form = useForm(component);
  const canEdit = computed(() => !form.isNew.value && form.access.value?.update === true);
  const canDelete = computed(() => !form.isNew.value && form.allowDelete.value && form.access.value?.delete === true);
  return { form, canEdit, canDelete };
}
