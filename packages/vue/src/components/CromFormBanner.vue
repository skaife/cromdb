<script setup lang="ts">
// The banner at the top of a form (one per document in a group): what the
// person needs to know about the document, with its buttons. Internal:
// CromForm and CromFormGroup draw it; their banner slot replaces it.

import { nextTick, useTemplateRef, watch } from "vue";
import type { BannerView } from "./form.js";

const props = defineProps<{ view: BannerView }>();

defineSlots<{
  /** In the "in conflict" banner: a link to where the conflict is resolved. */
  conflict?(props: { id: string }): unknown;
}>();

const heading = useTemplateRef<HTMLElement>("heading");
// Someone else saved first (or had already made the person's changes), or
// the document went: the person is told at once.
watch(
  () => props.view.state.value,
  async (now, before) => {
    if ((now === "stale" || now === "alreadyMade" || now === "gone") && now !== before) {
      await nextTick();
      heading.value?.focus();
    }
  },
);
</script>

<template>
  <p v-if="view.state.value === 'loading'" class="crom-form__loading" role="status">{{ view.texts("form.loading") }}</p>
  <div v-else-if="view.state.value !== null" :class="['crom-banner', view.className.value]" :role="view.role.value">
    <h3 ref="heading" class="crom-banner__title" tabindex="-1">{{ view.title.value }}</h3>
    <p v-if="view.text.value !== ''" class="crom-banner__text">{{ view.text.value }}</p>
    <div v-if="view.state.value === 'sessionEnded'" class="crom-banner__actions">
      <button type="button" class="crom-button crom-button--small" @click="view.actions.signIn()">{{ view.texts("session.signInAgain") }}</button>
    </div>
    <div v-else-if="view.state.value === 'stale'" class="crom-banner__actions">
      <button type="button" class="crom-button crom-button--small" @click="view.actions.dismiss()">{{ view.texts("form.stale.done") }}</button>
    </div>
    <div v-else-if="view.state.value === 'restored'" class="crom-banner__actions">
      <button type="button" class="crom-button crom-button--small" @click="view.actions.discard()">{{ view.texts("form.restored.discard") }}</button>
    </div>
    <div v-else-if="view.state.value === 'conflict' && view.currentId.value !== null" class="crom-banner__actions">
      <slot v-if="view.hasConflictLink.value" name="conflict" :id="view.currentId.value">
        <a v-if="view.conflictHref.value !== null" class="crom-banner__link" :href="view.conflictHref.value">{{ view.conflictAction.value }}</a>
      </slot>
      <button v-else type="button" class="crom-button crom-button--small" aria-haspopup="dialog" @click="view.actions.resolveConflict()">{{ view.conflictAction.value }}</button>
    </div>
  </div>
</template>
