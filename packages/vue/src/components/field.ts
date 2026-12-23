// useCromField: what a field component needs from the CromForm around it.
// The built-in fields use it, and so can an app's own field, with
// CromFieldShell for the label and the rest around its control.

import { computed, toValue, useId, type ComputedRef, type MaybeRefOrGetter, type WritableComputedRef } from "vue";
import type { FieldChange } from "@cromdb/vue";
import { sameValue, valueAt } from "@cromdb/vue/internal";
import { useForm, type FormMode, type Texts } from "./context.js";

/** A choice in a select: a string, or a value with the text shown for it. */
export type SelectOption = string | { readonly value: unknown; readonly label: string };

export interface CromFieldOptions {
  /** The field, as a JSON Pointer into the content: "/title", "/address/city". */
  readonly name: string;
  /** "read" shows the field read only, also while the form is in edit mode. Default: the form's mode. */
  readonly mode?: MaybeRefOrGetter<FormMode | undefined>;
  /** Offer no Restore for this field after someone else saved first. */
  readonly noRestore?: MaybeRefOrGetter<boolean | undefined>;
  /** The component's name, for the error when it is used outside a form. Default "useCromField". */
  readonly component?: string;
}

export interface CromField<T> {
  /** The field's name (its JSON Pointer). */
  readonly name: string;
  /** The value shown: the document's in read mode, the draft's in edit mode. Setting it changes the draft, as typing does. */
  readonly value: WritableComputedRef<T | undefined>;
  /** The field's mode: the form's, or read when the field asks for it. */
  readonly mode: ComputedRef<FormMode>;
  /** The person may change the field now. */
  readonly editable: ComputedRef<boolean>;
  /** The field differs from the document as last loaded or saved. */
  readonly edited: ComputedRef<boolean>;
  /** After someone else saved first: the person's own value for this field, still to look at; null otherwise. */
  readonly mine: ComputedRef<FieldChange | null>;
  /** restore() may put the person's own value back. */
  readonly restorable: ComputedRef<boolean>;
  /** Puts the person's own value back into the draft. */
  restore(): void;
  /** An ID for the control, unique in the app: its label's for, and the base of other IDs. */
  readonly id: string;
  /** The form's texts. */
  readonly texts: Texts;
  /** The app's locale, for dates and numbers. */
  readonly locale: string;
}

export function useCromField<T = unknown>(options: CromFieldOptions): CromField<T> {
  const form = useForm(options.component ?? "useCromField");
  const { name } = options;
  const id = useId();
  const mode = computed<FormMode>(() => (form.mode.value === "read" ? "read" : (toValue(options.mode) ?? "edit")));
  const editable = computed(() => mode.value === "edit");
  const mine = computed(() => form.pending.value.find((change) => change.field === name) ?? null);
  return {
    name,
    value: computed({
      get: () => valueAt(form.content.value, name) as T | undefined,
      set: (value) => {
        if (editable.value) form.set(name, value);
      },
    }),
    mode,
    editable,
    edited: computed(() => mode.value === "edit" && !form.isNew.value && !sameValue(valueAt(form.content.value, name), form.saved(name))),
    mine,
    restorable: computed(() => editable.value && toValue(options.noRestore) !== true && mine.value?.restorable === true),
    restore() {
      if (editable.value && toValue(options.noRestore) !== true && mine.value?.restorable === true) form.restore(name);
    },
    id,
    texts: form.texts,
    locale: form.locale,
  };
}
