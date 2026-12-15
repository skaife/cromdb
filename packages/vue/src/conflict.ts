// A document's conflict (a replication conflict between servers): every
// version the person can read, and the three ways to resolve it. Each way
// sends the conflict's version; if the conflict changed meanwhile (412), it
// is read again and error says STALE_VERSION, so the person looks again
// before choosing.

import { CromDBError, type Conflict, type DocumentInput } from "@cromdb/client";
import { ref, shallowRef, toValue, watch, type MaybeRefOrGetter, type Ref } from "vue";
import { useCromDBContext } from "./plugin.js";
import { asError, latestOnly, type ComposableError } from "./util.js";

export interface DocumentConflict<T extends object> {
  /** The conflict, or null: not loaded yet, not in conflict (error NOT_FOUND), or just resolved. */
  readonly conflict: Readonly<Ref<Conflict<T> | null>>;
  readonly loading: Readonly<Ref<boolean>>;
  /** Resolving. */
  readonly resolving: Readonly<Ref<boolean>>;
  readonly error: Readonly<Ref<ComposableError | null>>;
  /** Reads the conflict again. */
  refresh(): Promise<void>;
  /** Resolves with one of the versions, by its document ID. True when resolved. */
  chooseVersion(versionId: string): Promise<boolean>;
  /** Resolves with new content (and readers or writers). True when resolved. */
  resolveWith(input: DocumentInput<T>): Promise<boolean>;
  /** Resolves by deleting the document. True when resolved. */
  resolveByDeleting(): Promise<boolean>;
}

export function useConflict<T extends object = Record<string, unknown>>(
  databaseId: MaybeRefOrGetter<string | null | undefined>,
  documentId: MaybeRefOrGetter<string | null | undefined>,
): DocumentConflict<T> {
  const { client } = useCromDBContext();
  const conflict = shallowRef<Conflict<T> | null>(null);
  const loading = ref(false);
  const resolving = ref(false);
  const error = shallowRef<ComposableError | null>(null);
  const requests = latestOnly();

  const target = () => {
    const db = toValue(databaseId);
    const id = toValue(documentId);
    return db === null || db === undefined || db === "" || id === null || id === undefined || id === "" ? null : { db, id };
  };

  async function refresh(): Promise<void> {
    const signal = requests.start();
    const where = target();
    if (where === null) {
      conflict.value = null;
      loading.value = false;
      return;
    }
    loading.value = true;
    try {
      const answer = await client.getConflict<T>(where.db, where.id, { signal });
      if (!requests.current(signal)) return;
      conflict.value = answer;
      error.value = null;
    } catch (thrown) {
      if (!requests.current(signal)) return;
      conflict.value = null;
      error.value = asError(thrown);
    } finally {
      if (requests.current(signal)) loading.value = false;
    }
  }

  async function resolve(resolution: Parameters<typeof client.resolveConflict<T>>[3]): Promise<boolean> {
    const where = target();
    const current = conflict.value;
    if (where === null || current === null || resolving.value) return false;
    resolving.value = true;
    try {
      await client.resolveConflict<T>(where.db, where.id, current.version, resolution);
      requests.stop();
      conflict.value = null;
      error.value = null;
      return true;
    } catch (thrown) {
      if (thrown instanceof CromDBError && thrown.code === "STALE_VERSION") {
        await refresh();
      }
      error.value = asError(thrown);
      return false;
    } finally {
      resolving.value = false;
    }
  }

  watch(() => JSON.stringify(target()), () => void refresh(), { immediate: true });

  return {
    conflict,
    loading,
    resolving,
    error,
    refresh,
    chooseVersion: (versionId) => resolve({ chooseId: versionId }),
    resolveWith: (input) => resolve(input),
    resolveByDeleting: () => resolve({ delete: true }),
  };
}
