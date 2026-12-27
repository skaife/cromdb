// The form's fields, as the conflict resolver uses them: each field in a
// form tells the form its name, its label, how it writes a value, which
// values its control can hold, and the component it is, so the resolver can
// show a version's values in the form's words and edit new content with the
// form's own controls. Fields given to the resolver itself (its default
// slot, or a form's resolver-fields slot) are drawn once, hidden, only to
// be told the same way. Internal.

import { computed, defineComponent, h, provide, ref, shallowReactive, toRaw, type ComponentInternalInstance, type ComputedRef, type FunctionalComponent, type InjectionKey, type PropType } from "vue";
import { FORM_GROUP_KEY, FORM_KEY, type FormContext, type Texts } from "./context.js";
import type { CromFieldState, PersonOption } from "./field.js";

/** What a field says of itself, besides its name. */
export interface FieldDescription {
  readonly label?: () => string;
  /** Writes a value as the field shows it in read mode. */
  readonly format?: (value: unknown) => string;
  /** Whether the field's control shows this value as it is, and gives it back unchanged but for what the person changes. Not asked about null or a missing value. */
  readonly edits?: (value: unknown) => boolean;
  /** A person field: the people a value names; null when it holds anything else. */
  readonly people?: (value: unknown) => readonly PersonOption[] | null;
}

export interface DescribedField {
  /** The field, as a JSON Pointer. */
  readonly name: string;
  /** The component the field is; two fields made by one component can't be drawn apart. */
  readonly instance: ComponentInternalInstance;
  /** What the field, and the CromFieldShell around its control, said. */
  readonly said: FieldDescription;
}

const descriptions = new WeakMap<object, { said: FieldDescription }>();

/** useCromField's part: a field, not described yet. */
export function startDescription(state: object, name: string, instance: ComponentInternalInstance): DescribedField {
  const field = { name, instance, said: {} as FieldDescription };
  descriptions.set(state, field);
  return field;
}

/** Adds to what a field says of itself (CromFieldShell, and the built-in fields). */
export function describeField(state: CromFieldState<never> | CromFieldState<unknown>, more: FieldDescription): void {
  const field = descriptions.get(toRaw(state));
  if (field !== undefined) field.said = { ...field.said, ...more };
}

export interface FieldRegistry {
  /** The fields there now, in the order they came; a name used twice counts once. */
  readonly fields: ComputedRef<readonly DescribedField[]>;
  add(field: DescribedField): () => void;
}

export function useFieldRegistry(): FieldRegistry {
  const all = shallowReactive<DescribedField[]>([]);
  return {
    fields: computed(() => all.filter((field, index) => all.findIndex((other) => other.name === field.name) === index)),
    add(field) {
      all.push(field);
      return () => {
        const index = all.indexOf(field);
        if (index >= 0) all.splice(index, 1);
      };
    },
  };
}

/** The fields the form around the resolver has. */
export const RESOLVER_FIELDS_KEY: InjectionKey<() => readonly DescribedField[]> = Symbol("cromdb-resolver-fields");

/** Whether the field's own component can be drawn again as its control: it is drawn by CromFieldShell (or knows how to do without), and is that one field only. */
export function hasControl(field: DescribedField, among: readonly DescribedField[]): boolean {
  return field.said.format !== undefined && !among.some((other) => other !== field && other.instance === field.instance);
}

/** Draws a field's component again, with the props it has now, for the form context around it. Listeners stay behind: they belong to the form. */
export const FieldControl: FunctionalComponent<{ field: DescribedField }> = ({ field: { instance } }) => {
  const props: Record<string, unknown> = { ...instance.props };
  for (const [name, value] of Object.entries(instance.attrs)) if (!/^on[^a-z]/.test(name) && !["class", "style", "id"].includes(name)) props[name] = value;
  // One document here, whatever the form around the field has.
  if ("doc" in props) props["doc"] = undefined;
  // Nothing saves on change here, and the hint of a field that does may say so (or show something of the version on screen).
  if (props["saveOnChange"] === true) Object.assign(props, { saveOnChange: false, hint: undefined });
  return h(instance.type, props, { ...instance.slots });
};
FieldControl.props = ["field"];

/** A form context with nothing to load or save: what the resolver's fields are drawn in. */
export function bareContext(texts: Texts, locale: string, own: Partial<FormContext>): FormContext {
  const no = computed(() => false);
  return {
    mode: computed(() => "read" as const),
    isNew: computed(() => true),
    content: computed(() => ({})),
    document: ref(null),
    access: ref(null),
    dirty: no,
    saving: no,
    pending: computed(() => []),
    set: () => undefined,
    saved: () => undefined,
    restore: () => undefined,
    texts,
    locale,
    allowDelete: no,
    edit: () => undefined,
    save: async () => false,
    cancel: async () => false,
    remove: async () => false,
    gone: no,
    sessionEnded: no,
    saveAs: computed(() => null),
    canSaveChange: no,
    saveChange: async () => "refused",
    addDerived: () => () => undefined,
    addDefault: () => undefined,
    confirmDiscard: async () => true,
    nested: true,
    ...own,
  };
}

/** Draws its slot's fields hidden, only so they describe themselves to context's addField. */
export const FieldCollector = defineComponent({
  name: "CromFieldCollector",
  props: { context: { type: Object as PropType<FormContext>, required: true } },
  setup(props, { slots }) {
    provide(FORM_KEY, props.context);
    provide(FORM_GROUP_KEY, { document: () => props.context });
    return () => h("div", { hidden: true }, slots["default"]?.());
  },
});
