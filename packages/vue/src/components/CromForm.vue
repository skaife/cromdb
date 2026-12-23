<script setup lang="ts">
// A form for one document: the fields in its default slot, read mode and
// edit mode, and the buttons. With an id it opens that document (read mode
// first); without one it makes a new document (edit mode). The fields and
// buttons inside find it themselves.

import { computed, provide, ref, shallowRef, useId, useTemplateRef, watch } from "vue";
import type { DocumentAccess, StoredDocument } from "@cromdb/client";
import { useDocument, useNewDocument, usePersonName, type FieldChange } from "@cromdb/vue";
import { putValue, valueAt } from "@cromdb/vue/internal";
import CromActionBar from "./CromActionBar.vue";
import CromConfirmDialog from "./CromConfirmDialog.vue";
import { FORM_KEY, useTexts, type FormContext, type FormMode, type Texts } from "./context.js";
import { formatMoment, plainText } from "./format.js";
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
    /** Seconds between checks for changes made elsewhere, while the tab is in view; false: never. */
    checkEvery?: number | false;
    /** Check when the tab comes back into view. */
    checkOnFocus?: boolean;
    /** Texts for this form only, by key. */
    texts?: TextsProp;
  }>(),
  { id: null, mode: undefined, thing: "document", title: undefined, actionBar: true, afterSave: "read", checkEvery: 60, checkOnFocus: true },
);

const emit = defineEmits<{
  saved: [document: StoredDocument];
  cancelled: [];
  deleted: [];
  "mode-changed": [mode: FormMode];
}>();

defineSlots<{
  /** The fields. */
  default?(): unknown;
  /** Replaces the banner at the top: loading, or what went wrong. */
  banner?(props: { state: Banner | null; message: string | null }): unknown;
  /** Replaces the action bar. */
  actions?(props: { mode: FormMode; dirty: boolean; saving: boolean; edit: () => void; save: () => Promise<boolean>; cancel: () => Promise<boolean>; remove: () => Promise<boolean> }): unknown;
  /** Replaces the line under the fields in read mode: who made and who last saved the document. */
  meta?(props: { document: StoredDocument }): unknown;
}>();

/** What the banner shows. */
type Banner = "loading" | "openFailed" | "saveFailed" | "deleteFailed";

const own = useTexts(() => props.texts);
const texts: Texts = (key, params = {}) => own.texts(key, { thing: props.thing, ...params });
const headingId = useId();
const dialog = useTemplateRef<InstanceType<typeof CromConfirmDialog>>("dialog");

/** The document shown: the id given, or the one a new document became. */
const currentId = ref<string | null>(props.id);
watch(
  () => props.id,
  (id) => {
    currentId.value = id;
  },
);
const isNew = computed(() => currentId.value === null);

const existing = useDocument<Content>(() => props.db, currentId, { checkEvery: props.checkEvery, checkOnFocus: props.checkOnFocus });
const fresh = useNewDocument<Content>(() => (isNew.value ? props.db : null), {
  ...(props.parentId === undefined ? {} : { parentId: props.parentId }),
  ...(props.initial === undefined ? {} : { initial: props.initial }),
});
/** A document this form just made, shown until it has loaded under its ID. */
const made = shallowRef<StoredDocument<Content> | null>(null);
const shownDocument = computed(() => existing.document.value ?? (made.value !== null && made.value.id === currentId.value ? made.value : null));
const access = computed<DocumentAccess | null>(() => (isNew.value ? null : (existing.access.value ?? shownDocument.value?.access ?? null)));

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
// Unsaved work that came back from the tab's storage is shown where it can be saved.
watch(
  () => existing.draftRestored.value,
  (restored) => {
    if (restored) setMode("edit");
  },
  { immediate: true },
);
const mode = computed<FormMode>(() => {
  if (isNew.value) return "edit";
  if (chosenMode.value === "edit" && access.value?.update !== true) return "read";
  return chosenMode.value;
});

const content = computed<Content | null>(() => {
  if (isNew.value) return fresh.draft.value;
  if (mode.value === "edit") return existing.draft.value;
  return shownDocument.value?.content ?? null;
});
const dirty = computed(() => (isNew.value ? fresh.dirty.value : existing.dirty.value));
const saving = computed(() => (isNew.value ? fresh.saving.value : existing.saving.value));
const pending = computed<readonly FieldChange[]>(() => (isNew.value ? [] : (existing.stale.value?.pending ?? [])));

/** What failed last, until the next try or edit. */
const failed = ref<"saveFailed" | "deleteFailed" | null>(null);
const banner = computed<Banner | null>(() => {
  if (!isNew.value && shownDocument.value === null) {
    if (existing.error.value !== null) return "openFailed";
    return "loading";
  }
  return failed.value;
});
const message = computed(() => {
  if (banner.value === null || banner.value === "loading") return null;
  return (isNew.value ? fresh.error.value : existing.error.value)?.message ?? null;
});
const bannerTitle = computed(() => {
  switch (banner.value) {
    case "openFailed":
      return texts("form.openFailed.title");
    case "saveFailed":
      return texts("form.saveFailed.title");
    case "deleteFailed":
      return texts("form.deleteFailed.title");
    default:
      return "";
  }
});

