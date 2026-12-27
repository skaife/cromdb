// What CromList and CromTable share: sorting and grouping a list's
// documents (pure), the context a list gives the forms in its rows and in
// its add slot, the loading of the list itself (useFind, with the
// changes the list's own forms made since it was read), and keeping the
// focus in a row that moves.

import { computed, defineComponent, inject, onBeforeUpdate, onUpdated, provide, ref, shallowRef, watch, type ComputedRef, type InjectionKey, type PropType, type Ref } from "vue";
import type { FindFilter, StoredDocument } from "@cromdb/client";
import { useFind, type FoundDocuments } from "@cromdb/vue";
import { valueAt } from "@cromdb/vue/internal";
import type { FieldNote, FormMode, Texts } from "./context.js";
import type { KeptOthers } from "./others.js";

type Content = Record<string, unknown>;
type Doc = StoredDocument<Content>;

/** A column: the field it shows (a JSON Pointer), its heading, and how. */
export interface TableColumn {
  /** The field shown, as a JSON Pointer ("/title"). */
  readonly field: string;
  /** The heading. */
  readonly label: string;
  /** The cell slot's name: cell-<name>. Default: the field without its first slash, with "/" as "-" ("/due/start" gives "due-start"). */
  readonly name?: string;
  /** The cell's text. Default: the value as text. */
  readonly format?: (value: unknown, document: StoredDocument<Content>) => string;
  /** The heading sorts by it (mode="all" only). */
  readonly sortable?: boolean;
}

/** How a list is sorted: by a field (a JSON Pointer), or by a function that compares two documents. */
export type SortBy = string | ((a: Doc, b: Doc) => number);

/** A group's key and its heading, in the order the groups are shown. */
export interface ListGroup {
  readonly key: string;
  readonly label: string;
}

/** A group as shown: its documents, and how many. */
export interface ShownGroup extends ListGroup {
  readonly count: number;
  readonly documents: readonly Doc[];
}

/** Types in the order they sort: numbers, then text, then true and false, then anything else. Missing and null come last. */
function rank(value: unknown): number {
  if (value === undefined || value === null) return 5;
  if (typeof value === "number" || value instanceof Date) return 0;
  if (typeof value === "string") return 1;
  if (typeof value === "boolean") return 2;
  return 3;
}

const collators = new Map<string, Intl.Collator>();
function collator(locale: string): Intl.Collator {
  let found = collators.get(locale);
  if (found === undefined) {
    found = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
    collators.set(locale, found);
  }
  return found;
}

/** Compares two field values: numbers and dates by size, text in the locale's order, missing and null last. */
export function compareValues(a: unknown, b: unknown, locale: string): number {
  const byRank = rank(a) - rank(b);
  if (byRank !== 0) return byRank;
  if (typeof a === "number" || a instanceof Date) {
    const x = a instanceof Date ? a.getTime() : a;
    const y = b instanceof Date ? b.getTime() : (b as number);
    return x === y ? 0 : x < y ? -1 : 1;
  }
  if (typeof a === "string") return collator(locale).compare(a, b as string);
  if (typeof a === "boolean") return a === b ? 0 : a ? -1 : 1;
  return 0;
}

/**
 * The documents sorted: by a field's value, or by the function. Missing
 * and null values come last either way. Equal ones keep the order they came
 * in. The documents given are not changed.
 */
export function sortDocuments(documents: readonly Doc[], by: SortBy, descending: boolean, locale: string): Doc[] {
  const compare =
    typeof by === "function"
      ? by
      : (a: Doc, b: Doc) => {
          const x = valueAt(a.content, by);
          const y = valueAt(b.content, by);
          const missing = rank(x) === 5 || rank(y) === 5;
          // Missing values stay last when the order is turned round.
          return missing ? compareValues(x, y, locale) * (descending ? -1 : 1) : compareValues(x, y, locale);
        };
  return documents
    .map((document, index) => ({ document, index }))
    .sort((a, b) => (descending ? -compare(a.document, b.document) : compare(a.document, b.document)) || a.index - b.index)
    .map((entry) => entry.document);
}

