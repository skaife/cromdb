<script setup lang="ts">
// The documents that match a filter as a table: one column per field
// (columns), a slot per cell (cell-<name>), paging (mode="paged", the
// default) or every match (mode="all"), where a sortable column's heading
// sorts by it (aria-sort says how). With selectable, a checkbox per row,
// bound to useFind's selected, and one that selects every row shown, saying
// how many. A document in conflict says so in its row, in words.
//
// Like CromList, it reads again only when asked (refresh), unless
// refresh-on-focus or refresh-every is set, and a CromForm in a cell for
// the row's document gets it with no GET; what it saves, deletes or loads
// again shows in the table at once, sorted. When a refresh fails the rows
// stay, and a line under the table says so until one works.

import { computed, ref, toRaw, useId, useTemplateRef, watch } from "vue";
import type { FindFilter, StoredDocument } from "@cromdb/client";
import { valueAt } from "@cromdb/vue/internal";
import { useTexts, type Texts } from "./context.js";
import { errorText } from "./errors.js";
import { plainText } from "./format.js";
import { ListSlot, sortDocuments, useListState, useRowFocus, type ListSlotContext, type TableColumn } from "./list.js";
import type { TextsProp } from "./texts.js";

type Content = Record<string, unknown>;
type Doc = StoredDocument<Content>;

const props = withDefaults(
  defineProps<{
    /** The database's ID. */
    db: string;
    /** Which documents: as useFind's filter. */
    filter?: FindFilter;
    columns: readonly TableColumn[];
    /** "paged": a page at a time, in the server's order. "all": every match, which can be sorted. */
    mode?: "all" | "paged";
    /** Rows in a page (paged), or read at a time (all). */
    limit?: number;
    /** The table's caption, shown above it. */
    caption?: string;
    /** The table's accessible name, when it has no caption. */
    label?: string;
    /** A checkbox per row, and one for every row shown. */
    selectable?: boolean;
    /** The column sorted at first (its field), mode="all" only. */
    sortBy?: string;
    sortDescending?: boolean;
    /** What each row's document is, for the texts. */
    thing?: string;
    refreshOnFocus?: boolean;
    refreshEvery?: number;
    /** Texts for this table only, by key. */
    texts?: TextsProp;
  }>(),
  { filter: undefined, mode: "paged", limit: undefined, caption: undefined, label: undefined, selectable: false, sortBy: undefined, sortDescending: false, thing: "document", refreshOnFocus: false, refreshEvery: undefined },
);

const emit = defineEmits<{
  /** The selected rows' IDs changed. */
  "selection-changed": [ids: string[]];
  /** The sorting changed, by a heading. */
  "sort-changed": [sort: { field: string; descending: boolean }];
}>();

defineSlots<Record<`cell-${string}`, (props: { document: Doc; value: unknown }) => unknown> & { empty?(): unknown }>();

if (props.mode === "paged" && props.sortBy !== undefined) throw new Error('CromTable: sort-by needs mode="all". A paged table is shown in the server\'s order.');

const own = useTexts(() => props.texts);
const table: { texts: Texts } = { texts: (key, params = {}) => own.texts(key, { thing: props.thing, ...params }) };
const ids = useId();

const state = useListState({
  db: () => props.db,
  filter: () => props.filter,
  all: props.mode === "all",
  limit: props.limit,
  refreshOnFocus: props.refreshOnFocus,
  refreshEvery: props.refreshEvery,
  texts: table.texts,
  locale: own.locale,
});
const { found, checkFailed } = state;
useRowFocus(useTemplateRef<HTMLElement>("root"));

/** Each row's context, made once per document: a CromForm in a cell gets the row's document and tells the table what it saved or loaded. */
const contexts = new Map<string, ListSlotContext>();
function contextFor(id: string): ListSlotContext {
  let context = contexts.get(id);
  if (context === undefined) {
    context = state.rowContext(id);
    contexts.set(id, context);
  }
  return context;
}

