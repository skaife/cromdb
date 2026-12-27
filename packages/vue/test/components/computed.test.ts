import { afterEach, describe, expect, it, vi } from "vitest";
import { h } from "vue";
import { CromCheckbox, CromForm, CromFormGroup, CromNumberField, CromPersonField, CromSelect, CromTextArea, CromTextField } from "../../src/components/index.js";
import { FakeServer, type FakeDocument } from "../fake-server.js";
import { button, control, find, hasButton, settle, show, shownValue, type, unmountShown } from "./helpers.js";

afterEach(() => {
  unmountShown();
  sessionStorage.clear();
});

const PROGRESS: Record<string, number> = { Open: 0, "In progress": 0.5, Done: 1 };
const progressOf = (content: Record<string, unknown>) => PROGRESS[String(content["status"])] ?? null;

function server(documents: FakeDocument[] = []): FakeServer {
  const fake = new FakeServer();
  fake.people.set("bob", "Bob Baker");
  fake.databases.set("db1", documents);
  return fake;
}

const task = (more: Partial<FakeDocument> = {}): FakeDocument => ({
  id: "t1",
  version: "v1",
  content: { title: "Paint the porch", status: "Open", progress: 0 },
  createdAt: "2026-12-01T10:00:00.000Z",
  ...more,
});

const puts = (fake: FakeServer) => fake.requests.filter((request) => request.method === "PUT");
const posts = (fake: FakeServer) => fake.requests.filter((request) => request.method === "POST");

async function click(root: HTMLElement, text: string): Promise<void> {
  await settle();
  button(root, text).click();
  await settle();
}

describe("derive", () => {
  const fields = () => [
    h(CromTextField, { name: "/title", label: "Title" }),
    h(CromSelect, { name: "/status", label: "Status", options: ["Open", "In progress", "Done"] }),
    h(CromNumberField, { name: "/progress", label: "Progress", percent: true, derive: progressOf }),
  ];

  it("writes the value into the draft when what it reads changes, read only, and saves it", async () => {
    const fake = server([task()]);
    const { root } = await show(() => h(CromForm, { db: "db1", id: "t1", checkEvery: false }, { default: fields }), { server: fake });
    await click(root, "Edit");
    // Read only, even in edit mode.
    expect(shownValue(root, "Progress")).toBe("0%");
    expect(root.querySelector("[data-crom-field='/progress'] input")).toBeNull();
    type(control<HTMLSelectElement>(root, "Status"), "1");
    await settle();
    expect(shownValue(root, "Progress")).toBe("50%");
    await click(root, "Save");
    expect((puts(fake)[0]?.body as { content: unknown }).content).toEqual({ title: "Paint the porch", status: "In progress", progress: 0.5 });
  });

  it("brings a document saved under an older rule up to date when it is saved, not when it is opened", async () => {
    const fake = server([task({ content: { title: "Paint the porch", status: "Done", progress: 0.9 } })]);
    const { root } = await show(() => h(CromForm, { db: "db1", id: "t1", checkEvery: false }, { default: fields }), { server: fake });
    await click(root, "Edit");
    expect(shownValue(root, "Progress")).toBe("90%");
    expect(button(root, "Save").disabled).toBe(true);
    type(control(root, "Title"), "Paint the porch again");
    await click(root, "Save");
    expect((puts(fake)[0]?.body as { content: unknown }).content).toEqual({ title: "Paint the porch again", status: "Done", progress: 1 });
  });

  it("is never the person's own change after someone else saved first", async () => {
    const fake = server([task()]);
    const { root } = await show(() => h(CromForm, { db: "db1", id: "t1", checkEvery: false, thing: "task" }, { default: fields }), { server: fake });
    await click(root, "Edit");
    type(control<HTMLSelectElement>(root, "Status"), "2");
    const document = fake.document("db1", "t1") as FakeDocument;
    fake.saveDocument(document, { title: "Paint the porch", status: "In progress", progress: 0.5 });
    document.updatedBy = "bob";
    await click(root, "Save");
    expect(find(root, ".crom-banner__title").textContent).toBe("Bob Baker saved this task first");
    const mine = [...root.querySelectorAll("[data-crom-field]")].filter((field) => field.querySelector(".crom-field__mine") !== null).map((field) => field.getAttribute("data-crom-field"));
    expect(mine).toEqual(["/status"]);
  });
});

