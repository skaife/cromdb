import { afterEach, describe, expect, it, vi } from "vitest";
import { h } from "vue";
import { CromForm, CromSelect, CromSessionBar, CromTextArea, CromTextField } from "../../src/components/index.js";
import type { FakeServer } from "../fake-server.js";
import { button, control, find, hasButton, show, settle, shownValue, taskServer, type, unmountShown } from "./helpers.js";

afterEach(() => {
  unmountShown();
  sessionStorage.clear();
  vi.useRealTimers();
});

const STATUSES = ["Open", "In progress", "Done"];

/** The task form, with its events as spies. */
function taskForm(props: Record<string, unknown> = {}, slots: Record<string, unknown> = {}) {
  const events = { saved: vi.fn(), cancelled: vi.fn(), deleted: vi.fn() };
  const render = () =>
    h(
      CromForm,
      { db: "db1", id: "t1", thing: "task", title: "/title", checkEvery: false, onSaved: events.saved, onCancelled: events.cancelled, onDeleted: events.deleted, ...props },
      {
        default: () => [
          h(CromTextField, { name: "/title", label: "Title" }),
          h(CromSelect, { name: "/status", label: "Status", options: STATUSES }),
          h(CromTextArea, { name: "/notes", label: "Notes" }),
        ],
        ...slots,
      },
    );
  return { render, events };
}

/** Someone saves the task on the server, as person. */
function savedBy(server: FakeServer, person: string, change: Record<string, unknown>): void {
  const stored = server.document("db1", "t1");
  if (stored === undefined) throw new Error("no t1");
  server.saveDocument(stored, { ...stored.content, ...change });
  stored.updatedBy = person;
}

/** Someone deletes documents on the server. */
function deleted(server: FakeServer, ...ids: string[]): void {
  server.databases.set("db1", (server.databases.get("db1") ?? []).filter((document) => !ids.includes(document.id)));
}

const banner = (root: HTMLElement) => find(root, ".crom-banner");
const posts = (server: FakeServer) => server.requests.filter((request) => request.method === "POST" && request.path === "/api/v0/databases/db1/documents");
const puts = (server: FakeServer) => server.requests.filter((request) => request.method === "PUT");

/** Edits the notes and saves, with something done on the server first. */
async function editAndSave(root: HTMLElement, meanwhile: () => void): Promise<void> {
  type(control<HTMLTextAreaElement>(root, "Notes"), "Get two cans.");
  await settle();
  meanwhile();
  button(root, "Save").click();
  await settle();
}

describe("CromForm: someone saved first", () => {
  it("names the person in an amber banner, moves the focus to it, and keeps Save off until a restore", async () => {
    const { root, server } = await show(taskForm({ mode: "edit" }).render, { server: taskServer() });
    await editAndSave(root, () => savedBy(server, "bob", { notes: "Bob has the color card.", due: "2027-01-05" }));
    const shown = banner(root);
    expect(shown.classList.contains("crom-banner--stale")).toBe(true);
    expect(shown.getAttribute("role")).toBe("status");
    expect(find(shown, ".crom-banner__title").textContent).toBe("Bob Baker saved this task first");
    expect(find(shown, ".crom-banner__text").textContent).toBe(
      "Bob Baker's version is in the form now. Each field you changed shows your value; restore what you want to keep, then save.",
    );
    expect(document.activeElement).toBe(find(shown, ".crom-banner__title"));
    expect(control<HTMLTextAreaElement>(root, "Notes").value).toBe("Bob has the color card.");
    expect(find(root, "[data-crom-field='/notes'] .crom-field__mine").textContent).toContain("Your value: Get two cans.");
    expect(button(root, "Save").disabled).toBe(true);

    button(find(root, "[data-crom-field='/notes']"), "Restore").click();
    await settle();
    expect(control<HTMLTextAreaElement>(root, "Notes").value).toBe("Get two cans.");
    expect(button(root, "Save").disabled).toBe(false);
  });

  it("enables Save after typing too, and Done reviewing ends it", async () => {
    const { root, server } = await show(taskForm({ mode: "edit" }).render, { server: taskServer() });
    await editAndSave(root, () => savedBy(server, "bob", { notes: "Bob has the color card." }));
    type(control(root, "Title"), "Paint the porch today");
    await settle();
    expect(button(root, "Save").disabled).toBe(false);
    button(banner(root), "Done reviewing").click();
    await settle();
    expect(root.querySelector(".crom-banner")).toBeNull();
    expect(root.querySelector(".crom-field__mine")).toBeNull();
    expect(control(root, "Title").value).toBe("Paint the porch today");
  });

  it("says someone else when the person isn't known, and another tab when it was the person", async () => {
    const unknown = await show(taskForm({ mode: "edit" }).render, { server: taskServer() });
    await editAndSave(unknown.root, () => savedBy(unknown.server, "carol", { notes: "Carol's" }));
    expect(find(banner(unknown.root), ".crom-banner__title").textContent).toBe("Someone else saved this task first");
    expect(find(banner(unknown.root), ".crom-banner__text").textContent).toMatch(/^The newer version is in the form now\./);
    unknown.unmount();
    sessionStorage.clear();

    const me = await show(taskForm({ mode: "edit" }).render, { server: taskServer() });
    await editAndSave(me.root, () => savedBy(me.server, "alice", { notes: "From my other tab" }));
    expect(find(banner(me.root), ".crom-banner__title").textContent).toBe("You saved this task in another tab or window first");
  });
});