const heading = computed(() => {
  const title = props.title;
  if (title === undefined) return null;
  if (isNew.value) return texts("form.new.title");
  const saved = shownDocument.value?.content;
  if (saved === undefined) return null;
  const text = typeof title === "function" ? title(saved) : plainText(valueAt(saved, title));
  return text === "" ? null : text;
});

const creator = usePersonName(() => shownDocument.value?.createdBy);
const saver = usePersonName(() => shownDocument.value?.updatedBy);
const meta = computed(() => {
  const document = shownDocument.value;
  if (document === null) return "";
  const someone = texts("person.unknown");
  const creatorName = creator.name.value ?? someone;
  if (document.updatedAt === document.createdAt) return texts("form.meta.created", { creator: creatorName, when: formatMoment(document.createdAt, own.locale) });
  return texts("form.meta.saved", { creator: creatorName, saver: saver.name.value ?? someone, when: formatMoment(document.updatedAt, own.locale) });
});

function set(field: string, value: unknown): void {
  failed.value = null;
  if (isNew.value) {
    putValue(fresh.draft.value, field, value);
    return;
  }
  const draft = existing.draft.value;
  if (draft === null) return;
  putValue(draft, field, value);
  existing.markEdited(field as `/${string}`);
}

function edit(): void {
  if (!isNew.value && access.value?.update === true) setMode("edit");
}

async function save(): Promise<boolean> {
  if (mode.value !== "edit" || !dirty.value || saving.value) return false;
  failed.value = null;
  if (isNew.value) {
    const document = await fresh.save();
    if (document === null) {
      failed.value = "saveFailed";
      return false;
    }
    if (props.afterSave !== "reset") {
      made.value = document;
      currentId.value = document.id;
      setMode(props.afterSave === "stay" ? "edit" : "read");
    }
    emit("saved", document);
    return true;
  }
  const saved = await existing.save();
  if (!saved) {
    // Someone else saving first is its own state (stale), not a failure.
    if (existing.stale.value === null) failed.value = "saveFailed";
    return false;
  }
  if (props.afterSave !== "stay") setMode("read");
  const document = existing.document.value;
  if (document !== null) emit("saved", document);
  return true;
}

async function cancel(): Promise<boolean> {
  if (mode.value !== "edit") return false;
  if (dirty.value) {
    const yes =
      (await dialog.value?.ask({
        title: texts("confirm.discard.title"),
        text: texts("confirm.discard.text"),
        confirm: texts("confirm.discard.confirm"),
        cancel: texts("confirm.discard.keep"),
        danger: true,
      })) ?? false;
    if (!yes) return false;
  }
  failed.value = null;
  if (isNew.value) fresh.discard();
  else {
    existing.discard();
    setMode("read");
  }
  emit("cancelled");
  return true;
}

async function remove(): Promise<boolean> {
  if (isNew.value || !props.allowDelete || access.value?.delete !== true) return false;
  const yes =
    (await dialog.value?.ask({
      title: texts("confirm.delete.title"),
      text: texts("confirm.delete.text"),
      confirm: texts("confirm.delete.confirm"),
      danger: true,
    })) ?? false;
  if (!yes) return false;
  failed.value = null;
  if (!(await existing.remove())) {
    failed.value = "deleteFailed";
    return false;
  }
  emit("deleted");
  return true;
}

const context: FormContext = {
  mode,
  isNew,
  content,
  document: shownDocument,
  access,
  dirty,
  saving,
  pending,
  set,
  saved: (field) => (isNew.value ? undefined : valueAt(shownDocument.value?.content, field)),
  restore: (field) => existing.restore(field as `/${string}`),
  texts,
  locale: own.locale,
  allowDelete: computed(() => props.allowDelete),
  edit,
  save,
  cancel,
  remove,
};
provide(FORM_KEY, context);

defineExpose({
  edit,
  save,
  cancel,
  remove,
  mode,
  document: shownDocument,
  content,
  dirty,
  saving,
  access,
  stale: existing.stale,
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
    <slot name="banner" :state="banner" :message="message">
      <p v-if="banner === 'loading'" class="crom-form__loading" role="status">{{ texts("form.loading") }}</p>
      <div v-else-if="banner !== null" class="crom-banner crom-banner--error" role="alert">
        <strong class="crom-banner__title">{{ bannerTitle }}</strong>
        <span v-if="message !== null" class="crom-banner__text">{{ message }}</span>
      </div>
    </slot>
    <div v-if="content !== null" class="crom-form__fields">
      <slot />
    </div>
    <template v-if="mode === 'read' && shownDocument !== null">
      <slot name="meta" :document="shownDocument">
        <p class="crom-form__meta">{{ meta }}</p>
      </slot>
    </template>
    <slot name="actions" :mode="mode" :dirty="dirty" :saving="saving" :edit="edit" :save="save" :cancel="cancel" :remove="remove">
      <CromActionBar v-if="actionBar && content !== null" />
    </slot>
    <CromConfirmDialog ref="dialog" :texts="props.texts" />
  </form>
</template>
