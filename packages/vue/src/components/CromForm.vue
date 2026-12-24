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

import { computed, nextTick, provide, ref, shallowRef, useId, useTemplateRef, watch } from "vue";
import type { DocumentAccess, StoredDocument } from "@cromdb/client";
import { useDocument, useNewDocument, usePersonName, useSession, type FieldChange } from "@cromdb/vue";
import { putValue, valueAt } from "@cromdb/vue/internal";
import CromActionBar from "./CromActionBar.vue";
import CromConfirmDialog from "./CromConfirmDialog.vue";
import { FORM_KEY, useTexts, type BannerActions, type BannerState, type FormContext, type FormMode, type SaveAs, type SaveChangeResult, type Texts } from "./context.js";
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
    /**
     * When the document went and so did its parent, saving the person's
     * version as a new document under it can't work. "ask" (default): the
     * banner says so and Save offers to save it on its own; "top-level":
     * save it on its own without asking; "keep": don't, only Discard.
     */
    parentGone?: "ask" | "top-level" | "keep";
    /** Where the conflict is resolved: an address for the document's ID. Or use the conflict slot. */
    conflictLink?: (id: string) => string;
    /** Seconds between checks for changes made elsewhere, while the tab is in view; false: never. */
    checkEvery?: number | false;
    /** Check when the tab comes back into view. */
    checkOnFocus?: boolean;
    /** Texts for this form only, by key. */
    texts?: TextsProp;
  }>(),
  { id: null, mode: undefined, thing: "document", title: undefined, actionBar: true, afterSave: "read", parentGone: "ask", conflictLink: undefined, checkEvery: 60, checkOnFocus: true },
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

const own = useTexts(() => props.texts);
const texts: Texts = (key, params = {}) => own.texts(key, { thing: props.thing, ...params });
const headingId = useId();
const dialog = useTemplateRef<InstanceType<typeof CromConfirmDialog>>("dialog");
const bannerHeading = useTemplateRef<HTMLElement>("bannerHeading");
const session = useSession();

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
const errorCode = computed(() => {
  const error = existing.error.value;
  return error !== null && "code" in error ? error.code : null;
});

/** The document went and the person's version is kept: stale with reason gone. */
const goneState = computed(() => (!isNew.value && existing.stale.value?.reason === "gone" ? existing.stale.value : null));
/** The document went while the person had work: kept, or found by a check before a save. */
const gone = computed(() => !isNew.value && (goneState.value !== null || (existing.changedElsewhere.value === "gone" && existing.unsavedWork.value)));
/** The document went and there is nothing of the person's to keep. */
const goneEmpty = computed(() => !isNew.value && !gone.value && existing.changedElsewhere.value === "gone");
/** Saving it as a new document was refused because its parent went too. */
const parentGone = computed(() => goneState.value !== null && errorCode.value === "PARENT_GONE");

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
watch(goneEmpty, (now) => {
  if (now) setMode("read");
});
const mode = computed<FormMode>(() => {
  if (isNew.value || gone.value) return "edit";
  if (goneEmpty.value) return "read";
  if (chosenMode.value === "edit" && access.value?.update !== true) return "read";
  return chosenMode.value;
});

const content = computed<Content | null>(() => {
  if (isNew.value) return fresh.draft.value;
  if (goneEmpty.value) return null;
  if (mode.value === "edit") return existing.draft.value;
  return shownDocument.value?.content ?? null;
});
const dirty = computed(() => (isNew.value ? fresh.dirty.value : existing.dirty.value));
const unsavedWork = computed(() => (isNew.value ? fresh.dirty.value : existing.unsavedWork.value));
const saving = computed(() => (isNew.value ? fresh.saving.value : existing.saving.value));
const pending = computed<readonly FieldChange[]>(() => (isNew.value ? [] : (existing.stale.value?.pending ?? [])));
const restored = computed(() => (isNew.value ? fresh.draftRestored.value : existing.draftRestored.value));

const saveAs = computed<SaveAs | null>(() => {
  const now = goneState.value;
  if (now === null) return "save";
  if (parentGone.value) return props.parentGone === "keep" ? null : "newOnItsOwn";
  // Not known yet whether the person may make documents here: nothing to offer for a moment.
  return now.canSaveAsNew === true ? "new" : null;
});

/** What failed last, until the next try or edit. */
const failed = ref<"saveFailed" | "deleteFailed" | null>(null);
/** The failure's text, when the form says it in its own words. */
const failedText = ref<string | null>(null);
function fail(what: "saveFailed" | "deleteFailed" | null, text: string | null = null): void {
  failed.value = what;
  failedText.value = text;
}