describe("CromForm: someone already made the change", () => {
  it("writes nothing, says who in a status banner that isn't a warning, and goes to read mode as after a save", async () => {
    const { render, events } = taskForm({ mode: "edit" });
    const { root, server } = await show(render, { server: taskServer() });
    // Bob wrote the same notes, and changed the due date too.
    await editAndSave(root, () => savedBy(server, "bob", { notes: "Get two cans.", due: "2027-01-05" }));
    expect(puts(server)).toHaveLength(1);
    expect(server.document("db1", "t1")?.version).toBe("v2");
    const shown = banner(root);
    expect(shown.classList.contains("crom-banner--already-made")).toBe(true);
    expect(shown.classList.contains("crom-banner--stale")).toBe(false);
    expect(shown.getAttribute("role")).toBe("status");
    expect(find(shown, ".crom-banner__title").textContent).toBe("Bob Baker already made this change");
    expect(find(shown, ".crom-banner__text").textContent).toBe("Nothing needed saving. The task is shown as it is now.");
    expect(shown.querySelector("button")).toBeNull();
    expect(document.activeElement).toBe(find(shown, ".crom-banner__title"));
    expect(find(root, "form").classList.contains("crom-form--read")).toBe(true);
    expect(shownValue(root, "Notes")).toBe("Get two cans.");
    expect(events.saved).toHaveBeenCalledTimes(1);
    expect(events.saved.mock.calls[0]?.[0]).toMatchObject({ version: "v2", content: { due: "2027-01-05" } });
    expect(root.querySelector(".crom-field__mine")).toBeNull();

    // Going back to editing ends it.
    button(root, "Edit").click();
    await settle();
    expect(root.querySelector(".crom-banner")).toBeNull();
  });

  it("counts the changes, says someone else when the person isn't known, and another tab when it was the person", async () => {
    const two = await show(taskForm({ mode: "edit" }).render, { server: taskServer() });
    type(control(two.root, "Title"), "Paint the fence");
    await editAndSave(two.root, () => savedBy(two.server, "carol", { title: "Paint the fence", notes: "Get two cans." }));
    expect(find(banner(two.root), ".crom-banner__title").textContent).toBe("Someone else already made these changes");
    two.unmount();
    sessionStorage.clear();

    const me = await show(taskForm({ mode: "edit" }).render, { server: taskServer() });
    await editAndSave(me.root, () => savedBy(me.server, "alice", { notes: "Get two cans." }));
    expect(find(banner(me.root), ".crom-banner__title").textContent).toBe("You already made this change in another tab or window");
  });

  it("with afterSave stay, stays in edit mode until the person types", async () => {
    const { root, server } = await show(taskForm({ mode: "edit", afterSave: "stay" }).render, { server: taskServer() });
    await editAndSave(root, () => savedBy(server, "bob", { notes: "Get two cans." }));
    expect(find(root, "form").classList.contains("crom-form--edit")).toBe(true);
    expect(find(banner(root), ".crom-banner__title").textContent).toBe("Bob Baker already made this change");
    type(control(root, "Title"), "Paint the fence");
    await settle();
    expect(root.querySelector(".crom-banner")).toBeNull();
  });

  it("partly the same: someone saved first, asking only about the field that differs", async () => {
    const { root, server } = await show(taskForm({ mode: "edit" }).render, { server: taskServer() });
    type(control(root, "Title"), "Paint the fence");
    await editAndSave(root, () => savedBy(server, "bob", { title: "Paint the fence", notes: "Bob's notes" }));
    expect(banner(root).classList.contains("crom-banner--stale")).toBe(true);
    expect(root.querySelector("[data-crom-field='/title'] .crom-field__mine")).toBeNull();
    expect(find(root, "[data-crom-field='/notes'] .crom-field__mine").textContent).toContain("Your value: Get two cans.");
  });

  it("doesn't count what the access rule and derive work out", async () => {
    const render = () =>
      h(
        CromForm,
        { db: "db1", id: "t1", thing: "task", mode: "edit", checkEvery: false, access: () => ({ readers: ["alice", "bob"] }) },
        {
          default: () => [
            h(CromTextArea, { name: "/notes", label: "Notes" }),
            h(CromTextField, { name: "/summary", label: "Summary", derive: (content: Record<string, unknown>) => `${String(content["title"])}: ${String(content["notes"])}` }),
          ],
        },
      );
    const { root, server } = await show(render, { server: taskServer() });
    await editAndSave(root, () => {
      savedBy(server, "bob", { notes: "Get two cans.", summary: "something else" });
      server.document("db1", "t1")!.readers = ["bob"];
    });
    expect(puts(server)).toHaveLength(1);
    expect(find(banner(root), ".crom-banner__title").textContent).toBe("Bob Baker already made this change");
  });
});

