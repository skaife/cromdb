<script setup lang="ts">
// Every list, and the one chosen: on a phone a select above it, on a wider
// screen a column beside it. Each list says how many items are still to
// get. The lists and the counts are read again when the tab comes back
// into view and every 30 seconds, as the list itself is.
import { computed, ref } from "vue";
import { useFind } from "@cromdb/vue";
import AppLink from "./AppLink.vue";
import ListView from "./ListView.vue";
import { go, listPath } from "./router";
import type { Item, ShoppingList } from "./shopping";

const props = defineProps<{ db: string; listId: string | null; canCreate: boolean; canWrite: boolean }>();

const lists = useFind<ShoppingList>(() => props.db, { topLevel: true }, { all: true, refreshOnFocus: true, refreshEvery: 30 });
const toGet = useFind<Item>(() => props.db, { where: { done: false } }, { all: true, refreshOnFocus: true, refreshEvery: 30 });

const byName = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
const sorted = computed(() => [...lists.documents.value].sort((a, b) => byName.compare(a.content.name, b.content.name)));
const chosen = computed(() => (props.listId === null ? (sorted.value[0] ?? null) : (sorted.value.find((list) => list.id === props.listId) ?? null)));

/** The chosen list's count as its own list has it (ticks show at once); the others' as last read. */
const shownCount = ref<{ listId: string; count: number } | null>(null);
const counts = computed(() => {
  const count = new Map<string, number>();
  for (const item of toGet.documents.value) count.set(item.parentId, (count.get(item.parentId) ?? 0) + 1);
  if (shownCount.value !== null) count.set(shownCount.value.listId, shownCount.value.count);
  return count;
});
const toGetText = (id: string) => {
  const count = counts.value.get(id) ?? 0;
  return count === 0 ? "nothing to get" : `${count} to get`;
};
const firstLoad = computed(() => lists.loading.value && lists.documents.value.length === 0);

function picked(event: Event): void {
  const id = (event.target as HTMLSelectElement).value;
  go(listPath(id));
}
</script>

<template>
  <p v-if="firstLoad" class="shopping-note" role="status">Loading</p>
  <p v-else-if="lists.error.value !== null && sorted.length === 0" class="crom-banner crom-banner--error" role="alert">The lists couldn't be loaded: {{ lists.error.value.message }}</p>
  <div v-else-if="sorted.length === 0" class="shopping-empty">
    <h1>No lists yet</h1>
    <p v-if="canCreate">Start one for the weekly shop, a party, or anything else.</p>
    <p v-else>There are no shopping lists yet. When someone in the family makes one, it shows here.</p>
    <AppLink v-if="canCreate" to="/new-list" class="crom-button crom-button--primary shopping-button-link">New list</AppLink>
  </div>
  <p v-else-if="chosen === null" class="shopping-note">
    This list isn't here any more: it may have been deleted. <AppLink to="/">Go to the lists</AppLink>
  </p>
  <div v-else class="shopping-layout">
    <nav class="shopping-picker" aria-label="Lists">
      <div class="shopping-picker__select crom-field">
        <label class="crom-field__label" for="list-picker">List</label>
        <select id="list-picker" class="crom-field__control" :value="chosen.id" @change="picked">
          <option v-for="list in sorted" :key="list.id" :value="list.id">{{ list.content.name }} · {{ toGetText(list.id) }}</option>
        </select>
      </div>
      <ul class="shopping-picker__lists" role="list">
        <li v-for="list in sorted" :key="list.id">
          <AppLink :to="listPath(list.id)" :aria-current="list.id === chosen.id ? 'page' : undefined" class="shopping-picker__link">
            <span class="shopping-picker__name">{{ list.content.name }}</span>
            <span class="shopping-picker__count">{{ toGetText(list.id) }}</span>
          </AppLink>
        </li>
      </ul>
      <AppLink v-if="canCreate" to="/new-list" class="crom-button shopping-button-link shopping-picker__new">New list</AppLink>
    </nav>
    <ListView :key="chosen.id" :db="db" :list-id="chosen.id" :list-name="chosen.content.name" :can-create="canCreate" :can-write="canWrite" @to-get="(count) => (shownCount = { listId: chosen!.id, count })" />
  </div>
</template>
