// The components' test app: the Task form of the wireframes, on
// @cromdb/vue/components with the Clean theme. Never published.
//
// Routes: /DB/ID shows a task, /DB/new makes one; /DB/ID?fields shows a
// form with every field type; /group/DB/TASK/NOTES edits a task and its
// notes together; /DB/ID?items adds the task's items (a children list);
// /shop/DB is the shopping list; /paged/DB the tasks a page at a time;
// /table/DB the tasks as a table; /resolve/DB/ID a task's conflict.
// ?rtl lays the page out right to left; ?theme=compact or
// ?theme=high-contrast uses that theme; ?starter styles the page with
// starter-page.css in place of the app's own page.css.

import { createApp } from "vue";
import { createCromDB } from "@cromdb/vue";
import "@cromdb/vue/components/base.css";
import App from "./App.vue";

const query = new URLSearchParams(location.search);
if (query.has("rtl")) document.documentElement.dir = "rtl";

const theme = query.get("theme");
if (theme === "compact") await import("@cromdb/vue/components/themes/compact.css");
else if (theme === "high-contrast") await import("@cromdb/vue/components/themes/high-contrast.css");
else await import("@cromdb/vue/components/themes/clean.css");
if (query.has("starter")) await import("@cromdb/vue/components/starter-page.css");
else await import("./page.css");

createApp(App).use(createCromDB({ locale: "en-US" })).mount("#app");
