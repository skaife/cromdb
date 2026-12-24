<script setup lang="ts">
// A document in conflict, on useConflict: its versions side by side, field
// by field, with the fields that differ marked, and three ways to resolve
// it: keep one version, save new content (starting from a chosen version,
// each field edited as text, a date or JSON), or delete the document. Each
// choice asks first. Each sends the conflict's version: if the conflict
// changed meanwhile, it is read again and shown as it is now, with a note,
// and new content being edited stays.
//
// Only the versions the person can read are listed; the server says
// nothing of the others.

import { computed, nextTick, ref, useId, useTemplateRef, watch } from "vue";
import type { ConflictVersion } from "@cromdb/client";
import { useConflict } from "@cromdb/vue";
import CromConfirmDialog from "./CromConfirmDialog.vue";
import CromPersonName from "./CromPersonName.vue";
import { useTexts, type Texts } from "./context.js";
import { formatMoment } from "./format.js";
import { conflictRows, editorContent, editorRows, orderVersions, sameNames, type EditorRow } from "./resolver.js";
import type { TextsProp } from "./texts.js";

type Content = Record<string, unknown>;
type Version = ConflictVersion<Content>;

const props = withDefaults(
  defineProps<{
    /** The database's ID. */
    db: string;
    /** The document's ID. */
    id: string;
    /** What the document is, for the texts: "task" gives "Delete this task?". */
    thing?: string;
    /** The heading's level: 2 gives an h2. */
    headingLevel?: 2 | 3 | 4;
    /** Texts for this resolver only, by key. */
    texts?: TextsProp;
  }>(),
  { thing: "document", headingLevel: 2 },
);

const emit = defineEmits<{
  /** The conflict is resolved: by keeping a version, with new content, or by deleting the document. */
  resolved: [how: "kept" | "new" | "deleted"];
}>();

const own = useTexts(() => props.texts);
const resolver: { texts: Texts } = { texts: (key, params = {}) => own.texts(key, { thing: props.thing, ...params }) };
const locale = own.locale;
const ids = useId();
const dialog = useTemplateRef<InstanceType<typeof CromConfirmDialog>>("dialog");
const editorHeading = useTemplateRef<HTMLElement>("editorHeading");

const conflict = useConflict<Content>(
  () => props.db,
  () => props.id,
);
const done = ref(false);

const versions = computed<Version[]>(() => orderVersions(conflict.conflict.value?.versions ?? []));
const rows = computed(() => conflictRows(versions.value));
const kept = computed(() => versions.value.filter((version) => !version.deleted));
const errorCode = computed(() => {
  const error = conflict.error.value;
  return error !== null && "code" in error ? error.code : null;
});
const stale = computed(() => errorCode.value === "STALE_VERSION");
const notInConflict = computed(() => !done.value && conflict.conflict.value === null && errorCode.value === "NOT_FOUND");
const failed = computed(() => conflict.conflict.value === null && conflict.error.value !== null && !notInConflict.value);
/** A failure to resolve: the conflict is still shown. */
const resolveFailed = computed(() => conflict.conflict.value !== null && conflict.error.value !== null && !stale.value);
const busy = computed(() => conflict.resolving.value);

const differs = computed(() => {
  const first = kept.value[0]?.document;
  return {
    by: new Set(versions.value.map((version) => version.document.updatedBy)).size > 1,
    readers: first !== undefined && kept.value.some((version) => !sameNames(version.document.readers, first.readers)),
    writers: first !== undefined && kept.value.some((version) => !sameNames(version.document.writers, first.writers)),
  };
});
const anyUnauthorized = computed(() => versions.value.some((version) => !version.authorized));
const anyDeleted = computed(() => versions.value.some((version) => version.deleted));

const versionName = (index: number, version: Version) => (version.isPrimary ? resolver.texts("resolver.versionShown", { n: String(index + 1) }) : resolver.texts("resolver.version", { n: String(index + 1) }));

/** New content being edited: the version it started from, and its fields. */
const editing = ref<{ from: string; rows: EditorRow[] } | null>(null);
const problems = ref<ReadonlyMap<string, "badJson" | "badDate">>(new Map());