const banner = computed<BannerState | null>(() => {
  if (session.sessionEnded.value) return "sessionEnded";
  if (failed.value !== null) return failed.value;
  if (gone.value || goneEmpty.value) return "gone";
  if (!isNew.value && shownDocument.value === null) return existing.error.value !== null ? "openFailed" : "loading";
  if (!isNew.value && existing.stale.value?.reason === "changed") return "stale";
  if (restored.value) return "restored";
  if (!isNew.value && existing.inConflict.value) return "conflict";
  return null;
});
// Someone else saved first, or the document went: the person is told at once.
watch(banner, async (now, before) => {
  if ((now === "stale" || now === "gone") && now !== before) {
    await nextTick();
    bannerHeading.value?.focus();
  }
});

const message = computed(() => {
  if (banner.value !== "openFailed" && banner.value !== "saveFailed" && banner.value !== "deleteFailed") return null;
  return (isNew.value ? fresh.error.value : existing.error.value)?.message ?? null;
});

/** Whoever saved the version now in the form, after someone else saved first. */
const theirs = usePersonName(() => existing.stale.value?.theirs?.updatedBy);
const hasConflictLink = computed(() => slots.conflict !== undefined || props.conflictLink !== undefined);

const bannerTitle = computed(() => {
  switch (banner.value) {
    case "openFailed":
      return texts("form.openFailed.title");
    case "saveFailed":
      return texts("form.saveFailed.title");
    case "deleteFailed":
      return texts("form.deleteFailed.title");
    case "sessionEnded":
      return texts("form.session.title");
    case "gone":
      return texts("form.gone.title");
    case "stale": {
      if (theirs.isYou.value) return texts("form.stale.you.title");
      const name = theirs.name.value;
      return name === null ? texts("form.stale.someone.title") : texts("form.stale.title", { name });
    }
    case "restored":
      return texts("form.restored.title");
    case "conflict":
      return texts("form.conflict.title");
    default:
      return "";
  }
});

const bannerText = computed(() => {
  switch (banner.value) {
    case "openFailed":
    case "saveFailed":
    case "deleteFailed":
      return failedText.value ?? message.value ?? "";
    case "sessionEnded": {
      if (!unsavedWork.value) return texts("form.session.text");
      const kept = isNew.value ? fresh.draftKept.value : existing.draftKept.value;
      return kept ? texts("form.session.kept") : texts("form.session.notKept");
    }
    case "gone": {
      if (goneEmpty.value) return texts("form.gone.empty");
      const more = parentGone.value
        ? props.parentGone === "keep"
          ? texts("form.parentGone.keep")
          : texts("form.parentGone.text")
        : goneState.value?.canSaveAsNew === false
          ? texts("form.gone.noCreate")
          : null;
      return more === null ? texts("form.gone.text") : `${texts("form.gone.text")} ${more}`;
    }
    case "stale": {
      if (theirs.isYou.value) return texts("form.stale.you.text");
      const name = theirs.name.value;
      return name === null ? texts("form.stale.someone.text") : texts("form.stale.text", { name });
    }
    case "restored":
      return texts("form.restored.text");
    case "conflict":
      return hasConflictLink.value ? texts("form.conflict.text") : texts("form.conflict.noLink");
    default:
      return "";
  }
});

