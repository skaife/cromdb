<script setup lang="ts">
// The app's name and who is signed in, with Sign in and Sign out. When the
// session has ended: "Session ended" and Sign in again. When the app is on
// a site the server can't serve: a note, and no sign in, which can't help.

import { computed } from "vue";
import { useSession } from "@cromdb/vue";
import { useTexts } from "./context.js";
import type { TextsProp } from "./texts.js";

const props = defineProps<{
  appName?: string;
  /** Where Sign out leaves the browser. Default: the server's choice (its home page, or this page for an app on another address). */
  signOutTo?: string;
  texts?: TextsProp;
}>();

defineSlots<{
  /** The app's name, or a logo. Default: appName. */
  brand?(): unknown;
  /** More, between the name and the session: links, a menu. */
  extra?(): unknown;
}>();

const { texts } = useTexts(() => props.texts);
const { person, signedIn, sessionEnded, crossSite, loading, login, logout } = useSession();
const name = computed(() => person.value?.displayName ?? person.value?.email ?? "");
</script>

<template>
  <div class="crom-session-bar">
    <span class="crom-session-bar__brand"><slot name="brand">{{ appName }}</slot></span>
    <span class="crom-session-bar__extra"><slot name="extra" /></span>
    <span class="crom-session-bar__session" aria-live="polite">
      <span v-if="crossSite" class="crom-session-bar__problem">{{ texts("session.crossSite") }}</span>
      <template v-else-if="sessionEnded">
        <span class="crom-session-bar__ended">{{ texts("session.ended") }}</span>
        <button type="button" class="crom-link-button" @click="login()">{{ texts("session.signInAgain") }}</button>
      </template>
      <template v-else-if="signedIn">
        <span class="crom-session-bar__person">{{ name }}</span>
        <button type="button" class="crom-link-button" @click="logout(signOutTo)">{{ texts("session.signOut") }}</button>
      </template>
      <span v-else-if="loading" class="crom-session-bar__checking">{{ texts("session.checking") }}</span>
      <button v-else type="button" class="crom-button crom-button--primary crom-button--small" @click="login()">{{ texts("session.signIn") }}</button>
    </span>
  </div>
</template>
