// The "Shopping" database and what the person signed in may do in it, as
// the server reports it. Who may do what is set on the server, for the
// whole database: everyone who can open it sees every list. A person with
// read-only access sees the lists and the items, and none of the controls
// that would change them.

import { computed, type ComputedRef } from "vue";
import { useDatabases } from "@cromdb/vue";

export const DATABASE_NAME = "Shopping";

/** A shopping list: a top-level document. */
export interface ShoppingList {
  name: string;
}

/** An item: a document that belongs to its list. note is "" when there is none. */
export interface Item {
  item: string;
  note: string;
  done: boolean;
}

export interface Shopping {
  /** The database's ID; null until found, and when there is none. */
  readonly db: ComputedRef<string | null>;
  /** Still looking. */
  readonly loading: ComputedRef<boolean>;
  /** Looked, and there is no database by that name this person can open. */
  readonly missing: ComputedRef<boolean>;
  readonly error: ComputedRef<string | null>;
  /** May make new documents: new lists, new items. */
  readonly canCreate: ComputedRef<boolean>;
  /** May change and delete documents: ticks, edits, clearing the cart. */
  readonly canWrite: ComputedRef<boolean>;
}

export function useShopping(): Shopping {
  const { databases, loading, error } = useDatabases();
  const database = computed(() => databases.value.find((database) => database.name === DATABASE_NAME) ?? null);
  const looked = computed(() => !loading.value && error.value === null);
  return {
    db: computed(() => database.value?.databaseId ?? null),
    loading: computed(() => loading.value),
    missing: computed(() => looked.value && database.value === null),
    error: computed(() => error.value?.message ?? null),
    canCreate: computed(() => database.value?.access.create === true),
    canWrite: computed(() => database.value?.access.write === true),
  };
}

/** "1 item", "3 items". */
export function items(count: number): string {
  return count === 1 ? "1 item" : `${count} items`;
}
