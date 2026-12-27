<script setup lang="ts">
// What every field draws around its control: in read mode the label and
// the value (a description list); in edit mode the label, the control (the
// default slot), a hint, and after someone else saved first the person's
// own value with Restore. A field that saves on change has its control in
// read mode too, and a note when a change wasn't saved, or was already made
// by someone else (said as news, not a warning). A group of controls
// (radio buttons, checkboxes) is a fieldset, its label the legend. An app's
// own field is useCromField plus this.

import { computed } from "vue";
import { describeField } from "./described.js";
import type { CromFieldState } from "./field.js";
import { isEmpty, plainText } from "./format.js";

const props = defineProps<{
  /** What useCromField returned. */
  field: CromFieldState<unknown>;
  label: string;
  /** A short help text under the control. */
  hint?: string;
  /** The field's type, for its class: crom-field--text, crom-field--date. */
  type?: string;
  /** Writes a value as text, for read mode and the person's own value. Default: strings as they are, anything else as JSON. */
  format?: (value: unknown) => string;
  /** The control is a group of controls: a fieldset, the label its legend. */
  group?: boolean;
}>();

defineSlots<{
  /** The control, in edit mode. describedby: the IDs the control's aria-describedby should name. */
  default(props: { describedby: string | undefined; labelId: string }): unknown;
  /** The value, in read mode. Default: the value as format writes it. */
  read?(props: { value: unknown }): unknown;
}>();

const field = computed(() => props.field);
const write = (value: unknown) => (props.format ?? plainText)(value);
describeField(props.field, { label: () => props.label, format: write });
const classes = computed(() => [
  "crom-field",
  `crom-field--${field.value.mode.value}`,
  props.type === undefined ? null : `crom-field--${props.type}`,
  field.value.edited.value ? "crom-field--edited" : null,
  field.value.savesOnChange.value ? "crom-field--saves-on-change" : null,
  props.group === true && field.value.mode.value === "edit" ? "crom-field--group" : null,
]);
const describedby = computed(() => {
  const ids = [
    props.hint === undefined ? null : `${field.value.id}-hint`,
    field.value.mine.value === null ? null : `${field.value.id}-mine`,
    field.value.note.value === null ? null : `${field.value.id}-note`,
  ].filter((id) => id !== null);
  return ids.length === 0 ? undefined : ids.join(" ");
});
const mine = computed(() => {
  const change = field.value.mine.value;
  if (change === null) return null;
  return isEmpty(change.mine) ? field.value.texts("field.empty") : write(change.mine);
});
</script>

<template>
  <dl v-if="field.mode.value === 'read'" :class="classes" :data-crom-field="field.name">
    <dt class="crom-field__label">{{ label }}</dt>
    <dd :class="['crom-field__value', isEmpty(field.value.value) ? 'crom-field__value--empty' : null]">
      <slot name="read" :value="field.value.value">{{ isEmpty(field.value.value) ? field.texts("field.empty") : write(field.value.value) }}</slot>
    </dd>
  </dl>
  <component :is="group ? 'fieldset' : 'div'" v-else :class="classes" :data-crom-field="field.name" :aria-describedby="group ? describedby : undefined">
    <legend v-if="group" :id="`${field.id}-label`" class="crom-field__label">
      {{ label }}<span v-if="field.edited.value" class="crom-visually-hidden"> ({{ field.texts("field.edited") }})</span>
    </legend>
    <label v-else :id="`${field.id}-label`" class="crom-field__label" :for="field.id">
      {{ label }}<span v-if="field.edited.value" class="crom-visually-hidden"> ({{ field.texts("field.edited") }})</span>
    </label>
    <slot :describedby="describedby" :label-id="`${field.id}-label`" />
    <p v-if="hint !== undefined" :id="`${field.id}-hint`" class="crom-field__hint">{{ hint }}</p>
    <p
      v-if="field.savesOnChange.value || field.note.value !== null"
      :id="`${field.id}-note`"
      :class="['crom-field__note', field.noteKind.value === 'alreadyMade' ? 'crom-field__note--already-made' : null]"
      role="status"
    ><template v-if="field.note.value !== null">{{ field.note.value }}</template></p>
    <div v-if="mine !== null" :id="`${field.id}-mine`" class="crom-field__mine">
      <span>{{ field.texts("field.yourValue", { value: mine }) }}</span>
      <button v-if="field.restorable.value" type="button" class="crom-button crom-button--small" @click="field.restore()">
        {{ field.texts("field.restore") }}
      </button>
    </div>
  </component>
</template>
