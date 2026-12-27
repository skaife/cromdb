// useCromField: what a field component needs from the CromForm around it.
// The built-in fields use it, and so can an app's own field, with
// CromFieldShell for the label and the rest around its control.

import { computed, getCurrentInstance, onScopeDispose, ref, shallowRef, toValue, useId, type ComputedRef, type MaybeRefOrGetter, type Ref, type WritableComputedRef } from "vue";
import { usePersonName, type FieldChange } from "@cromdb/vue";
import { sameValue, valueAt } from "@cromdb/vue/internal";
import { startDescription } from "./described.js";
import { useForm, type FieldNote, type FormMode, type Texts } from "./context.js";

/** A choice in a select: a string, or a value with the text shown for it. */
export type SelectOption = string | { readonly value: unknown; readonly label: string };

/** A person to choose in a CromPersonField, as the app knows them. */
export interface PersonOption {
  readonly id: string;
  readonly name: string;
}

/** The props every field takes, besides its own. */
export interface FieldProps {
  /** The field, as a JSON Pointer into the content: "/title", "/address/city". */
  name: string;
  label: string;
  /** In a CromFormGroup: the name of the group's document the field belongs to. Default: the group's first, or the CromForm around it. */
  doc?: string;
  /** "read" shows the field read only, also while the form is in edit mode. */
  mode?: "read" | "edit";
  /** Offer no Restore for this field after someone else saved first. */
  noRestore?: boolean;
  /** In read mode, save the field as soon as it is changed (see useCromField). */
  saveOnChange?: boolean;
  /**
   * A stored value worked out from the content: written into the draft when
   * what it reads changes, and before each save; never the person's own
   * change. The field is shown read only. For filtering and snapshots:
   * documents saved under an older rule change only when saved again.
   */
  derive?: (content: Record<string, unknown>) => unknown;
  /** The value of a new document that has none: part of how it starts, not a change. */
  default?: unknown;
  /** A short help text under the control. */
  hint?: string;
}

/** useCromField's options from a field's props. */
export function fieldOptions(props: FieldProps, component: string): CromFieldOptions {
  return {
    name: props.name,
    ...(props.doc === undefined ? {} : { doc: props.doc }),
    mode: () => props.mode,
    noRestore: () => props.noRestore,
    saveOnChange: () => props.saveOnChange,
    ...(props.derive === undefined ? {} : { derive: props.derive }),
    ...(props.default === undefined ? {} : { default: props.default }),
    component,
  };
}

export interface CromFieldOptions {
  /** The field, as a JSON Pointer into the content: "/title", "/address/city". */
  readonly name: string;
  /** In a CromFormGroup: the name of the group's document the field belongs to. Default: the group's first, or the CromForm around it. */
  readonly doc?: string;
  /** "read" shows the field read only, also while the form is in edit mode. Default: the form's mode. */
  readonly mode?: MaybeRefOrGetter<FormMode | undefined>;
  /** Offer no Restore for this field after someone else saved first. */
  readonly noRestore?: MaybeRefOrGetter<boolean | undefined>;
  /**
   * In a form in read mode, the field is still a control, for a person who
   * may change the document, and saves as soon as it is changed, that field
   * alone. If someone saved meanwhile, nothing is merged: the field shows
   * the current value and a note says the change wasn't saved, or, when
   * they had made the same change, who already made it. In edit mode it is
   * part of the draft, like any field.
   */
  readonly saveOnChange?: MaybeRefOrGetter<boolean | undefined>;
  /**
   * A stored value worked out from the content: written into the draft when
   * what it reads changes, and before each save, and never counted as the
   * person's own change. The field is read only.
   */
  readonly derive?: (content: Record<string, unknown>) => unknown;
  /** The value of a new document that has none: part of how it starts, not a change. */
  readonly default?: unknown;
  /** The component's name, for the error when it is used outside a form. Default "useCromField". */
  readonly component?: string;
}

export interface CromFieldState<T> {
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
  /** The field saves on change now (save-on-change, in read mode, for a person who may change the document). */
  readonly savesOnChange: ComputedRef<boolean>;
  /** A change is being saved (save-on-change). */
  readonly saving: ComputedRef<boolean>;
  /** Why the last change wasn't saved, or who had already made it (save-on-change); null when it was saved, or before any. */
  readonly note: Readonly<Ref<string | null>>;
  /** What the note is: notSaved (the change wasn't saved), or alreadyMade (someone had made the same change: nothing to do). */
  readonly noteKind: ComputedRef<"notSaved" | "alreadyMade" | null>;
  /** An ID for the control, unique in the app: its label's for, and the base of other IDs. */
  readonly id: string;
  /** The form's texts. */
  readonly texts: Texts;
  /** The app's locale, for dates and numbers. */
  readonly locale: string;
}

