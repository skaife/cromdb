<script setup lang="ts">
// A list of the documents that match a filter, one row per document drawn
// by the row slot (a CromForm per row, say). mode="paged" (the default)
// shows a page at a time, in the server's order, with Previous and Next;
// mode="all" reads every match, and only then can it be sorted (sort-by)
// and grouped (group-by, with groups for their order and headings, each
// with its count: "To get (5)"). It reads again only when asked (refresh,
// the footer's Refresh), unless refresh-on-focus or refresh-every is set.
// When that fails the rows stay, and the footer says so until it works.
//
// A CromForm in a row for the row's document shows the document the list
// has (no GET) with no checks of its own; what it saves or deletes, and
// any newer version it loads (a refused save, someone saving first), shows
// in the list at once, grouped and sorted, with no read. A row that moves
// (to another group, or another place) keeps the focus. A refresh never drops a row whose form
// has unsaved work: it stays, and says so. A CromForm in the add slot makes
// a new document, shown in the list once saved.
//
// With children, inside a CromForm: the documents that belong to the
// form's document (parentId). A new document made in the add slot belongs
// to it; the list reads again after the parent is saved, and after a child
// is saved or deleted; its rows follow the form's mode. While the parent is
// new, the add slot says to save it first.

import { computed, inject, useId, useTemplateRef, watch } from "vue";
import type { FindFilter, StoredDocument } from "@cromdb/client";
import { valueAt } from "@cromdb/vue/internal";
import { FORM_KEY, useTexts, type Texts } from "./context.js";
import { errorText } from "./errors.js";
import { plainText } from "./format.js";
import { checkPaged, groupDocuments, ListSlot, sortDocuments, useListState, useRowFocus, type ListGroup, type ListSlotContext, type ShownDocument, type SortBy } from "./list.js";
import type { TextsProp } from "./texts.js";

type Content = Record<string, unknown>;
type Doc = StoredDocument<Content>;

const props = withDefaults(
  defineProps<{
    /** The database's ID. */
    db: string;
    /** Which documents: as useFind's filter. */
    filter?: FindFilter;
    /** "paged": a page at a time, in the server's order. "all": every match, which can be sorted and grouped. */
    mode?: "all" | "paged";
    /** Documents in a page (paged), or read at a time (all). Default: the server's, 50. */
    limit?: number;
    /** Sort by a field (a JSON Pointer) or a function comparing two documents. mode="all" only. */
    sortBy?: SortBy;
    /** Sort the other way round. Missing values stay last. */
    sortDescending?: boolean;
    /** The group each document belongs to, by key. mode="all" only. */
    groupBy?: (document: Doc) => string;
    /** The groups, in the order shown, with their headings. Each is shown even when empty; keys not named here follow, headed by the key. */
    groups?: readonly ListGroup[];
    /** The documents that belong to the CromForm around the list. */
    children?: boolean;
    /** What each row's document is, for the texts. */
    thing?: string;
    /** For the default row: a field ("/title"), or a function of the content. Default: the document's ID. */
    title?: string | ((content: Content) => string);
    /** The list's accessible name. */
    label?: string;
    /** The level of the groups' headings. */
    headingLevel?: 2 | 3 | 4 | 5 | 6;
    /** Read again when the tab comes back into view. Default false. */
    refreshOnFocus?: boolean;
    /** Read again every this many seconds while the tab is in view. Default: never. */
    refreshEvery?: number;
    /** Texts for this list only, by key. */
    texts?: TextsProp;
  }>(),
  {
    filter: undefined,
    mode: "paged",
    limit: undefined,
    sortBy: undefined,
    sortDescending: false,
    groupBy: undefined,
    groups: () => [],
    children: false,
    thing: "document",
    title: undefined,
    label: undefined,
    headingLevel: 3,
    refreshOnFocus: false,
    refreshEvery: undefined,
  },
);

defineSlots<{
  /** A row: the document. */
  row?(props: { document: Doc }): unknown;
  /** Replaces a group's heading. */
  "group-header"?(props: { group: ListGroup; count: number }): unknown;
  /** Shown when there are no documents. */
  empty?(): unknown;
  /** After the rows: a CromForm for a new document, say. parentId: a children list's parent. */
  add?(props: { parentId: string | null }): unknown;
  /**
   * Replaces the footer: when the list was read last, and refresh.
   * checkFailed: the words for a refresh that failed while the rows stay
   * (put them in an element with role="status"); null when it worked.
   */
  footer?(props: { refreshedAt: Date | null; checkFailed: string | null; refresh: () => Promise<void> }): unknown;
}>();

