// The smallest router that does: paths in the address bar, links that don't
// reload the page (so the app's state, and a document's draft, stay as
// in-app navigation leaves them), and Back and Forward.

import { h, type VNode } from "vue";

type Listener = (path: string) => void;
const listeners = new Set<Listener>();

export function currentPath(): string {
  return location.pathname;
}

export function navigate(to: string): void {
  history.pushState(null, "", to);
  for (const listener of listeners) listener(currentPath());
}

export function onRoute(listener: Listener): void {
  listeners.add(listener);
}

addEventListener("popstate", () => {
  for (const listener of listeners) listener(currentPath());
});

export function link(to: string, text: string): VNode {
  return h(
    "a",
    {
      href: to,
      onClick: (event: MouseEvent) => {
        event.preventDefault();
        navigate(to);
      },
    },
    text,
  );
}
