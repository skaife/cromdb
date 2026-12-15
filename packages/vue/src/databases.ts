// The databases the person can see.

import type { Database, UnavailableDatabase } from "@cromdb/client";
import { ref, shallowRef, type Ref } from "vue";
import { useCromDBContext } from "./plugin.js";
import { asError, latestOnly, type ComposableError } from "./util.js";

export interface Databases {
  readonly databases: Readonly<Ref<readonly Database[]>>;
  /** Databases that can't be opened now, and why. */
  readonly unavailable: Readonly<Ref<readonly UnavailableDatabase[]>>;
  readonly loading: Readonly<Ref<boolean>>;
  readonly error: Readonly<Ref<ComposableError | null>>;
  /** Asks again. */
  refresh(): Promise<void>;
}

export function useDatabases(): Databases {
  const { client } = useCromDBContext();
  const databases = shallowRef<readonly Database[]>([]);
  const unavailable = shallowRef<readonly UnavailableDatabase[]>([]);
  const loading = ref(false);
  const error = shallowRef<ComposableError | null>(null);
  const requests = latestOnly();

  async function refresh(): Promise<void> {
    const signal = requests.start();
    loading.value = true;
    try {
      const answer = await client.getDatabases({ signal });
      if (!requests.current(signal)) return;
      databases.value = answer.databases;
      unavailable.value = answer.unavailable;
      error.value = null;
    } catch (thrown) {
      if (requests.current(signal)) error.value = asError(thrown);
    } finally {
      if (requests.current(signal)) loading.value = false;
    }
  }

  void refresh();
  return { databases, unavailable, loading, error, refresh };
}