describe("CromForm: the document went", () => {
  it("keeps the person's version under a red banner, and saves it as a new task", async () => {
    const { render, events } = taskForm({ mode: "edit" });
    const { root, server } = await show(render, { server: taskServer() });
    await editAndSave(root, () => deleted(server, "t1"));
    const shown = banner(root);
    expect(shown.classList.contains("crom-banner--gone")).toBe(true);
    expect(shown.getAttribute("role")).toBe("alert");
    expect(find(shown, ".crom-banner__title").textContent).toBe("This task was deleted");
    expect(find(shown, ".crom-banner__text").textContent).toBe(
      "It was deleted while you were editing, or you can no longer read it. Your version is below, so nothing you typed is lost.",
    );
    expect(document.activeElement).toBe(find(shown, ".crom-banner__title"));
    expect(control<HTMLTextAreaElement>(root, "Notes").value).toBe("Get two cans.");
    expect(hasButton(root, "Save")).toBe(false);
    expect(hasButton(root, "Discard")).toBe(true);

    button(root, "Save as a new task").click();
    await settle();
    expect(posts(server)).toHaveLength(1);
    expect(posts(server)[0]?.body).toMatchObject({ content: { title: "Paint the porch", notes: "Get two cans." } });
    expect(events.saved).toHaveBeenCalledTimes(1);
    expect(find(root, "form").classList.contains("crom-form--read")).toBe(true);
    expect(root.querySelector(".crom-banner")).toBeNull();
    expect(shownValue(root, "Notes")).toBe("Get two cans.");
  });

  it("offers no new task to a person who may not make documents", async () => {
    const { root, server } = await show(taskForm({ mode: "edit" }).render, { server: taskServer() });
    server.canCreate = false;
    await editAndSave(root, () => deleted(server, "t1"));
    expect(find(banner(root), ".crom-banner__text").textContent).toMatch(/You can't save it as a new task here\.$/);
    expect(hasButton(root, "Save as a new task")).toBe(false);
    expect(hasButton(root, "Discard")).toBe(true);
  });

  it("asks before Discard, then says it went, with nothing left to show", async () => {
    const { root, server } = await show(taskForm({ mode: "edit", allowDelete: true }).render, { server: taskServer() });
    await editAndSave(root, () => deleted(server, "t1"));
    button(root, "Discard").click();
    await settle();
    const dialog = find<HTMLDialogElement>(root, "dialog");
    expect(dialog.open).toBe(true);
    button(dialog, "Discard").click();
    await settle();
    expect(find(banner(root), ".crom-banner__text").textContent).toBe("It was deleted, or you can no longer read it.");
    expect(root.querySelector(".crom-form__fields")).toBeNull();
    expect(root.querySelector(".crom-action-bar")).toBeNull();
    expect(root.querySelector(".crom-form__meta")).toBeNull();
  });

  it("says so when a check finds it went while it was only being read", async () => {
    const { root, server } = await show(taskForm().render, { server: taskServer() });
    deleted(server, "t1");
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(find(banner(root), ".crom-banner__title").textContent).toBe("This task was deleted");
    expect(find(banner(root), ".crom-banner__text").textContent).toBe("It was deleted, or you can no longer read it.");
    expect(root.querySelector(".crom-form__fields")).toBeNull();
    expect(hasButton(root, "Edit")).toBe(false);
  });
});

describe("CromForm: the document and its parent went", () => {
  /** A task under a list, both deleted while the task is edited. */
  async function childGone(parentGone?: "ask" | "top-level" | "keep") {
    const server = taskServer({ parentId: "list1" });
    server.databases.get("db1")?.push({ id: "list1", version: "v1", content: { name: "Chores" }, createdAt: "2026-12-01T09:00:00.000Z" });
    const shown = await show(taskForm({ mode: "edit", ...(parentGone === undefined ? {} : { parentGone }) }).render, { server });
    await editAndSave(shown.root, () => deleted(server, "t1", "list1"));
    return shown;
  }

  it("asks by default: says the parent went too, and saves it on its own", async () => {
    const { root, server } = await childGone();
    button(root, "Save as a new task").click();
    await settle();
    expect(posts(server)[0]?.body).toMatchObject({ parentId: "list1" });
    expect(find(banner(root), ".crom-banner__text").textContent).toMatch(/The document it belonged to was deleted too, or you can no longer read it\.$/);
    button(root, "Save as a new task on its own").click();
    await settle();
    expect(posts(server)).toHaveLength(2);
    expect(posts(server)[1]?.body).not.toHaveProperty("parentId");
    expect(find(root, "form").classList.contains("crom-form--read")).toBe(true);
  });

  it("saves it on its own without asking with parent-gone top-level", async () => {
    const { root, server } = await childGone("top-level");
    button(root, "Save as a new task").click();
    await settle();
    expect(posts(server).map((post) => (post.body as { parentId?: string }).parentId)).toEqual(["list1", undefined]);
    expect(find(root, "form").classList.contains("crom-form--read")).toBe(true);
  });

  it("offers only Discard with parent-gone keep", async () => {
    const { root } = await childGone("keep");
    button(root, "Save as a new task").click();
    await settle();
    expect(find(banner(root), ".crom-banner__text").textContent).toMatch(/so it can't be saved as a new task\.$/);
    expect(hasButton(root, "Save as a new task")).toBe(false);
    expect(hasButton(root, "Save as a new task on its own")).toBe(false);
    expect(hasButton(root, "Discard")).toBe(true);
  });
});

describe("CromForm: the session ended", () => {
  it("says so in a blue banner, keeps the work, and turns Save off; the session bar says it too", async () => {
    const render = () => [h(CromSessionBar, { appName: "Tasks" }), taskForm({ mode: "edit" }).render()];
    const { root, server } = await show(render, { server: taskServer() });
    type(control(root, "Title"), "Paint the fence");
    await settle();
    server.person = null;
    button(root, "Save").click();
    await settle();
    const shown = banner(root);
    expect(shown.classList.contains("crom-banner--session")).toBe(true);
    expect(shown.getAttribute("role")).toBe("alert");
    expect(find(shown, ".crom-banner__title").textContent).toBe("Your session ended");
    expect(find(shown, ".crom-banner__text").textContent).toBe(
      "Sign in again to keep working. Your unsaved changes are kept in this tab and come back after you sign in.",
    );
    expect(hasButton(shown, "Sign in again")).toBe(true);
    expect(button(root, "Save").disabled).toBe(true);
    expect(control(root, "Title").value).toBe("Paint the fence");
    expect(find(root, ".crom-session-bar").textContent).toContain("Session ended");
  });

  it("says only to sign in again when there is nothing unsaved", async () => {
    const { root, server } = await show(taskForm().render, { server: taskServer() });
    server.person = null;
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(find(banner(root), ".crom-banner__text").textContent).toBe("Sign in again to keep working.");
  });
});

describe("CromForm: unsaved changes restored", () => {
  it("says the changes came back, in edit mode, and Discard changes asks, then throws them away", async () => {
    const server = taskServer();
    const first = await show(taskForm({ mode: "edit" }).render, { server });
    type(control(first.root, "Title"), "Paint the fence");
    await settle();
    first.unmount();

    const { render, events } = taskForm();
    const { root } = await show(render, { server });
    const shown = banner(root);
    expect(shown.classList.contains("crom-banner--restored")).toBe(true);
    expect(shown.getAttribute("role")).toBe("status");
    expect(find(shown, ".crom-banner__title").textContent).toBe("Unsaved changes restored");
    expect(find(shown, ".crom-banner__text").textContent).toBe("You were editing this task before the page reloaded. Your changes are back in the form.");
    expect(control(root, "Title").value).toBe("Paint the fence");
    expect(button(root, "Save").disabled).toBe(false);

    button(shown, "Discard changes").click();
    await settle();
    button(find(root, "dialog"), "Discard").click();
    await settle();
    expect(events.cancelled).toHaveBeenCalledTimes(1);
    expect(root.querySelector(".crom-banner")).toBeNull();
    expect(shownValue(root, "Title")).toBe("Paint the porch");
  });
});

describe("CromForm: in conflict", () => {
  function conflicted(): FakeServer {
    const server = taskServer();
    server.conflicts.set("t1", { version: "c1", versionIds: ["t1", "t1-other"] });
    return server;
  }

  it("says so, and with no link opens the resolver in a dialog: once resolved, the task is read again", async () => {
    const server = conflicted();
    server.conflicts.set("t1", { version: "c1", versionIds: ["t1", "t1-other"], versions: { "t1-other": { content: { title: "Paint the porch green" } } } });
    const { root } = await show(taskForm().render, { server });
    const shown = banner(root);
    expect(shown.classList.contains("crom-banner--conflict")).toBe(true);
    expect(shown.getAttribute("role")).toBe("status");
    expect(find(shown, ".crom-banner__title").textContent).toBe("This task is in conflict");
    expect(find(shown, ".crom-banner__text").textContent).toBe("You also changed this task on another server at the same time. That version isn't the one shown here.");
    expect(shown.querySelector("a")).toBeNull();
    const open = button(shown, "Resolve the conflict");
    expect(open.getAttribute("aria-haspopup")).toBe("dialog");
    open.click();
    await settle();
    // The dialog is in the body, outside the form: Enter in its fields can't submit the form.
    const dialog = find<HTMLDialogElement>(document.body, "dialog.crom-dialog--wide");
    expect(root.contains(dialog)).toBe(false);
    expect(dialog.open).toBe(true);
    expect(dialogName(dialog)).toBe("Resolve the conflict");
    button(dialog, "Keep version 2").click();
    await settle();
    button(find(dialog, "dialog"), "Keep version 2").click();
    await settle();
    expect(find(dialog, "[role=status]").textContent).toBe("The conflict is resolved.");
    button(dialog, "Close").click();
    await settle();
    expect(dialog.open).toBe(false);
    expect(root.querySelector(".crom-banner")).toBeNull();
    expect(shownValue(root, "Title")).toBe("Paint the porch green");
  });

  it("offers to see the versions, not resolve them, to someone who may not change the task", async () => {
    const server = conflicted();
    const task = server.document("db1", "t1");
    if (task !== undefined) task.access = { read: true, update: false, delete: false };
    const { root } = await show(taskForm().render, { server });
    expect(hasButton(banner(root), "Resolve the conflict")).toBe(false);
    button(banner(root), "See the versions").click();
    await settle();
    const dialog = find<HTMLDialogElement>(document.body, "dialog.crom-dialog--wide");
    expect(dialog.textContent).toContain("Only someone who may change this task can resolve it.");
    // The title says what it is, not what to do, and the dialog's name follows it.
    expect(find(dialog, ".crom-resolver__title").textContent).toBe("This task is in conflict");
    expect(dialogName(dialog)).toBe("This task is in conflict");
    expect(hasButton(dialog, "Keep version 1")).toBe(false);
    unmountShown();
    const linked = await show(taskForm({ conflictLink: (id: string) => `/conflicts/${id}` }).render, { server });
    expect(find<HTMLAnchorElement>(banner(linked.root), "a").textContent).toBe("See the versions");
  });

  it("links to where it is resolved, by conflict-link or the conflict slot", async () => {
    const linked = await show(taskForm({ conflictLink: (id: string) => `/conflicts/${id}` }).render, { server: conflicted() });
    const link = find<HTMLAnchorElement>(banner(linked.root), "a");
    expect(link.textContent).toBe("Resolve the conflict");
    expect(link.getAttribute("href")).toBe("/conflicts/t1");
    expect(find(banner(linked.root), ".crom-banner__text").textContent).toBe("You also changed this task on another server at the same time. That version isn't the one shown here.");

    const slotted = await show(taskForm({}, { conflict: ({ id }: { id: string }) => h("a", { href: `#/resolve/${id}` }, "Choose a version") }).render, { server: conflicted() });
    expect(find<HTMLAnchorElement>(banner(slotted.root), "a").getAttribute("href")).toBe("#/resolve/t1");
  });
});

describe("CromForm: who made the versions of a conflict that aren't shown", () => {
  const GENERAL = "Different versions of it were saved on different servers at the same time.";
  type Others = Record<string, { updatedBy: string; deleted?: boolean }>;

  /** What the banner says to me (who made none, or some) when these are the versions besides the one shown. */
  async function said(others: Others, me = "alice", people: Record<string, string | null> = { bob: "Bob Baker", carol: "Carol Chen" }) {
    const server = taskServer();
    server.person = { personId: me, displayName: me };
    server.people = new Map(Object.entries({ alice: "Alice", ...people }));
    server.conflicts.set("t1", { version: "c1", versionIds: ["t1", ...Object.keys(others)], versions: others });
    const { root } = await show(taskForm().render, { server });
    const text = find(banner(root), ".crom-banner__text").textContent;
    unmountShown();
    return text;
  }

  it("is right for each person: the one whose version is shown, the one whose isn't, and someone else", async () => {
    const bobs = { x: { updatedBy: "bob" } };
    expect(await said(bobs, "alice")).toBe("Bob Baker changed this task on another server at the same time.");
    expect(await said(bobs, "carol")).toBe("Bob Baker changed this task on another server at the same time.");
    expect(await said(bobs, "bob")).toBe("You also changed this task on another server at the same time. That version isn't the one shown here.");
  });

  it("says a deletion as one, and someone with no known name as someone else", async () => {
    expect(await said({ x: { updatedBy: "bob", deleted: true } })).toBe("Bob Baker deleted this task on another server at the same time.");
    expect(await said({ x: { updatedBy: "alice", deleted: true } })).toBe("You deleted this task on another server at the same time.");
    expect(await said({ x: { updatedBy: "zoe" } })).toBe("Someone else changed this task on another server at the same time.");
    expect(await said({ x: { updatedBy: "zoe", deleted: true } })).toBe("Someone else deleted this task on another server at the same time.");
    expect(await said({ x: { updatedBy: "bob" } }, "alice", { bob: null })).toBe("Someone else changed this task on another server at the same time.");
  });

  it("names several people, or counts the versions when one has no name or one is a deletion", async () => {
    expect(await said({ x: { updatedBy: "bob" }, y: { updatedBy: "carol" } })).toBe("Bob Baker and Carol Chen changed this task on other servers at the same time.");
    expect(await said({ x: { updatedBy: "bob" }, y: { updatedBy: "alice" } })).toBe("You and Bob Baker also changed this task on other servers at the same time.");
    expect(await said({ x: { updatedBy: "bob" }, y: { updatedBy: "bob" } })).toBe("Bob Baker changed this task on another server at the same time.");
    expect(await said({ x: { updatedBy: "bob" }, y: { updatedBy: "zoe" } })).toBe("2 other versions of this task were saved on other servers at the same time.");
    expect(await said({ x: { updatedBy: "bob" }, y: { updatedBy: "carol", deleted: true } })).toBe("2 other versions of this task were saved on other servers at the same time.");
  });

  it("hints at nothing when the person can read no other version, and keeps the general text when they can't be read", async () => {
    expect(await said({})).toBe(GENERAL);
    const server = taskServer();
    server.conflicts.set("t1", { version: "c1", versionIds: ["t1", "x"], versions: { x: { updatedBy: "bob" } } });
    server.interruptions.push({ status: 500, json: { error: { code: "INTERNAL", message: "no" } }, path: "/api/v0/databases/db1/documents/t1/conflict" });
    const { root } = await show(taskForm().render, { server });
    expect(find(banner(root), ".crom-banner__text").textContent).toBe(GENERAL);
  });

  it("keeps the general text until the names are here, and asks nothing for a task that isn't in conflict", async () => {
    const server = taskServer();
    const { root } = await show(taskForm().render, { server });
    const asked = () => server.to("/api/v0/databases/db1/documents/t1/conflict").length;
    expect(root.querySelector(".crom-banner")).toBeNull();
    expect(asked()).toBe(0);
    unmountShown();

    server.conflicts.set("t1", { version: "c1", versionIds: ["t1", "x"], versions: { x: { updatedBy: "bob" } } });
    const shown = await show(taskForm().render, { server });
    expect(find(banner(shown.root), ".crom-banner__text").textContent).toBe("Bob Baker changed this task on another server at the same time.");
    expect(asked()).toBe(1);
    unmountShown();

    // The cards' answer waits: no "Someone else" meanwhile.
    let go = () => {};
    const slow = taskServer();
    slow.conflicts.set("t1", { version: "c1", versionIds: ["t1", "x"], versions: { x: { updatedBy: "carol" } } });
    slow.people.set("carol", "Carol Chen");
    const real = slow.fetch;
    const held = new Promise<void>((resolve) => (go = resolve));
    const holding = Object.assign(Object.create(slow) as FakeServer, { fetch: async (input: RequestInfo | URL, init?: RequestInit) => (String(input).includes("carol") ? held.then(() => real(input, init)) : real(input, init)) });
    const waiting = await show(taskForm().render, { server: holding });
    expect(find(banner(waiting.root), ".crom-banner__text").textContent).toBe(GENERAL);
    go();
    await settle();
    expect(find(banner(waiting.root), ".crom-banner__text").textContent).toBe("Carol Chen changed this task on another server at the same time.");
  });
});

/** A dialog's accessible name: the text of what aria-labelledby names, or its aria-label. */
function dialogName(dialog: HTMLElement): string | null {
  const id = dialog.getAttribute("aria-labelledby");
  if (id === null) return dialog.getAttribute("aria-label");
  return document.getElementById(id)?.textContent ?? null;
}

describe("CromForm: Delete", () => {
  it("is refused when someone saved meanwhile: says so, and shows the newer version", async () => {
    const { render, events } = taskForm({ allowDelete: true });
    const { root, server } = await show(render, { server: taskServer() });
    savedBy(server, "bob", { title: "Paint the porch blue" });
    button(root, "Delete").click();
    await settle();
    button(find(root, "dialog"), "Delete").click();
    await settle();
    expect(events.deleted).not.toHaveBeenCalled();
    expect(server.document("db1", "t1")).toBeDefined();
    const shown = find(root, "[role=alert]");
    expect(find(shown, ".crom-banner__title").textContent).toBe("This task wasn't deleted");
    expect(find(shown, ".crom-banner__text").textContent).toBe(
      "Someone saved it after you opened it. The newer version is shown now; delete it again if you still want to.",
    );
    expect(shownValue(root, "Title")).toBe("Paint the porch blue");
  });

  it("says why the server refused it", async () => {
    const { root, server } = await show(taskForm({ allowDelete: true }).render, { server: taskServer() });
    server.interruptions.push({ status: 403, json: { error: { code: "ACCESS_DENIED", message: "Principal p-1 may not delete t1." } }, path: "/api/v0/databases/db1/documents/t1" });
    button(root, "Delete").click();
    await settle();
    button(find(root, "dialog"), "Delete").click();
    await settle();
    expect(find(root, "[role=alert] .crom-banner__text").textContent).toBe("You may not delete this task.");
  });
});

describe("save-on-change", () => {
  /** The task in read mode, Status saving on change. */
  function quickForm(props: Record<string, unknown> = {}) {
    const events = { saved: vi.fn() };
    const render = () =>
      h(
        CromForm,
        { db: "db1", id: "t1", thing: "task", checkEvery: false, onSaved: events.saved, ...props },
        {
          default: () => [
            h(CromTextField, { name: "/title", label: "Title" }),
            h(CromSelect, { name: "/status", label: "Status", options: STATUSES, saveOnChange: true, hint: "Saves as soon as you choose" }),
            h(CromTextArea, { name: "/notes", label: "Notes", saveOnChange: true }),
          ],
        },
      );
    return { render, events };
  }

  it("is a control in read mode, and saves that field alone at once", async () => {
    const { render, events } = quickForm();
    const { root, server } = await show(render, { server: taskServer() });
    expect(find(root, "form").classList.contains("crom-form--read")).toBe(true);
    expect(shownValue(root, "Title")).toBe("Paint the porch");
    const status = control<HTMLSelectElement>(root, "Status");
    expect(status.selectedOptions[0]?.textContent).toBe("In progress");
    type(status, "2");
    await settle();
    expect(puts(server)).toHaveLength(1);
    expect(puts(server)[0]?.ifMatch).toBe("v1");
    expect(puts(server)[0]?.body).toMatchObject({ content: { title: "Paint the porch", status: "Done", notes: "Buy paint.\nCheck the color card first." } });
    expect(events.saved).toHaveBeenCalledTimes(1);
    expect(control<HTMLSelectElement>(root, "Status").selectedOptions[0]?.textContent).toBe("Done");
    expect(find(root, "form").classList.contains("crom-form--read")).toBe(true);
    expect(find(root, "[data-crom-field='/status']").classList.contains("crom-field--saves-on-change")).toBe(true);
  });

  it("merges nothing after someone saved first: shows the current value, and a note says the change wasn't saved", async () => {
    const { root, server } = await show(quickForm().render, { server: taskServer() });
    savedBy(server, "bob", { status: "Open", title: "Paint the porch blue" });
    const status = control<HTMLSelectElement>(root, "Status");
    type(status, "2");
    await settle();
    expect(puts(server)).toHaveLength(1);
    expect(server.document("db1", "t1")?.content["status"]).toBe("Open");
    expect(control<HTMLSelectElement>(root, "Status").selectedOptions[0]?.textContent).toBe("Open");
    expect(shownValue(root, "Title")).toBe("Paint the porch blue");
    const note = find(root, "[data-crom-field='/status'] .crom-field__note");
    expect(note.getAttribute("role")).toBe("status");
    expect(note.textContent).toBe("This changed while you were looking at it, so your change wasn't saved. Check it and change it again if you still want to.");
    expect(control(root, "Status").getAttribute("aria-describedby")?.split(" ")).toContain(note.id);
    expect(root.querySelector(".crom-banner")).toBeNull();

    // Changed again, over the version it now shows: saved, and the note goes.
    type(control<HTMLSelectElement>(root, "Status"), "2");
    await settle();
    expect(server.document("db1", "t1")?.content["status"]).toBe("Done");
    expect(find(root, "[data-crom-field='/status'] .crom-field__note").textContent).toBe("");
  });

  it("says who already made the change, as news rather than a warning, when they chose the same", async () => {
    const { render, events } = quickForm();
    const { root, server } = await show(render, { server: taskServer() });
    savedBy(server, "bob", { status: "Done", title: "Paint the porch blue" });
    type(control<HTMLSelectElement>(root, "Status"), "2");
    await settle();
    expect(puts(server)).toHaveLength(1);
    expect(server.document("db1", "t1")?.version).toBe("v2");
    expect(control<HTMLSelectElement>(root, "Status").selectedOptions[0]?.textContent).toBe("Done");
    expect(shownValue(root, "Title")).toBe("Paint the porch blue");
    const note = find(root, "[data-crom-field='/status'] .crom-field__note");
    expect(note.getAttribute("role")).toBe("status");
    expect(note.classList.contains("crom-field__note--already-made")).toBe(true);
    expect(note.textContent).toBe("Bob Baker already made this change.");
    expect(root.querySelector(".crom-banner")).toBeNull();
    expect(events.saved).toHaveBeenCalledTimes(1);

    // Changed again: saved, and the note goes.
    type(control<HTMLSelectElement>(root, "Status"), "0");
    await settle();
    expect(server.document("db1", "t1")?.content["status"]).toBe("Open");
    expect(note.textContent).toBe("");
    expect(find(root, "[data-crom-field='/status'] .crom-field__note").classList.contains("crom-field__note--already-made")).toBe(false);
  });

  it("is refused while the document has unsaved changes (another form editing it)", async () => {
    const editing = () =>
      h(CromForm, { db: "db1", id: "t1", mode: "edit", checkEvery: false }, { default: () => [h(CromTextField, { name: "/title", label: "Title" })] });
    const { root, server } = await show(() => [editing(), quickForm().render()], { server: taskServer() });
    type(control(root, "Title"), "Paint the fence");
    await settle();
    type(control<HTMLSelectElement>(root, "Status"), "2");
    await settle();
    expect(puts(server)).toHaveLength(0);
    expect(find(root, "[data-crom-field='/status'] .crom-field__note").textContent).toBe("This can't be saved on its own while the task has unsaved changes.");
    expect(control<HTMLSelectElement>(root, "Status").selectedOptions[0]?.textContent).toBe("In progress");
  });

  it("saves a text field when the person is done with it, not on each key", async () => {
    const { root, server } = await show(quickForm().render, { server: taskServer() });
    const notes = control<HTMLTextAreaElement>(root, "Notes");
    type(notes, "Get two");
    type(notes, "Get two cans.");
    await settle();
    expect(puts(server)).toHaveLength(0);
    notes.dispatchEvent(new Event("change"));
    await settle();
    expect(puts(server)).toHaveLength(1);
    expect(server.document("db1", "t1")?.content["notes"]).toBe("Get two cans.");
  });

  it("is read only for a person who may not change the document", async () => {
    const { root, server } = await show(quickForm().render, { server: taskServer({ access: { read: true, update: false, delete: false } }) });
    expect(shownValue(root, "Status")).toBe("In progress");
    expect(root.querySelector("select")).toBeNull();
    expect(puts(server)).toHaveLength(0);
  });

  it("is part of the draft in edit mode, like any field", async () => {
    const { root, server } = await show(quickForm({ mode: "edit" }).render, { server: taskServer() });
    type(control<HTMLSelectElement>(root, "Status"), "2");
    await settle();
    expect(puts(server)).toHaveLength(0);
    expect(button(root, "Save").disabled).toBe(false);
    expect(root.querySelector(".crom-field__note")).toBeNull();
  });
});

describe("CromForm: the banner slot", () => {
  it("replaces the banner, with the state, the built-in words, and the actions", async () => {
    const seen: { state: string | null; title: string; text: string }[] = [];
    const bannerSlot = (props: { state: string | null; title: string; text: string; actions: { dismiss: () => void } }) => {
      seen.push({ state: props.state, title: props.title, text: props.text });
      return props.state === "stale" ? h("div", { class: "mine" }, [props.title, h("button", { type: "button", onClick: () => props.actions.dismiss() }, "Got it")]) : null;
    };
    const { root, server } = await show(taskForm({ mode: "edit" }, { banner: bannerSlot }).render, { server: taskServer() });
    await editAndSave(root, () => savedBy(server, "bob", { notes: "Bob has the color card." }));
    expect(root.querySelector(".crom-banner")).toBeNull();
    expect(find(root, ".mine").textContent).toContain("Bob Baker saved this task first");
    expect(seen.at(-1)).toMatchObject({ state: "stale", title: "Bob Baker saved this task first" });
    button(root, "Got it").click();
    await settle();
    expect(root.querySelector(".mine")).toBeNull();
    expect(root.querySelector(".crom-field__mine")).toBeNull();
  });
});