export function useCromField<T = unknown>(options: CromFieldOptions): CromFieldState<T> {
  const form = useForm(options.component ?? "useCromField", options.doc);
  const { name } = options;
  const id = useId();
  const derived = options.derive !== undefined;
  if (options.derive !== undefined) onScopeDispose(form.addDerived(name, options.derive));
  if (options.default !== undefined) form.addDefault(name, options.default);
  const savesOnChange = computed(() => !derived && form.mode.value === "read" && toValue(options.saveOnChange) === true && form.canSaveChange.value);
  const mode = computed<FormMode>(() => {
    if (form.mode.value === "read") return savesOnChange.value ? "edit" : "read";
    if (derived) return "read";
    return toValue(options.mode) ?? "edit";
  });
  const editable = computed(() => mode.value === "edit");
  const mine = computed(() => form.pending.value.find((change) => change.field === name) ?? null);
  /** The value on its way (save-on-change), shown until the answer comes. */
  const sending = shallowRef<{ readonly value: unknown } | null>(null);
  /** A value changed while another was on its way: sent next. */
  let queued: { readonly value: unknown } | null = null;
  // In a list's row the list keeps it, so it stays when the row moves to another group.
  const kept = form.fieldNote?.(name) ?? ref<FieldNote | null>(null);
  const madeBy = usePersonName(() => {
    const now = kept.value;
    return now !== null && "alreadyMadeBy" in now ? now.alreadyMadeBy : undefined;
  });
  const note = computed(() => {
    const now = kept.value;
    if (now === null) return null;
    if ("text" in now) return now.text;
    if (madeBy.isYou.value) return form.texts("field.alreadyMade.you");
    const who = madeBy.name.value;
    return who === null ? form.texts("field.alreadyMade.someone") : form.texts("field.alreadyMade", { name: who });
  });
  const noteKind = computed(() => (kept.value === null ? null : "text" in kept.value ? "notSaved" : "alreadyMade"));
  const say = (text: string) => {
    kept.value = { text };
  };

  const busy = () => sending.value !== null;

  async function send(value: unknown): Promise<void> {
    if (busy()) {
      queued = { value };
      sending.value = { value };
      return;
    }
    kept.value = null;
    sending.value = { value };
    const result = await form.saveChange(name, value);
    const next = queued;
    queued = null;
    sending.value = null;
    if (result === "saved" && next !== null && !sameValue(next.value, value)) {
      await send(next.value);
      return;
    }
    if (result === "alreadyMade") kept.value = { alreadyMadeBy: form.document.value?.updatedBy ?? "" };
    else if (result === "stale") say(form.texts("field.changeNotSaved"));
    else if (result === "refused") say(form.texts("field.changeRefused"));
    else if (result === "denied") say(form.texts("error.notAllowed"));
    else if (result === "unreachable") say(form.texts("error.unreachable"));
    else if (result === "failed") say(form.texts("field.changeFailed"));
  }

  const state: CromFieldState<T> = {
    name,
    value: computed({
      get: () => (sending.value !== null ? sending.value.value : valueAt(form.content.value, name)) as T | undefined,
      set: (value) => {
        if (!editable.value) return;
        if (form.mode.value === "edit") form.set(name, value);
        else void send(value);
      },
    }),
    mode,
    editable,
    edited: computed(() => form.mode.value === "edit" && mode.value === "edit" && !form.isNew.value && !sameValue(valueAt(form.content.value, name), form.saved(name))),
    mine,
    restorable: computed(() => editable.value && toValue(options.noRestore) !== true && mine.value?.restorable === true),
    restore() {
      if (editable.value && toValue(options.noRestore) !== true && mine.value?.restorable === true) form.restore(name);
    },
    savesOnChange,
    saving: computed(() => sending.value !== null),
    note,
    noteKind,
    id,
    texts: form.texts,
    locale: form.locale,
  };
  const instance = getCurrentInstance();
  if (form.addField !== undefined && instance !== null) onScopeDispose(form.addField(startDescription(state, name, instance)));
  return state;
}
