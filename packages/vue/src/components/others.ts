// Who made the versions of a document in conflict that aren't on screen, for
// the form's "in conflict" banner. The document says only that there is a
// conflict, so its versions are read: once for each version of the document,
// and only while it is in conflict. Until they are here (or when they can't
// be read) the banner keeps its general text.
//
// The sentence is about the other versions, never the one shown, so it is
// right for each of the people who made them. Only versions the person can
// read are in the answer: with none besides the one shown, the general text
// stays, and nothing hints at who made one that can't be read.

import { computed, onScopeDispose, shallowRef, watch, type ComputedRef, type Ref } from "vue";
import { useCromDBClient, useSession } from "@cromdb/vue";
import { usePeopleNames } from "@cromdb/vue/internal";
import type { Texts } from "./context.js";

/** A version that isn't on screen: who saved it, and whether it deletes the document. */
export interface OtherVersion {
  readonly by: string;
  readonly deleted: boolean;
}

/** What was read for one version of a document; others null: not answered (yet). */
export interface KeptOthers {
  readonly version: string;
  readonly others: readonly OtherVersion[] | null;
}

export interface OthersOptions {
  readonly db: () => string;
  /** The document in conflict, as shown; null when it isn't in conflict. */
  readonly document: () => { readonly id: string; readonly version: string } | null;
  readonly texts: Texts;
  readonly locale: string;
  /** Where the answer is kept, when the form's list keeps it (a row, drawn again when it moves to another group). */
  readonly kept?: Ref<KeptOthers | null> | undefined;
}

/** The banner's text naming who made the other versions; null: say it in general. */
export function useOtherVersions(options: OthersOptions): ComputedRef<string | null> {
  const client = useCromDBClient();
  const session = useSession();
  const kept = options.kept ?? shallowRef<KeptOthers | null>(null);
  let request: AbortController | undefined;
  // A row drawn again elsewhere in its list takes the answer from the list.
  if (options.kept === undefined) onScopeDispose(() => request?.abort());

  watch(
    () => {
      const document = options.document();
      return document === null ? null : JSON.stringify([options.db(), document.id, document.version]);
    },
    async () => {
      request?.abort();
      const document = options.document();
      if (document === null) {
        kept.value = null;
        return;
      }
      if (kept.value?.version === document.version) return;
      const asked: KeptOthers = { version: document.version, others: null };
      kept.value = asked;
      const mine = (request = new AbortController());
      try {
        const { versions } = await client.getConflict(options.db(), document.id, { signal: mine.signal });
        if (mine.signal.aborted || kept.value !== asked) return;
        // Someone changed it between the two reads: the names would be about another version than the one shown.
        if (versions.find((version) => version.isPrimary)?.document.version !== document.version) return;
        kept.value = { version: document.version, others: versions.filter((version) => !version.isPrimary).map((version) => ({ by: version.document.updatedBy, deleted: version.deleted })) };
      } catch {
        // The general text stays; the resolver says what is wrong when it is opened.
      }
    },
    { immediate: true },
  );

  const others = computed(() => (options.document()?.version === kept.value?.version ? (kept.value?.others ?? []) : []));
  const names = usePeopleNames(() => others.value.map((other) => other.by));

  return computed(() => {
    const { texts } = options;
    if (others.value.length === 0 || !names.answered.value) return null;
    const me = session.person.value?.personId;
    const people = [...new Set(others.value.map((other) => other.by))];
    const [only] = people;
    if (people.length === 1 && only !== undefined) {
      const name = names.name(only);
      if (others.value.every((other) => other.deleted)) {
        if (only === me) return texts("form.conflict.deleted.you");
        return name === null ? texts("form.conflict.deleted.someone") : texts("form.conflict.deleted", { name });
      }
      if (only === me) return texts("form.conflict.changed.you");
      return name === null ? texts("form.conflict.changed.someone") : texts("form.conflict.changed", { name });
    }
    // Several people: by name when each has one and none deleted it; else how many versions there are.
    const known = people.filter((id) => id !== me).map((id) => names.name(id));
    if (others.value.some((other) => other.deleted) || known.includes(null)) return texts("form.conflict.versions", { count: others.value.length });
    const list = new Intl.ListFormat(options.locale, { style: "long", type: "conjunction" }).format(known as string[]);
    return people.length > known.length ? texts("form.conflict.people.you", { names: list }) : texts("form.conflict.people", { names: list });
  });
}
