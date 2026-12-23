// Mounts components the way an app does: in an app that used the plugin,
// against a FakeServer, in the page (so focus and dialogs work).

import { createApp, defineComponent, h, type VNode } from "vue";
import { createCromDB, type CromDBOptions } from "@cromdb/vue";
import { FakeServer } from "../fake-server.js";
import { settle } from "../mount.js";

export { settle };

export interface Shown {
  readonly root: HTMLElement;
  readonly server: FakeServer;
  unmount(): void;
}

const running = new Set<() => void>();

/** Ends every app a test showed. Call it after each test. */
export function unmountShown(): void {
  for (const unmount of [...running]) unmount();
}

/** Shows what render draws, in an app with the plugin, and lets it load. */
export async function show(render: () => VNode | VNode[], options: { server?: FakeServer; plugin?: Omit<CromDBOptions, "fetch" | "baseUrl"> } = {}): Promise<Shown> {
  const server = options.server ?? new FakeServer();
  const root = document.createElement("div");
  document.body.append(root);
  const app = createApp(defineComponent({ setup: () => render }));
  app.use(createCromDB({ baseUrl: "https://cromdb.example", fetch: server.fetch, locale: "en-US", ...options.plugin }));
  app.mount(root);
  const unmount = () => {
    if (!running.delete(unmount)) return;
    app.unmount();
    root.remove();
  };
  running.add(unmount);
  await settle();
  return { root, server, unmount };
}

/** The element for selector; throws when there is none. */
export function find<E extends Element = HTMLElement>(root: ParentNode, selector: string): E {
  const element = root.querySelector<E>(selector);
  if (element === null) throw new Error(`nothing matches ${selector}`);
  return element;
}

/** The button with this text; throws when there is none. */
export function button(root: ParentNode, text: string): HTMLButtonElement {
  const found = [...root.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === text);
  if (found === undefined) throw new Error(`no button "${text}"`);
  return found;
}

/** Whether there is a button with this text. */
export function hasButton(root: ParentNode, text: string): boolean {
  return [...root.querySelectorAll("button")].some((candidate) => candidate.textContent?.trim() === text);
}

/** Types into a control, as a person does. */
export function type(control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  control.value = value;
  control.dispatchEvent(new Event(control instanceof HTMLSelectElement ? "change" : "input"));
}

/** The control a label names. */
export function control<E extends HTMLElement = HTMLInputElement>(root: ParentNode, label: string): E {
  const found = [...root.querySelectorAll("label")].find((candidate) => candidate.firstChild?.textContent?.trim() === label);
  if (found === undefined) throw new Error(`no label "${label}"`);
  const element = document.getElementById(found.htmlFor);
  if (element === null) throw new Error(`label "${label}" names no control`);
  return element as E;
}

/** The read-mode value under a label. */
export function shownValue(root: ParentNode, label: string): string {
  const term = [...root.querySelectorAll("dt")].find((candidate) => candidate.textContent?.trim() === label);
  if (term === undefined) throw new Error(`no field "${label}" in read mode`);
  return term.nextElementSibling?.textContent?.trim() ?? "";
}

/** One document in db1, with the task's fields. */
export function taskServer(more: Partial<import("../fake-server.js").FakeDocument> = {}): FakeServer {
  const server = new FakeServer();
  server.people.set("bob", "Bob Baker");
  server.databases.set("db1", [
    {
      id: "t1",
      version: "v1",
      content: { title: "Paint the porch", due: "2026-12-30", status: "In progress", notes: "Buy paint.\nCheck the color card first." },
      createdAt: "2026-12-01T10:00:00.000Z",
      ...more,
    },
  ]);
  return server;
}
