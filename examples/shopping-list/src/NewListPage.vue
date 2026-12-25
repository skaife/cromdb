<script setup lang="ts">
// A new list: only its name. Saved, it opens; Cancel goes back to the lists.
import type { StoredDocument } from "@cromdb/client";
import { CromForm, CromTextField } from "@cromdb/vue/components";
import AppLink from "./AppLink.vue";
import { go, listPath } from "./router";

defineProps<{ db: string; canCreate: boolean }>();

const opened = (document: StoredDocument) => go(listPath(document.id));
</script>

<template>
  <div class="shopping-new-list">
    <p class="shopping-back"><AppLink to="/">Back to the lists</AppLink></p>
    <template v-if="canCreate">
      <h1>New list</h1>
      <CromForm :db="db" thing="list" :initial="() => ({ name: '' })" @saved="opened" @cancelled="go('/')">
        <CromTextField name="/name" label="Name" hint="The weekly shop, a party, the hardware store." />
      </CromForm>
    </template>
    <p v-else class="shopping-note">You can see the family's lists, but not make new ones. Ask whoever runs your CromDB server if you need to.</p>
  </div>
</template>
