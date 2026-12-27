<script setup lang="ts">
// One form over several documents: documents names each one ({ task:
// [db, id], notes: [db, notesId] }; an id of null makes a new one), and a
// field takes doc="notes" to belong to that one (a field without doc
// belongs to the first). Edit, Save and Cancel act on them all: Save saves
// each changed document in turn, and the saved event tells how each went:
// true, false (someone else saved it first, or it went: its banner and
// fields say so) or the error. Nothing is saved all at once: a document can
// be saved while the next one isn't. What must change together belongs in
// one document. Each document has its own banner; in conflict, with no
// conflictLink and no conflict slot, it opens CromConflictResolver in a
// dialog.

import { computed, nextTick, provide, ref, useTemplateRef, watch } from "vue";
import type { DocumentAccess } from "@cromdb/client";
import CromActionBar from "./CromActionBar.vue";
import CromConfirmDialog from "./CromConfirmDialog.vue";
import CromFormBanner from "./CromFormBanner.vue";
import CromResolverDialog from "./CromResolverDialog.vue";
import { FORM_GROUP_KEY, FORM_KEY, useTexts, type BannerActions, type BannerState, type FormContext, type FormMode } from "./context.js";
import { useFormDocument, type AccessRule, type BannerView, type DocumentSaveResult, type FormDocument } from "./form.js";
import type { TextsProp } from "./texts.js";

const props = withDefaults(
  defineProps<{
    /** The documents, by the names fields give as doc: [database ID, document ID]; a document ID of null makes a new one. Read once, when the group is made. */
    documents: Readonly<Record<string, readonly [db: string, id: string | null]>>;
    /** Default: read, or edit when every document is new. */
    mode?: FormMode;
    /** What the documents are, for the texts ("task"). */
    thing?: string;
    /** What each document is, by name, where it isn't thing. */
    things?: Readonly<Record<string, string>>;
    /** Draw the buttons (CromActionBar) at the end. */
    actionBar?: boolean;
    /** After every document is saved: "read" goes to read mode, "stay" stays in edit mode. */
    afterSave?: "read" | "stay";
    /** As CromForm's parentGone, for every document. */
    parentGone?: "ask" | "top-level" | "keep";
    /** As CromForm's conflictLink, for every document. */
    conflictLink?: (id: string) => string;
    /** Computed access (as CromForm's access), by document name. */
    access?: Readonly<Record<string, AccessRule>>;
    /** Seconds between checks for changes made elsewhere, while the tab is in view; false: never. */
    checkEvery?: number | false;
    /** Check when the tab comes back into view. */
    checkOnFocus?: boolean;
    /** Texts for this group only, by key. */
    texts?: TextsProp;
  }>(),
  { mode: undefined, thing: "document", things: () => ({}), actionBar: true, afterSave: "read", parentGone: "ask", conflictLink: undefined, access: () => ({}), checkEvery: 60, checkOnFocus: true },
);

const emit = defineEmits<{
  /** How each document that had changes went: true, false (someone saved first, or it went) or the error. */
  saved: [results: Record<string, DocumentSaveResult>];
  cancelled: [];
  "mode-changed": [mode: FormMode];
}>();

const slots = defineSlots<{
  /** The fields. */
  default?(): unknown;
  /** Replaces a document's banner. doc: the document's name. */
  banner?(props: { doc: string; state: BannerState | null; title: string; text: string; message: string | null; actions: BannerActions }): unknown;
  /** In a document's "in conflict" banner: a link to where the conflict is resolved. */
  conflict?(props: { doc: string; id: string }): unknown;
  /** The fields the conflict resolver shows and edits a document with, in place of the group's own for it. */
  "resolver-fields"?(props: { doc: string }): unknown;
  /** Replaces the action bar. */
  actions?(props: { mode: FormMode; dirty: boolean; saving: boolean; edit: () => void; save: () => Promise<boolean>; cancel: () => Promise<boolean> }): unknown;
}>();

const names = Object.keys(props.documents);
const first = names[0];
if (first === undefined) throw new Error("CromFormGroup needs at least one document");

const dialog = useTemplateRef<InstanceType<typeof CromConfirmDialog>>("dialog");
const resolverDialog = useTemplateRef<InstanceType<typeof CromResolverDialog>>("resolverDialog");
/** The resolver's dialog is made the first time it is needed (a list's rows would each have one). */
const resolverWanted = ref(false);
/** The document the resolver is open for. */
const resolverDoc = ref(first);
const { texts: groupTexts } = useTexts(() => props.texts);
const allNew = names.every((name) => props.documents[name]?.[1] === null);
const chosenMode = ref<FormMode>(props.mode ?? (allNew ? "edit" : "read"));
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

const docs: Record<string, FormDocument> = {};
for (const name of names) {
  docs[name] = useFormDocument({
    db: () => props.documents[name]?.[0] ?? "",
    id: () => props.documents[name]?.[1] ?? null,
    thing: () => props.things[name] ?? props.thing,
    texts: () => props.texts,
    checkEvery: props.checkEvery,
    checkOnFocus: props.checkOnFocus,
    allowDelete: () => false,
    afterSave: () => "read",
    parentGone: () => props.parentGone,
    conflictLink: () => props.conflictLink,
    hasConflictSlot: () => slots.conflict !== undefined,
    access: () => props.access[name],
    chosenMode,
    setMode,
    ask: async (question) => (await dialog.value?.ask(question)) ?? false,
    onChangeSaved: () => emit("saved", { [name]: true }),
    controls: () => ({ save, cancel }),
  });
}
const all = names.map((name) => docs[name] as FormDocument);
const firstDoc = docs[first] as FormDocument;

