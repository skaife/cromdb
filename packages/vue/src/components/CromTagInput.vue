<script setup lang="ts">
// Words or short values, as many as wanted, in the order they were added:
// a text box that adds what is typed when Enter (or a comma) is pressed,
// and the values before it, each with a button that removes it. Backspace
// in the empty box removes the last; Left at its start, or Home and End,
// go to the values, where Left and Right move, Delete and Backspace
// remove, and Esc goes back to the box. options are suggestions; any value
// may be added. Stored as a list of strings; none is [].

import { computed, nextTick, ref, useTemplateRef } from "vue";
import CromFieldShell from "./CromFieldShell.vue";
import { describeField } from "./described.js";
import { fieldOptions, useCromField, type FieldProps } from "./field.js";
import { formatList, plainText } from "./format.js";
import { chosenList } from "./lists.js";

const props = defineProps<
  FieldProps & {
    /** Values suggested while typing. */
    options?: readonly string[];
    placeholder?: string;
  }
>();

const field = useCromField<unknown>(fieldOptions(props, "CromTagInput"));
describeField(field, { edits: (value) => Array.isArray(value) && value.every((tag) => typeof tag === "string") && new Set(value).size === value.length });
const tags = computed(() => chosenList(field.value.value).map(plainText));
const format = (value: unknown) => formatList(chosenList(value).map(plainText), field.locale);
const text = ref("");
/** What was just added or removed, said by screen readers. */
const said = ref("");
const input = useTemplateRef<HTMLInputElement>("input");
const list = useTemplateRef<HTMLElement>("list");
const removeLabel = (value: string) => field.texts("tags.remove", { value });

function add(): void {
  const value = text.value.trim();
  text.value = "";
  if (value === "") return;
  if (!tags.value.includes(value)) field.value.value = [...tags.value, value];
  said.value = field.texts("tags.added", { value });
}

async function remove(index: number, focusAfter: "input" | "near"): Promise<void> {
  const value = tags.value[index];
  if (value === undefined) return;
  field.value.value = tags.value.filter((_tag, at) => at !== index);
  said.value = field.texts("tags.removed", { value });
  await nextTick();
  if (focusAfter === "near" && tags.value.length > 0) focusTag(Math.min(index, tags.value.length - 1));
  else input.value?.focus();
}

function focusTag(index: number): void {
  list.value?.querySelectorAll<HTMLButtonElement>(".crom-tag__remove")[index]?.focus();
}

function keydownInBox(event: KeyboardEvent): void {
  const box = event.target as HTMLInputElement;
  const atStart = box.selectionStart === 0 && box.selectionEnd === 0;
  switch (event.key) {
    case "Enter":
    case ",":
      event.preventDefault();
      add();
      break;
    case "Backspace":
      if (text.value === "" && tags.value.length > 0) {
        event.preventDefault();
        void remove(tags.value.length - 1, "input");
      }
      break;
    case "Escape":
      if (text.value !== "") {
        event.preventDefault();
        text.value = "";
      }
      break;
    case "ArrowLeft":
    case "Home":
      if ((atStart || text.value === "") && tags.value.length > 0) {
        event.preventDefault();
        focusTag(event.key === "Home" ? 0 : tags.value.length - 1);
      }
      break;
  }
}

function keydownOnTag(event: KeyboardEvent, index: number): void {
  const last = tags.value.length - 1;
  switch (event.key) {
    case "ArrowLeft":
      focusTag(Math.max(index - 1, 0));
      break;
    case "ArrowRight":
      if (index < last) focusTag(index + 1);
      else input.value?.focus();
      break;
    case "Home":
      focusTag(0);
      break;
    case "End":
    case "Escape":
      input.value?.focus();
      break;
    case "Backspace":
    case "Delete":
      void remove(index, "near");
      break;
    default:
      return;
  }
  event.preventDefault();
}
</script>

<template>
  <CromFieldShell v-slot="{ describedby }" :field="field" :label="label" :hint="hint" type="tags" :format="format">
    <div class="crom-tags" :aria-busy="field.saving.value || undefined">
      <ul v-if="tags.length > 0" ref="list" class="crom-tags__list" :aria-label="label">
        <li v-for="(tag, index) in tags" :key="tag" class="crom-tag">
          <span class="crom-tag__text">{{ tag }}</span>
          <button
            type="button"
            class="crom-tag__remove"
            :aria-label="removeLabel(tag)"
            :disabled="!field.editable.value"
            @click="remove(index, 'near')"
            @keydown="keydownOnTag($event, index)"
          >
            <span aria-hidden="true">×</span>
          </button>
        </li>
      </ul>
      <input
        :id="field.id"
        ref="input"
        v-model="text"
        class="crom-field__control crom-tags__input"
        type="text"
        autocomplete="off"
        :list="options === undefined ? undefined : `${field.id}-options`"
        :placeholder="placeholder"
        :aria-describedby="[`${field.id}-how`, describedby].filter((id) => id != null).join(' ')"
        @keydown="keydownInBox"
        @blur="add"
      />
      <datalist v-if="options !== undefined" :id="`${field.id}-options`">
        <option v-for="option in options" :key="option" :value="option" />
      </datalist>
      <span :id="`${field.id}-how`" class="crom-visually-hidden">{{ field.texts("tags.instructions") }}</span>
      <span class="crom-visually-hidden" role="status">{{ said }}</span>
    </div>
  </CromFieldShell>
</template>
