<script setup lang="ts">
// The page: the session bar, then the page the address names, once the
// person is signed in and the "Shopping" database is found.
import { useSession } from "@cromdb/vue";
import { CromSessionBar } from "@cromdb/vue/components";
import ItemPage from "./ItemPage.vue";
import ListsPage from "./ListsPage.vue";
import NewListPage from "./NewListPage.vue";
import AppLink from "./AppLink.vue";
import { route } from "./router";
import { DATABASE_NAME, useShopping } from "./shopping";

const { signedIn, sessionEnded, loading: checking } = useSession();
const shopping = useShopping();
const { db, canCreate, canWrite } = shopping;
</script>

<template>
  <CromSessionBar app-name="Family Shopping" />
  <main class="crom-page-content shopping-page">
    <template v-if="signedIn || sessionEnded">
      <p v-if="shopping.error.value !== null" class="crom-banner crom-banner--error" role="alert">The lists couldn't be loaded: {{ shopping.error.value }}</p>
      <p v-else-if="shopping.missing.value" class="shopping-note">
        There's no database called "{{ DATABASE_NAME }}" that you can open. Ask whoever runs your CromDB server to make one, or to give you access to it.
      </p>
      <p v-else-if="db === null" class="shopping-note" role="status">Loading</p>
      <template v-else>
        <ItemPage v-if="route.page === 'item'" :key="route.itemId" :db="db" :item-id="route.itemId" />
        <NewListPage v-else-if="route.page === 'new-list'" :db="db" :can-create="canCreate" />
        <ListsPage v-else-if="route.page === 'lists'" :db="db" :list-id="route.listId" :can-create="canCreate" :can-write="canWrite" />
        <div v-else>
          <h1>There's no page here</h1>
          <p><AppLink to="/">Go to the lists</AppLink></p>
        </div>
      </template>
    </template>
    <p v-else-if="!checking" class="shopping-note">Sign in to see the shopping lists.</p>
  </main>
</template>