const mode = computed<FormMode>(() => (all.some((doc) => doc.mode.value === "edit") ? "edit" : "read"));
const dirty = computed(() => all.some((doc) => doc.dirty.value));
const saving = computed(() => all.some((doc) => doc.saving.value));
/** Every document is here (or went with nothing of the person's in it): the fields can be shown. */
const ready = computed(() => all.every((doc) => doc.content.value !== null || doc.goneEmpty.value));

function edit(): void {
  if (all.some((doc) => !doc.isNew.value && doc.access.value?.update === true)) setMode("edit");
}

/** Saves each document with changes, in order; the results tell how each went. */
async function save(): Promise<boolean> {
  if (mode.value !== "edit" || saving.value) return false;
  const results: Record<string, DocumentSaveResult> = {};
  for (const name of names) {
    const done = await (docs[name] as FormDocument).saveDocument();
    if (done !== null) results[name] = done.result;
  }
  if (Object.keys(results).length === 0) return false;
  const allSaved = Object.values(results).every((result) => result === true);
  if (allSaved) setMode(props.afterSave === "stay" ? "edit" : "read");
  emit("saved", results);
  return allSaved;
}

async function cancel(): Promise<boolean> {
  if (mode.value !== "edit") return false;
  if (all.some((doc) => doc.unsavedWork.value)) {
    const yes =
      (await dialog.value?.ask({
        title: groupTexts("confirm.discard.title"),
        text: groupTexts("confirm.discard.text", { thing: props.thing }),
        confirm: groupTexts("confirm.discard.confirm"),
        cancel: groupTexts("confirm.discard.keep"),
        danger: true,
      })) ?? false;
    if (!yes) return false;
  }
  for (const doc of all) doc.discardDocument();
  setMode("read");
  emit("cancelled");
  return true;
}

/** The group's own state for the buttons: they act on every document. */
const controls: Partial<FormContext> = {
  mode,
  isNew: computed(() => all.every((doc) => doc.isNew.value)),
  access: computed<DocumentAccess | null>(() => {
    const some = all.map((doc) => doc.access.value).filter((access) => access !== null);
    return some.length === 0 ? null : { read: true, update: some.some((access) => access.update), delete: false };
  }),
  dirty,
  saving,
  saveAs: computed(() => "save" as const),
  allowDelete: computed(() => false),
  gone: computed(() => false),
  edit,
  save,
  cancel,
  remove: async () => false,
};
provide(FORM_KEY, { ...firstDoc.context, ...controls });
provide(FORM_GROUP_KEY, {
  document(name, component) {
    const doc = Object.hasOwn(docs, name) ? docs[name] : undefined;
    if (doc === undefined) throw new Error(`${component} has doc="${name}", which this CromFormGroup doesn't have. Its documents are: ${names.join(", ")}`);
    return doc.context;
  },
});

/** Opens the resolver for a document's conflict; once it is resolved, the document is read again. */
async function resolveConflict(name: string, doc: FormDocument): Promise<void> {
  const id = doc.banner.currentId.value;
  const db = props.documents[name]?.[0];
  if (id === null || db === undefined) return;
  resolverDoc.value = name;
  resolverWanted.value = true;
  await nextTick();
  if (resolverDialog.value !== null && (await resolverDialog.value.open(db, id, props.things[name] ?? props.thing))) await doc.reload();
}

const banners: { readonly name: string; readonly view: BannerView }[] = names.map((name, index) => {
  const doc = all[index] as FormDocument;
  return { name, view: { ...doc.banner, actions: { ...doc.banner.actions, resolveConflict: () => void resolveConflict(name, doc) } } };
});

defineExpose({ edit, save, cancel, mode, dirty, saving });
</script>

<template>
  <form :class="['crom-form', 'crom-form--group', `crom-form--${mode}`]" :aria-busy="saving" novalidate @submit.prevent="save()">
    <template v-for="banner in banners" :key="banner.name">
      <slot
        name="banner"
        :doc="banner.name"
        :state="banner.view.state.value"
        :title="banner.view.title.value"
        :text="banner.view.text.value"
        :message="banner.view.message.value"
        :actions="banner.view.actions"
      >
        <CromFormBanner :view="banner.view">
          <template v-if="slots.conflict !== undefined" #conflict="{ id }">
            <slot name="conflict" :doc="banner.name" :id="id" />
          </template>
        </CromFormBanner>
      </slot>
    </template>
    <div v-if="ready" class="crom-form__fields">
      <slot />
    </div>
    <slot name="actions" :mode="mode" :dirty="dirty" :saving="saving" :edit="edit" :save="save" :cancel="cancel">
      <CromActionBar v-if="actionBar && ready" />
    </slot>
    <CromConfirmDialog ref="dialog" :texts="props.texts" />
    <CromResolverDialog v-if="resolverWanted" ref="resolverDialog" :fields="docs[resolverDoc]?.fields.value ?? []" :texts="props.texts">
      <template v-if="slots['resolver-fields'] !== undefined" #fields><slot name="resolver-fields" :doc="resolverDoc" /></template>
    </CromResolverDialog>
  </form>
</template>