/** Gone, and the session ended, are said at once (alert); the others politely (status). */
const bannerRole = computed(() => (banner.value === "stale" || banner.value === "restored" || banner.value === "conflict" ? "status" : "alert"));
const bannerClass = computed(() => {
  switch (banner.value) {
    case "sessionEnded":
      return "crom-banner--session";
    case "gone":
      return "crom-banner--gone";
    case "stale":
      return "crom-banner--stale";
    case "restored":
      return "crom-banner--restored";
    case "conflict":
      return "crom-banner--conflict";
    default:
      return "crom-banner--error";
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
  fail(null);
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
  if (!isNew.value && !goneEmpty.value && access.value?.update === true) setMode("edit");
}

/** The document went: saves the person's version as a new document (on its own: with no parent). */
async function saveAsNew(onItsOwn = false): Promise<boolean> {
  if (goneState.value === null || saving.value || session.sessionEnded.value) return false;
  fail(null);
  const created = await existing.saveAsNew(onItsOwn ? { parentId: null } : {});
  if (created === null) {
    if (parentGone.value) {
      if (!onItsOwn && props.parentGone === "top-level") return saveAsNew(true);
    } else {
      fail("saveFailed");
    }
    return false;
  }
  made.value = created;
  currentId.value = created.id;
  setMode(props.afterSave === "stay" ? "edit" : "read");
  emit("saved", created);
  return true;
}

async function save(): Promise<boolean> {
  if (mode.value !== "edit" || saving.value || session.sessionEnded.value) return false;
  if (goneState.value !== null) {
    if (saveAs.value === null) return false;
    return saveAsNew(saveAs.value === "newOnItsOwn");
  }
  if (!dirty.value) return false;
  fail(null);
  if (isNew.value) {
    const document = await fresh.save();
    if (document === null) {
      fail("saveFailed");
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
    // Someone else saving first, and the document going, are states of their own, not failures.
    if (existing.stale.value === null && !session.sessionEnded.value) fail("saveFailed");
    return false;
  }
  if (props.afterSave !== "stay") setMode("read");
  const document = existing.document.value;
  if (document !== null) emit("saved", document);
  return true;
}

async function cancel(): Promise<boolean> {
  if (mode.value !== "edit") return false;
  if (unsavedWork.value) {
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
  fail(null);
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
  fail(null);
  if (await existing.remove()) {
    emit("deleted");
    return true;
  }
  if (errorCode.value === "STALE_VERSION") {
    // Someone saved it meanwhile: the person sees that version before deciding again.
    await existing.reload();
    fail("deleteFailed", texts("form.deleteFailed.stale"));
  } else if (existing.changedElsewhere.value !== "gone") {
    fail("deleteFailed");
  }
  return false;
}

const canSaveChange = computed(
  () => !isNew.value && mode.value === "read" && !goneEmpty.value && !session.sessionEnded.value && shownDocument.value !== null && access.value?.update === true,
);

async function saveChange(field: string, value: unknown): Promise<SaveChangeResult> {
  if (!canSaveChange.value || existing.unsavedWork.value || existing.saving.value) return "refused";
  fail(null);
  if (await existing.saveChange(field as `/${string}`, value)) {
    const document = existing.document.value;
    if (document !== null) emit("saved", document);
    return "saved";
  }
  if (errorCode.value === "STALE_VERSION") return "stale";
  return existing.unsavedWork.value ? "refused" : "failed";
}

const actions: BannerActions = {
  signIn: () => session.login(),
  dismiss: () => existing.dismiss(),
  discard: cancel,
  saveAsNew: () => saveAsNew(false),
  saveAsNewOnItsOwn: () => saveAsNew(true),
};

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
  gone,
  sessionEnded: session.sessionEnded,
  saveAs,
  canSaveChange,
  saveChange,
};
provide(FORM_KEY, context);

defineExpose({
  edit,
  save,
  cancel,
  remove,
  saveAsNew,
  dismiss: actions.dismiss,
  mode,
  banner,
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
    <slot name="banner" :state="banner" :title="bannerTitle" :text="bannerText" :message="message" :actions="actions">
      <p v-if="banner === 'loading'" class="crom-form__loading" role="status">{{ texts("form.loading") }}</p>
      <div v-else-if="banner !== null" :class="['crom-banner', bannerClass]" :role="bannerRole">
        <h3 ref="bannerHeading" class="crom-banner__title" tabindex="-1">{{ bannerTitle }}</h3>
        <p v-if="bannerText !== ''" class="crom-banner__text">{{ bannerText }}</p>
        <div v-if="banner === 'sessionEnded'" class="crom-banner__actions">
          <button type="button" class="crom-button crom-button--small" @click="actions.signIn()">{{ texts("session.signInAgain") }}</button>
        </div>
        <div v-else-if="banner === 'stale'" class="crom-banner__actions">
          <button type="button" class="crom-button crom-button--small" @click="actions.dismiss()">{{ texts("form.stale.done") }}</button>
        </div>
        <div v-else-if="banner === 'restored'" class="crom-banner__actions">
          <button type="button" class="crom-button crom-button--small" @click="actions.discard()">{{ texts("form.restored.discard") }}</button>
        </div>
        <div v-else-if="banner === 'conflict' && hasConflictLink && currentId !== null" class="crom-banner__actions">
          <slot name="conflict" :id="currentId">
            <a v-if="conflictLink !== undefined" class="crom-banner__link" :href="conflictLink(currentId)">{{ texts("form.conflict.link") }}</a>
          </slot>
        </div>
      </div>
    </slot>
    <div v-if="content !== null" class="crom-form__fields">
      <slot />
    </div>
    <template v-if="mode === 'read' && shownDocument !== null && content !== null">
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