describe("default", () => {
  it("fills a new document's field it doesn't have, without making it a change, and saves it", async () => {
    const fake = server();
    const { root } = await show(
      () =>
        h(CromForm, { db: "db1", initial: () => ({ title: "", status: "In progress" }) }, {
          default: () => [
            h(CromTextField, { name: "/title", label: "Title" }),
            h(CromSelect, { name: "/status", label: "Status", options: ["Open", "In progress"], default: "Open" }),
            h(CromCheckbox, { name: "/done", label: "Done", default: false }),
            h(CromTextArea, { name: "/notes", label: "Notes", default: "" }),
          ],
        }),
      { server: fake },
    );
    // initial has a status: the default isn't used. The others are.
    expect(control<HTMLSelectElement>(root, "Status").selectedOptions[0]?.textContent).toBe("In progress");
    expect(control(root, "Done").checked).toBe(false);
    expect(button(root, "Save").disabled).toBe(true);
    type(control(root, "Title"), "Buy milk");
    await click(root, "Save");
    expect((posts(fake)[0]?.body as { content: unknown }).content).toEqual({ title: "Buy milk", status: "In progress", done: false, notes: "" });
  });

  it("is not used for a document that has been saved", async () => {
    const fake = server([task()]);
    const { root } = await show(
      () => h(CromForm, { db: "db1", id: "t1", checkEvery: false }, { default: () => [h(CromCheckbox, { name: "/done", label: "Done", default: true })] }),
      { server: fake },
    );
    expect(shownValue(root, "Done")).toBe("Not set");
  });
});

describe("computed access", () => {
  const FAMILY = [{ id: "bob", name: "Bob B." }];
  const access = (content: Record<string, unknown>, document: { createdBy: string } | null) => {
    const assignee = content["assignee"] as { id: string } | null | undefined;
    return { writers: [document?.createdBy ?? "alice", ...(assignee === null || assignee === undefined ? [] : [assignee.id])] };
  };

  it("sets readers and writers from the content before each save", async () => {
    const fake = server([task({ content: { title: "Paint the porch", assignee: null }, writers: ["alice"] })]);
    const { root } = await show(
      () =>
        h(CromForm, { db: "db1", id: "t1", checkEvery: false, access }, {
          default: () => [h(CromTextField, { name: "/title", label: "Title" }), h(CromPersonField, { name: "/assignee", label: "Assignee", options: FAMILY })],
        }),
      { server: fake },
    );
    await click(root, "Edit");
    const box = control(root, "Assignee");
    type(box, "bob");
    await settle();
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await click(root, "Save");
    expect(puts(fake)[0]?.body).toMatchObject({ content: { assignee: { id: "bob", name: "Bob B." } }, writers: ["alice", "bob"] });
  });

  it("makes a new document with them, and never counts them as the person's change", async () => {
    const fake = server([task({ content: { title: "Paint the porch", assignee: { id: "bob", name: "Bob B." } }, writers: ["alice"] })]);
    const fresh = await show(
      () => h(CromForm, { db: "db1", access }, { default: () => [h(CromTextField, { name: "/title", label: "Title" })] }),
      { server: fake },
    );
    type(control(fresh.root, "Title"), "Buy milk");
    await click(fresh.root, "Save");
    expect(posts(fake)[0]?.body).toMatchObject({ writers: ["alice"] });
    fresh.unmount();

    const { root } = await show(
      () =>
        h(CromForm, { db: "db1", id: "t1", checkEvery: false, access, thing: "task" }, {
          default: () => [h(CromTextField, { name: "/title", label: "Title" }), h(CromPersonField, { name: "/assignee", label: "Assignee", options: FAMILY })],
        }),
      { server: fake },
    );
    await click(root, "Edit");
    type(control(root, "Title"), "Paint the porch today");
    const document = fake.document("db1", "t1") as FakeDocument;
    fake.saveDocument(document, { ...document.content, title: "Paint the porch blue" });
    await click(root, "Save");
    expect(find(root, ".crom-banner").classList.contains("crom-banner--stale")).toBe(true);
    const mine = [...root.querySelectorAll("[data-crom-field]")].filter((field) => field.querySelector(".crom-field__mine") !== null).map((field) => field.getAttribute("data-crom-field"));
    expect(mine).toEqual(["/title"]);
  });
});