/**
 * The documents in groups, by the key groupBy gives each. The groups named
 * come first, in their order, each shown even when empty; then any other
 * key found, in the order first met, with the key as its heading. Within a
 * group, documents keep their order.
 */
export function groupDocuments(documents: readonly Doc[], groupBy: (document: Doc) => string, groups: readonly ListGroup[] = []): ShownGroup[] {
  const byKey = new Map<string, Doc[]>();
  for (const group of groups) if (!byKey.has(group.key)) byKey.set(group.key, []);
  for (const document of documents) {
    const key = groupBy(document);
    const list = byKey.get(key);
    if (list === undefined) byKey.set(key, [document]);
    else list.push(document);
  }
  const labels = new Map<string, string>();
  for (const group of groups) if (!labels.has(group.key)) labels.set(group.key, group.label);
  return [...byKey].map(([key, list]) => ({ key, label: labels.get(key) ?? key, count: list.length, documents: list }));
}

/**
 * What a list gives the forms in a row, or in its add slot. A CromForm
 * takes it: in a row, the row's document (shown with no GET, and no checks:
 * the list refreshes); in the add slot, the parent. It tells the list what
 * it saved or deleted, and any other version it loaded.
 */
export interface ListSlotContext {
  /** The row's document; none in the add slot. */
  readonly document?: () => Doc;
  /** A new document's parent (the add slot of a children list). */
  readonly parentId?: () => string | null;
  /** The parent form's mode, for the rows of a children list to follow. */
  readonly mode?: () => FormMode | undefined;
  /** A form in the slot saved a document. */
  saved(document: StoredDocument): void;
  /** A form in a row deleted its document. */
  deleted(id: string): void;
  /**
   * A form in a row shows another version of the row's document than the
   * list has (it loaded it again: a refused save, someone saving first): the
   * list takes it as its copy, so groups, counts and sorting follow. Nothing
   * is read.
   */
  seen?(document: StoredDocument): void;
  /**
   * A field's note in the row (a refused save-on-change), kept by the list:
   * a row that moves to another group is drawn again, and its note stays.
   */
  note?(field: string): Ref<FieldNote | null>;
  /**
   * The row's form found the person's changes already made (a save that
   * had nothing to save), kept by the list so its banner stays when the row
   * moves to another group: who made them, how many, and in which version.
   */
  alreadyMade?: Ref<KeptAlreadyMade | null>;
  /** Who made the other versions of a row's document in conflict, kept the same way, so a row that moves doesn't ask again. */
  otherVersions?: Ref<KeptOthers | null>;
  /** A row's form says whether it has unsaved work: such a row is never dropped by a refresh. Returns what stops it. */
  holdsWork?(hasWork: () => boolean): () => void;
}

/** What a row keeps of an "already made" save, for its form's banner. */
export interface KeptAlreadyMade {
  readonly by: string;
  readonly count: number;
  readonly version: string;
}

export const LIST_SLOT_KEY: InjectionKey<ListSlotContext | null> = Symbol("cromdb-list-slot");

/** The list slot around a form; what is inside the form gets none. */
export function useListSlot(): ListSlotContext | null {
  const found = inject(LIST_SLOT_KEY, null);
  provide(LIST_SLOT_KEY, null);
  return found;
}

/** Gives its slot a list slot context: one per row, and one for the add slot. Internal. */
export const ListSlot = defineComponent({
  name: "CromListSlot",
  props: { context: { type: Object as PropType<ListSlotContext>, required: true } },
  setup(props, { slots }) {
    provide(LIST_SLOT_KEY, props.context);
    return () => slots["default"]?.();
  },
});

export interface ListOptions {
  readonly db: () => string | null;
  readonly filter: () => FindFilter | undefined;
  readonly all: boolean;
  readonly limit: number | undefined;
  readonly refreshOnFocus: boolean;
  readonly refreshEvery: number | undefined;
  readonly texts: Texts;
  readonly locale: string;
}

/** A document the list shows, and whether it is kept only because its form has unsaved work. */
export interface ShownDocument {
  readonly document: Doc;
  /** No longer among the matches the list read last: kept for its unsaved work. */
  readonly kept: boolean;
}

