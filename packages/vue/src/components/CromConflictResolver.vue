<script setup lang="ts">
// A document in conflict, on useConflict: its versions side by side, field
// by field, with the fields that differ marked, and three ways to resolve
// it: keep one version, save new content (starting from a chosen version,
// each field edited with the form's own control, or as text, a date or
// JSON), or delete the document. Each
// choice asks first. Each sends the conflict's version: if the conflict
// changed meanwhile, it is read again and shown as it is now, with a note,
// and new content being edited stays.
//
// The form's fields give the rows their labels and values, and new content
// its controls: opened from a form, that form's; or the fields in the
// default slot, written as in a form (and drawn there only to be asked).
// Fields of the document that none of them is for come after, by name.
//
// Only the versions the person can read are listed; the server says
// nothing of the others.
//
// Only what the person may do is offered. The server lets someone resolve
// a conflict who may change the document as it stands (its access, read
// here once per conflict version), and keeping a version or saving new
// content must leave the person among its writers: so Keep is offered for
// the versions whose writers admit the person, and new content starts
// only from those. Delete goes by the document's delete access. With none
// of these, the versions still show, with a note saying who can resolve it.
//
// Narrower than 30rem (a phone), the versions are drawn one under the
// other, each with its fields, the ones that differ marked, and its own
// Keep: an ordered list of versions, each a heading and a description list,
// in place of the table (never both, so a screen reader meets one).

import { computed, inject, nextTick, onBeforeUnmount, onMounted, provide, reactive, ref, shallowReactive, shallowRef, useId, useTemplateRef, watch } from "vue";
import type { ConflictVersion, DocumentAccess } from "@cromdb/client";
import { useConflict, useCromDBClient, useSession } from "@cromdb/vue";
import { copyValue, putValue, sameValue, usePeopleNames, valueAt } from "@cromdb/vue/internal";
import CromConfirmDialog from "./CromConfirmDialog.vue";
import CromPersonName from "./CromPersonName.vue";
import { FORM_GROUP_KEY, FORM_KEY, useTexts, type Texts } from "./context.js";
import { bareContext, FieldCollector, FieldControl, hasControl, RESOLVER_FIELDS_KEY, useFieldRegistry, type DescribedField } from "./described.js";
import { errorText } from "./errors.js";
import { formatMoment } from "./format.js";
import { conflictRows, editorContent, editorItems, listAdmits, orderVersions, sameNames, type EditorItem } from "./resolver.js";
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