checkPaged("CromList", props.mode, props.sortBy, props.groupBy);

const own = useTexts(() => props.texts);
const list: { texts: Texts } = { texts: (key, params = {}) => own.texts(key, { thing: props.thing, ...params }) };
const ids = useId();

const form = props.children ? inject(FORM_KEY, null) : null;
if (props.children && form === null) throw new Error("CromList with children must be inside a CromForm");
/** The parent's ID; null while it is new (or loading). */
const parentId = computed(() => (form === null || form.isNew.value ? null : (form.document.value?.id ?? null)));
const needsParentSave = computed(() => form !== null && form.isNew.value);

const state = useListState({
  db: () => (form !== null && parentId.value === null ? null : props.db),
  filter: () => (form === null ? props.filter : { ...props.filter, parentId: parentId.value ?? "" }),
  all: props.mode === "all",
  limit: props.limit,
  refreshOnFocus: props.refreshOnFocus,
  refreshEvery: props.refreshEvery,
  texts: list.texts,
  locale: own.locale,
});
const { found, shown, refreshedAt, refreshedTime, checkFailed } = state;
useRowFocus(useTemplateRef<HTMLElement>("root"));
const refresh = () => found.refresh();

if (form !== null) {
  // The parent saved: its children are read again.
  watch(
    () => form.document.value?.version,
    (now, before) => {
      if (before !== undefined && now !== undefined && now !== before) void refresh();
    },
  );
}

/** Each row's context, made once per document. */
const contexts = new Map<string, ListSlotContext>();
function contextFor(id: string): ListSlotContext {
  let context = contexts.get(id);
  if (context === undefined) {
    const base = state.rowContext(id, form === null ? {} : { mode: () => form.mode.value });
    context = {
      ...base,
      saved(document) {
        base.saved(document);
        if (form !== null) void refresh();
      },
      deleted(id) {
        base.deleted(id);
        if (form !== null) void refresh();
      },
    };
    contexts.set(id, context);
  }
  return context;
}
const addContext: ListSlotContext = {
  parentId: () => parentId.value,
  saved(document) {
    state.saved(document);
    if (form !== null) void refresh();
  },
  deleted: (id) => state.deleted(id),
};

const ordered = computed<readonly ShownDocument[]>(() => {
  const entries = shown.value;
  const by = props.sortBy;
  if (by === undefined) return entries;
  const sorted = sortDocuments(
    entries.map((entry) => entry.document),
    by,
    props.sortDescending,
    own.locale,
  );
  const byId = new Map(entries.map((entry) => [entry.document.id, entry]));
  return sorted.map((document) => byId.get(document.id) as ShownDocument);
});

const grouped = computed(() => {
  const groupBy = props.groupBy;
  if (groupBy === undefined) return null;
  const entries = new Map(ordered.value.map((entry) => [entry.document.id, entry]));
  return groupDocuments(
    ordered.value.map((entry) => entry.document),
    groupBy,
    props.groups,
  ).map((group) => ({ ...group, entries: group.documents.map((document) => entries.get(document.id) as ShownDocument) }));
});

const rowTitle = (document: Doc) => {
  const title = props.title;
  if (title === undefined) return document.id;
  const text = typeof title === "function" ? title(document.content) : plainText(valueAt(document.content, title));
  return text === "" ? document.id : text;
};
const groupId = (index: number) => `${ids}-group-${index}`;
const failed = computed(() => found.error.value !== null && shown.value.length === 0);
const pagesLabel = computed(() => list.texts("list.pages"));

defineExpose({ refresh, documents: computed(() => ordered.value.map((entry) => entry.document)), loading: found.loading, error: found.error });
</script>

