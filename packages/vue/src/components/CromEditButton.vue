<script setup lang="ts">
// The Edit button: in read mode, when the person may change the document.

import { useButtons } from "./context.js";

defineProps<{ /** The button's text. Default: "Edit". */ label?: string }>();
const { form, canEdit } = useButtons("CromEditButton");
</script>

<template>
  <button v-if="form.mode.value === 'read' && canEdit" type="button" class="crom-button crom-button--primary" @click="form.edit()">{{ label ?? form.texts("action.edit") }}</button>
</template>
