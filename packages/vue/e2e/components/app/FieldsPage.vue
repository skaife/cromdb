<script setup lang="ts">
// Every field type, in one form: what the screenshots of S3 show. ?boxes
// adds two checkboxes and a checkbox group that read mode shows as boxes
// (read-as box).
import { CromCheckbox, CromCheckboxGroup, CromComboBox, CromDateField, CromDateTimeField, CromField, CromForm, CromMultiSelect, CromNumberField, CromPersonField, CromRadioGroup, CromSelect, CromTagInput, CromTextArea, CromTextField, CromTimeField } from "@cromdb/vue/components";
import { useFamily } from "./family.ts";

const props = defineProps<{ db: string; id: string | null }>();
const family = useFamily(() => props.db);
const stores = ["Corner shop", "Farmers' market", "Garden centre", "Hardware store", "Supermarket"];
const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const items = ["Brushes", "Drop cloth", "Masking tape", "Paint", "Primer", "Sandpaper"];
const progress: Record<string, number> = { Open: 0, "In progress": 0.5, Done: 1 };
const boxes = new URLSearchParams(location.search).has("boxes");
const progressOf = (content: Record<string, unknown>) => progress[String(content["status"])] ?? null;
</script>

<template>
  <CromForm :db="db" :id="id" thing="job" title="/title">
    <CromTextField name="/title" label="Title" />
    <div class="pair">
      <CromSelect name="/status" label="Status" :options="['Open', 'In progress', 'Done']" />
      <CromNumberField name="/progress" label="Progress" percent :derive="progressOf" />
    </div>
    <div class="pair">
      <CromNumberField name="/coats" label="Coats" :decimals="0" :min="1" />
      <CromNumberField name="/budget" label="Budget" currency="EUR" />
    </div>
    <CromRadioGroup name="/finish" label="Finish" :options="['Matte', 'Satin', 'Gloss']" />
    <CromComboBox name="/store" label="Store" :options="stores" hint="Pick one, or type another" />
    <CromCheckboxGroup name="/days" label="Days" :options="days" />
    <CromMultiSelect name="/items" label="Items" :options="items" />
    <CromTagInput name="/tags" label="Tags" :options="['outdoor', 'weekend']" />
    <div class="pair">
      <CromDateField name="/due" label="Due" />
      <CromTimeField name="/at" label="At" />
    </div>
    <CromDateTimeField name="/starts" label="Starts" time-zone="Europe/Madrid" />
    <CromPersonField name="/assignee" label="Assignee" :options="family" />
    <CromPersonField name="/helpers" label="Helpers" :options="family" multiple />
    <CromCheckbox name="/paid" label="Paid" />
    <template v-if="boxes">
      <CromCheckbox name="/ordered" label="Ordered" hint="From the hardware store" read-as="box" />
      <CromCheckbox name="/delivered" label="Delivered" read-as="box" />
      <CromCheckboxGroup name="/rooms" label="Rooms" :options="['Hall', 'Kitchen', 'Porch']" hint="Where the paint goes" read-as="box" />
    </template>
    <CromField type="textarea" name="/notes" label="Notes" />
  </CromForm>
</template>
