<script setup lang="ts">
// The Cancel button: in edit mode. It asks first when there are changes,
// then puts the draft back. When the document went it is Discard: the
// person's version is all there is of it.

import { useButtons } from "./context.js";

const props = defineProps<{ /** The button's text. Default: "Cancel". */ label?: string }>();
const { form } = useButtons("CromDiscardButton");
</script>

<template>
  <button v-if="form.mode.value === 'edit'" type="button" class="crom-button" @click="form.cancel()">
    {{ form.gone.value ? form.texts("form.gone.discard") : (props.label ?? form.texts("action.cancel")) }}
  </button>
</template>
