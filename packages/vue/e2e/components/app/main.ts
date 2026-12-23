// The components' test app: the Task form of the wireframes, on
// @cromdb/vue/components with the Clean theme. Never published.
//
// Routes: /DB/ID shows a task, /DB/new makes one.

import { createApp } from "vue";
import { createCromDB } from "@cromdb/vue";
import "@cromdb/vue/components/base.css";
import "@cromdb/vue/components/themes/clean.css";
import "./page.css";
import App from "./App.vue";

createApp(App).use(createCromDB({ locale: "en-US" })).mount("#app");
