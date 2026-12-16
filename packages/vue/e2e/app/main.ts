// The test app: a small address book on @cromdb/vue, for the browser tests
// (../*.spec.ts). Never published. Plain render functions, so the package's
// own TypeScript check covers it with nothing more to install.
//
// Routes: / (the databases), /:db (its addresses), /:db/doc/:id (one, to
// edit), /:db/new (a new one; ?parent=ID puts it under another). ?checkEvery=N
// on any page sets how often an open address is checked for changes made
// elsewhere, in seconds.
//
// The server is the page's own origin, or another address when the test
// serves one in window.cromdbServer (../vite.config.ts).

import { createApp, defineComponent, h, ref, type VNode } from "vue";
import { createCromDB, useSession } from "@cromdb/vue";
import { AddressPage, DatabasesPage, ListPage, NewAddressPage } from "./pages.js";
import { currentPath, link, onRoute } from "./router.js";

const App = defineComponent({
  setup() {
    const { person, signedIn, sessionEnded, crossSite, loading, login, logout } = useSession();
    const path = ref(currentPath());
    onRoute((to) => (path.value = to));

    const header = (): VNode =>
      h("header", [
        h("nav", { "aria-label": "Main" }, [link("/", "Databases")]),
        crossSite.value
          ? h("p", { role: "alert" }, "This app can't use CromDB from where it is served.")
          : sessionEnded.value
            ? h("div", { role: "alert" }, [
                h("p", "Your session ended. Sign in again to carry on: your changes are kept."),
                h("button", { type: "button", onClick: () => login() }, "Sign in again"),
              ])
            : signedIn.value
              ? h("p", [
                  `Signed in as ${person.value?.displayName ?? person.value?.email ?? ""} `,
                  h("button", { type: "button", onClick: () => logout() }, "Sign out"),
                  " ",
                  h("button", { type: "button", onClick: () => logout(currentPath()) }, "Sign out and come back"),
                ])
              : loading.value
                ? h("p", "Checking who is signed in")
                : h("button", { type: "button", onClick: () => login() }, "Sign in"),
      ]);

    const page = (): VNode => {
      const parts = path.value.split("/").filter((part) => part !== "").map(decodeURIComponent);
      const [db, kind, id] = parts;
      // Each page is keyed by its path, so a new address gets new composables.
      if (db === undefined) return h(DatabasesPage, { key: path.value });
      if (kind === undefined) return h(ListPage, { key: path.value, db });
      if (kind === "new") return h(NewAddressPage, { key: path.value, db });
      if (kind === "doc" && id !== undefined) return h(AddressPage, { key: path.value, db, id });
      return h("p", "There is no such page.");
    };

    return () => h("div", [header(), h("main", [signedIn.value || sessionEnded.value ? page() : h("p", "Sign in to see the addresses.")])]);
  },
});

const server = (window as { cromdbServer?: string | null }).cromdbServer;
createApp(App)
  .use(createCromDB(typeof server === "string" ? { baseUrl: server } : {}))
  .mount("#app");
