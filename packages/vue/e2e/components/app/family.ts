// The family the person fields offer: the app's own list (never the
// server's directory), kept in the tasks database as a document with kind
// "family". The tests make it.

import { computed, type ComputedRef } from "vue";
import { useFind, useSession } from "@cromdb/vue";
import type { AccessRule, PersonOption } from "@cromdb/vue/components";

export function useFamily(db: () => string): ComputedRef<PersonOption[]> {
  const found = useFind<{ people: PersonOption[] }>(db, { where: { kind: "family" } });
  return computed(() => found.documents.value[0]?.content.people ?? []);
}

/** Computed access: with an assignee, the one who made the task and the assignee may change it; with none, everyone. */
export function useTaskAccess(): AccessRule {
  const { person } = useSession();
  return (content, document) => {
    const assignee = content["assignee"] as PersonOption | null | undefined;
    if (assignee === null || assignee === undefined) return { writers: ["*"] };
    const creator = document?.createdBy ?? person.value?.personId;
    return { writers: [...new Set([creator, assignee.id].filter((id): id is string => id !== undefined))] };
  };
}