export interface ListState {
  readonly found: FoundDocuments<Content>;
  /** The documents shown: as read, with what the list's own forms saved or deleted since, and the rows kept for unsaved work. */
  readonly shown: ComputedRef<readonly ShownDocument[]>;
  /** When the list was last read; null before. */
  readonly refreshedAt: Ref<Date | null>;
  /**
   * The last read failed while rows are shown: "Couldn't check for
   * changes.", with when one last worked; null when it worked. The same
   * words until a read works, so a live region says them once.
   */
  readonly checkFailed: ComputedRef<string | null>;
  /** When the list was last read, in the locale's way; "" before. */
  readonly refreshedTime: ComputedRef<string>;
  /** The first read is under way. */
  readonly firstLoad: ComputedRef<boolean>;
  /** The context for a row. */
  rowContext(id: string, extra?: Pick<ListSlotContext, "mode">): ListSlotContext;
  /** A form saved a document (in a row, or in the add slot). */
  saved(document: StoredDocument): void;
  deleted(id: string): void;
}

/**
 * A list's documents: read by useFind, then kept up to date with what its
 * own forms save and delete (no read for that), until the next refresh. A
 * refresh never drops a row whose form has unsaved work: it stays, marked
 * kept, until the work is saved or thrown away.
 */
export function useListState(options: ListOptions): ListState {
  const found = useFind<Content>(options.db, options.filter, {
    all: options.all,
    refreshOnFocus: options.refreshOnFocus,
    ...(options.limit === undefined ? {} : { limit: options.limit }),
    ...(options.refreshEvery === undefined ? {} : { refreshEvery: options.refreshEvery }),
  });
  /** What the list's forms saved (a document) or deleted (null) since the list was read, by ID. */
  const changes = shallowRef(new Map<string, Doc | null>());
  /** The rows whose forms have unsaved work, by ID: what tells. */
  const workers = new Map<string, Set<() => boolean>>();
  /** The last document seen for each row, for keeping a row with unsaved work. Not reactive: shown fills it. */
  const lastSeen = new Map<string, Doc>();
  /** Bumped when a form's unsaved work may have changed, so the kept rows are worked out again. */
  const workChanged = ref(0);
  const refreshedAt = ref<Date | null>(null);
  const loadedOnce = ref(false);

  // A new read: what the forms changed is in it now.
  watch(found.documents, () => {
    changes.value = new Map();
  });
  watch(found.loading, (loading) => {
    if (loading || found.error.value !== null) return;
    refreshedAt.value = new Date();
    loadedOnce.value = true;
  });

  const timeFormat = new Intl.DateTimeFormat(options.locale, { timeStyle: "short" });
  const refreshedTime = computed(() => (refreshedAt.value === null ? "" : timeFormat.format(refreshedAt.value)));

  const hasWork = (id: string) => [...(workers.get(id) ?? [])].some((tell) => tell());

  const shown = computed<readonly ShownDocument[]>(() => {
    void workChanged.value;
    const edits = changes.value;
    const list: ShownDocument[] = [];
    const ids = new Set<string>();
    for (const document of found.documents.value) {
      const edit = edits.get(document.id);
      if (edit === null) continue;
      ids.add(document.id);
      list.push({ document: edit ?? document, kept: false });
    }
    // Made by the add slot, or saved in a row before the read came back: shown until the next read.
    for (const [id, edit] of edits) {
      if (edit !== null && !ids.has(id) && found.documents.value.every((document) => document.id !== id)) {
        ids.add(id);
        list.push({ document: edit, kept: false });
      }
    }
    for (const [id, document] of lastSeen) {
      if (!ids.has(id) && edits.get(id) !== null && hasWork(id)) list.push({ document, kept: true });
    }
    for (const entry of list) lastSeen.set(entry.document.id, entry.document);
    return list;
  });

  function saved(document: StoredDocument): void {
    const next = new Map(changes.value);
    next.set(document.id, document as Doc);
    changes.value = next;
  }

  function deleted(id: string): void {
    const next = new Map(changes.value);
    next.set(id, null);
    changes.value = next;
  }

  function rowContext(id: string, extra: Pick<ListSlotContext, "mode"> = {}): ListSlotContext {
    const document = () => shown.value.find((entry) => entry.document.id === id)?.document ?? (lastSeen.get(id) as Doc);
    const notes = new Map<string, Ref<FieldNote | null>>();
    return {
      document,
      ...extra,
      alreadyMade: shallowRef<KeptAlreadyMade | null>(null),
      otherVersions: shallowRef<KeptOthers | null>(null),
      saved,
      deleted,
      seen(other) {
        if (other.id === id && other.version !== document()?.version) saved(other);
      },
      note(field) {
        let found = notes.get(field);
        if (found === undefined) notes.set(field, (found = ref<FieldNote | null>(null)));
        return found;
      },
      holdsWork(tell) {
        let set = workers.get(id);
        if (set === undefined) workers.set(id, (set = new Set()));
        set.add(tell);
        workChanged.value++;
        return () => {
          set.delete(tell);
          if (set.size === 0) workers.delete(id);
          workChanged.value++;
        };
      },
    };
  }

  return {
    found,
    shown,
    refreshedAt,
    refreshedTime,
    checkFailed: computed(() => {
      if (found.error.value === null || shown.value.length === 0) return null;
      return refreshedAt.value === null ? options.texts("list.checkFailed.never") : options.texts("list.checkFailed", { when: refreshedTime.value });
    }),
    firstLoad: computed(() => !loadedOnce.value && found.loading.value),
    rowContext,
    saved,
    deleted,
  };
}

