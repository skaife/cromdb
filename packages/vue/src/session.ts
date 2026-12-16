// The person signed in, shared by the whole app. Asked once (getMe); a 401
// from any call afterwards means the session ended, which is told apart from
// never having signed in: only a person who was signed in can have a session
// end. While it has ended, coming back to the tab asks again, so signing in
// in another tab brings this one back without a reload.
//
// An app on an allowed origin that is another site than the server gets
// CROSS_SITE instead: the browser never sends it the session cookie, so
// signing in can't help, and crossSite says so rather than sending the
// person round to the login page again and again.
//
// Unsaved drafts are written to the tab's storage before the session is
// marked ended, and kept: that is what they are for. logout() removes every
// draft in the tab; a different person signing in removes the drafts of
// everyone else.

import { CromDBError, CROSS_SITE, type Me } from "@cromdb/client";
import { computed, onScopeDispose, ref, type ComputedRef, type Ref } from "vue";
import { draftRoom } from "./drafts.js";
import { sharedState, useCromDBContext, type CromDBContext } from "./plugin.js";
import { asError, onTabReturn, type ComposableError } from "./util.js";

export interface Session {
  /** The person signed in, or null. Kept as it was when the session ends. */
  readonly person: Readonly<Ref<Me | null>>;
  /** Someone is signed in and the session hasn't ended. */
  readonly signedIn: ComputedRef<boolean>;
  /** Asking the server who is signed in. */
  readonly loading: Readonly<Ref<boolean>>;
  /** Why asking failed, other than not being signed in. */
  readonly error: Readonly<Ref<ComposableError | null>>;
  /** The person was signed in, and a call was then refused because the session ended. */
  readonly sessionEnded: Readonly<Ref<boolean>>;
  /**
   * The server answered CROSS_SITE: this app is on another site than the server, so the browser
   * doesn't send it the session cookie. Signing in can't help; the app should say so.
   */
  readonly crossSite: Readonly<Ref<boolean>>;
  /** Goes to sign in, and back to returnTo afterwards (default: the current page). Drafts are kept for the way back. */
  login(returnTo?: string): void;
  /**
   * Ends the session, and removes every draft in the tab. The page is left. The browser then
   * comes back to returnTo when one is given. An app on another origin than the server always
   * comes back (default: the current page).
   */
  logout(returnTo?: string): void;
  /** Asks the server again who is signed in. */
  recheck(): Promise<void>;
}

interface SessionState {
  readonly person: Ref<Me | null>;
  readonly loading: Ref<boolean>;
  readonly error: Ref<ComposableError | null>;
  readonly sessionEnded: Ref<boolean>;
  readonly crossSite: Ref<boolean>;
  readonly signedIn: ComputedRef<boolean>;
  readonly recheck: () => Promise<void>;
}

/** @internal The shared session state, made (and asked for) once per app. */
export function sessionState(context: CromDBContext): SessionState {
  return sharedState(context, "session", () => {
    const person = ref<Me | null>(null);
    const loading = ref(false);
    const error = ref<ComposableError | null>(null);
    const sessionEnded = ref(false);
    const crossSite = ref(false);
    const signedIn = computed(() => person.value !== null && !sessionEnded.value);

    const drafts = draftRoom(context);
    const stopListening = context.client.onSessionEnded(() => {
      if (person.value === null) return;
      // Written before anything changes, so nothing typed is lost.
      drafts.flushAll();
      sessionEnded.value = true;
    });

    let asking: Promise<void> | undefined;
    const recheck = () => {
      asking ??= (async () => {
        loading.value = true;
        try {
          const me = await context.client.getMe();
          const before = person.value?.personId ?? null;
          drafts.personIs(me.personId, before);
          person.value = me;
          sessionEnded.value = false;
          crossSite.value = false;
          error.value = null;
        } catch (thrown) {
          // Not signed in: the listener has said whether a session ended. CROSS_SITE is the
          // one 401 the listener isn't told of.
          if (thrown instanceof CromDBError && thrown.code === CROSS_SITE) crossSite.value = true;
          else if (!(thrown instanceof CromDBError && thrown.status === 401)) error.value = asError(thrown);
        } finally {
          loading.value = false;
          asking = undefined;
        }
      })();
      return asking;
    };

    const stopReturn = onTabReturn(() => {
      if (sessionEnded.value) void recheck();
    });
    onScopeDispose(() => {
      stopListening();
      stopReturn();
    });

    void recheck();
    return { person, loading, error, sessionEnded, crossSite, signedIn, recheck };
  });
}

export function useSession(): Session {
  const context = useCromDBContext();
  const state = sessionState(context);
  return {
    person: state.person,
    signedIn: state.signedIn,
    loading: state.loading,
    error: state.error,
    sessionEnded: state.sessionEnded,
    crossSite: state.crossSite,
    login(returnTo) {
      const drafts = draftRoom(context);
      drafts.flushAll();
      drafts.leaving = "login";
      context.client.login(returnTo);
    },
    logout(returnTo) {
      const drafts = draftRoom(context);
      // Before the form posts: the drafts must not outlast the person's session in this tab.
      drafts.clearAll();
      drafts.leaving = "logout";
      context.client.logout(returnTo);
    },
    recheck: state.recheck,
  };
}
