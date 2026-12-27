<script setup lang="ts">
// Every field of an item, for the conflict resolver: a row's form has only
// the checkbox (labelled with the item's name), and the item's page has no
// checkbox. With these the resolver shows the versions as Item, Note and
// In the cart, and edits new content with the same fields.
import { CromCheckbox, CromTextField } from "@cromdb/vue/components";
</script>

<template>
  <CromTextField name="/item" label="Item" />
  <CromTextField name="/note" label="Note" />
  <CromCheckbox name="/done" label="In the cart" />
</template>
