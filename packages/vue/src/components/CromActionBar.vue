<script setup lang="ts">
// The form's buttons: Edit and Delete in read mode, Save and Cancel in edit
// mode, each only when it applies. Nothing at all when none does (read
// only). Its slot replaces the buttons and keeps the bar.

import { computed } from "vue";
import CromDeleteButton from "./CromDeleteButton.vue";
import CromDiscardButton from "./CromDiscardButton.vue";
import CromEditButton from "./CromEditButton.vue";
import CromSaveButton from "./CromSaveButton.vue";
import { useButtons } from "./context.js";

const { form, canEdit, canDelete } = useButtons("CromActionBar");
const shown = computed(() => form.mode.value === "edit" || canEdit.value || canDelete.value);
</script>

<template>
  <div v-if="shown" class="crom-action-bar">
    <slot>
      <template v-if="form.mode.value === 'read'">
        <CromEditButton />
        <CromDeleteButton />
      </template>
      <template v-else>
        <CromSaveButton />
        <CromDiscardButton />
      </template>
    </slot>
  </div>
</template>
