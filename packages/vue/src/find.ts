// A list: one page of the documents that match a filter. It asks again only
// when the app says (refresh), unless refreshOnFocus or refreshEvery is set.
// The cursor of each page reached is remembered, so previous() goes back
// exactly, and a refresh reloads the same page with the same filter and
// keeps the selection. A change of database or filter starts again at page
// 1 with nothing selected. With all, every match is read (through the
// client's findAll, page after page) and shown as one page.

import type { FindFilter, StoredDocument } from "@cromdb/client";
import { computed, ref, shallowRef, toValue, watch, type ComputedRef, type MaybeRefOrGetter, type Ref } from "vue";
import { useCromDBContext } from "./plugin.js";
import { asError, inBrowser, latestOnly, onTabReturn, tabHidden, type ComposableError } from "./util.js";

export interface FindListOptions {
  /** Documents in a page: default 50 (the server's), at most 1000. With all: how many each request reads. */
  readonly limit?: number;
  /** Every match, not a page: read through the client's findAll. page stays 1 and hasNext false. Default false. */
  readonly all?: boolean;
  /** Ask again when the tab comes back into view or the window gets focus. Default false. */
  readonly refreshOnFocus?: boolean;
  /** Ask again every this many seconds while the tab is in view. Default: never. */
  readonly refreshEvery?: number;
}

export interface FoundDocuments<T extends object> {
  /** The documents of the current page. */
  readonly documents: Readonly<Ref<readonly StoredDocument<T>[]>>;
  readonly loading: Readonly<Ref<boolean>>;
  readonly error: Readonly<Ref<ComposableError | null>>;
  /** The current page, from 1. */
  readonly page: Readonly<Ref<number>>;
  readonly hasNext: ComputedRef<boolean>;
  readonly hasPrevious: ComputedRef<boolean>;
  next(): Promise<void>;
  previous(): Promise<void>;
  /** Asks again for the current page. */
  refresh(): Promise<void>;
  /** IDs the app has selected. Kept on a refresh, cleared when the database or filter changes. */
  readonly selected: Ref<Set<string>>;
}

/** A filter's identity: two filters with the same values are the same filter. */
function filterKey(filter: FindFilter | null | undefined): string {
  return JSON.stringify(filter ?? null);
}

export function useFind<T extends object = Record<string, unknown>>(
  databaseId: MaybeRefOrGetter<string | null | undefined>,
  filter?: MaybeRefOrGetter<FindFilter | null | undefined>,
  options: FindListOptions = {},
): FoundDocuments<T> {
  const { client } = useCromDBContext();
  const documents = shallowRef<readonly StoredDocument<T>[]>([]);
  const loading = ref(false);
  const error = shallowRef<ComposableError | null>(null);
  const page = ref(1);
  const selected = ref(new Set<string>()) as Ref<Set<string>>;
  /** after for each page reached: cursors[0] is the first page's (none). */
  let cursors: (string | undefined)[] = [undefined];
  const nextCursor = ref<string | null>(null);
  const requests = latestOnly();

  const where = computed(() => ({ db: toValue(databaseId) ?? null, filter: toValue(filter) ?? undefined }));
  const key = computed(() => `${where.value.db ?? ""}\n${filterKey(where.value.filter)}`);

  async function load(pageNumber: number): Promise<void> {
    const { db, filter: currentFilter } = where.value;
    const signal = requests.start();
    if (db === null || db === "") {
      documents.value = [];
      nextCursor.value = null;
      loading.value = false;
      return;
    }
    loading.value = true;
    if (options.all === true) {
      try {
        const found: StoredDocument<T>[] = [];
        for await (const document of client.findAll<T>(db, currentFilter, { signal, ...(options.limit === undefined ? {} : { pageSize: options.limit }) })) {
          if (!requests.current(signal)) return;
          found.push(document);
        }
        if (!requests.current(signal)) return;
        documents.value = found;
        page.value = 1;
        nextCursor.value = null;
        error.value = null;
      } catch (thrown) {
        if (requests.current(signal)) error.value = asError(thrown);
      } finally {
        if (requests.current(signal)) loading.value = false;
      }
      return;
    }
    try {
      const after = cursors[pageNumber - 1];
      const answer = await client.find<T>(db, currentFilter, {
        signal,
        ...(options.limit === undefined ? {} : { limit: options.limit }),
        ...(after === undefined ? {} : { after }),
      });
      if (!requests.current(signal)) return;
      documents.value = answer.documents;
      page.value = pageNumber;
      nextCursor.value = answer.next;
      cursors = cursors.slice(0, pageNumber);
      if (answer.next !== null) cursors[pageNumber] = answer.next;
      error.value = null;
    } catch (thrown) {
      if (requests.current(signal)) error.value = asError(thrown);
    } finally {
      if (requests.current(signal)) loading.value = false;
    }
  }

  watch(
    key,
    () => {
      cursors = [undefined];
      page.value = 1;
      nextCursor.value = null;
      selected.value = new Set();
      void load(1);
    },
    { immediate: true },
  );

  const refresh = () => load(page.value);

  // Only in the browser: on a server nothing would stop them.
  if (options.refreshOnFocus === true) inBrowser(() => onTabReturn(() => void refresh()));
  const every = options.refreshEvery;
  if (every !== undefined && every > 0) {
    inBrowser(() => {
      const timer = setInterval(() => {
        if (!tabHidden() && !loading.value) void refresh();
      }, every * 1000);
      return () => clearInterval(timer);
    });
  }

  return {
    documents,
    loading,
    error,
    page,
    hasNext: computed(() => nextCursor.value !== null),
    hasPrevious: computed(() => page.value > 1),
    next: () => (nextCursor.value === null ? Promise.resolve() : load(page.value + 1)),
    previous: () => (page.value <= 1 ? Promise.resolve() : load(page.value - 1)),
    refresh,
    selected,
  };
}