function startFrom(versionId: string): void {
  const version = kept.value.find((candidate) => candidate.document.id === versionId);
  if (version === undefined) return;
  editing.value = { from: versionId, rows: editorRows(version.document.content) };
  problems.value = new Map();
}

async function openEditor(): Promise<void> {
  const first = kept.value[0];
  if (first === undefined) return;
  startFrom(first.document.id);
  await nextTick();
  editorHeading.value?.focus();
}

// The conflict read again: new content keeps going from a version that is still there.
watch(kept, (now) => {
  const current = editing.value;
  if (current !== null && !now.some((version) => version.document.id === current.from)) {
    const first = now[0];
    if (first === undefined) editing.value = null;
    else editing.value = { ...current, from: first.document.id };
  }
});

async function finish(how: "kept" | "new" | "deleted", resolved: boolean): Promise<void> {
  if (!resolved) return;
  done.value = true;
  editing.value = null;
  emit("resolved", how);
}

async function keep(index: number, version: Version): Promise<void> {
  const n = String(index + 1);
  const yes = await dialog.value?.ask({
    title: resolver.texts("resolver.confirm.keep.title", { n }),
    text: resolver.texts("resolver.confirm.keep.text"),
    confirm: resolver.texts("resolver.keep", { n }),
  });
  if (yes === true) await finish("kept", await conflict.chooseVersion(version.document.id));
}

async function saveNew(): Promise<void> {
  const current = editing.value;
  if (current === null) return;
  const built = editorContent(current.rows);
  if (!built.ok) {
    problems.value = built.problems;
    return;
  }
  problems.value = new Map();
  const from = kept.value.find((version) => version.document.id === current.from)?.document;
  const yes = await dialog.value?.ask({
    title: resolver.texts("resolver.confirm.new.title"),
    text: resolver.texts("resolver.confirm.new.text"),
    confirm: resolver.texts("resolver.confirm.new.confirm"),
  });
  if (yes !== true) return;
  await finish(
    "new",
    await conflict.resolveWith({ content: built.content, ...(from === undefined ? {} : { readers: [...from.readers], writers: [...from.writers] }) }),
  );
}

async function remove(): Promise<void> {
  const yes = await dialog.value?.ask({
    title: resolver.texts("resolver.confirm.delete.title"),
    text: resolver.texts("resolver.confirm.delete.text"),
    confirm: resolver.texts("resolver.confirm.delete.confirm"),
    danger: true,
  });
  if (yes === true) await finish("deleted", await conflict.resolveByDeleting());
}

const fieldId = (index: number) => `${ids}-field-${index}`;
const problemText = (field: string) => {
  const problem = problems.value.get(field);
  return problem === undefined ? null : problem === "badJson" ? resolver.texts("resolver.editor.badJson") : resolver.texts("resolver.editor.badDate");
};

defineExpose({ refresh: conflict.refresh });
</script>