<template>
  <div ref="root" :class="['crom-list', { 'crom-list--children': children }]" :aria-busy="found.loading.value">
    <template v-if="!needsParentSave">
      <p v-if="state.firstLoad.value" class="crom-list__note" role="status">{{ list.texts("list.loading") }}</p>
      <div v-else-if="failed" class="crom-banner crom-banner--error" role="alert">
        <p class="crom-banner__title">{{ list.texts("list.failed") }}</p>
        <p class="crom-banner__text">{{ errorText(found.error.value, list.texts) }}</p>
        <div class="crom-banner__actions">
          <button type="button" class="crom-button crom-button--small" @click="refresh()">{{ list.texts("list.retry") }}</button>
        </div>
      </div>
      <template v-else>
        <template v-if="ordered.length === 0">
          <slot name="empty">
            <p class="crom-list__note">{{ list.texts("list.empty") }}</p>
          </slot>
        </template>
        <div v-if="grouped !== null" class="crom-list__groups" :role="label === undefined ? undefined : 'group'" :aria-label="label">
          <section v-for="(group, index) in grouped" :key="group.key" class="crom-list__group" :aria-labelledby="groupId(index)">
            <div :id="groupId(index)" class="crom-list__group-header">
              <slot name="group-header" :group="{ key: group.key, label: group.label }" :count="group.count">
                <component :is="`h${headingLevel}`" class="crom-list__group-title">{{ list.texts("list.group", { label: group.label, count: group.count }) }}</component>
              </slot>
            </div>
            <ul v-if="group.entries.length > 0" class="crom-list__items" role="list">
              <li v-for="entry in group.entries" :key="entry.document.id" :data-document-id="entry.document.id" :class="['crom-list__row', { 'crom-list__row--kept': entry.kept }]">
                <p v-if="entry.kept" class="crom-list__kept" role="status">{{ list.texts("list.kept") }}</p>
                <ListSlot :context="contextFor(entry.document.id)">
                  <slot name="row" :document="entry.document">
                    <span class="crom-list__title">{{ rowTitle(entry.document) }}</span>
                  </slot>
                </ListSlot>
              </li>
            </ul>
          </section>
        </div>
        <ul v-else-if="ordered.length > 0" class="crom-list__items" role="list" :aria-label="label">
          <li v-for="entry in ordered" :key="entry.document.id" :data-document-id="entry.document.id" :class="['crom-list__row', { 'crom-list__row--kept': entry.kept }]">
            <p v-if="entry.kept" class="crom-list__kept" role="status">{{ list.texts("list.kept") }}</p>
            <ListSlot :context="contextFor(entry.document.id)">
              <slot name="row" :document="entry.document">
                <span class="crom-list__title">{{ rowTitle(entry.document) }}</span>
              </slot>
            </ListSlot>
          </li>
        </ul>
        <nav v-if="mode === 'paged' && (found.hasNext.value || found.hasPrevious.value)" class="crom-list__pages" :aria-label="pagesLabel">
          <button type="button" class="crom-button crom-button--small" :disabled="!found.hasPrevious.value || found.loading.value" @click="found.previous()">{{ list.texts("list.previous") }}</button>
          <span class="crom-list__page" aria-live="polite">{{ list.texts("list.page", { page: found.page.value }) }}</span>
          <button type="button" class="crom-button crom-button--small" :disabled="!found.hasNext.value || found.loading.value" @click="found.next()">{{ list.texts("list.next") }}</button>
        </nav>
      </template>
    </template>
    <p v-if="needsParentSave && form !== null" class="crom-list__note crom-list__note--parent">{{ form.texts("list.saveParentFirst") }}</p>
    <div v-else-if="$slots.add !== undefined" class="crom-list__add">
      <ListSlot :context="addContext">
        <slot name="add" :parent-id="parentId" />
      </ListSlot>
    </div>
    <slot name="footer" :refreshed-at="refreshedAt" :check-failed="checkFailed" :refresh="refresh">
      <div v-if="!needsParentSave && refreshedAt !== null" class="crom-list__footer">
        <span class="crom-list__refreshed">
          <template v-if="checkFailed === null">{{ list.texts("list.refreshed", { when: refreshedTime }) }}</template>
          <span class="crom-list__check-failed" role="status">{{ checkFailed }}</span>
        </span>
        <button type="button" class="crom-button crom-button--small" :disabled="found.loading.value" @click="refresh()">{{ list.texts("list.refresh") }}</button>
      </div>
    </slot>
  </div>
</template>
