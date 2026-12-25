import { afterEach, describe, expect, it, vi } from "vitest";
import { h } from "vue";
import { CromDateField, CromForm, CromSelect, CromTextArea, CromTextField } from "../../src/components/index.js";
import { button, control, find, hasButton, show, settle, shownValue, taskServer, type, unmountShown } from "./helpers.js";
import type { FakeServer } from "../fake-server.js";

afterEach(() => {
  unmountShown();
  sessionStorage.clear();
  vi.useRealTimers();
});

const STATUSES = ["Open", "In progress", "Done"];

/** The task form of the wireframes, with its events as spies. */
function taskForm(props: Record<string, unknown> = {}) {
  const events = { saved: vi.fn(), cancelled: vi.fn(), deleted: vi.fn(), modeChanged: vi.fn() };
  const render = () =>
    h(
      CromForm,
      {
        db: "db1",
        id: "t1",
        thing: "task",
        title: "/title",
        checkEvery: false,
        onSaved: events.saved,
        onCancelled: events.cancelled,
        onDeleted: events.deleted,
        "onMode-changed": events.modeChanged,
        ...props,
      },
      {
        default: () => [
          h(CromTextField, { name: "/title", label: "Title" }),
          h(CromDateField, { name: "/due", label: "Due" }),
          h(CromSelect, { name: "/status", label: "Status", options: STATUSES }),
          h(CromTextArea, { name: "/notes", label: "Notes" }),
        ],
      },
    );
  return { render, events };
}

const puts = (server: FakeServer) => server.requests.filter((request) => request.method === "PUT");

describe("CromForm: read mode", () => {
  it("shows each field as a label and its value, the heading, and who made and saved it", async () => {
    const { root } = await show(taskForm().render, { server: taskServer({ updatedBy: "bob", updatedAt: "2026-12-20T15:12:00.000Z" }) });
    expect(find(root, "form").classList.contains("crom-form--read")).toBe(true);
    expect(find(root, ".crom-form__title").textContent).toBe("Paint the porch");
    expect(shownValue(root, "Title")).toBe("Paint the porch");
    expect(shownValue(root, "Due")).toBe("Dec 30, 2026");
    expect(shownValue(root, "Status")).toBe("In progress");
    expect(shownValue(root, "Notes")).toBe("Buy paint.\nCheck the color card first.");
    expect(root.querySelectorAll("input, select, textarea")).toHaveLength(0);
    expect(find(root, ".crom-form__meta").textContent).toMatch(/^Created by Alice · Last saved by Bob Baker on Dec 20, 2026, \d{1,2}:12/);
    expect(find(root, "[data-crom-field='/due']").tagName).toBe("DL");
  });

  it("says when a document was only made, not saved since", async () => {
    const { root } = await show(taskForm().render, { server: taskServer() });
    expect(find(root, ".crom-form__meta").textContent).toMatch(/^Created by Alice on Dec 1, 2026, /);
  });

  it("offers Edit, and Delete only when the form allows it", async () => {
    const plain = await show(taskForm().render, { server: taskServer() });
    expect(hasButton(plain.root, "Edit")).toBe(true);
    expect(hasButton(plain.root, "Delete")).toBe(false);
    const deletable = await show(taskForm({ allowDelete: true }).render, { server: taskServer() });
    expect(hasButton(deletable.root, "Delete")).toBe(true);
  });

  it('shows "Not set" for an empty field', async () => {
    const { root } = await show(taskForm().render, { server: taskServer({ content: { title: "Paint the porch", due: null, status: null, notes: "" } }) });
    expect(shownValue(root, "Due")).toBe("Not set");
    expect(shownValue(root, "Status")).toBe("Not set");
    expect(shownValue(root, "Notes")).toBe("Not set");
  });

  it("is read only, with no buttons at all, for a person who may not change the document", async () => {
    const server = taskServer({ access: { read: true, update: false, delete: false } });
    const { root } = await show(taskForm({ allowDelete: true, mode: "edit" }).render, { server });
    expect(find(root, "form").classList.contains("crom-form--read")).toBe(true);
    expect(root.querySelectorAll("button:not(dialog button)")).toHaveLength(0);
    expect(root.querySelector(".crom-action-bar")).toBeNull();
    expect(shownValue(root, "Title")).toBe("Paint the porch");
  });

  it("says when the document can't be opened", async () => {
    const { root } = await show(taskForm({ id: "missing" }).render, { server: taskServer() });
    const alert = find(root, "[role=alert]");
    expect(alert.querySelector(".crom-banner__title")?.textContent).toBe("This task couldn't be opened");
    expect(root.querySelector(".crom-form__fields")).toBeNull();
  });
});

