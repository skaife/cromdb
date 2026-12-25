// Family Shopping: one shopping list or more, shared by everyone who may
// open the "Shopping" database. Built on @cromdb/vue's components with the
// Clean theme and the starter page styles.

import { createApp } from "vue";
import { createCromDB } from "@cromdb/vue";
import "@cromdb/vue/components/base.css";
import "@cromdb/vue/components/themes/clean.css";
import "@cromdb/vue/components/starter-page.css";
import "./app.css";
import App from "./App.vue";

// The server's address, when the app isn't served from it (see vite.config.ts).
const baseUrl = import.meta.env.VITE_CROMDB_SERVER;

createApp(App)
  .use(createCromDB(baseUrl === undefined || baseUrl === "" ? {} : { baseUrl }))
  .mount("#app");
