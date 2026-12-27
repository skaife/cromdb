<script setup lang="ts">
// One list: "Add an item", then the items grouped To get and In the cart,
// each by name. A row's checkbox saves as soon as it is ticked; for
// someone who may only read the list it is a box that can't be changed.
// "Clear the cart" deletes every ticked item, each with the version the
// list has: one that someone changed meanwhile (un-ticked, say) is
// refused, stays, and the note says how many stayed. The footer says who changed
// the list last, and when a check for changes failed.
import { computed, ref, useTemplateRef, watch } from "vue";
import { CromDBError, type StoredDocument } from "@cromdb/client";
import { useCromDBClient } from "@cromdb/vue";
import { CromCheckbox, CromConfirmDialog, CromForm, CromList, CromPersonName, CromSaveButton, CromTextField } from "@cromdb/vue/components";
import AppLink from "./AppLink.vue";
import ItemFields from "./ItemFields.vue";
import { itemPath } from "./router";
import { items, type Item } from "./shopping";

const props = defineProps<{ db: string; listId: string; listName: string; canCreate: boolean; canWrite: boolean }>();
const emit = defineEmits<{ "to-get": [count: number] }>();

const client = useCromDBClient();
const list = useTemplateRef<InstanceType<typeof CromList>>("list");
const confirm = useTemplateRef<InstanceType<typeof CromConfirmDialog>>("confirm");

type Row = StoredDocument<Record<string, unknown>>;
const groups = [
  { key: "get", label: "To get" },
  { key: "cart", label: "In the cart" },
];
const groupOf = (document: Row) => (document.content["done"] === true ? "cart" : "get");
const text = (document: Row, field: keyof Item) => {
  const value = document.content[field];
  return typeof value === "string" ? value : "";
};

const documents = computed<readonly Row[]>(() => list.value?.documents ?? []);
watch(
  () => documents.value.filter((document) => document.content["done"] !== true).length,
  (count) => emit("to-get", count),
);

/** The newest change in the list: who made it, to which item, and whether it was new. */
const newest = computed(() => {
  let found: Row | null = null;
  for (const document of documents.value) if (found === null || document.updatedAt > found.updatedAt) found = document;
  if (found === null) return null;
  return { by: found.updatedBy, item: text(found, "item"), added: found.createdAt === found.updatedAt };
});

const clearing = ref(false);
const cleared = ref<string | null>(null);

async function clearCart(): Promise<void> {
  const ticked = documents.value.filter((document) => document.content["done"] === true);
  if (ticked.length === 0 || confirm.value === null) return;
  const yes = await confirm.value.ask({
    title: `Remove ${items(ticked.length)} from this list?`,
    text: "Everything in the cart is deleted from the list.",
    confirm: "Remove",
    danger: true,
  });
  if (!yes) return;
  clearing.value = true;
  cleared.value = null;
  let stayed = 0;
  let failed = 0;
  for (const document of ticked) {
    try {
      await client.deleteDocument(props.db, document.id, document.version);
    } catch (thrown) {
      // Already deleted by someone else: gone, as asked. Changed since the
      // list was read: refused, and it stays.
      if (thrown instanceof CromDBError && thrown.status === 404) continue;
      if (thrown instanceof CromDBError && thrown.status === 412) stayed += 1;
      else failed += 1;
    }
  }
  await list.value?.refresh();
  clearing.value = false;
  const notes = [];
  if (stayed > 0) notes.push(`${stayed === 1 ? "1 item was" : `${stayed} items were`} changed by someone else while you cleared the cart, so ${stayed === 1 ? "it stayed" : "they stayed"}.`);
  if (failed > 0) notes.push(`${failed === 1 ? "1 item" : `${failed} items`} couldn't be removed. Try again.`);
  cleared.value = notes.length === 0 ? "The cart is clear." : notes.join(" ");
}

const refreshed = () => list.value?.refresh();
</script>

<template>
  <section class="shopping-list" :aria-labelledby="`list-${listId}`">
    <h1 :id="`list-${listId}`" class="shopping-list__name">{{ listName }}</h1>

    <div v-if="canCreate" class="shopping-add">
      <CromForm
        :db="db"
        :parent-id="listId"
        thing="item"
        after-save="reset"
        :action-bar="false"
        :initial="() => ({ item: '', note: '', done: false })"
        @saved="refreshed"
      >
        <div class="shopping-add__row">
          <CromTextField name="/item" label="Add an item" />
          <CromSaveButton label="Add" />
        </div>
      </CromForm>
    </div>

    <p v-if="cleared !== null" class="shopping-cleared" role="status">{{ cleared }}</p>

    <CromList
      ref="list"
      :db="db"
      :filter="{ parentId: listId }"
      mode="all"
      sort-by="/item"
      :group-by="groupOf"
      :groups="groups"
      thing="item"
      :label="listName"
      :heading-level="2"
      refresh-on-focus
      :refresh-every="30"
    >
      <template #group-header="{ group, count }">
        <div class="shopping-group-header">
          <h2 class="crom-list__group-title">{{ group.label }} ({{ count }})</h2>
          <button v-if="group.key === 'cart' && canWrite && count > 0" type="button" class="crom-button crom-button--small" :disabled="clearing" @click="clearCart">
            Clear the cart
          </button>
        </div>
      </template>
      <template #row="{ document }">
        <div :class="['shopping-item', { 'shopping-item--done': document.content['done'] === true }]">
          <CromForm :db="db" :id="document.id" thing="item" :action-bar="false" :meta="false" class="shopping-item__form">
            <CromCheckbox name="/done" :label="text(document, 'item')" :hint="text(document, 'note') || undefined" read-as="box" save-on-change />
            <template #resolver-fields><ItemFields /></template>
          </CromForm>
          <AppLink v-if="canWrite" :to="itemPath(document.id)" class="shopping-item__edit" :aria-label="`Edit ${text(document, 'item')}`">Edit</AppLink>
        </div>
      </template>
      <template #empty>
        <div class="shopping-empty shopping-empty--list">
          <p class="shopping-empty__title">Nothing on this list yet.</p>
          <p v-if="canCreate">Add the first item above. Everyone in the family will see it.</p>
          <p v-else>When someone adds an item, it shows here.</p>
        </div>
      </template>
      <template #footer="{ checkFailed, refresh }">
        <div class="crom-list__footer shopping-footer">
          <span class="shopping-footer__text"
            ><template v-if="newest !== null"><CromPersonName :id="newest.by" /> {{ newest.added ? "added" : "changed" }} {{ newest.item }} · </template
            ><template v-if="checkFailed === null">Checks for changes every 30 seconds</template><span role="status">{{ checkFailed }}</span></span
          >
          <button type="button" class="crom-button crom-button--small" @click="refresh()">Refresh</button>
        </div>
      </template>
    </CromList>
    <CromConfirmDialog ref="confirm" />
  </section>
</template>
