# The components

`@cromdb/vue/components` is a set of Vue components on the composables:
a form for a document with its fields and buttons, lists and tables of
documents, the conflict resolver, and the bar with the person signed in.
They handle what every CromDB app meets: someone else saving first, a
document deleted while it was open, a session that ends, unsaved work kept
in the tab, and conflicts.

> The components come with `@cromdb/vue` 0.2.0 and later.

The worked example is a family shopping list,
[examples/shopping-list](https://github.com/skaife/cromdb/tree/main/examples/shopping-list),
an app made the way an outside developer makes one. Its pieces are quoted
below.

- [Install and import](#install-and-import)
- [CromForm and its modes](#cromform-and-its-modes)
- [The fields](#the-fields)
- [CromField and fields of your own](#cromfield-and-fields-of-your-own)
- [Saving on change](#saving-on-change)
- [Computed values](#computed-values)
- [CromFormGroup](#cromformgroup)
- [Lists and tables](#lists-and-tables)
- [The conflict resolver](#the-conflict-resolver)
- [Access](#access)
- [Themes and variables](#themes-and-variables)
- [Texts and translation](#texts-and-translation)
- [Accessibility](#accessibility)
- [Requirements](#requirements)
- [Server-side rendering](#server-side-rendering)
- [The worked example: a family shopping list](#the-worked-example-a-family-shopping-list)

## Install and import

```sh
npm install @cromdb/vue vue
```

The components use the app's plugin, as the composables do. Import the
base styles and one theme once, in `main.ts`; `starter-page.css` is for an
app with no page styles of its own yet (body type, headings, links, a
header and a content column):

```ts
import { createApp } from "vue";
import { createCromDB } from "@cromdb/vue";
import "@cromdb/vue/components/base.css";
import "@cromdb/vue/components/themes/clean.css";
import "@cromdb/vue/components/starter-page.css";
import App from "./App.vue";

createApp(App).use(createCromDB()).mount("#app");
```

Then import components where they are used:

```ts
import { CromForm, CromTextField, CromList } from "@cromdb/vue/components";
```

The components are `.vue` files built for Vite with `@vitejs/plugin-vue`;
their types check with `vue-tsc`.

## CromForm and its modes

`CromForm` shows one document. With an `id` it opens that document in read
mode; with no `id` it makes a new one, in edit mode. `mode="edit"` opens an
existing document ready to edit. The fields inside it follow the form's
mode: in read mode they show their values, in edit mode they are controls.

```vue
<CromForm :db="db" :id="itemId" mode="edit" thing="item" title="/item" allow-delete @saved="goBack" @cancelled="goBack" @deleted="goBack">
  <CromTextField name="/item" label="Item" />
  <CromTextField name="/note" label="Note" hint="Which kind, how many, where to find it." />
</CromForm>
```

- `thing` names the document in the texts ("Delete this item?").
- `title` is the heading: a field, or a function of the content.
- `allow-delete` offers Delete, to a person who may delete the document.
- `after-save` is what happens after a save: `"read"` (default) goes to
  read mode, `"stay"` stays in edit mode, and `"reset"` starts another new
  document, for an "Add an item" box.
- `parent-id` makes a new document a child of another.
- `initial` is a new document's first content.
- `action-bar="false"` leaves out the buttons (Edit, Save, Cancel,
  Delete), to place `CromEditButton`, `CromSaveButton`,
  `CromDiscardButton` and `CromDeleteButton` yourself, or use the
  `actions` slot.
- Events: `saved` (with the document), `cancelled`, `deleted`,
  `mode-changed`. From 0.3.0, `saved` comes also when someone else had
  already made the same changes, with their version: nothing needed
  saving.

The form's banner says what is going on: loading, a document that couldn't
be opened or saved, someone else saving first (their version is in the
form, each field you changed shows your value with Restore), someone else
having already made the same changes (from 0.3.0: "Ada Admin already made
this change", nothing was written, and the form shows their version), the
document
deleted while you were editing (your version is kept, with Save as a new
one), a session that ended (your work is kept in the tab while you sign in
again), unsaved changes restored after a reload, and a conflict. From
0.3.0, a conflict's banner says who made the version that isn't shown:
"Bob Baker changed this task on another server at the same time." (see
[The conflict resolver](#the-conflict-resolver)). The
`banner` slot replaces it. While a form is open it checks for changes made
elsewhere every 60 seconds and when the tab comes back into view
(`check-every`, `check-on-focus`).

## The fields

Every field takes `name` (a JSON Pointer into the content: `"/title"`,
`"/address/city"`), `label`, and optionally `hint`, `mode="read"` (read
only even while the form edits), `no-restore`, `save-on-change`, `derive`
and `default`.

| Component | Stores | Empty is |
| --- | --- | --- |
| `CromTextField` | one line of text | `""` |
| `CromTextArea` | text over several lines | `""` |
| `CromNumberField` | a number; `decimals`, `percent` (a fraction shown as a percent), `currency` | `null` |
| `CromDateField` | a date with no time or zone: `"2026-12-30"` | `null` |
| `CromTimeField` | a time of day with no date or zone: `"14:30"` | `null` |
| `CromDateTimeField` | a moment, as a CromDB datetime, shown in the viewer's zone or `time-zone` | `null` |
| `CromCheckbox` | `true` or `false` (or `true-value` and `false-value`); read mode says Yes or No, or with `read-as="box"` shows a disabled checkbox | `false` |
| `CromSelect` | one choice from a list | `null` |
| `CromRadioGroup` | one choice from a few, all in view | `null` |
| `CromComboBox` | a choice or text typed, with the list filtered as you type | `null` |
| `CromCheckboxGroup` | several choices, all in view, in the options' order; read mode lists them, or with `read-as="box"` shows every choice as a disabled checkbox | `[]` |
| `CromMultiSelect` | several choices from a longer list | `[]` |
| `CromTagInput` | words or short values, in the order added | `[]` |
| `CromPersonField` | a person `{ id, name }` from the people the app gives (`multiple`: a list) | `null` (`[]`) |

Options for the choice fields are strings, or `{ value, label }`. A value
the options don't hold (saved by another app, say) is shown and kept.

`CromCheckbox` with `read-as="box"` shows a checkbox in read mode in
place of the words Yes and No: ticked or not as the value is stored, with
its label and hint, and never changeable there. A stored value that is
neither `true-value` nor `false-value` is still shown as text. With
`save-on-change`, a person who may change the document gets the live
checkbox as before, and anyone else the disabled one. A list of ticks
that people with read-only access see is the place for it.

`CromCheckboxGroup` takes `read-as="box"` too: in read mode every choice
is a disabled checkbox, ticked or not, in a fieldset with the label as its
legend, as in edit mode. A stored value the options don't hold is one more
box, ticked.

## CromField and fields of your own

`CromField` takes a field by its type's name, for forms made from a list of
field definitions:

```vue
<CromField v-for="field in fields" :key="field.name" v-bind="field" />
```

The built-in types are `checkbox`, `checkbox-group`, `combobox`, `date`,
`datetime`, `multi-select`, `number`, `person`, `radio`, `select`, `tags`,
`text`, `textarea` and `time`. An unknown type is an error at once, naming
the known ones.

A field of your own is `useCromField` plus `CromFieldShell`.
`useCromField` gives the field's value (the document's in read mode, the
draft's in edit mode; setting it changes the draft), its mode, and the
state the shell draws: Restore after someone else saved first, the note
when a saved-on-change value was refused, or (from 0.3.0) already made by
someone else (`noteKind` says which). `CromFieldShell` draws the label,
the read-mode value, the hint and those states around your control:

```vue
<script setup lang="ts">
import { CromFieldShell, useCromField } from "@cromdb/vue/components";

const props = defineProps<{ name: string; label: string }>();
const field = useCromField<string>({ name: props.name, component: "ColorField" });
</script>

<template>
  <CromFieldShell v-slot="{ describedby }" :field="field" :label="label" type="color">
    <input :id="field.id" type="color" :value="field.value.value" :aria-describedby="describedby" @input="field.value.value = ($event.target as HTMLInputElement).value" />
  </CromFieldShell>
</template>
```

Register it for `CromField` with `createCromDB({ fields: { color: ColorField } })`.

## Saving on change

With `save-on-change`, a field in a form in read mode stays a control, for
a person who may change the document, and saves as soon as it is changed,
that field alone. The shopping list's checkboxes work this way:

```vue
<CromForm :db="db" :id="document.id" thing="item" :action-bar="false" :meta="false">
  <CromCheckbox name="/done" :label="item" save-on-change />
</CromForm>
```

If someone else saved the document meanwhile, nothing is merged: the field
shows the current value, and a note says the change wasn't saved. From
0.3.0, if they had made the same change (both ticked Milk), the note says
who: "Ada Admin already made this change." Nothing is written, and in a
list the row moves to its group. In edit mode the field is part of the draft, like any other.

## Computed values

`derive` makes a field a stored value worked out from the content. It is
written into the draft when what it reads changes, and before each save; it
is never counted as the person's own change, and the field is read only.

```vue
<CromNumberField name="/progress" label="Progress" percent :derive="(content) => progressOf(content.status)" />
```

Two things to know:

- Derived values are for filtering and snapshots: a value you can find
  documents by, or a value as it was when the document was saved.
- A rule that changes reaches old documents only when they are saved
  again. Documents saved under the old rule keep the old value until then.

A form's `access` prop works the same way for readers and writers: a
function of the content that gives the lists a document should have,
applied before each save.

## CromFormGroup

`CromFormGroup` is one form over several documents. `documents` names each
one, and a field takes `doc` to say which it belongs to:

```vue
<CromFormGroup :documents="{ task: [db, taskId], notes: [db, notesId] }">
  <CromTextField name="/title" label="Title" />
  <CromTextArea name="/text" label="Notes" doc="notes" />
</CromFormGroup>
```

Edit, Save and Cancel act on them all. Saving is not atomic: Save saves
each changed document in turn, and one can be saved while the next isn't
(someone else saved it first, or it was deleted). The `saved` event says
how each went; from 0.3.0, a document someone else had already made the
same changes to counts as saved. What must change together belongs in one document.

## Lists and tables

`CromList` shows the documents that match a filter, one row per document
drawn by the `row` slot. `CromTable` shows them as a table, one column per
field, with a slot per cell.

There are two modes:

- `mode="paged"` (the default) shows a page at a time, in the server's
  order, with Previous and Next. It suits a long list.
- `mode="all"` reads every match. Only then can a list be sorted
  (`sort-by`, or a table's sortable headings) and grouped (`group-by` and
  `groups`, with each group's count in its heading). The server has no
  indexes to sort or group by yet, so sorting and grouping need the whole
  set in the browser. Use it for lists of a size a page can hold.

A `CromForm` in a row (or a cell) for the row's document uses the document
the list has, with no request of its own. What it saves, deletes, or loads
again (a refused change, someone saving first) shows in the list at once,
grouped and sorted, and a row that moves keeps the keyboard focus. A list
reads again only when asked (its footer's Refresh), unless
`refresh-on-focus` or `refresh-every` is set. A refresh never drops a row
whose form has unsaved work. From 0.3.0, when a refresh fails the rows stay
and the footer says "Couldn't check for changes.", with when it last
worked, until one works; a table says it in a line under its rows. A
`footer` slot of your own gets the words as `checkFailed` (null when the
last one worked): put them in an element with `role="status"`. The `add` slot holds a form for a new
document; with `children`, inside a `CromForm`, the list shows the
documents that belong to the form's document.

The shopping list's items, grouped and sorted:

```vue
<CromList :db="db" :filter="{ parentId: listId }" mode="all" sort-by="/item" :group-by="groupOf" :groups="groups" thing="item" refresh-on-focus :refresh-every="30">
  <template #row="{ document }">
    <CromForm :db="db" :id="document.id" thing="item" :action-bar="false" :meta="false">
      <CromCheckbox name="/done" :label="String(document.content.item)" save-on-change />
    </CromForm>
  </template>
</CromList>
```

with

```ts
import type { StoredDocument } from "@cromdb/client";

const groups = [
  { key: "get", label: "To get" },
  { key: "cart", label: "In the cart" },
];
const groupOf = (document: StoredDocument) => (document.content.done === true ? "cart" : "get");
```

`CromTable` takes `columns` (`{ field, label, sortable?, format? }`), and
with `selectable` a checkbox per row bound to `useFind`'s `selected`.

## The conflict resolver

When a document is in conflict (different versions saved on different
servers at the same time), the form's banner says so. With `conflict-link`
it links to a page of your own; without it, Resolve the conflict opens
`CromConflictResolver` in a dialog. You can also place the resolver on a
page:

```vue
<CromConflictResolver :db="db" :id="id" thing="task" @resolved="done" />
```

It shows the versions side by side, field by field, with the fields that
differ marked, and offers three ways out: keep one version, save new
content (starting from a version you choose), or delete the document. Each
asks first. Only the versions the person can read are listed. On a narrow
screen (under 30rem, a phone) the versions are shown one under the other,
each with its fields and its own Keep button, so nothing scrolls sideways.

Only what the person may do is offered. Keep is offered for a version
whose writers include the person, since the server refuses a resolution
that would leave the person unable to change the document, and new content
starts from those versions. Delete is offered to a person who may delete
the document. Someone who may not change it sees the versions, with a note
that only someone who may change it can resolve it. For that person the
resolver's title is the banner's ("This task is in conflict") in place of
Resolve the conflict, and the form's banner says See the versions.

### Who made the other version

From 0.3.0, the form's banner names whoever made the version that isn't on
screen, so it is right for everyone: Alice, whose version is shown, reads
"Bob Baker changed this task on another server at the same time.", and Bob
reads "You also changed this task on another server at the same time. That
version isn't the one shown here." A version that deletes the document is
said as a deletion, and a person whose name isn't known is "Someone else".
With several people, it names them all, or says how many other versions
there are when one has no known name or deleted the document. A version
the person can't read is never hinted at. The names take one request for
each version of a document in conflict, and none for any other document;
until they are there the banner says that different versions were saved on
different servers.

### The form's labels and fields

From 0.3.0, the resolver opened from a form shows the form's labels, and
values as the form's fields show them: Yes or No, an option's label, a
date as people read it, a person's name. Save new content edits with the
same fields. Two things stay as stored, in the resolver's own words and
editor (text, an ISO date, or JSON):

- What the form has no field for. It comes after the form's fields, by
  name, so nothing that differs is left out.
- A value the form's field can't hold (text in a number field, say), or
  that it would show the same as another version's different value (2.4
  and 2.3 with no decimals). Opening the editor and saving changes nothing
  you didn't change.

A small form, such as a list's row with one checkbox, can give the
resolver more fields than it shows, in its `resolver-fields` slot. They
take the place of the form's own there:

```vue
<CromForm :db="db" :id="document.id" thing="item" :action-bar="false" :meta="false">
  <CromCheckbox name="/done" :label="item" save-on-change />
  <template #resolver-fields>
    <CromTextField name="/item" label="Item" />
    <CromTextField name="/note" label="Note" />
    <CromCheckbox name="/done" label="In the cart" />
  </template>
</CromForm>
```

On a page of its own, `CromConflictResolver` takes the same fields in its
default slot. Without them, fields go by their names.

```vue
<CromConflictResolver :db="db" :id="id" thing="task" @resolved="done">
  <CromTextField name="/title" label="Title" />
  <CromDateField name="/due" label="Due" />
</CromConflictResolver>
```

A field made by `CromField` works like the field it makes. A field of your
own works when it is one component with one `useCromField` and
`CromFieldShell` around its control: the shell's `label` and `format` give
the label and the text, and the component is the control (its `read` slot
isn't used). It gets whatever value is stored, as in the form. Without
`CromFieldShell`, a `label` prop is still used, and the value is shown and
edited as stored. A component with several fields in it gives their labels
and texts, and they are edited as stored.

Readers and writers of new content come from the version you start from; a
form's `access` rule isn't applied.

## Access

Who may do what is set on the server, for the whole database and for each
document. The components go by what the server reports for each document:
a person who may only read gets no Edit and no Delete, and a field that
saves on change shows its value without a control. The shopping list also
hides its own controls (Add, New list, Clear the cart) from a person with
read-only access to the database, using the access `useDatabases()`
reports:

```ts
const { databases } = useDatabases();
const shopping = computed(() => databases.value.find((database) => database.name === "Shopping"));
const canCreate = computed(() => shopping.value?.access.create === true);
const canWrite = computed(() => shopping.value?.access.write === true);
```

A change the server refuses anyway, for access, is shown as "You may not
change this task." (or delete), not in the server's words, which name IDs.
When the server can't be reached, the components say "The server can't be
reached. Check the connection and try again." Any other error is shown in
the server's words. The composables' `error` still holds the error itself,
with its `code` and `status`, for your own handling.

Every write is still checked by the server when it happens.

## Themes and variables

`base.css` lays the components out and takes every color, size and font
from CSS variables. A theme sets them. Three come with the package:

- `themes/clean.css`: light, and dark when the person's system asks for it.
- `themes/compact.css`: the Clean theme's colors, denser (32 px controls,
  smaller type and gaps), for apps that show a lot of data.
- `themes/high-contrast.css`: text at 7:1 or more, light and dark, a border
  on every control, and nothing told by color alone.

Import one after `base.css`. The variables have no weight (`:where()`), so
the app sets any of them again anywhere, on `:root` or on one form:

```css
:root {
  --crom-color-accent: #0b6e4f;
  --crom-radius: 4px;
}
```

The variables are named `--crom-color-*`, `--crom-space-1` to
`--crom-space-5`, `--crom-font-*`, `--crom-radius*` and
`--crom-control-height*`; `themes/clean.css` lists them all. No fonts are
loaded: Inter is used where it is installed.

## Texts and translation

Every text the components show has a key, and an English template with
placeholders in braces: `"{name} saved this {thing} first"`. The list is
exported as `englishTexts`, the place a translation starts from. A text can
have one template per plural category, chosen by `{count}` through
`Intl.PluralRules`:

```ts
createCromDB({
  locale: "es",
  texts: {
    "action.save": "Guardar",
    "list.group": "{label} ({count})",
  },
});
```

```ts
const texts = {
  "table.selected": { one: "{count} fila seleccionada", other: "{count} filas seleccionadas" },
};
```

`translate(key, params, english)` hands each text to your own translation
(vue-i18n, say); returning `undefined` falls back. A text is looked up in
this order: the component's `texts` prop, the app's `texts`, `translate()`,
then English. `locale` (default: the browser's language) sets plurals,
dates and numbers. Values only ever fill placeholders; no text is glued
together from pieces, so a translation can put words in any order.

## Accessibility

The components are checked with axe in Chromium and Firefox, at desktop and
phone widths, and used with the keyboard alone in the browser tests.

- Each field's label is tied to its control; hints and notes are named by
  `aria-describedby`. Groups of controls are fieldsets.
- When someone else saved first (or, from 0.3.0, had already made the
  person's changes), or the document was deleted, the banner's heading
  takes the focus, so the person is told at once.
- Notes that come and go (a refused change, one already made, a list's
  loading) are live regions. From 0.3.0, someone else having already made
  a change is said as news (`role="status"`, the info colors), not as a
  warning.
- Dialogs are native modal `<dialog>` elements: the focus stays inside,
  and Esc answers no. A question that destroys something puts the focus on
  No.
- The combobox, multi-select and tag input follow the WAI-ARIA patterns,
  with the keys they describe.
- A sortable table heading says its order with `aria-sort`; a list's
  groups are regions named by their headings.
- A list row that moves (to another group, or another place) keeps the
  focus.

Your own page still needs headings, landmarks and a language. The
components can't check those for you.

## Requirements

- Vue 3.5.2 or later.
- Vite with `@vitejs/plugin-vue`, or another bundler that handles `.vue`
  files and CSS imports.
- A CromDB Server, as for the composables (see the
  [README](https://github.com/skaife/cromdb/blob/main/packages/vue/README.md#install)).

## Server-side rendering

The components render with Vue's `renderToString` (the package's own check
does this): they draw their first state, a form saying Loading, with no
documents. They don't read documents on the server, and the app can't hand
them documents read there. Hydrating such a page in the browser, and Nuxt,
aren't tested yet.

## The worked example: a family shopping list

[examples/shopping-list](https://github.com/skaife/cromdb/tree/main/examples/shopping-list)
is an app with its own `package.json`, `.vue` files, Vite and `vue-tsc`.
Everyone with access to a database called "Shopping" sees every list in
it; a person with read-only access sees them all and changes nothing.

- **Lists:** each list is a document `{ name }`; on a phone a select picks
  one, on a wider screen a column beside it, each saying how many items
  are still to get.
- **Add an item:** a `CromForm` with `parent-id` and `after-save="reset"`,
  one `CromTextField` and a `CromSaveButton` labelled Add.
- **The items:** documents `{ item, note, done }` that belong to the list,
  in a `CromList` with `mode="all"`, grouped To get and In the cart, each
  by name. Each row is a `CromForm` whose checkbox saves on change; its
  note is the checkbox's hint, and Edit is a link to the item's page. With
  `read-as="box"`, a person with read-only access sees the same checkbox,
  disabled.
- **Clear the cart:** deletes each ticked item with the version the list
  has. An item someone un-ticked meanwhile is refused and stays, and a note
  says how many stayed.
- **The same tick twice:** when someone
  else ticked an item first, a tick from an older page writes nothing; the
  row moves to In the cart, and its note says "Ada Admin already made this
  change."
- **The footer:** who made the newest change, and that the list checks for
  changes every 30 seconds (`refresh-every="30"` and `refresh-on-focus`),
  or, when a check failed, that it couldn't (`checkFailed`).
- **A conflict:** the same item changed on two servers says so in its row.
  A row's form has only the checkbox, so `resolver-fields` gives the
  resolver Item, Note and In the cart.
- **Edit item:** a `CromForm` with `mode="edit"` and `allow-delete`, back to
  the list after Save, Cancel or Delete.

Its browser tests have two people on one list (adding at the same time, the
same tick twice, a tick that came too late, the same item edited, clearing
the cart while the other un-ticks an item), a third with read-only access,
and the keyboard alone at phone width. See its
[README](https://github.com/skaife/cromdb/blob/main/examples/shopping-list/README.md)
to run it.
