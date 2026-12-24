<script setup lang="ts">
// A form for one document: the fields in its default slot, read mode and
// edit mode, and the buttons. With an id it opens that document (read mode
// first); without one it makes a new document (edit mode). The fields and
// buttons inside find it themselves.
//
// A banner at the top says what the person needs to know, one at a time,
// the most pressing first: the session ended; a save or a delete failed;
// the document went (deleted, or no longer readable); it is loading or
// couldn't be opened; someone else saved first; unsaved changes came back
// from the tab; it is in conflict. The banner slot replaces it.

import { computed, provide, ref, useId, useTemplateRef, watch } from "vue";
import type { StoredDocument } from "@cromdb/client";
import { valueAt } from "@cromdb/vue/internal";
import CromActionBar from "./CromActionBar.vue";
import CromConfirmDialog from "./CromConfirmDialog.vue";
import CromFormBanner from "./CromFormBanner.vue";
import { FORM_KEY, type BannerActions, type BannerState, type FormContext, type FormMode } from "./context.js";
import { plainText } from "./format.js";
import { useFormDocument, type AccessRule } from "./form.js";
import type { TextsProp } from "./texts.js";

type Content = Record<string, unknown>;

const props = withDefaults(
  defineProps<{
    /** The database's ID. */
    db: string;
    /** The document's ID; none (or null) makes a new document. */
    id?: string | null;
    /** Default: read for a document, edit for a new one. */
    mode?: FormMode;
    /** What the document is, for the texts: "task" gives "Delete this task?". */
    thing?: string;
    /** The heading: a field ("/title"), or a function of the content. None: no heading. */
    title?: string | ((content: Content) => string);
    /** A new document's parent. */
    parentId?: string;
    /** A new document's first content. */
    initial?: () => Content;
    /** Draw the buttons (CromActionBar) at the end. */
    actionBar?: boolean;
    /** Offer Delete, to a person who may delete the document. */
    allowDelete?: boolean;
    /**
     * After a save: "read" goes to read mode, "stay" stays in edit mode, and
     * "reset" (for a new document) starts another new one, for an "Add an
     * item" box. A document "reset" goes to read mode.
     */
    afterSave?: "read" | "stay" | "reset";
    /**
     * When the document went and so did its parent, saving the person's
     * version as a new document under it can't work. "ask" (default): the
     * banner says so and Save offers to save it on its own; "top-level":
     * save it on its own without asking; "keep": don't, only Discard.
     */
    parentGone?: "ask" | "top-level" | "keep";
    /** Where the conflict is resolved: an address for the document's ID. Or use the conflict slot. */
    conflictLink?: (id: string) => string;
    /**
     * Computed access: the readers and writers the document should have,
     * from its content (and the document as last saved; null for a new one).
     * Applied before each save; a list left out stays as it is. They are
     * never counted as the person's own change.
     */
    access?: AccessRule;
    /** Seconds between checks for changes made elsewhere, while the tab is in view; false: never. */
    checkEvery?: number | false;
    /** Check when the tab comes back into view. */
    checkOnFocus?: boolean;
    /** Texts for this form only, by key. */
    texts?: TextsProp;
  }>(),
  { id: null, mode: undefined, thing: "document", title: undefined, actionBar: true, afterSave: "read", parentGone: "ask", conflictLink: undefined, access: undefined, checkEvery: 60, checkOnFocus: true },
);

const emit = defineEmits<{
  saved: [document: StoredDocument];
  cancelled: [];
  deleted: [];
  "mode-changed": [mode: FormMode];
}>();

const slots = defineSlots<{
  /** The fields. */
  default?(): unknown;
  /** Replaces the banner at the top. state: what it is about (null: nothing to say); title and text: the built-in words for it. */
  banner?(props: { state: BannerState | null; title: string; text: string; message: string | null; actions: BannerActions }): unknown;
  /** In the "in conflict" banner: a link to where the conflict is resolved (a RouterLink, say). */
  conflict?(props: { id: string }): unknown;
  /** Replaces the action bar. */
  actions?(props: { mode: FormMode; dirty: boolean; saving: boolean; edit: () => void; save: () => Promise<boolean>; cancel: () => Promise<boolean>; remove: () => Promise<boolean> }): unknown;
  /** Replaces the line under the fields in read mode: who made and who last saved the document. */
  meta?(props: { document: StoredDocument }): unknown;
}>();

const headingId = useId();
const dialog = useTemplateRef<InstanceType<typeof CromConfirmDialog>>("dialog");