describe("save-on-change with derive and access", () => {
  const FAMILY = [{ id: "bob", name: "Bob B." }];
  const access = (content: Record<string, unknown>, document: { createdBy: string } | null) => {
    const assignee = content["assignee"] as { id: string } | null | undefined;
    return { writers: [document?.createdBy ?? "alice", ...(assignee === null || assignee === undefined ? [] : [assignee.id])] };
  };
  const quick = () =>
    h(CromForm, { db: "db1", id: "t1", checkEvery: false, access }, {
      default: () => [
        h(CromSelect, { name: "/status", label: "Status", options: ["Open", "In progress", "Done"], saveOnChange: true }),
        h(CromNumberField, { name: "/progress", label: "Progress", percent: true, derive: progressOf }),
        h(CromPersonField, { name: "/assignee", label: "Assignee", options: FAMILY, saveOnChange: true }),
        h(CromCheckbox, { name: "/done", label: "Done", saveOnChange: true }),
      ],
    });
  const taskWithAssignee = (assignee: unknown) =>
    task({ content: { title: "Paint the porch", status: "Open", progress: 0, assignee, done: false }, createdBy: "alice", writers: ["alice"] });

  it("saves the derived fields that go with the change in the same save", async () => {
    const fake = server([taskWithAssignee(null)]);
    const { root } = await show(quick, { server: fake });
    type(control<HTMLSelectElement>(root, "Status"), "2");
    await settle();
    expect(puts(fake)).toHaveLength(1);
    expect(puts(fake)[0]?.ifMatch).toBe("v1");
    expect(fake.document("db1", "t1")?.content).toMatchObject({ status: "Done", progress: 1 });
    expect(shownValue(root, "Progress")).toBe("100%");
  });

  it("saves the readers and writers the access rule gives with the change", async () => {
    const fake = server([taskWithAssignee(null)]);
    const { root } = await show(quick, { server: fake });
    const box = control(root, "Assignee");
    type(box, "bob");
    await settle();
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await settle();
    expect(puts(fake)).toHaveLength(1);
    expect(puts(fake)[0]?.body).toMatchObject({ content: { assignee: { id: "bob", name: "Bob B." } }, writers: ["alice", "bob"] });
    expect(fake.document("db1", "t1")?.writers).toEqual(["alice", "bob"]);
  });

  it("changes nothing else when derive and access give the values the document has", async () => {
    const fake = server([taskWithAssignee({ id: "bob", name: "Bob B." })]);
    fake.document("db1", "t1")!.writers = ["alice", "bob"];
    const { root } = await show(quick, { server: fake });
    control(root, "Done").click();
    await settle();
    expect(puts(fake)).toHaveLength(1);
    expect(puts(fake)[0]?.body).toMatchObject({
      content: { title: "Paint the porch", status: "Open", progress: 0, assignee: { id: "bob", name: "Bob B." }, done: true },
      readers: ["*"],
      writers: ["alice", "bob"],
    });
  });
});

