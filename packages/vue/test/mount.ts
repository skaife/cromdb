// Runs composables the way an app does: in components' setup, in an app that
// used the plugin, against a FakeServer.

import { vi } from "vitest";
import { createApp, defineComponent, h, nextTick, ref, type Ref } from "vue";
import { createCromDB, type CromDBOptions } from "../src/index.js";
import { FakeServer } from "./fake-server.js";

export interface Mounted<T> {
  /** What each composable returned, in order. */
  readonly results: T[];
  readonly server: FakeServer;
  /** Which children are shown: set one false to unmount it (its scope ends). */
  readonly shown: Ref<boolean[]>;
  /** Ends the app: every component's scope, and the shared state. */
  unmount(): void;
}

/** Every app started and not yet ended. */
const running = new Set<{ unmount: () => void }>();

/**
 * Ends every app a test started. Call it after each test: an app left
 * running keeps its timers and page listeners, and its drafts in the tab's
 * storage, which would reach the next test.
 */
export function unmountAll(): void {
  for (const app of [...running]) app.unmount();
}

/** One app with a child component per composable, so they share the app's state. */
export function mountAll<T>(composables: (() => T)[], options: { server?: FakeServer; plugin?: Omit<CromDBOptions, "fetch" | "baseUrl"> } = {}): Mounted<T> {
  const server = options.server ?? new FakeServer();
  const results: T[] = [];
  const shown = ref(composables.map(() => true));
  const children = composables.map((composable, index) =>
    defineComponent({
      setup() {
        results[index] = composable();
        return () => null;
      },
    }),
  );
  const app = createApp(
    defineComponent({
      setup() {
        return () => children.map((child, index) => (shown.value[index] === true ? h(child, { key: index }) : null));
      },
    }),
  );
  app.use(createCromDB({ baseUrl: "https://cromdb.example", fetch: server.fetch, ...options.plugin }));
  app.mount(document.createElement("div"));
  const ending = {
    unmount() {
      if (!running.delete(ending)) return;
      app.unmount();
    },
  };
  running.add(ending);
  return { results, server, shown, unmount: ending.unmount };
}

/** One app, one component running composable. */
export function mount<T>(composable: () => T, options: { server?: FakeServer; plugin?: Omit<CromDBOptions, "fetch" | "baseUrl"> } = {}): Mounted<T> & { readonly result: T } {
  const mounted = mountAll([composable], options);
  return { ...mounted, result: mounted.results[0] as T };
}

/** Lets every pending answer arrive and Vue update, with real or fake timers. */
export async function settle(): Promise<void> {
  for (let round = 0; round < 10; round++) {
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
    else await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
  }
}
