// The plugin: app.use(createCromDB()) makes one client for the app and keeps
// what the composables share (the session, people's names). The composables
// find it themselves through provide/inject.

import { createClient, type CromDBClient } from "@cromdb/client";
import { effectScope, hasInjectionContext, inject, type App, type EffectScope, type InjectionKey, type Plugin } from "vue";

export interface CromDBOptions {
  /** Where the server is. Default: the page's own origin. On another origin, the server must list the page's origin in allowedOrigins. */
  readonly baseUrl?: string;
  /** Milliseconds to keep trying a call the server answers with a temporary 503. Default 30 000. */
  readonly retryFor?: number;
  /** Keep unsaved work in the tab's storage (sessionStorage), so a refresh or a new sign-in loses nothing. Default true. */
  readonly drafts?: boolean;
  /** The fetch to use, for tests. Default: the global one. */
  readonly fetch?: typeof fetch;
}

/** What the plugin keeps for the app. Not for apps to use: the composables reach it. */
export interface CromDBContext {
  readonly client: CromDBClient;
  readonly drafts: boolean;
  /** The server's address, as drafts are keyed by it. */
  readonly server: string;
  /** Where shared state lives: it outlasts any one component, and stops with the app. */
  readonly scope: EffectScope;
  /** Shared state, made the first time a composable asks for it. */
  readonly shared: Map<string, unknown>;
}

export const CROMDB_KEY: InjectionKey<CromDBContext> = Symbol("cromdb");

export function createCromDB(options: CromDBOptions = {}): Plugin & { readonly client: CromDBClient } {
  const client = createClient({
    ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
    ...(options.retryFor === undefined ? {} : { retryFor: options.retryFor }),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
  return {
    client,
    install(app: App) {
      const server = (options.baseUrl ?? globalThis.location?.origin ?? "").replace(/\/+$/, "");
      const context: CromDBContext = { client, drafts: options.drafts ?? true, server, scope: effectScope(true), shared: new Map() };
      app.provide(CROMDB_KEY, context);
      app.onUnmount(() => context.scope.stop());
    },
  };
}

/** The app's CromDB state. Throws outside a component's setup, or when the app hasn't used the plugin. */
export function useCromDBContext(): CromDBContext {
  const context = hasInjectionContext() ? inject(CROMDB_KEY, null) : null;
  if (context === null) {
    throw new Error("CromDB isn't set up here: call app.use(createCromDB()) first, and use CromDB composables in a component's setup");
  }
  return context;
}

/** The app's client, for anything the composables don't cover. */
export function useCromDBClient(): CromDBClient {
  return useCromDBContext().client;
}

/** The state shared under name, made once per app, in the app's own scope. */
export function sharedState<T>(context: CromDBContext, name: string, make: () => T): T {
  if (context.shared.has(name)) return context.shared.get(name) as T;
  const state = context.scope.run(make) as T;
  context.shared.set(name, state);
  return state;
}