describe("CromForm: edit mode", () => {
  it("edits after Edit, saves only once something changed, and goes back to read mode", async () => {
    const { render, events } = taskForm();
    const { root, server } = await show(render, { server: taskServer() });
    button(root, "Edit").click();
    await settle();
    expect(events.modeChanged).toHaveBeenCalledWith("edit");
    expect(control(root, "Title").value).toBe("Paint the porch");
    expect(control(root, "Due").value).toBe("2026-12-30");
    expect(control<HTMLSelectElement>(root, "Status").selectedOptions[0]?.textContent).toBe("In progress");
    expect(control<HTMLTextAreaElement>(root, "Notes").value).toBe("Buy paint.\nCheck the color card first.");
    expect(button(root, "Save").disabled).toBe(true);

    type(control<HTMLTextAreaElement>(root, "Notes"), "Get two cans.");
    type(control<HTMLSelectElement>(root, "Status"), "2");
    await settle();
    expect(button(root, "Save").disabled).toBe(false);
    expect(find(root, "[data-crom-field='/notes']").classList.contains("crom-field--edited")).toBe(true);
    expect(find(root, "[data-crom-field='/title']").classList.contains("crom-field--edited")).toBe(false);

    button(root, "Save").click();
    await settle();
    expect(puts(server)).toHaveLength(1);
    expect(puts(server)[0]?.body).toMatchObject({ content: { title: "Paint the porch", due: "2026-12-30", status: "Done", notes: "Get two cans." } });
    expect(events.saved).toHaveBeenCalledTimes(1);
    expect(find(root, "form").classList.contains("crom-form--read")).toBe(true);
    expect(shownValue(root, "Status")).toBe("Done");
  });

  it("saves on Enter in a field, as a form does", async () => {
    const { root, server } = await show(taskForm({ mode: "edit" }).render, { server: taskServer() });
    type(control(root, "Title"), "Paint the back porch");
    await settle();
    find<HTMLFormElement>(root, "form").requestSubmit();
    await settle();
    expect(puts(server)[0]?.body).toMatchObject({ content: { title: "Paint the back porch" } });
  });

  it("stores null for no date and no choice", async () => {
    const { root, server } = await show(taskForm({ mode: "edit" }).render, { server: taskServer() });
    type(control(root, "Due"), "");
    type(control<HTMLSelectElement>(root, "Status"), "");
    await settle();
    button(root, "Save").click();
    await settle();
    expect(puts(server)[0]?.body).toMatchObject({ content: { due: null, status: null } });
  });

  it("keeps a value the select's options don't hold", async () => {
    const server = taskServer({ content: { title: "Paint the porch", status: "Blocked" } });
    const { root } = await show(taskForm({ mode: "edit" }).render, { server });
    const status = control<HTMLSelectElement>(root, "Status");
    expect(status.selectedOptions[0]?.textContent).toBe("Blocked");
    type(control(root, "Title"), "Paint it");
    await settle();
    button(root, "Save").click();
    await settle();
    expect(server.document("db1", "t1")?.content["status"]).toBe("Blocked");
  });

  it("asks before Cancel throws changes away, and keeps them when told to", async () => {
    const { render, events } = taskForm({ mode: "edit" });
    const { root } = await show(render, { server: taskServer() });
    type(control(root, "Title"), "Paint the fence");
    await settle();
    button(root, "Cancel").click();
    await settle();
    const dialog = find<HTMLDialogElement>(root, "dialog");
    expect(dialog.open).toBe(true);
    expect(find(dialog, ".crom-dialog__title").textContent).toBe("Discard your changes?");
    expect(find(dialog, ".crom-dialog__text").textContent).toBe("Your changes to this task will be lost.");
    button(dialog, "Keep editing").click();
    await settle();
    expect(dialog.open).toBe(false);
    expect(control(root, "Title").value).toBe("Paint the fence");

    button(root, "Cancel").click();
    await settle();
    button(dialog, "Discard").click();
    await settle();
    expect(events.cancelled).toHaveBeenCalledTimes(1);
    expect(find(root, "form").classList.contains("crom-form--read")).toBe(true);
    expect(shownValue(root, "Title")).toBe("Paint the porch");
  });

  it("cancels without asking when nothing changed", async () => {
    const { render, events } = taskForm({ mode: "edit" });
    const { root } = await show(render, { server: taskServer() });
    button(root, "Cancel").click();
    await settle();
    expect(find<HTMLDialogElement>(root, "dialog").open).toBe(false);
    expect(events.cancelled).toHaveBeenCalledTimes(1);
  });

  it("asks before Delete, then deletes", async () => {
    const { render, events } = taskForm({ allowDelete: true });
    const { root, server } = await show(render, { server: taskServer() });
    button(root, "Delete").click();
    await settle();
    const dialog = find<HTMLDialogElement>(root, "dialog");
    expect(find(dialog, ".crom-dialog__title").textContent).toBe("Delete this task?");
    button(dialog, "Cancel").click();
    await settle();
    expect(server.document("db1", "t1")).toBeDefined();
    button(root, "Delete").click();
    await settle();
    button(dialog, "Delete").click();
    await settle();
    expect(server.document("db1", "t1")).toBeUndefined();
    expect(events.deleted).toHaveBeenCalledTimes(1);
  });

  it("says when a save fails, until the next change", async () => {
    const { root, server } = await show(taskForm({ mode: "edit" }).render, { server: taskServer() });
    server.interruptions.push({ status: 403, json: { error: { code: "ACCESS_DENIED", message: "Principal p-1 may not update t1." } }, path: "/api/v0/databases/db1/documents/t1" });
    type(control(root, "Title"), "Paint the fence");
    await settle();
    button(root, "Save").click();
    await settle();
    expect(find(root, "[role=alert] .crom-banner__title").textContent).toBe("Your changes weren't saved");
    expect(find(root, "[role=alert] .crom-banner__text").textContent).toBe("You may not change this task.");
    type(control(root, "Title"), "Paint the gate");
    await settle();
    expect(root.querySelector("[role=alert]")).toBeNull();
  });

  it("says the server can't be reached when a save gets no answer, without the browser's words, and keeps the changes", async () => {
    const { root, server } = await show(taskForm({ mode: "edit" }).render, { server: taskServer() });
    type(control(root, "Title"), "Paint the fence");
    await settle();
    server.down = true;
    button(root, "Save").click();
    await settle();
    expect(find(root, "[role=alert] .crom-banner__text").textContent).toBe("The server can't be reached. Check the connection and try again.");
    expect(control<HTMLInputElement>(root, "Title").value).toBe("Paint the fence");
  });

  it("shows the person's own value with Restore when someone else saved first", async () => {
    const { root, server } = await show(taskForm({ mode: "edit" }).render, { server: taskServer() });
    type(control<HTMLTextAreaElement>(root, "Notes"), "Get two cans.");
    await settle();
    const stored = server.document("db1", "t1");
    if (stored === undefined) throw new Error("no t1");
    server.saveDocument(stored, { ...stored.content, notes: "Bob has the color card." });
    button(root, "Save").click();
    await settle();
    const notes = control<HTMLTextAreaElement>(root, "Notes");
    expect(notes.value).toBe("Bob has the color card.");
    const mine = find(root, "[data-crom-field='/notes'] .crom-field__mine");
    expect(mine.textContent).toContain("Your value: Get two cans.");
    expect(notes.getAttribute("aria-describedby")).toBe(mine.id);
    button(mine, "Restore").click();
    await settle();
    expect(control<HTMLTextAreaElement>(root, "Notes").value).toBe("Get two cans.");
    expect(root.querySelector(".crom-field__mine")).toBeNull();
  });

  it("offers no Restore for a no-restore field", async () => {
    const render = () =>
      h(CromForm, { db: "db1", id: "t1", mode: "edit", checkEvery: false }, { default: () => [h(CromTextArea, { name: "/notes", label: "Notes", noRestore: true })] });
    const { root, server } = await show(render, { server: taskServer() });
    type(control<HTMLTextAreaElement>(root, "Notes"), "Get two cans.");
    await settle();
    const stored = server.document("db1", "t1");
    if (stored === undefined) throw new Error("no t1");
    server.saveDocument(stored, { ...stored.content, notes: "Bob has the color card." });
    button(root, "Save").click();
    await settle();
    expect(find(root, ".crom-field__mine").textContent).toContain("Your value: Get two cans.");
    expect(hasButton(root, "Restore")).toBe(false);
  });

  it("shows a field read only in edit mode when it asks", async () => {
    const render = () =>
      h(CromForm, { db: "db1", id: "t1", mode: "edit", checkEvery: false }, { default: () => [h(CromTextField, { name: "/title", label: "Title", mode: "read" }), h(CromTextArea, { name: "/notes", label: "Notes" })] });
    const { root } = await show(render, { server: taskServer() });
    expect(shownValue(root, "Title")).toBe("Paint the porch");
    expect(control<HTMLTextAreaElement>(root, "Notes").value).toBe("Buy paint.\nCheck the color card first.");
  });
});

