// The components' test app: the Task form of the wireframes, on
// @cromdb/vue/components with the Clean theme. Never published.
//
// Routes: /DB/ID shows a task, /DB/new makes one; /DB/ID?fields shows a
// form with every field type; /group/DB/TASK/NOTES edits a task and its
// notes together. ?rtl lays the page out right to left.

import { createApp } from "vue";
import { createCromDB } from "@cromdb/vue";
import "@cromdb/vue/components/base.css";
import "@cromdb/vue/components/themes/clean.css";
import "./page.css";
import App from "./App.vue";

if (new URLSearchParams(location.search).has("rtl")) document.documentElement.dir = "rtl";

createApp(App).use(createCromDB({ locale: "en-US" })).mount("#app");
