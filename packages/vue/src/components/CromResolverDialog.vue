<script setup lang="ts">
// The resolver (CromConflictResolver) in a native modal <dialog>, for a
// form's "in conflict" banner when the app gives no conflictLink and no
// conflict slot. Internal: CromForm and CromFormGroup draw it. open()
// shows it for a document and resolves when it closes: true when the
// conflict was resolved. The dialog goes in the page's body: inside the
// form, Enter in the resolver's fields would submit the form.

import { computed, nextTick, ref, useTemplateRef } from "vue";
import CromConflictResolver from "./CromConflictResolver.vue";
import { useTexts } from "./context.js";
import type { TextsProp } from "./texts.js";

const props = defineProps<{ texts?: TextsProp }>();
const { texts } = useTexts(() => props.texts);
const title = computed(() => texts("resolver.title"));
const dialog = useTemplateRef<HTMLDialogElement>("dialog");
const shown = ref<{ db: string; id: string; thing: string } | null>(null);
let resolvedIt = false;
let closed: ((resolved: boolean) => void) | null = null;

/** Shows the resolver for a document; resolves when the dialog closes, true when the conflict was resolved. */
async function open(db: string, documentId: string, thing: string): Promise<boolean> {
  close();
  resolvedIt = false;
  shown.value = { db, id: documentId, thing };
  await nextTick();
  const element = dialog.value;
  if (element === null) return false;
  if (typeof element.showModal === "function") element.showModal();
  else element.setAttribute("open", "");
  return new Promise<boolean>((resolve) => {
    closed = resolve;
  });
}

function close(): void {
  const resolve = closed;
  closed = null;
  const element = dialog.value;
  if (element?.open === true) {
    if (typeof element.close === "function") element.close();
    else element.removeAttribute("open");
  }
  shown.value = null;
  resolve?.(resolvedIt);
}

function resolved(): void {
  resolvedIt = true;
}

defineExpose({ open });
</script>

<template>
  <Teleport to="body">
  <dialog ref="dialog" class="crom-dialog crom-dialog--wide" :aria-label="title" @close="close()">
    <template v-if="shown !== null">
      <CromConflictResolver :db="shown.db" :id="shown.id" :thing="shown.thing" :texts="props.texts" @resolved="resolved" />
      <div class="crom-dialog__actions">
        <button type="button" class="crom-button" @click="close()">{{ texts("form.conflict.close") }}</button>
      </div>
    </template>
  </dialog>
  </Teleport>
</template>
