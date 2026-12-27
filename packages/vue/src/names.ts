// People's display names by person ID, shared by the whole app. Every ID
// asked for in one tick goes in one people/cards call (the client splits
// more than 100). An ID the server doesn't know yet, or a person with no
// display name yet, is asked again 60 seconds later while something still
// shows it, a few times, so a name that catches up (a person who signs in
// for the first time, a directory still syncing) appears by itself. Only in
// the browser: on a server, where a page is rendered once, nothing would
// show the name again, and the timer would keep the process waiting.

import { computed, onScopeDispose, ref, shallowReactive, toValue, watch, type ComputedRef, type MaybeRefOrGetter, type Ref } from "vue";
import { sharedState, useCromDBContext, type CromDBContext } from "./plugin.js";
import { sessionState } from "./session.js";
import { inPage } from "./util.js";

/** Seconds before an unknown or unnamed person is asked again. */
export const ASK_AGAIN_SECONDS = 60;
/** How many times that happens. */
export const ASK_AGAIN_TIMES = 3;
/** IDs that never name a person: everyone ("*"). */
const NOT_PEOPLE = new Set(["", "*"]);

export interface PersonName {
  /** The person's display name; null while unknown, or when they have none yet. */
  readonly name: ComputedRef<string | null>;
  /** The server knows this person. */
  readonly known: ComputedRef<boolean>;
  /** It is the person signed in. */
  readonly isYou: ComputedRef<boolean>;
}

interface Entry {
  readonly name: Ref<string | null>;
  readonly known: Ref<boolean>;
  /** The first call for it ended: until then unknown means not asked yet. */
  readonly answered: Ref<boolean>;
  /** How many usePersonName show it now. */
  users: number;
  /** Calls made for it. */
  asked: number;
  /** Asking again is due, but nothing showed it when the time came. */
  due: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
}

interface NameBook {
  readonly entries: Map<string, Entry>;
  use(id: string): void;
  release(id: string): void;
}

/** @internal */
export function nameBook(context: CromDBContext): NameBook {
  return sharedState(context, "names", () => {
    const entries = shallowReactive(new Map<string, Entry>());
    const pending = new Set<string>();
    let flushing = false;

    function askAgainLater(id: string, entry: Entry): void {
      if (entry.asked > ASK_AGAIN_TIMES || entry.timer !== undefined || !inPage()) return;
      entry.timer = setTimeout(() => {
        entry.timer = undefined;
        if (entry.users > 0) ask(id);
        else entry.due = true;
      }, ASK_AGAIN_SECONDS * 1000);
    }

    async function flush(): Promise<void> {
      flushing = false;
      const ids = [...pending];
      pending.clear();
      for (const id of ids) {
        const entry = entries.get(id);
        if (entry !== undefined) entry.asked++;
      }
      let names: Map<string, string | null> | undefined;
      try {
        names = await context.client.getPersonCards(ids);
      } catch {
        // Shown as unknown for now, and asked again later.
      }
      for (const id of ids) {
        const entry = entries.get(id);
        if (entry === undefined) continue;
        entry.answered.value = true;
        if (names?.has(id) === true) {
          entry.name.value = names.get(id) ?? null;
          entry.known.value = true;
        }
        if (!entry.known.value || entry.name.value === null) askAgainLater(id, entry);
      }
    }

    function ask(id: string): void {
      pending.add(id);
      if (!flushing) {
        flushing = true;
        queueMicrotask(() => void flush());
      }
    }

    onScopeDispose(() => {
      for (const entry of entries.values()) clearTimeout(entry.timer);
    });

    return {
      entries,
      use(id) {
        if (NOT_PEOPLE.has(id)) return;
        let entry = entries.get(id);
        if (entry === undefined) {
          entry = { name: ref(null), known: ref(false), answered: ref(false), users: 0, asked: 0, due: false, timer: undefined };
          entries.set(id, entry);
          ask(id);
        } else if (entry.due) {
          entry.due = false;
          ask(id);
        }
        entry.users++;
      },
      release(id) {
        const entry = entries.get(id);
        if (entry !== undefined) entry.users--;
      },
    };
  });
}

export function usePersonName(personId: MaybeRefOrGetter<string | null | undefined>): PersonName {
  const context = useCromDBContext();
  const book = nameBook(context);
  const session = sessionState(context);
  const id = computed(() => toValue(personId) ?? "");
  watch(
    id,
    (now, _before, onCleanup) => {
      book.use(now);
      onCleanup(() => book.release(now));
    },
    { immediate: true },
  );
  return {
    name: computed(() => book.entries.get(id.value)?.name.value ?? null),
    known: computed(() => book.entries.get(id.value)?.known.value ?? false),
    isYou: computed(() => id.value !== "" && session.person.value?.personId === id.value),
  };
}

/** Several people's names at once. */
export interface PeopleNames {
  /** A person's display name; null while unknown, or when they have none yet. */
  name(id: string): string | null;
  /** The server has been asked about everyone here: a name still missing isn't known. */
  readonly answered: ComputedRef<boolean>;
}

/** The names of the people with these IDs, as usePersonName gives one. Internal: for the components. */
export function usePeopleNames(personIds: () => readonly string[]): PeopleNames {
  const book = nameBook(useCromDBContext());
  const ids = computed(() => [...new Set(personIds())].filter((id) => !NOT_PEOPLE.has(id)).sort());
  watch(
    () => ids.value.join("\n"),
    (_now, _before, onCleanup) => {
      const used = ids.value;
      for (const id of used) book.use(id);
      onCleanup(() => {
        for (const id of used) book.release(id);
      });
    },
    { immediate: true },
  );
  return {
    name: (id) => book.entries.get(id)?.name.value ?? null,
    answered: computed(() => ids.value.every((id) => book.entries.get(id)?.answered.value === true)),
  };
}
