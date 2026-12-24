<script setup lang="ts">
// The shopping list: every item, grouped To get and Got, sorted by name.
// Each row is a form whose Got checkbox saves as soon as it is ticked; the
// add slot makes a new item.
import type { StoredDocument } from "@cromdb/client";
import { CromCheckbox, CromForm, CromList, CromTextField } from "@cromdb/vue/components";

defineProps<{ db: string }>();
const groups = [
  { key: "get", label: "To get" },
  { key: "got", label: "Got" },
];
const groupOf = (document: StoredDocument<Record<string, unknown>>) => (document.content["got"] === true ? "got" : "get");
</script>

<template>
  <h2 class="heading">Shopping</h2>
  <CromList :db="db" :filter="{ where: { kind: 'item' } }" mode="all" sort-by="/text" :group-by="groupOf" :groups="groups" thing="item" label="Shopping">
    <template #row="{ document }">
      <CromForm :db="db" :id="document.id" thing="item" :action-bar="false" :meta="false">
        <CromCheckbox name="/got" :label="String(document.content['text'])" save-on-change />
      </CromForm>
    </template>
    <template #add>
      <CromForm :db="db" thing="item" after-save="reset" :initial="() => ({ kind: 'item', got: false })" :texts="{ 'form.new.title': 'New item', 'action.save': 'Add' }" title="/text">
        <CromTextField name="/text" label="Item" />
      </CromForm>
    </template>
  </CromList>
</template>
