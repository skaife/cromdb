<script setup lang="ts">
// The Save button: in edit mode, and only enabled when there is something
// to save. It submits the form, so Enter in a field saves too.

import { useButtons } from "./context.js";

defineProps<{ /** The button's text. Default: "Save". */ label?: string }>();
const { form } = useButtons("CromSaveButton");
</script>

<template>
  <button v-if="form.mode.value === 'edit'" type="submit" class="crom-button crom-button--primary" :disabled="!form.dirty.value || form.saving.value">
    {{ label ?? form.texts("action.save") }}
  </button>
</template>
