// What the components share: the app's settings (texts, locale) from the
// plugin, and the form context a CromForm gives the fields and buttons
// inside it.

import { computed, inject, toValue, type ComputedRef, type InjectionKey, type MaybeRefOrGetter, type Ref } from "vue";
import type { DocumentAccess, StoredDocument } from "@cromdb/client";
import type { CromTextParams, FieldChange } from "@cromdb/vue";
import { useCromDBContext } from "@cromdb/vue/internal";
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
  save(): Promise<boolean>;
  cancel(): Promise<boolean>;
  remove(): Promise<boolean>;
}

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

/** The form around a component; throws, naming the component, when there is none. */
export function useForm(component: string): FormContext {
  const form = inject(FORM_KEY, null);
  if (form === null) throw new Error(`${component} must be inside a CromForm`);
  return form;
}

/** The buttons' shared rules. */
export function useButtons(component: string) {
  const form = useForm(component);
  const canEdit = computed(() => !form.isNew.value && form.access.value?.update === true);
  const canDelete = computed(() => !form.isNew.value && form.allowDelete.value && form.access.value?.delete === true);
  return { form, canEdit, canDelete };
}
