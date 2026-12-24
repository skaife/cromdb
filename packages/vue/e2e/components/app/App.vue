<script setup lang="ts">
import { useSession } from "@cromdb/vue";
import { CromSessionBar } from "@cromdb/vue/components";
import FieldsPage from "./FieldsPage.vue";
import GroupPage from "./GroupPage.vue";
import PagedPage from "./PagedPage.vue";
import ResolvePage from "./ResolvePage.vue";
import ShoppingPage from "./ShoppingPage.vue";
import TablePage from "./TablePage.vue";
import TaskPage from "./TaskPage.vue";

const { signedIn, sessionEnded } = useSession();
const parts = location.pathname.split("/").filter((part) => part !== "").map(decodeURIComponent);
// /group/DB/TASK/NOTES: the group; /shop/DB, /paged/DB, /table/DB, /resolve/DB/ID; /DB/ID?fields: every field type; /DB/ID: the task.
const group = parts[0] === "group" ? { db: parts[1], task: parts[2], notes: parts[3] } : null;
const page = ["shop", "paged", "table", "resolve"].includes(parts[0] ?? "") ? { name: parts[0], db: parts[1], id: parts[2] } : null;
const [db, id] = parts;
const fields = new URLSearchParams(location.search).has("fields");
// ?starter: the page styled by starter-page.css, with its header and content column.
const starter = new URLSearchParams(location.search).has("starter");
</script>

<template>
  <header v-if="starter" class="crom-page-header">
    <h1>Family Tasks</h1>
    <a href="/">Home</a>
  </header>
  <CromSessionBar v-else app-name="Family Tasks" />
  <main :class="starter ? 'crom-page-content' : 'page'">
    <template v-if="signedIn || sessionEnded">
      <GroupPage v-if="group !== null && group.db !== undefined && group.task !== undefined && group.notes !== undefined" :db="group.db" :task="group.task" :notes="group.notes" />
      <template v-else-if="page !== null && page.db !== undefined">
        <ShoppingPage v-if="page.name === 'shop'" :db="page.db" />
        <PagedPage v-else-if="page.name === 'paged'" :db="page.db" />
        <TablePage v-else-if="page.name === 'table'" :db="page.db" />
        <ResolvePage v-else-if="page.name === 'resolve' && page.id !== undefined" :db="page.db" :id="page.id" />
      </template>
      <FieldsPage v-else-if="fields && db !== undefined && id !== undefined" :db="db" :id="id === 'new' ? null : id" />
      <TaskPage v-else-if="db !== undefined && id !== undefined" :db="db" :id="id === 'new' ? null : id" />
    </template>
    <p v-else-if="!signedIn">Sign in to see the task.</p>
  </main>
</template>