const FOCUSABLE = "input:not([type=hidden]), select, textarea, button, a[href], [tabindex]:not([tabindex='-1'])";
const focusables = (row: Element) => [...row.querySelectorAll<HTMLElement>(FOCUSABLE)];

/**
 * Keeps the focus in a row that moves: to another group (drawn again
 * there), or to another place when the list is sorted (moved). Before the
 * list is drawn again it notes the row with the focus (its data-document-id)
 * and which of its controls; after, if that control lost the focus, it
 * focuses it again, or the same control in the row as drawn now. A row
 * that left the list takes the focus with it, as before.
 */
export function useRowFocus(root: Readonly<Ref<HTMLElement | null>>): void {
  let noted: { readonly id: string; readonly element: HTMLElement; readonly index: number } | null = null;
  onBeforeUpdate(() => {
    // Two redraws can start before the first one's onUpdated: a note made by
    // the first stays until onUpdated uses it.
    const host = root.value;
    const active = host?.ownerDocument.activeElement;
    if (host === null || !(active instanceof HTMLElement) || !host.contains(active)) return;
    const row = active.closest<HTMLElement>("[data-document-id]");
    const id = row?.dataset["documentId"];
    if (row === null || row === undefined || id === undefined || !host.contains(row)) return;
    noted = { id, element: active, index: focusables(row).indexOf(active) };
  });
  onUpdated(() => {
    const was = noted;
    noted = null;
    const host = root.value;
    if (was === null || host === null || host.ownerDocument.activeElement === was.element) return;
    // The focus went somewhere on purpose: left alone.
    const now = host.ownerDocument.activeElement;
    if (now !== null && now !== host.ownerDocument.body) return;
    if (was.element.isConnected && host.contains(was.element)) {
      was.element.focus({ preventScroll: true });
      return;
    }
    const row = [...host.querySelectorAll<HTMLElement>("[data-document-id]")].find((candidate) => candidate.dataset["documentId"] === was.id);
    if (row === undefined) return;
    const target = was.index >= 0 ? focusables(row)[was.index] : undefined;
    target?.focus({ preventScroll: true });
  });
}

/** A list's props that make no sense in paged mode: sorting and grouping need every match. */
export function checkPaged(component: string, mode: "all" | "paged", sortBy: unknown, groupBy: unknown): void {
  if (mode !== "paged") return;
  if (sortBy !== undefined) throw new Error(`${component}: sort-by needs mode="all". A paged list is shown in the server's order.`);
  if (groupBy !== undefined) throw new Error(`${component}: group-by needs mode="all". A paged list is shown in the server's order.`);
}