const chosenMode = ref<FormMode>(props.mode ?? (props.id === null ? "edit" : "read"));
function setMode(mode: FormMode): void {
  if (chosenMode.value === mode) return;
  chosenMode.value = mode;
  emit("mode-changed", mode);
}
watch(
  () => props.mode,
  (mode) => {
    if (mode !== undefined) setMode(mode);
  },
);

const doc = useFormDocument({
  db: () => props.db,
  id: () => props.id,
  thing: () => props.thing,
  texts: () => props.texts,
  parentId: props.parentId,
  initial: props.initial,
  checkEvery: props.checkEvery,
  checkOnFocus: props.checkOnFocus,
  allowDelete: () => props.allowDelete,
  afterSave: () => props.afterSave,
  parentGone: () => props.parentGone,
  conflictLink: () => props.conflictLink,
  hasConflictSlot: () => slots.conflict !== undefined,
  access: () => props.access,
  chosenMode,
  setMode,
  ask: async (question) => (await dialog.value?.ask(question)) ?? false,
  onChangeSaved: (document) => emit("saved", document),
  controls: () => ({ save, cancel }),
});
const { mode, content, shownDocument, dirty, saving } = doc;

const heading = computed(() => {
  const title = props.title;
  if (title === undefined) return null;
  if (doc.isNew.value) return doc.texts("form.new.title");
  const saved = shownDocument.value?.content;
  if (saved === undefined) return null;
  const text = typeof title === "function" ? title(saved) : plainText(valueAt(saved, title));
  return text === "" ? null : text;
});

async function save(): Promise<boolean> {
  if (mode.value !== "edit") return false;
  const wasNew = doc.isNew.value;
  const done = await doc.saveDocument();
  if (done === null || done.result !== true || done.document === null) return false;
  if (!(wasNew && props.afterSave === "reset")) setMode(props.afterSave === "stay" ? "edit" : "read");
  emit("saved", done.document);
  return true;
}

async function cancel(): Promise<boolean> {
  if (mode.value !== "edit" || !(await doc.context.confirmDiscard())) return false;
  const wasNew = doc.isNew.value;
  doc.discardDocument();
  if (!wasNew) setMode("read");
  emit("cancelled");
  return true;
}

async function remove(): Promise<boolean> {
  if (!(await doc.remove())) return false;
  emit("deleted");
  return true;
}

/** The document went: saves the person's version as a new document (on its own: with no parent). */
async function saveAsNew(onItsOwn = false): Promise<boolean> {
  const created = await doc.saveAsNew(onItsOwn);
  if (created === null) return false;
  setMode(props.afterSave === "stay" ? "edit" : "read");
  emit("saved", created);
  return true;
}

const actions: BannerActions = {
  ...doc.banner.actions,
  saveAsNew: () => saveAsNew(false),
  saveAsNewOnItsOwn: () => saveAsNew(true),
};

const bannerView = { ...doc.banner, actions };
const context: FormContext = { ...doc.context, remove };
provide(FORM_KEY, context);

defineExpose({
  edit: doc.context.edit,
  save,
  cancel,
  remove,
  saveAsNew,
  dismiss: doc.dismiss,
  mode,
  banner: doc.banner.state,
  document: shownDocument,
  content,
  dirty,
  saving,
  access: doc.access,
  stale: doc.stale,
});
</script>

<template>
  <form
    :class="['crom-form', `crom-form--${mode}`]"
    :aria-labelledby="heading === null ? undefined : headingId"
    :aria-busy="saving"
    novalidate
    @submit.prevent="save()"
  >
    <h2 v-if="heading !== null" :id="headingId" class="crom-form__title">{{ heading }}</h2>
    <slot
      name="banner"
      :state="doc.banner.state.value"
      :title="doc.banner.title.value"
      :text="doc.banner.text.value"
      :message="doc.banner.message.value"
      :actions="actions"
    >
      <CromFormBanner :view="bannerView">
        <template v-if="slots.conflict !== undefined" #conflict="{ id }">
          <slot name="conflict" :id="id" />
        </template>
      </CromFormBanner>
    </slot>
    <div v-if="content !== null" class="crom-form__fields">
      <slot />
    </div>
    <template v-if="mode === 'read' && shownDocument !== null && content !== null">
      <slot name="meta" :document="shownDocument">
        <p class="crom-form__meta">{{ doc.meta.value }}</p>
      </slot>
    </template>
    <slot name="actions" :mode="mode" :dirty="dirty" :saving="saving" :edit="doc.context.edit" :save="save" :cancel="cancel" :remove="remove">
      <CromActionBar v-if="actionBar && content !== null" />
    </slot>
    <CromConfirmDialog ref="dialog" :texts="props.texts" />
  </form>
</template>
