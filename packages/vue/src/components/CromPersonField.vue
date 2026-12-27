<script setup lang="ts">
// A person, or with multiple a list of people, from the options the app
// gives ([{ id, name }], never the server's directory). The person signed
// in is always offered, as "Ana Reyes (signed in)". Stored as { id, name }
// (multiple: a list of them), so the document keeps a name to show. Read
// mode shows the person's current name by ID, else the stored name, else
// "Someone not known yet". Choosing is a combobox: typing filters the
// people. None is null (multiple: []).

import { computed, watch } from "vue";
import { useSession } from "@cromdb/vue";
import CromFieldShell from "./CromFieldShell.vue";
import CromPersonName from "./CromPersonName.vue";
import { describeField } from "./described.js";
import { fieldOptions, useCromField, type FieldProps, type PersonOption } from "./field.js";
import { useCombobox, type ListItem } from "./listbox.js";

const props = defineProps<
  FieldProps & {
    options: readonly PersonOption[];
    /** Several people: a list. */
    multiple?: boolean;
    placeholder?: string;
  }
>();

const field = useCromField<unknown>(fieldOptions(props, "CromPersonField"));
const session = useSession();

/** The people a value names; null when there is anything in it this field wouldn't show, or wouldn't give back. */
const peopleIn = (value: unknown): PersonOption[] | null => {
  const list: unknown[] | null = props.multiple !== true ? [value] : Array.isArray(value) ? value : null;
  if (list === null) return null;
  const people = list.map(asPerson).filter((person) => person !== null);
  return people.length === list.length && list.every((person) => Object.keys(person as object).every((key) => key === "id" || key === "name")) ? people : null;
};
// A person stored with no name has an empty text box, and leaving that means no one.
describeField(field, { people: peopleIn, edits: (value) => peopleIn(value)?.every((person) => nameOf(person).trim() !== "") === true });

/** A stored person, if value is one. */
const asPerson = (value: unknown): PersonOption | null => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { id, name } = value as Record<string, unknown>;
  return typeof id === "string" ? { id, name: typeof name === "string" ? name : "" } : null;
};
const chosen = computed<PersonOption[]>(() => {
  const value = field.value.value;
  if (props.multiple === true) return Array.isArray(value) ? value.map(asPerson).filter((person) => person !== null) : [];
  const person = asPerson(value);
  return person === null ? [] : [person];
});

/** The people offered: the options, and the person signed in when they aren't among them. */
const people = computed<PersonOption[]>(() => {
  const me = session.person.value;
  const list = [...props.options];
  if (me !== null && !list.some((person) => person.id === me.personId)) list.push({ id: me.personId, name: me.displayName ?? me.email });
  return list;
});
const labelOf = (person: PersonOption) =>
  person.id === session.person.value?.personId ? field.texts("person.signedIn", { name: person.name }) : person.name;
const items = computed<ListItem[]>(() =>
  people.value.filter((person) => props.multiple !== true || !chosen.value.some((one) => one.id === person.id)).map((person) => ({ value: person, label: labelOf(person) })),
);
/** The name to show for a stored person in the text box: the option's, else the stored one. */
const nameOf = (person: PersonOption) => people.value.find((one) => one.id === person.id)?.name ?? person.name;
const stored = (person: PersonOption) => ({ id: person.id, name: person.name });
const removeLabel = (value: string) => field.texts("tags.remove", { value });

const optionId = (index: number) => `${field.id}-option-${index}`;
const box = useCombobox({
  optionId,
  items: () => items.value,
  selected: (item) => chosen.value.some((one) => one.id === (item.value as PersonOption).id),
  choose: (item) => {
    const person = stored(item.value as PersonOption);
    if (props.multiple === true) {
      field.value.value = [...chosen.value.map(stored), person];
      box.text.value = "";
    } else {
      field.value.value = person;
      box.text.value = person.name;
    }
  },
});
const textFor = () => (props.multiple === true ? "" : (chosen.value[0] === undefined ? "" : nameOf(chosen.value[0])));
box.text.value = textFor();
watch(chosen, () => {
  if (!box.expanded.value) box.text.value = textFor();
});

const typed = (event: Event) => box.typed((event.target as HTMLInputElement).value);
/** Leaving the box: an empty box is no one (one person); text that names no one is put back. */
const left = () => {
  box.close();
  if (props.multiple !== true && box.text.value.trim() === "" && chosen.value.length > 0) field.value.value = null;
  box.text.value = textFor();
};
function removeAt(index: number): void {
  field.value.value = chosen.value.filter((_person, at) => at !== index).map(stored);
}
function keydown(event: KeyboardEvent): void {
  if (props.multiple === true && event.key === "Backspace" && box.text.value === "" && chosen.value.length > 0) {
    event.preventDefault();
    removeAt(chosen.value.length - 1);
    return;
  }
  box.keydown(event);
}
const format = (value: unknown) => {
  const list = props.multiple === true ? (Array.isArray(value) ? value : []) : [value];
  return list
    .map(asPerson)
    .filter((person) => person !== null)
    .map((person) => person.name || field.texts("person.unknown"))
    .join(", ");
};
</script>

<template>
  <CromFieldShell :field="field" :label="label" :hint="hint" type="person" :format="format">
    <template #read>
      <template v-if="chosen.length === 0">{{ field.texts("field.empty") }}</template>
      <template v-for="(person, index) in chosen" :key="person.id">
        <template v-if="index > 0">, </template>
        <CromPersonName :id="person.id" :fallback="person.name" />
      </template>
    </template>
    <template #default="{ describedby, labelId }">
      <div class="crom-tags crom-combobox">
        <ul v-if="multiple && chosen.length > 0" class="crom-tags__list" :aria-label="label">
          <li v-for="(person, index) in chosen" :key="person.id" class="crom-tag">
            <span class="crom-tag__text">{{ nameOf(person) }}</span>
            <button type="button" class="crom-tag__remove" :aria-label="removeLabel(nameOf(person))" @click="removeAt(index)">
              <span aria-hidden="true">×</span>
            </button>
          </li>
        </ul>
        <input
          :id="field.id"
          :value="box.text.value"
          :class="['crom-field__control', multiple ? 'crom-tags__input' : null]"
          type="text"
          role="combobox"
          autocomplete="off"
          aria-autocomplete="list"
          :aria-expanded="box.expanded.value"
          :aria-controls="`${field.id}-list`"
          :aria-activedescendant="box.expanded.value && box.active.value >= 0 ? optionId(box.active.value) : undefined"
          :placeholder="placeholder"
          :aria-describedby="describedby"
          :aria-busy="field.saving.value || undefined"
          @input="typed"
          @keydown="keydown"
          @click="box.expanded.value ? box.close() : box.open()"
          @blur="left"
        />
        <ul v-show="box.expanded.value" :id="`${field.id}-list`" class="crom-listbox crom-listbox--popup" role="listbox" :aria-labelledby="labelId">
          <li
            v-for="(item, index) in box.shown.value"
            :id="optionId(index)"
            :key="(item.value as PersonOption).id"
            :class="['crom-listbox__option', index === box.active.value ? 'crom-listbox__option--active' : null]"
            role="option"
            :aria-selected="chosen.some((one) => one.id === (item.value as PersonOption).id)"
            @mousedown.prevent
            @click="box.pick(index)"
          >
            {{ item.label }}
          </li>
        </ul>
      </div>
    </template>
  </CromFieldShell>
</template>
