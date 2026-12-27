<script setup lang="ts">
// An item, opened in edit mode: Item and Note, with Save, Cancel and
// Delete. Each goes back to the item's list. A person who may not change
// the item sees it read only, with no buttons: the form goes by the access
// the server reports for the item.
import { computed } from "vue";
import { useDocument } from "@cromdb/vue";
import { CromForm, CromTextField } from "@cromdb/vue/components";
import AppLink from "./AppLink.vue";
import ItemFields from "./ItemFields.vue";
import { go, listPath } from "./router";
import type { Item } from "./shopping";

const props = defineProps<{ db: string; itemId: string }>();

// The item's list, for the way back.
const { document } = useDocument<Item>(() => props.db, () => props.itemId);
const back = computed(() => (document.value === null || document.value.parentId === "" ? "/" : listPath(document.value.parentId)));
const goBack = () => go(back.value);
</script>

<template>
  <div class="shopping-item-page">
    <p class="shopping-back"><AppLink :to="back">Back to the list</AppLink></p>
    <CromForm
      :db="db"
      :id="itemId"
      mode="edit"
      thing="item"
      title="/item"
      allow-delete
      @saved="goBack"
      @cancelled="goBack"
      @deleted="goBack"
    >
      <CromTextField name="/item" label="Item" />
      <CromTextField name="/note" label="Note" hint="Which kind, how many, where to find it." />
      <template #resolver-fields><ItemFields /></template>
    </CromForm>
  </div>
</template>
