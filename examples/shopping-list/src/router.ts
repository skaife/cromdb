// The app's pages, by address, with no router package: a link inside the
// app changes the address and the page without loading it again, and Back
// and Forward work.
//
//   /              the first list
//   /lists/ID      a list
//   /items/ID      an item, to edit
//   /new-list      a new list

import { computed, readonly, ref } from "vue";

export type Route = { page: "lists"; listId: string | null } | { page: "item"; itemId: string } | { page: "new-list" } | { page: "missing" };

const path = ref(location.pathname);
addEventListener("popstate", () => {
  path.value = location.pathname;
});

export function routeOf(address: string): Route {
  const parts = address.split("/").filter((part) => part !== "").map(decodeURIComponent);
  if (parts.length === 0) return { page: "lists", listId: null };
  if (parts.length === 2 && parts[0] === "lists") return { page: "lists", listId: parts[1] ?? null };
  if (parts.length === 2 && parts[0] === "items" && parts[1] !== undefined) return { page: "item", itemId: parts[1] };
  if (parts.length === 1 && parts[0] === "new-list") return { page: "new-list" };
  return { page: "missing" };
}

export const route = computed(() => routeOf(path.value));
export const currentPath = readonly(path);

/** Goes to a page of the app. */
export function go(to: string): void {
  if (to === path.value) return;
  history.pushState(null, "", to);
  path.value = to;
  scrollTo(0, 0);
}

export const listPath = (id: string) => `/lists/${encodeURIComponent(id)}`;
export const itemPath = (id: string) => `/items/${encodeURIComponent(id)}`;