describe("CromFormGroup", () => {
  function groupServer(): FakeServer {
    return server([task(), { id: "n1", version: "v1", content: { text: "Buy two cans." }, createdAt: "2026-12-01T10:00:00.000Z" }]);
  }
  const group = (events: { saved?: (results: unknown) => void } = {}) => () =>
    h(
      CromFormGroup,
      { documents: { task: ["db1", "t1"], notes: ["db1", "n1"] }, things: { task: "task", notes: "note" }, checkEvery: false, onSaved: events.saved },
      {
        default: () => [
          h(CromTextField, { name: "/title", label: "Title" }),
          h(CromTextArea, { name: "/text", label: "Notes", doc: "notes" }),
        ],
      },
    );

  it("edits several documents at once: one Edit, one Save, a field each", async () => {
    const fake = groupServer();
    const saved = vi.fn();
    const { root } = await show(group({ saved }), { server: fake });
    expect(shownValue(root, "Title")).toBe("Paint the porch");
    expect(shownValue(root, "Notes")).toBe("Buy two cans.");
    expect(root.querySelectorAll(".crom-action-bar button")).toHaveLength(1);
    await click(root, "Edit");
    type(control(root, "Title"), "Paint the porch blue");
    type(control<HTMLTextAreaElement>(root, "Notes"), "Buy three cans.");
    await click(root, "Save");
    expect(puts(fake).map((request) => request.path)).toEqual(["/api/v0/databases/db1/documents/t1", "/api/v0/databases/db1/documents/n1"]);
    expect(saved).toHaveBeenCalledWith({ task: true, notes: true });
    expect(find(root, "form").classList.contains("crom-form--read")).toBe(true);
    expect(shownValue(root, "Notes")).toBe("Buy three cans.");
  });

  it("saves only the documents with changes, and stays in edit mode when one was saved first by someone else", async () => {
    const fake = groupServer();
    const saved = vi.fn();
    const { root } = await show(group({ saved }), { server: fake });
    await click(root, "Edit");
    type(control(root, "Title"), "Paint the porch blue");
    type(control<HTMLTextAreaElement>(root, "Notes"), "Buy three cans.");
    const notes = fake.document("db1", "n1") as FakeDocument;
    fake.saveDocument(notes, { text: "Bob bought them." });
    notes.updatedBy = "bob";
    await click(root, "Save");
    expect(saved).toHaveBeenCalledWith({ task: true, notes: false });
    expect(find(root, "form").classList.contains("crom-form--edit")).toBe(true);
    const banners = [...root.querySelectorAll(".crom-banner")];
    expect(banners).toHaveLength(1);
    expect(find(banners[0] as HTMLElement, ".crom-banner__title").textContent).toBe("Bob Baker saved this note first");
    expect(find(root, "[data-crom-field='/text'] .crom-field__mine").textContent).toContain("Your value: Buy three cans.");
    expect(root.querySelector("[data-crom-field='/title'] .crom-field__mine")).toBeNull();
    expect(control<HTMLTextAreaElement>(root, "Notes").value).toBe("Bob bought them.");

    // Only the notes have anything left to save.
    button(root, "Restore").click();
    await click(root, "Save");
    expect(saved).toHaveBeenLastCalledWith({ notes: true });
    expect(puts(fake)).toHaveLength(3);
  });

  it("counts a document someone already made the same change to as saved, with its own banner", async () => {
    const fake = groupServer();
    const saved = vi.fn();
    const { root } = await show(group({ saved }), { server: fake });
    await click(root, "Edit");
    type(control(root, "Title"), "Paint the porch blue");
    type(control<HTMLTextAreaElement>(root, "Notes"), "Buy three cans.");
    const notes = fake.document("db1", "n1") as FakeDocument;
    fake.saveDocument(notes, { text: "Buy three cans." });
    notes.updatedBy = "bob";
    await click(root, "Save");
    expect(saved).toHaveBeenCalledWith({ task: true, notes: true });
    expect(puts(fake)).toHaveLength(2);
    expect(find(root, "form").classList.contains("crom-form--read")).toBe(true);
    const banners = [...root.querySelectorAll(".crom-banner")];
    expect(banners).toHaveLength(1);
    expect(banners[0]?.classList.contains("crom-banner--already-made")).toBe(true);
    expect(find(banners[0] as HTMLElement, ".crom-banner__title").textContent).toBe("Bob Baker already made this change");
    expect(find(banners[0] as HTMLElement, ".crom-banner__text").textContent).toBe("Nothing needed saving. The note is shown as it is now.");
  });

  it("asks once before Cancel throws away changes to any of them", async () => {
    const { root } = await show(group(), { server: groupServer() });
    await click(root, "Edit");
    type(control<HTMLTextAreaElement>(root, "Notes"), "Buy three cans.");
    await click(root, "Cancel");
    const dialog = find<HTMLDialogElement>(root, "dialog");
    expect(dialog.open).toBe(true);
    button(dialog, "Discard").click();
    await settle();
    expect(shownValue(root, "Notes")).toBe("Buy two cans.");
    expect(hasButton(root, "Edit")).toBe(true);
  });

  it("refuses a doc it doesn't have, naming the ones it does", async () => {
    await expect(
      show(() => h(CromFormGroup, { documents: { task: ["db1", null] } }, { default: () => [h(CromTextField, { name: "/title", label: "Title", doc: "notes" })] }), { server: groupServer() }),
    ).rejects.toThrow('CromTextField has doc="notes", which this CromFormGroup doesn\'t have. Its documents are: task');
  });
});
