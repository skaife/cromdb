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
//
// In a CromList's row, a form for the row's document shows the document the
// list has (no GET) with no checks of its own (the list refreshes), follows
// the mode of a children list's parent form, and tells the list what it
// saved or deleted. In a children list's add slot, a new document gets the
// parent. In conflict, with no conflictLink and no conflict slot, the
// banner opens CromConflictResolver in a dialog.
//
// Inside another form (a children list's rows and add slot), it is drawn as
// a group, not a form element, as HTML has no forms in forms: Save saves it
// alone, and Enter in one of its text boxes saves it, not the outer form.

import { computed, inject, nextTick, onScopeDispose, provide, ref, useId, useTemplateRef, watch } from "vue";
import type { StoredDocument } from "@cromdb/client";
import { valueAt } from "@cromdb/vue/internal";
import CromActionBar from "./CromActionBar.vue";
import CromConfirmDialog from "./CromConfirmDialog.vue";
import CromFormBanner from "./CromFormBanner.vue";
import CromResolverDialog from "./CromResolverDialog.vue";
import { FORM_KEY, type BannerActions, type BannerState, type FormContext, type FormMode } from "./context.js";
import { plainText } from "./format.js";
import { useFormDocument, type AccessRule } from "./form.js";
import { useListSlot } from "./list.js";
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
    /** Show who made and who last saved the document, under the fields in read mode (a list's rows may not want it). */
    meta?: boolean;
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
  { id: null, mode: undefined, thing: "document", title: undefined, actionBar: true, meta: true, afterSave: "read", parentGone: "ask", conflictLink: undefined, access: undefined, checkEvery: 60, checkOnFocus: true },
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
  /**
   * The fields the conflict resolver shows and edits with, in place of the
   * form's own: for a small form (a list's row) whose document has more.
   */
  "resolver-fields"?(): unknown;
  /** Replaces the action bar. */
  actions?(props: { mode: FormMode; dirty: boolean; saving: boolean; edit: () => void; save: () => Promise<boolean>; cancel: () => Promise<boolean>; remove: () => Promise<boolean> }): unknown;
  /** Replaces the line under the fields in read mode: who made and who last saved the document. */
  meta?(props: { document: StoredDocument }): unknown;
}>();

/** Inside another CromForm or CromFormGroup. */
const nested = inject(FORM_KEY, null) !== null;
const headingId = useId();
const dialog = useTemplateRef<InstanceType<typeof CromConfirmDialog>>("dialog");
const resolverDialog = useTemplateRef<InstanceType<typeof CromResolverDialog>>("resolverDialog");
/** The resolver's dialog is made the first time it is needed (a list's rows would each have one). */
const resolverWanted = ref(false);

// A list's row or add slot around the form (none past the next form in).
const listSlot = useListSlot();
const rowDocument = listSlot?.document;
/** The form is for its row's document: the list has it. */
const inRow = rowDocument !== undefined && props.id !== null && rowDocument().id === props.id;
const listMode = () => (props.mode === undefined ? listSlot?.mode?.() : undefined);

const chosenMode = ref<FormMode>(props.mode ?? listMode() ?? (props.id === null ? "edit" : "read"));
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
// A children list's rows follow the parent form's mode.
watch(listMode, (mode) => {
  if (mode !== undefined) setMode(mode);
});
const parentId = props.parentId ?? (props.id === null ? (listSlot?.parentId?.() ?? undefined) : undefined);