const slots = defineSlots<{
  /**
   * The document's fields, written as in a form (CromTextField,
   * CromCheckbox, your own), for the rows' labels and values and the
   * controls new content is edited with. Default: the fields of the form
   * the resolver was opened from; on a page of its own, none, and fields go
   * by their names.
   */
  default?(): unknown;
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
const client = useCromDBClient();
const session = useSession();

/** What the person may do with the document as it stands: null while it is read; unknown when it couldn't be (the server decides). */
const access = ref<DocumentAccess | "unknown" | null>(null);
let accessAsked = 0;
watch(
  () => conflict.conflict.value?.version,
  async (version) => {
    if (version === undefined) return;
    const asked = ++accessAsked;
    try {
      const document = await client.getDocument(props.db, props.id);
      if (asked === accessAsked) access.value = document.access;
    } catch {
      if (asked === accessAsked) access.value = "unknown";
    }
  },
  { immediate: true },
);
const accessKnown = computed(() => access.value !== null);
const mayChange = computed(() => access.value === "unknown" || (access.value !== null && access.value.update));
const mayDelete = computed(() => access.value === "unknown" || (access.value !== null && access.value.delete));
const readOnly = computed(() => accessKnown.value && !mayChange.value && !mayDelete.value);
// Someone who can't resolve it gets the banner's title, not an instruction.
const title = computed(() => (readOnly.value ? resolver.texts("form.conflict.title") : resolver.texts("resolver.title")));
const me = computed(() => session.person.value?.personId ?? null);
/** The person would stay among the version's writers: the server refuses a resolution that writes the person out. */
const keepable = (version: Version) => !version.deleted && listAdmits(version.document.writers, me.value);

/** Narrower than 30rem: the versions one under the other. */
const root = useTemplateRef<HTMLElement>("root");
const narrow = ref(false);
let watcher: ResizeObserver | undefined;
onMounted(() => {
  const element = root.value;
  if (element === null || typeof ResizeObserver === "undefined") return;
  const rem = () => Number.parseFloat(getComputedStyle(element).fontSize) || 16;
  watcher = new ResizeObserver((entries) => {
    const width = entries[0]?.contentRect.width ?? element.clientWidth;
    narrow.value = width > 0 && width < 30 * rem();
  });
  watcher.observe(element);
});
onBeforeUnmount(() => watcher?.disconnect());

const versions = computed<Version[]>(() => orderVersions(conflict.conflict.value?.versions ?? []));

// The fields: those in the slot, else the form's.
const formFields = inject(RESOLVER_FIELDS_KEY, () => []);
const given = useFieldRegistry();
const collecting = bareContext(resolver.texts, locale, { addField: given.add });
const fields = computed<readonly DescribedField[]>(() => (slots.default !== undefined ? given.fields.value : formFields()));
const labelOf = (field: DescribedField): string | null => {
  const label = field.said.label?.() ?? field.instance.props["label"];
  return typeof label === "string" && label !== "" ? label : null;
};
const people = usePeopleNames(() =>
  fields.value.flatMap((field) => versions.value.flatMap((version) => (version.deleted ? [] : (field.said.people?.(valueAt(version.document.content, field.name)) ?? [])).map((person) => person.id))),
);
/** A value as the field shows it: people by their names now, as CromPersonField does. */
function written(field: DescribedField, value: unknown): string | null {
  const { said } = field;
  if (said.people !== undefined) return said.people(value)?.map((person) => people.name(person.id) ?? (person.name || resolver.texts("person.unknown"))).join(", ") ?? null;
  return said.format?.(value) ?? null;
}
const rows = computed(() =>
  conflictRows(
    versions.value,
    fields.value.flatMap((field) => {
      const label = labelOf(field);
      return label === null ? [] : [{ pointer: field.name, label, format: (value: unknown) => written(field, value) }];
    }),
    resolver.texts("field.empty"),
  ),
);
const kept = computed(() => versions.value.filter((version) => !version.deleted));
/** The versions new content can start from: readers and writers come from it. */
const startable = computed(() => kept.value.filter((version) => keepable(version)));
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

/** New content being edited: the version it started from, the content the form's fields change, and what is shown to edit it. */
const editing = shallowRef<{ readonly from: string; readonly draft: Content; readonly fields: readonly DescribedField[]; readonly items: readonly EditorItem[] } | null>(null);
/** Counts the starts, so each draws its controls afresh. */
const started = ref(0);
const problems = ref<ReadonlyMap<string, "badJson" | "badDate">>(new Map());

function startFrom(versionId: string): void {
  const version = startable.value.find((candidate) => candidate.document.id === versionId);
  if (version === undefined) return;
  const { content } = version.document;
  const now = fields.value;
  const items = editorItems(
    content,
    now.map((field) => ({
      pointer: field.name,
      label: labelOf(field),
      edits: (value) => hasControl(field, now) && (value === undefined || value === null || field.said.edits?.(value) !== false),
    })),
  );
  editing.value = { from: versionId, draft: reactive(copyValue(content)), fields: now, items: items.map((item) => ("row" in item ? { row: reactive(item.row) } : item)) };
  started.value++;
  problems.value = new Map();
}

// Stored derived values (a field's derive), as in a form: written when what they are made from changes, and before saving.
const derived = shallowReactive(new Map<string, (content: Content) => unknown>());
function applyDerived(draft: Content): void {
  for (const [field, derive] of derived) {
    const value = derive(draft);
    if (!sameValue(value, valueAt(draft, field))) putValue(draft, field, copyValue(value));
  }
}
watch(
  () => {
    const draft = editing.value?.draft;
    return draft === undefined ? null : { draft, values: [...derived].map(([field, derive]) => [field, derive(draft)]) };
  },
  (now, before) => {
    // Not on starting, nor as the fields come: only when the person changes something.
    if (now !== null && before != null && now.draft === before.draft && now.values.length === before.values.length && !sameValue(now.values, before.values)) applyDerived(now.draft);
  },
);
const editor = bareContext(resolver.texts, locale, {
  mode: computed(() => "edit" as const),
  content: computed(() => editing.value?.draft ?? null),
  set(field, value) {
    if (editing.value !== null) putValue(editing.value.draft, field, value);
  },
  addDerived(field, derive) {
    derived.set(field, derive);
    return () => {
      if (derived.get(field) === derive) derived.delete(field);
    };
  },
});
provide(FORM_KEY, editor);
provide(FORM_GROUP_KEY, { document: () => editor });

async function openEditor(): Promise<void> {
  const first = startable.value[0];
  if (first === undefined) return;
  startFrom(first.document.id);
  await nextTick();
  editorHeading.value?.focus();
}

// The conflict read again: new content keeps going from a version that is still there.
watch(startable, (now) => {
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
  applyDerived(current.draft);
  const built = editorContent(current.draft, current.items.flatMap((item) => ("row" in item ? [item.row] : [])));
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
const cardHeading = computed(() => `h${Math.min(props.headingLevel + 1, 6)}`);
const stackLabel = computed(() => resolver.texts("resolver.versionsStacked"));
const problemText = (pointer: string) => {
  const problem = problems.value.get(pointer);
  return problem === undefined ? null : problem === "badJson" ? resolver.texts("resolver.editor.badJson") : resolver.texts("resolver.editor.badDate");
};

defineExpose({ refresh: conflict.refresh });
</script>

<template>
  <section ref="root" class="crom-resolver" :aria-labelledby="`${ids}-title`" :aria-busy="conflict.loading.value || busy">
    <component :is="`h${headingLevel}`" :id="`${ids}-title`" class="crom-resolver__title">{{ title }}</component>

    <p v-if="done" class="crom-resolver__note" role="status">{{ resolver.texts("resolver.done") }}</p>
    <p v-else-if="conflict.loading.value && conflict.conflict.value === null" class="crom-resolver__note" role="status">{{ resolver.texts("resolver.loading") }}</p>
    <p v-else-if="notInConflict" class="crom-resolver__note" role="status">{{ resolver.texts("resolver.notInConflict") }}</p>
    <div v-else-if="failed" class="crom-banner crom-banner--error" role="alert">
      <h3 class="crom-banner__title">{{ resolver.texts("resolver.failed") }}</h3>
      <p class="crom-banner__text">{{ errorText(conflict.error.value, resolver.texts) }}</p>
      <div class="crom-banner__actions">
        <button type="button" class="crom-button crom-button--small" @click="conflict.refresh()">{{ resolver.texts("list.retry") }}</button>
      </div>
    </div>
    <template v-else-if="conflict.conflict.value !== null">
      <p v-if="versions.length < 2" class="crom-resolver__note">{{ resolver.texts("resolver.onlyOne") }}</p>
      <template v-else>
        <p class="crom-resolver__intro">{{ readOnly ? resolver.texts("resolver.introReadOnly", { count: versions.length }) : resolver.texts("resolver.intro", { count: versions.length }) }} {{ resolver.texts("resolver.unreadable") }}</p>
        <p v-if="readOnly" class="crom-resolver__read-only">{{ resolver.texts("resolver.readOnly") }}</p>

        <ol v-if="narrow" class="crom-resolver__stack" :aria-label="stackLabel">
          <li v-for="(version, index) in versions" :key="version.document.id" class="crom-resolver__card">
            <component :is="cardHeading" class="crom-resolver__card-title">{{ versionName(index, version) }}</component>
            <dl class="crom-resolver__card-fields">
              <div class="crom-resolver__item crom-resolver__item--envelope">
                <dt>{{ resolver.texts("resolver.savedAt") }}</dt>
                <dd>{{ formatMoment(version.document.updatedAt, locale) }}</dd>
              </div>
              <div :class="['crom-resolver__item', 'crom-resolver__item--envelope', { 'crom-resolver__item--differs': differs.by }]">
                <dt>
                  {{ resolver.texts("resolver.savedBy") }}
                  <span v-if="differs.by" class="crom-resolver__differs">{{ resolver.texts("resolver.differs") }}</span>
                </dt>
                <dd><CromPersonName :id="version.document.updatedBy" :texts="props.texts" /></dd>
              </div>
              <div v-if="anyUnauthorized" class="crom-resolver__item crom-resolver__item--envelope crom-resolver__item--differs">
                <dt>
                  {{ resolver.texts("resolver.authorized") }}
                  <span class="crom-resolver__differs">{{ resolver.texts("resolver.differs") }}</span>
                </dt>
                <dd>{{ version.authorized ? resolver.texts("resolver.authorizedYes") : resolver.texts("resolver.authorizedNo") }}</dd>
              </div>
              <template v-if="!version.deleted">
                <div v-for="list in (['readers', 'writers'] as const).filter((name) => differs[name])" :key="list" class="crom-resolver__item crom-resolver__item--envelope crom-resolver__item--differs">
                  <dt>
                    {{ list === "readers" ? resolver.texts("resolver.readers") : resolver.texts("resolver.writers") }}
                    <span class="crom-resolver__differs">{{ resolver.texts("resolver.differs") }}</span>
                  </dt>
                  <dd>
                    <span v-for="(person, at) in version.document[list]" :key="person" class="crom-resolver__person">
                      <template v-if="person === '*'">{{ resolver.texts("resolver.everyone") }}</template>
                      <CromPersonName v-else :id="person" :texts="props.texts" /><template v-if="at < version.document[list].length - 1">, </template>
                    </span>
                  </dd>
                </div>
              </template>
              <div v-if="anyDeleted" class="crom-resolver__item crom-resolver__item--differs">
                <dt>
                  {{ resolver.texts("resolver.deleted") }}
                  <span class="crom-resolver__differs">{{ resolver.texts("resolver.differs") }}</span>
                </dt>
                <dd>{{ version.deleted ? resolver.texts("resolver.deletedYes") : resolver.texts("resolver.deletedNo") }}</dd>
              </div>
              <template v-if="!version.deleted">
                <div v-for="row in rows" :key="row.pointer" :class="['crom-resolver__item', { 'crom-resolver__item--differs': row.differs }]">
                  <dt>
                    <span :class="row.labelled ? 'crom-resolver__label' : 'crom-resolver__field'">{{ row.field }}</span>
                    <span v-if="row.differs" class="crom-resolver__differs">{{ resolver.texts("resolver.differs") }}</span>
                  </dt>
                  <dd :class="{ 'crom-resolver__value--muted': row.cells[index]?.kind !== 'value', 'crom-resolver__value--json': row.cells[index]?.json }">
                    <template v-if="row.cells[index]?.kind === 'absent'">{{ resolver.texts("resolver.noField") }}</template>
                    <template v-else-if="row.cells[index]?.kind === 'empty'">{{ resolver.texts("resolver.emptyValue") }}</template>
                    <template v-else>{{ row.cells[index]?.text }}</template>
                  </dd>
                </div>
              </template>
            </dl>
            <template v-if="mayChange">
              <p v-if="version.deleted" class="crom-resolver__note">{{ resolver.texts("resolver.keepDeleted") }}</p>
              <p v-else-if="!keepable(version)" class="crom-resolver__note">{{ resolver.texts("resolver.keepNotWriter") }}</p>
              <button v-else type="button" class="crom-button crom-button--small" :disabled="busy || !accessKnown" @click="keep(index, version)">
                {{ resolver.texts("resolver.keep", { n: String(index + 1) }) }}
              </button>
            </template>
          </li>
        </ol>

        <div v-else class="crom-resolver__scroll" role="region" tabindex="0" :aria-labelledby="`${ids}-caption`">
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
              <tr v-for="row in rows" :key="row.pointer" :class="['crom-resolver__row', { 'crom-resolver__row--differs': row.differs }]">
                <th scope="row">
                  <span :class="row.labelled ? 'crom-resolver__label' : 'crom-resolver__field'">{{ row.field }}</span>
                  <span v-if="row.differs" class="crom-resolver__differs">{{ resolver.texts("resolver.differs") }}</span>
                </th>
                <td v-for="(cell, index) in row.cells" :key="index" :class="{ 'crom-resolver__value--muted': cell.kind !== 'value', 'crom-resolver__value--json': cell.json }">
                  <template v-if="cell.kind === 'absent'">{{ resolver.texts("resolver.noField") }}</template>
                  <template v-else-if="cell.kind === 'empty'">{{ resolver.texts("resolver.emptyValue") }}</template>
                  <template v-else>{{ cell.text }}</template>
                </td>
              </tr>
            </tbody>
            <tfoot v-if="mayChange">
              <tr>
                <td />
                <td v-for="(version, index) in versions" :key="version.document.id">
                  <span v-if="version.deleted" class="crom-resolver__note">{{ resolver.texts("resolver.keepDeleted") }}</span>
                  <span v-else-if="!keepable(version)" class="crom-resolver__note">{{ resolver.texts("resolver.keepNotWriter") }}</span>
                  <button v-else type="button" class="crom-button crom-button--small" :disabled="busy || !accessKnown" @click="keep(index, version)">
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
          <p class="crom-banner__text">{{ errorText(conflict.error.value, resolver.texts, "change") }}</p>
        </div>

        <template v-if="editing === null">
          <div v-if="(mayChange && startable.length > 0) || mayDelete" class="crom-resolver__actions">
            <button v-if="mayChange && startable.length > 0" type="button" class="crom-button" :disabled="busy || !accessKnown" @click="openEditor()">{{ resolver.texts("resolver.saveNew") }}</button>
            <button v-if="mayDelete" type="button" class="crom-button crom-button--danger" :disabled="busy || !accessKnown" @click="remove()">{{ resolver.texts("resolver.delete") }}</button>
          </div>
        </template>
        <div v-else class="crom-resolver__editor">
          <h3 ref="editorHeading" class="crom-resolver__editor-title" tabindex="-1">{{ resolver.texts("resolver.editor.title") }}</h3>
          <div class="crom-field">
            <label class="crom-field__label" :for="`${ids}-from`">{{ resolver.texts("resolver.editor.from") }}</label>
            <select :id="`${ids}-from`" class="crom-field__control" :value="editing.from" @change="startFrom(($event.target as HTMLSelectElement).value)">
              <option v-for="version in startable" :key="version.document.id" :value="version.document.id">{{ versionName(versions.indexOf(version), version) }}</option>
            </select>
            <p class="crom-field__hint">{{ resolver.texts("resolver.editor.access") }}</p>
          </div>
          <template v-for="(item, index) in editing.items" :key="`${started}-${index}`">
            <FieldControl v-if="'field' in item" :field="editing.fields[item.field] as DescribedField" />
            <div v-else class="crom-field">
              <label class="crom-field__label" :for="fieldId(index)">
                <span :class="item.row.labelled ? 'crom-resolver__label' : 'crom-resolver__field'">{{ item.row.field }}</span>
              </label>
              <textarea
                v-if="item.row.multiline"
                :id="fieldId(index)"
                v-model="item.row.text"
                :class="['crom-field__control', { 'crom-resolver__value--json': item.row.kind === 'json' }]"
                rows="3"
                spellcheck="false"
                :aria-invalid="problemText(item.row.pointer) !== null"
                :aria-describedby="`${fieldId(index)}-hint`"
              />
              <input
                v-else
                :id="fieldId(index)"
                v-model="item.row.text"
                class="crom-field__control"
                type="text"
                :spellcheck="item.row.kind === 'text'"
                :aria-invalid="problemText(item.row.pointer) !== null"
                :aria-describedby="`${fieldId(index)}-hint`"
              />
              <p :id="`${fieldId(index)}-hint`" :class="problemText(item.row.pointer) === null ? 'crom-field__hint' : 'crom-field__note'">
                <template v-if="problemText(item.row.pointer) !== null">{{ problemText(item.row.pointer) }}</template>
                <template v-else-if="item.row.kind === 'json'">{{ resolver.texts("resolver.editor.json") }}</template>
                <template v-else-if="item.row.kind === 'date'">{{ resolver.texts("resolver.editor.date") }}</template>
              </p>
            </div>
          </template>
          <p v-if="problems.size > 0" class="crom-field__note" role="alert">{{ resolver.texts("resolver.editor.fix", { count: problems.size }) }}</p>
          <div class="crom-resolver__actions">
            <button type="button" class="crom-button crom-button--primary" :disabled="busy" @click="saveNew()">{{ resolver.texts("resolver.editor.save") }}</button>
            <button type="button" class="crom-button" :disabled="busy" @click="editing = null">{{ resolver.texts("resolver.editor.cancel") }}</button>
          </div>
        </div>
      </template>
    </template>
    <CromConfirmDialog ref="dialog" :texts="props.texts" />
    <FieldCollector v-if="slots.default !== undefined" :context="collecting"><slot /></FieldCollector>
  </section>
</template>