const sort = ref<{ field: string; descending: boolean } | null>(props.sortBy === undefined ? null : { field: props.sortBy, descending: props.sortDescending });
const sortable = (column: TableColumn) => props.mode === "all" && column.sortable === true;

const rows = computed<readonly Doc[]>(() => {
  const documents = state.shown.value.map((entry) => entry.document);
  const by = sort.value;
  return by === null ? documents : sortDocuments(documents, by.field, by.descending, own.locale);
});

function sortBy(column: TableColumn): void {
  const now = sort.value;
  sort.value = now !== null && now.field === column.field ? { field: column.field, descending: !now.descending } : { field: column.field, descending: false };
  emit("sort-changed", { ...sort.value });
}
function ariaSort(column: TableColumn): "ascending" | "descending" | undefined {
  const now = sort.value;
  if (!sortable(column) || now === null || now.field !== column.field) return undefined;
  return now.descending ? "descending" : "ascending";
}

const slotName = (column: TableColumn): `cell-${string}` => `cell-${column.name ?? column.field.slice(1).replaceAll("/", "-")}`;
const cellText = (column: TableColumn, document: Doc) => {
  const value = valueAt(document.content, column.field);
  return column.format === undefined ? plainText(value) : column.format(value, document);
};
/** A row's name, for its checkbox: the first column's text, or the document's ID. */
const rowName = (document: Doc) => {
  const first = props.columns[0];
  const text = first === undefined ? "" : cellText(first, document);
  return text === "" ? document.id : text;
};

// Selection: the IDs in useFind's selected.
const selectedCount = computed(() => rows.value.filter((document) => found.selected.value.has(document.id)).length);
const allSelected = computed(() => rows.value.length > 0 && selectedCount.value === rows.value.length);
const someSelected = computed(() => selectedCount.value > 0 && !allSelected.value);
/** The last selection the table set itself: the app has heard of it. */
let ownSelection: Set<string> | null = null;
function setSelected(next: Set<string>): void {
  ownSelection = next;
  found.selected.value = next;
  emit("selection-changed", [...next]);
}
function toggle(id: string, on: boolean): void {
  const next = new Set(found.selected.value);
  if (on) next.add(id);
  else next.delete(id);
  setSelected(next);
}
function toggleAll(on: boolean): void {
  const next = new Set(found.selected.value);
  for (const document of rows.value) {
    if (on) next.add(document.id);
    else next.delete(document.id);
  }
  setSelected(next);
}
// A new filter or database starts with nothing selected: the app hears of it.
watch(
  () => found.selected.value,
  (now, before) => {
    if (toRaw(now) !== ownSelection && now.size === 0 && before !== undefined && before.size > 0) emit("selection-changed", []);
  },
);

const pagesLabel = computed(() => table.texts("list.pages"));
const selectAllLabel = computed(() => table.texts("table.selectAll", { count: rows.value.length }));
const selectRowLabel = (document: Doc) => table.texts("table.selectRow", { name: rowName(document) });
const columnCount = computed(() => props.columns.length + (props.selectable ? 1 : 0));
const failed = computed(() => found.error.value !== null && rows.value.length === 0);
const refresh = () => found.refresh();

defineExpose({ refresh, selected: found.selected, documents: rows, loading: found.loading, error: found.error });
</script>