describe("CromForm: a new document", () => {
  it("starts in edit mode, makes the document, then shows it in read mode", async () => {
    const { render, events } = taskForm({ id: null, parentId: "t1", initial: () => ({ status: "Open" }) });
    const { root, server } = await show(render, { server: taskServer() });
    expect(find(root, ".crom-form__title").textContent).toBe("New task");
    expect(control<HTMLSelectElement>(root, "Status").selectedOptions[0]?.textContent).toBe("Open");
    expect(button(root, "Save").disabled).toBe(true);
    type(control(root, "Title"), "Clean the gutters");
    await settle();
    button(root, "Save").click();
    await settle();
    const post = server.requests.find((request) => request.method === "POST");
    expect(post?.body).toMatchObject({ content: { title: "Clean the gutters", status: "Open" }, parentId: "t1" });
    expect(events.saved).toHaveBeenCalledTimes(1);
    expect(find(root, "form").classList.contains("crom-form--read")).toBe(true);
    expect(find(root, ".crom-form__title").textContent).toBe("Clean the gutters");
    expect(shownValue(root, "Title")).toBe("Clean the gutters");
  });

  it("starts again empty after each save with after-save reset", async () => {
    const { render, events } = taskForm({ id: null, afterSave: "reset" });
    const { root, server } = await show(render, { server: taskServer() });
    for (const title of ["Milk", "Bread"]) {
      type(control(root, "Title"), title);
      await settle();
      button(root, "Save").click();
      await settle();
      expect(control(root, "Title").value).toBe("");
    }
    expect(events.saved).toHaveBeenCalledTimes(2);
    expect(server.databases.get("db1")?.map((document) => document.content["title"])).toEqual(["Paint the porch", "Milk", "Bread"]);
  });
});

describe("fields", () => {
  it("must be inside a CromForm", async () => {
    const errors = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(show(() => h(CromTextField, { name: "/title", label: "Title" }))).rejects.toThrow("CromTextField must be inside a CromForm");
    errors.mockRestore();
  });

  it("label their controls, and are unique in the page", async () => {
    const two = () => [
      h(CromForm, { db: "db1", id: "t1", mode: "edit", checkEvery: false }, { default: () => [h(CromTextField, { name: "/title", label: "Title" })] }),
      h(CromForm, { db: "db1", id: "t1", mode: "edit", checkEvery: false }, { default: () => [h(CromTextField, { name: "/title", label: "Title" })] }),
    ];
    const { root } = await show(two, { server: taskServer() });
    const ids = [...root.querySelectorAll("input")].map((input) => input.id);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) expect(root.querySelector(`label[for="${id}"]`)).not.toBeNull();
  });
});
