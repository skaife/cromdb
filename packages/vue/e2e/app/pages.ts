// The test app's pages. Each uses the composables as an app would: the
// draft in inputs, the zip computed from the city by a watch, and every
// state the composables report shown in plain words.

import { defineComponent, h, ref, watch, type PropType, type VNode } from "vue";
import { useDatabases, useDocument, useFind, useNewDocument, type ComposableError, type FieldChange } from "@cromdb/vue";
import { link, navigate } from "./router.js";

export interface Address {
  city: string;
  zip: string;
  notes: string;
}

const ZIPS: Record<string, string> = { Oslo: "0150", Bergen: "5003", Tromsø: "9008", Trondheim: "7010" };
const LABELS: Record<string, string> = { "/city": "City", "/zip": "Zip", "/notes": "Notes", readers: "Readers", writers: "Writers" };

const checkEvery = Number(new URLSearchParams(location.search).get("checkEvery") ?? "60");
const CHECK_EVERY = Number.isFinite(checkEvery) && checkEvery > 0 ? checkEvery : 60;

const text = (value: unknown): string => (value === undefined ? "(none)" : typeof value === "string" ? value || "(empty)" : JSON.stringify(value));
const shown = (error: ComposableError | null): VNode | null => (error === null ? null : h("p", { role: "alert", class: "error" }, `${"code" in error ? `${String(error.code)}: ` : ""}${error.message}`));

function field(label: string, value: string, set: (value: string) => void): VNode {
  return h("label", [label, " ", h("input", { value, onInput: (event: Event) => set((event.target as HTMLInputElement).value) })]);
}

export const DatabasesPage = defineComponent({
  setup() {
    const { databases, loading, error } = useDatabases();
    return () =>
      h("section", [
        h("h1", "Databases"),
        loading.value ? h("p", "Loading") : null,
        shown(error.value),
        h(
          "ul",
          databases.value.map((database) => h("li", { key: database.databaseId }, [link(`/${encodeURIComponent(database.databaseId)}`, database.name)])),
        ),
      ]);
  },
});

export const ListPage = defineComponent({
  props: { db: { type: String, required: true } },
  setup(props) {
    const { documents, loading, error, hasNext, hasPrevious, next, previous } = useFind<Address>(() => props.db, undefined, { limit: 20, refreshOnFocus: true });
    const base = `/${encodeURIComponent(props.db)}`;
    return () =>
      h("section", [
        h("h1", "Addresses"),
        link(`${base}/new`, "New address"),
        loading.value ? h("p", "Loading") : null,
        shown(error.value),
        h(
          "ul",
          documents.value.map((document) =>
            h("li", { key: document.id }, [link(`${base}/doc/${encodeURIComponent(document.id)}`, document.content.city || document.id)]),
          ),
        ),
        hasPrevious.value ? h("button", { type: "button", onClick: () => void previous() }, "Previous") : null,
        hasNext.value ? h("button", { type: "button", onClick: () => void next() }, "Next") : null,
      ]);
  },
});

/** The zip follows the city, as an app computes a field from another. */
function zipFollowsCity(draft: { value: Address | null }): void {
  watch(
    () => draft.value?.city,
    (city) => {
      if (draft.value !== null && city !== undefined && Object.hasOwn(ZIPS, city)) draft.value.zip = ZIPS[city] ?? "";
    },
  );
}

const StaleChanges = defineComponent({
  props: {
    pending: { type: Array as PropType<readonly FieldChange[]>, required: true },
    restore: { type: Function as PropType<(field: FieldChange["field"]) => void>, required: true },
    dismiss: { type: Function as PropType<() => void>, required: true },
  },
  setup(props) {
    return () =>
      h("section", { "aria-labelledby": "stale-heading", class: "stale" }, [
        h("h2", { id: "stale-heading" }, "Someone else saved first"),
        h("p", "Their version is in the form now. Yours is below: put back what you want to keep, then save."),
        props.pending.length === 0
          ? h("p", "Nothing of yours is left to look at.")
          : h(
              "ul",
              props.pending.map((change) => {
                const name = LABELS[change.field] ?? change.field;
                return h("li", { key: change.field }, [
                  `${name}: yours ${text(change.mine)}, theirs ${text(change.theirs)} `,
                  change.restorable ? h("button", { type: "button", onClick: () => props.restore(change.field) }, `Use my ${name.toLowerCase()}`) : null,
                ]);
              }),
            ),
        h("button", { type: "button", onClick: () => props.dismiss() }, "Done"),
      ]);
  },
});

