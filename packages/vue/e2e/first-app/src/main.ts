import { createApp } from "vue";
import { createCromDB } from "@cromdb/vue";
import App from "./App.vue";

createApp(App)
  .use(createCromDB({ baseUrl: "http://localhost:8080" }))
  .mount("#app");
