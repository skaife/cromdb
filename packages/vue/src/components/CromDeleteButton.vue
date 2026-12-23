<script setup lang="ts">
// The Delete button: in read mode, when the form allows it and the person
// may delete the document. It asks first.

import { useButtons } from "./context.js";

defineProps<{ /** The button's text. Default: "Delete". */ label?: string }>();
const { form, canDelete } = useButtons("CromDeleteButton");
</script>

<template>
  <button v-if="form.mode.value === 'read' && canDelete" type="button" class="crom-button" @click="form.remove()">{{ label ?? form.texts("action.delete") }}</button>
</template>
