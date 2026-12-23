<script setup lang="ts">
// A question with two answers, in a native modal <dialog>: the browser
// keeps the focus inside it, and Esc answers no. ask() opens it and
// resolves true for yes, false for no. The form's Cancel and Delete use it;
// an app can too.

import { nextTick, ref, useId, useTemplateRef } from "vue";
import { useTexts, type ConfirmOptions } from "./context.js";
import type { TextsProp } from "./texts.js";

const props = defineProps<{ texts?: TextsProp }>();
const { texts } = useTexts(() => props.texts);
const id = useId();
const dialog = useTemplateRef<HTMLDialogElement>("dialog");
const question = ref<ConfirmOptions | null>(null);
let answered: ((yes: boolean) => void) | null = null;

function open(element: HTMLDialogElement): void {
  if (element.open) return;
  if (typeof element.showModal === "function") element.showModal();
  else element.setAttribute("open", "");
}

function shut(element: HTMLDialogElement): void {
  if (typeof element.close === "function") element.close();
  else element.removeAttribute("open");
}

/** Asks the question; true when the person says yes. A question still open is answered no. */
async function ask(options: ConfirmOptions): Promise<boolean> {
  answer(false);
  question.value = options;
  await nextTick();
  const element = dialog.value;
  if (element === null) return false;
  open(element);
  return new Promise<boolean>((resolve) => {
    answered = resolve;
  });
}

function answer(yes: boolean): void {
  const resolve = answered;
  answered = null;
  const element = dialog.value;
  if (element?.open === true) shut(element);
  question.value = null;
  resolve?.(yes);
}

defineExpose({ ask });
</script>

<template>
  <dialog
    ref="dialog"
    class="crom-dialog"
    :aria-labelledby="`${id}-title`"
    :aria-describedby="question?.text === undefined ? undefined : `${id}-text`"
    @close="answer(false)"
  >
    <template v-if="question !== null">
      <h2 :id="`${id}-title`" class="crom-dialog__title">{{ question.title }}</h2>
      <p v-if="question.text !== undefined" :id="`${id}-text`" class="crom-dialog__text">{{ question.text }}</p>
      <div class="crom-dialog__actions">
        <button
          type="button"
          :class="['crom-button', question.danger === true ? 'crom-button--danger' : 'crom-button--primary']"
          :autofocus="question.danger !== true"
          @click="answer(true)"
        >
          {{ question.confirm }}
        </button>
        <button type="button" class="crom-button" :autofocus="question.danger === true" @click="answer(false)">
          {{ question.cancel ?? texts("dialog.cancel") }}
        </button>
      </div>
    </template>
  </dialog>
</template>