<template>
  <section class="crom-resolver" :aria-labelledby="`${ids}-title`" :aria-busy="conflict.loading.value || busy">
    <component :is="`h${headingLevel}`" :id="`${ids}-title`" class="crom-resolver__title">{{ resolver.texts("resolver.title") }}</component>

    <p v-if="done" class="crom-resolver__note" role="status">{{ resolver.texts("resolver.done") }}</p>
    <p v-else-if="conflict.loading.value && conflict.conflict.value === null" class="crom-resolver__note" role="status">{{ resolver.texts("resolver.loading") }}</p>
    <p v-else-if="notInConflict" class="crom-resolver__note" role="status">{{ resolver.texts("resolver.notInConflict") }}</p>
    <div v-else-if="failed" class="crom-banner crom-banner--error" role="alert">
      <h3 class="crom-banner__title">{{ resolver.texts("resolver.failed") }}</h3>
      <p class="crom-banner__text">{{ conflict.error.value?.message }}</p>
      <div class="crom-banner__actions">
        <button type="button" class="crom-button crom-button--small" @click="conflict.refresh()">{{ resolver.texts("list.retry") }}</button>
      </div>
    </div>
    <template v-else-if="conflict.conflict.value !== null">
      <p v-if="versions.length < 2" class="crom-resolver__note">{{ resolver.texts("resolver.onlyOne") }}</p>
      <template v-else>
        <p class="crom-resolver__intro">{{ resolver.texts("resolver.intro", { count: versions.length }) }} {{ resolver.texts("resolver.unreadable") }}</p>

        <div class="crom-resolver__scroll" role="region" tabindex="0" :aria-labelledby="`${ids}-caption`">
          <table class="crom-resolver__table">
            <caption :id="`${ids}-caption`" class="crom-visually-hidden">{{ resolver.texts("resolver.versions") }}</caption>
            <thead>
              <tr>
                <th scope="col">{{ resolver.texts("resolver.field") }}</th>
                <th v-for="(version, index) in versions" :key="version.document.id" scope="col">{{ versionName(index, version) }}</th>
              </tr>
            </thead>
            <tbody>
              <tr class="crom-resolver__row crom-resolver__row--envelope">
                <th scope="row">{{ resolver.texts("resolver.savedAt") }}</th>
                <td v-for="version in versions" :key="version.document.id">{{ formatMoment(version.document.updatedAt, locale) }}</td>
              </tr>
              <tr :class="['crom-resolver__row', 'crom-resolver__row--envelope', { 'crom-resolver__row--differs': differs.by }]">
                <th scope="row">
                  {{ resolver.texts("resolver.savedBy") }}
                  <span v-if="differs.by" class="crom-resolver__differs">{{ resolver.texts("resolver.differs") }}</span>
                </th>
                <td v-for="version in versions" :key="version.document.id"><CromPersonName :id="version.document.updatedBy" :texts="props.texts" /></td>
              </tr>
              <tr v-if="anyUnauthorized" class="crom-resolver__row crom-resolver__row--envelope crom-resolver__row--differs">
                <th scope="row">
                  {{ resolver.texts("resolver.authorized") }}
                  <span class="crom-resolver__differs">{{ resolver.texts("resolver.differs") }}</span>
                </th>
                <td v-for="version in versions" :key="version.document.id">
                  {{ version.authorized ? resolver.texts("resolver.authorizedYes") : resolver.texts("resolver.authorizedNo") }}
                </td>
              </tr>
              <tr v-for="list in (['readers', 'writers'] as const).filter((name) => differs[name])" :key="list" class="crom-resolver__row crom-resolver__row--envelope crom-resolver__row--differs">
                <th scope="row">
                  {{ list === "readers" ? resolver.texts("resolver.readers") : resolver.texts("resolver.writers") }}
                  <span class="crom-resolver__differs">{{ resolver.texts("resolver.differs") }}</span>
                </th>
                <td v-for="version in versions" :key="version.document.id">
                  <template v-if="!version.deleted">
                    <span v-for="(person, at) in version.document[list]" :key="person" class="crom-resolver__person">
                      <template v-if="person === '*'">{{ resolver.texts("resolver.everyone") }}</template>
                      <CromPersonName v-else :id="person" :texts="props.texts" /><template v-if="at < version.document[list].length - 1">, </template>
                    </span>
                  </template>
                </td>
              </tr>
              <tr v-if="anyDeleted" class="crom-resolver__row crom-resolver__row--differs">
                <th scope="row">
                  {{ resolver.texts("resolver.deleted") }}
                  <span class="crom-resolver__differs">{{ resolver.texts("resolver.differs") }}</span>
                </th>
                <td v-for="version in versions" :key="version.document.id">
                  {{ version.deleted ? resolver.texts("resolver.deletedYes") : resolver.texts("resolver.deletedNo") }}
                </td>
              </tr>
              <tr v-for="row in rows" :key="row.field" :class="['crom-resolver__row', { 'crom-resolver__row--differs': row.differs }]">
                <th scope="row">
                  <span class="crom-resolver__field">{{ row.field }}</span>
                  <span v-if="row.differs" class="crom-resolver__differs">{{ resolver.texts("resolver.differs") }}</span>
                </th>
                <td v-for="(cell, index) in row.cells" :key="index" :class="{ 'crom-resolver__value--muted': cell.kind !== 'value', 'crom-resolver__value--json': cell.json }">
                  <template v-if="cell.kind === 'absent'">{{ resolver.texts("resolver.noField") }}</template>
                  <template v-else-if="cell.kind === 'empty'">{{ resolver.texts("resolver.emptyValue") }}</template>
                  <template v-else>{{ cell.text }}</template>
                </td>
              </tr>
            </tbody>
            <tfoot>
              <tr>
                <td />
                <td v-for="(version, index) in versions" :key="version.document.id">
                  <span v-if="version.deleted" class="crom-resolver__note">{{ resolver.texts("resolver.keepDeleted") }}</span>
                  <button v-else type="button" class="crom-button crom-button--small" :disabled="busy" @click="keep(index, version)">
                    {{ resolver.texts("resolver.keep", { n: String(index + 1) }) }}
                  </button>
                </td>
              </tr>
            </tfoot>
          </table>
        </div>

        <p v-if="stale" class="crom-resolver__stale" role="status">{{ resolver.texts("resolver.stale") }}</p>
        <div v-if="resolveFailed" class="crom-banner crom-banner--error" role="alert">
          <h3 class="crom-banner__title">{{ resolver.texts("resolver.resolveFailed") }}</h3>
          <p class="crom-banner__text">{{ conflict.error.value?.message }}</p>
        </div>

        <div v-if="editing === null" class="crom-resolver__actions">
          <button type="button" class="crom-button" :disabled="busy || kept.length === 0" @click="openEditor()">{{ resolver.texts("resolver.saveNew") }}</button>
          <button type="button" class="crom-button crom-button--danger" :disabled="busy" @click="remove()">{{ resolver.texts("resolver.delete") }}</button>
        </div>
        <div v-else class="crom-resolver__editor">
          <h3 ref="editorHeading" class="crom-resolver__editor-title" tabindex="-1">{{ resolver.texts("resolver.editor.title") }}</h3>
          <div class="crom-field">
            <label class="crom-field__label" :for="`${ids}-from`">{{ resolver.texts("resolver.editor.from") }}</label>
            <select :id="`${ids}-from`" class="crom-field__control" :value="editing.from" @change="startFrom(($event.target as HTMLSelectElement).value)">
              <option v-for="version in kept" :key="version.document.id" :value="version.document.id">{{ versionName(versions.indexOf(version), version) }}</option>
            </select>
            <p class="crom-field__hint">{{ resolver.texts("resolver.editor.access") }}</p>
          </div>
          <div v-for="(row, index) in editing.rows" :key="row.field" class="crom-field">
            <label class="crom-field__label" :for="fieldId(index)">
              <span class="crom-resolver__field">{{ row.field }}</span>
            </label>
            <textarea
              v-if="row.multiline"
              :id="fieldId(index)"
              v-model="row.text"
              :class="['crom-field__control', { 'crom-resolver__value--json': row.kind === 'json' }]"
              rows="3"
              spellcheck="false"
              :aria-invalid="problemText(row.field) !== null"
              :aria-describedby="`${fieldId(index)}-hint`"
            />
            <input
              v-else
              :id="fieldId(index)"
              v-model="row.text"
              class="crom-field__control"
              type="text"
              :spellcheck="row.kind === 'text'"
              :aria-invalid="problemText(row.field) !== null"
              :aria-describedby="`${fieldId(index)}-hint`"
            />
            <p :id="`${fieldId(index)}-hint`" :class="problemText(row.field) === null ? 'crom-field__hint' : 'crom-field__note'">
              <template v-if="problemText(row.field) !== null">{{ problemText(row.field) }}</template>
              <template v-else-if="row.kind === 'json'">{{ resolver.texts("resolver.editor.json") }}</template>
              <template v-else-if="row.kind === 'date'">{{ resolver.texts("resolver.editor.date") }}</template>
            </p>
          </div>
          <p v-if="problems.size > 0" class="crom-field__note" role="alert">{{ resolver.texts("resolver.editor.fix", { count: problems.size }) }}</p>
          <div class="crom-resolver__actions">
            <button type="button" class="crom-button crom-button--primary" :disabled="busy" @click="saveNew()">{{ resolver.texts("resolver.editor.save") }}</button>
            <button type="button" class="crom-button" :disabled="busy" @click="editing = null">{{ resolver.texts("resolver.editor.cancel") }}</button>
          </div>
        </div>
      </template>
    </template>
    <CromConfirmDialog ref="dialog" :texts="props.texts" />
  </section>
</template>