<template>
  <div ref="root" class="crom-table" :aria-busy="found.loading.value">
    <p v-if="state.firstLoad.value" class="crom-list__note" role="status">{{ table.texts("list.loading") }}</p>
    <div v-else-if="failed" class="crom-banner crom-banner--error" role="alert">
      <p class="crom-banner__title">{{ table.texts("list.failed") }}</p>
      <p class="crom-banner__text">{{ errorText(found.error.value, table.texts) }}</p>
      <div class="crom-banner__actions">
        <button type="button" class="crom-button crom-button--small" @click="refresh()">{{ table.texts("list.retry") }}</button>
      </div>
    </div>
    <template v-else>
      <p v-if="selectable" class="crom-table__selected" aria-live="polite">
        {{ selectedCount === 0 ? table.texts("table.noneSelected") : table.texts("table.selected", { count: selectedCount }) }}
      </p>
      <div class="crom-table__scroll" role="region" tabindex="0" :aria-labelledby="caption === undefined ? undefined : `${ids}-caption`" :aria-label="caption === undefined ? label : undefined">
        <table class="crom-table__table" :aria-label="caption === undefined ? label : undefined">
          <caption v-if="caption !== undefined" :id="`${ids}-caption`" class="crom-table__caption">{{ caption }}</caption>
          <thead>
            <tr>
              <th v-if="selectable" scope="col" class="crom-table__check">
                <input
                  :id="`${ids}-all`"
                  type="checkbox"
                  class="crom-field__check"
                  :checked="allSelected"
                  :indeterminate="someSelected"
                  :disabled="rows.length === 0"
                  :aria-label="selectAllLabel"
                  @change="toggleAll(($event.target as HTMLInputElement).checked)"
                />
              </th>
              <th v-for="column in columns" :key="column.field" scope="col" :aria-sort="ariaSort(column)">
                <button v-if="sortable(column)" type="button" class="crom-table__sort" @click="sortBy(column)">
                  <span>{{ column.label }}</span>
                  <span class="crom-table__sort-mark" aria-hidden="true">{{ ariaSort(column) === "ascending" ? "▲" : ariaSort(column) === "descending" ? "▼" : "↕" }}</span>
                </button>
                <template v-else>{{ column.label }}</template>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="rows.length === 0">
              <td :colspan="columnCount" class="crom-table__empty">
                <slot name="empty">{{ table.texts("list.empty") }}</slot>
              </td>
            </tr>
            <tr v-for="document in rows" :key="document.id" :data-document-id="document.id" :class="{ 'crom-table__row--selected': found.selected.value.has(document.id), 'crom-table__row--conflict': document.inConflict }">
              <td v-if="selectable" class="crom-table__check">
                <input
                  type="checkbox"
                  class="crom-field__check"
                  :checked="found.selected.value.has(document.id)"
                  :aria-label="selectRowLabel(document)"
                  @change="toggle(document.id, ($event.target as HTMLInputElement).checked)"
                />
              </td>
              <component :is="index === 0 ? 'th' : 'td'" v-for="(column, index) in columns" :key="column.field" :scope="index === 0 ? 'row' : undefined" class="crom-table__cell">
                <ListSlot :context="contextFor(document.id)">
                  <slot :name="slotName(column)" :document="document" :value="valueAt(document.content, column.field)">{{ cellText(column, document) }}</slot>
                </ListSlot>
                <span v-if="index === 0 && document.inConflict" class="crom-table__conflict">
                  <svg class="crom-table__conflict-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
                    <path d="M8 1 15 14H1Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" />
                    <path d="M8 6v4M8 11.5v1" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
                  </svg>
                  {{ table.texts("table.inConflict") }}
                </span>
              </component>
            </tr>
          </tbody>
        </table>
      </div>
      <nav v-if="mode === 'paged' && (found.hasNext.value || found.hasPrevious.value)" class="crom-list__pages" :aria-label="pagesLabel">
        <button type="button" class="crom-button crom-button--small" :disabled="!found.hasPrevious.value || found.loading.value" @click="found.previous()">{{ table.texts("list.previous") }}</button>
        <span class="crom-list__page" aria-live="polite">{{ table.texts("list.page", { page: found.page.value }) }}</span>
        <button type="button" class="crom-button crom-button--small" :disabled="!found.hasNext.value || found.loading.value" @click="found.next()">{{ table.texts("list.next") }}</button>
      </nav>
      <p class="crom-table__check-failed" role="status">{{ checkFailed }}</p>
    </template>
  </div>
</template>
