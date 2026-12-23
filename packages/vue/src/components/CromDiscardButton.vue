<script setup lang="ts">
// The Cancel button: in edit mode. It asks first when there are changes,
// then puts the draft back.

import { useButtons } from "./context.js";

defineProps<{ /** The button's text. Default: "Cancel". */ label?: string }>();
const { form } = useButtons("CromDiscardButton");
</script>

<template>
  <button v-if="form.mode.value === 'edit'" type="button" class="crom-button" @click="form.cancel()">{{ label ?? form.texts("action.cancel") }}</button>
</template>