const doc = useFormDocument({
  db: () => props.db,
  id: () => props.id,
  thing: () => props.thing,
  texts: () => props.texts,
  parentId,
  initial: props.initial,
  checkEvery: inRow ? false : props.checkEvery,
  checkOnFocus: inRow ? false : props.checkOnFocus,
  ...(inRow ? { document: () => (rowDocument?.().id === props.id ? rowDocument() : null) } : {}),
  allowDelete: () => props.allowDelete,
  afterSave: () => props.afterSave,
  parentGone: () => props.parentGone,
  conflictLink: () => props.conflictLink,
  hasConflictSlot: () => slots.conflict !== undefined,
  access: () => props.access,
  chosenMode,
  setMode,
  ask: async (question) => (await dialog.value?.ask(question)) ?? false,
  onChangeSaved: (document) => {
    listSlot?.saved(document);
    emit("saved", document);
  },
  controls: () => ({ save, cancel }),
  alreadyMade: inRow ? listSlot?.alreadyMade : undefined,
  otherVersions: inRow ? listSlot?.otherVersions : undefined,
});
const { mode, content, shownDocument, dirty, saving } = doc;
if (inRow && listSlot?.holdsWork !== undefined) onScopeDispose(listSlot.holdsWork(() => doc.unsavedWork.value));
// Another version loaded in the row (a refused save, someone saving first): the list takes it, so its groups and order follow.
if (inRow && listSlot?.seen !== undefined) {
  const seen = listSlot.seen;
  watch(shownDocument, (shown) => {
    if (shown !== null && shown.id === props.id) seen(shown);
  });
}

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
  listSlot?.saved(done.document);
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
  const id = doc.banner.currentId.value;
  if (!(await doc.remove())) return false;
  if (id !== null) listSlot?.deleted(id);
  emit("deleted");
  return true;
}

/** The document went: saves the person's version as a new document (on its own: with no parent). */
async function saveAsNew(onItsOwn = false): Promise<boolean> {
  const created = await doc.saveAsNew(onItsOwn);
  if (created === null) return false;
  setMode(props.afterSave === "stay" ? "edit" : "read");
  listSlot?.saved(created);
  emit("saved", created);
  return true;
}

/** Opens the resolver for the document's conflict; once it is resolved, the document is read again. */
async function resolveConflict(): Promise<void> {
  const id = doc.banner.currentId.value;
  if (id === null) return;
  resolverWanted.value = true;
  await nextTick();
  if (resolverDialog.value !== null && (await resolverDialog.value.open(props.db, id, props.thing))) await doc.reload();
}

const actions: BannerActions = {
  ...doc.banner.actions,
  saveAsNew: () => saveAsNew(false),
  saveAsNewOnItsOwn: () => saveAsNew(true),
  resolveConflict: () => void resolveConflict(),
};

const bannerView = { ...doc.banner, actions };
const fieldNote = inRow ? listSlot?.note : undefined;
const context: FormContext = { ...doc.context, remove, nested, ...(fieldNote === undefined ? {} : { fieldNote }) };

/** Enter in a text box of a form inside another: saves this form, never the outer one. */
function enterInNested(event: KeyboardEvent): void {
  const target = event.target;
  if (event.key !== "Enter" || event.defaultPrevented || event.isComposing || !(target instanceof HTMLInputElement)) return;
  if (["button", "submit", "reset", "checkbox", "radio", "file", "image", "color", "range"].includes(target.type)) return;
  event.preventDefault();
  void save();
}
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
  <component
    :is="nested ? 'div' : 'form'"
    :class="['crom-form', `crom-form--${mode}`]"
    :role="nested ? 'group' : undefined"
    :aria-labelledby="heading === null ? undefined : headingId"
    :aria-busy="saving"
    :novalidate="nested ? undefined : true"
    @submit.prevent="save()"
    @keydown="nested ? enterInNested($event) : undefined"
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
    <template v-if="meta && mode === 'read' && shownDocument !== null && content !== null">
      <slot name="meta" :document="shownDocument">
        <p class="crom-form__meta">{{ doc.meta.value }}</p>
      </slot>
    </template>
    <slot name="actions" :mode="mode" :dirty="dirty" :saving="saving" :edit="doc.context.edit" :save="save" :cancel="cancel" :remove="remove">
      <CromActionBar v-if="actionBar && content !== null" />
    </slot>
    <CromConfirmDialog ref="dialog" :texts="props.texts" />
    <CromResolverDialog v-if="resolverWanted" ref="resolverDialog" :fields="doc.fields.value" :texts="props.texts">
      <template v-if="slots['resolver-fields'] !== undefined" #fields><slot name="resolver-fields" /></template>
    </CromResolverDialog>
  </component>
</template>
