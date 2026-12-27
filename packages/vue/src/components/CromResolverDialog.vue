<script setup lang="ts">
// The resolver (CromConflictResolver) in a native modal <dialog>, for a
// form's "in conflict" banner when the app gives no conflictLink and no
// conflict slot. Internal: CromForm and CromFormGroup draw it. open()
// shows it for a document and resolves when it closes: true when the
// conflict was resolved. The dialog goes in the page's body: inside the
// form, Enter in the resolver's fields would submit the form.

import { computed, nextTick, provide, ref, useTemplateRef } from "vue";
import CromConflictResolver from "./CromConflictResolver.vue";
import { useTexts } from "./context.js";
import { RESOLVER_FIELDS_KEY, type DescribedField } from "./described.js";
import type { TextsProp } from "./texts.js";

const props = defineProps<{
  /** The form's fields, for the resolver's labels and controls. */
  fields: readonly DescribedField[];
  texts?: TextsProp;
}>();
const slots = defineSlots<{
  /** Fields for the resolver, in place of the form's. */
  fields?(): unknown;
}>();
provide(RESOLVER_FIELDS_KEY, () => props.fields);
const { texts } = useTexts(() => props.texts);
const title = computed(() => texts("resolver.title"));
const dialog = useTemplateRef<HTMLDialogElement>("dialog");
// The dialog is named by the resolver's heading, so its name follows the
// heading's text; the fixed title is the fallback until the heading is there.
const labelledBy = ref<string | null>(null);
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
  const heading = element.querySelector(".crom-resolver__title");
  labelledBy.value = heading !== null && heading.id !== "" ? heading.id : null;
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
  labelledBy.value = null;
  resolve?.(resolvedIt);
}

function resolved(): void {
  resolvedIt = true;
}

defineExpose({ open });
</script>

<template>
  <Teleport to="body">
  <dialog ref="dialog" class="crom-dialog crom-dialog--wide" :aria-labelledby="labelledBy ?? undefined" :aria-label="labelledBy === null ? title : undefined" @close="close()">
    <template v-if="shown !== null">
      <CromConflictResolver :db="shown.db" :id="shown.id" :thing="shown.thing" :texts="props.texts" @resolved="resolved">
        <template v-if="slots.fields !== undefined" #default><slot name="fields" /></template>
      </CromConflictResolver>
      <div class="crom-dialog__actions">
        <button type="button" class="crom-button" @click="close()">{{ texts("form.conflict.close") }}</button>
      </div>
    </template>
  </dialog>
  </Teleport>
</template>