export const AddressPage = defineComponent({
  props: { db: { type: String, required: true }, id: { type: String, required: true } },
  setup(props) {
    const edited = useDocument<Address>(
      () => props.db,
      () => props.id,
      { computed: ["/zip"], checkEvery: CHECK_EVERY },
    );
    const { document, draft, loading, saving, error, dirty, stale, changedElsewhere, draftRestored, draftKept, unsavedWork } = edited;
    zipFollowsCity(draft);
    const saved = ref(false);
    const base = `/${encodeURIComponent(props.db)}`;

    const save = async () => {
      saved.value = await edited.save();
    };
    const saveAsNew = async (parentId?: string | null) => {
      const created = await edited.saveAsNew(parentId === undefined ? {} : { parentId });
      if (created !== null) navigate(`${base}/doc/${encodeURIComponent(created.id)}`);
    };
    const remove = async () => {
      if (await edited.remove()) navigate(base);
    };
    watch(dirty, (now) => {
      if (now) saved.value = false;
    });

    return () => {
      const current = draft.value;
      const now = stale.value;
      const parentGone = error.value !== null && "code" in error.value && error.value.code === "PARENT_GONE";
      return h("section", [
        h("h1", "Address"),
        link(base, "Back to the list"),
        loading.value ? h("p", "Loading") : null,
        draftRestored.value ? h("p", { role: "status" }, "Unsaved changes restored") : null,
        unsavedWork.value && !draftKept.value ? h("p", { role: "status" }, "Your changes can't be kept in this tab if the page is closed.") : null,
        saving.value ? h("p", { role: "status" }, "Saving") : null,
        saved.value ? h("p", { role: "status" }, "Saved") : null,
        changedElsewhere.value === "changed" && now === null
          ? h("div", { role: "alert" }, [
              h("p", "Someone else changed this address."),
              dirty.value ? null : h("button", { type: "button", onClick: () => void edited.reload() }, "Load their version"),
            ])
          : null,
        now?.reason === "changed" ? h(StaleChanges, { pending: now.pending, restore: edited.restore, dismiss: edited.dismiss }) : null,
        now?.reason === "gone"
          ? h("div", { role: "alert", class: "gone" }, [
              h("p", "This address was deleted, or you can no longer read it. Your version is still here."),
              parentGone
                ? h("div", [
                    h("p", "The address it belonged to is gone too."),
                    h("button", { type: "button", onClick: () => void saveAsNew(null) }, "Save as a new address on its own"),
                  ])
                : now.canSaveAsNew === true
                  ? h("button", { type: "button", onClick: () => void saveAsNew() }, "Save as a new address")
                  : null,
            ])
          : null,
        parentGone || now?.reason === "gone" ? null : shown(error.value),
        current === null
          ? null
          : h("form", { onSubmit: (event: Event) => (event.preventDefault(), void save()) }, [
              h("p", [field("City", current.city, (value) => (current.city = value))]),
              h("p", [field("Zip", current.zip, (value) => (current.zip = value))]),
              h("p", [field("Notes", current.notes, (value) => (current.notes = value))]),
              h("p", [
                now?.reason === "gone" ? null : h("button", { type: "submit", disabled: !dirty.value || saving.value }, "Save"),
                " ",
                h("button", { type: "button", disabled: !unsavedWork.value, onClick: () => edited.discard() }, "Discard changes"),
                " ",
                document.value === null ? null : h("button", { type: "button", onClick: () => void remove() }, "Delete"),
              ]),
            ]),
        document.value === null || document.value.parentId === document.value.id
          ? null
          : h("p", ["Belongs to ", link(`${base}/doc/${encodeURIComponent(document.value.parentId)}`, "another address")]),
        document.value === null ? null : link(`${base}/new?parent=${encodeURIComponent(document.value.id)}`, "New address under this one"),
      ]);
    };
  },
});

export const NewAddressPage = defineComponent({
  props: { db: { type: String, required: true } },
  setup(props) {
    const parent = new URLSearchParams(location.search).get("parent") ?? undefined;
    const made = useNewDocument<Address>(() => props.db, {
      initial: () => ({ city: "", zip: "", notes: "" }),
      draftKey: "address",
      ...(parent === undefined ? {} : { parentId: parent }),
    });
    const { draft, dirty, saving, error, draftRestored } = made;
    zipFollowsCity(draft);
    const base = `/${encodeURIComponent(props.db)}`;
    const save = async () => {
      const created = await made.save();
      if (created !== null) navigate(`${base}/doc/${encodeURIComponent(created.id)}`);
    };
    return () => {
      const current = draft.value;
      return h("section", [
        h("h1", "New address"),
        link(base, "Back to the list"),
        draftRestored.value ? h("p", { role: "status" }, "Unsaved changes restored") : null,
        shown(error.value),
        h("form", { onSubmit: (event: Event) => (event.preventDefault(), void save()) }, [
          h("p", [field("City", current.city, (value) => (current.city = value))]),
          h("p", [field("Zip", current.zip, (value) => (current.zip = value))]),
          h("p", [field("Notes", current.notes, (value) => (current.notes = value))]),
          h("p", [
            h("button", { type: "submit", disabled: !dirty.value || saving.value }, "Save"),
            " ",
            h("button", { type: "button", disabled: !dirty.value, onClick: () => made.discard() }, "Discard changes"),
          ]),
        ]),
      ]);
    };
  },
});
