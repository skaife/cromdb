<script setup lang="ts">
// The Save button: in edit mode, and only enabled when there is something
// to save and the session hasn't ended. It submits the form, so Enter in a
// field saves too. When the document went, it saves the person's version as
// a new document ("Save as a new task"), or as one on its own when its
// parent went too; it isn't there when that can't be done. In a form inside
// another, it saves that form alone.

import { computed } from "vue";
import { useButtons } from "./context.js";

const props = defineProps<{ /** The button's text when it saves the document. Default: "Save". */ label?: string }>();
const { form } = useButtons("CromSaveButton");
const text = computed(() => {
  switch (form.saveAs.value) {
    case "new":
      return form.texts("form.gone.saveAsNew");
    case "newOnItsOwn":
      return form.texts("form.parentGone.saveOnItsOwn");
    default:
      return props.label ?? form.texts("action.save");
  }
});
const disabled = computed(() => form.saving.value || form.sessionEnded.value || (form.saveAs.value === "save" && !form.dirty.value));
</script>

<template>
  <button v-if="form.mode.value === 'edit' && form.saveAs.value !== null && form.nested === true" type="button" class="crom-button crom-button--primary" :disabled="disabled" @click="form.save()">
    {{ text }}
  </button>
  <button v-else-if="form.mode.value === 'edit' && form.saveAs.value !== null" type="submit" class="crom-button crom-button--primary" :disabled="disabled">
    {{ text }}
  </button>
</template>
