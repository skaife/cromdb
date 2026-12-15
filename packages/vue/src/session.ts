// The person signed in, shared by the whole app. Asked once (getMe); a 401
// from any call afterwards means the session ended, which is told apart from
// never having signed in: only a person who was signed in can have a session
// end. While it has ended, coming back to the tab asks again, so signing in
// in another tab brings this one back without a reload.
//
// Unsaved drafts are written to the tab's storage before the session is
// marked ended, and kept: that is what they are for. logout() removes every
// draft in the tab; a different person signing in removes the drafts of
// everyone else.

import { CromDBError, type Me } from "@cromdb/client";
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
  /** Goes to sign in, and back to returnTo afterwards (default: the current page). Drafts are kept for the way back. */
  login(returnTo?: string): void;
  /** Ends the session, and removes every draft in the tab. The page is left. */
  logout(): void;
  /** Asks the server again who is signed in. */
  recheck(): Promise<void>;
}

interface SessionState {
  readonly person: Ref<Me | null>;
  readonly loading: Ref<boolean>;
  readonly error: Ref<ComposableError | null>;
  readonly sessionEnded: Ref<boolean>;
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
          error.value = null;
        } catch (thrown) {
          // Not signed in: the listener has said whether a session ended.
          if (!(thrown instanceof CromDBError && thrown.status === 401)) error.value = asError(thrown);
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
    return { person, loading, error, sessionEnded, signedIn, recheck };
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
    login(returnTo) {
      const drafts = draftRoom(context);
      drafts.flushAll();
      drafts.leaving = "login";
      context.client.login(returnTo);
    },
    logout() {
      const drafts = draftRoom(context);
      // Before the form posts: the drafts must not outlast the person's session in this tab.
      drafts.clearAll();
      drafts.leaving = "logout";
      context.client.logout();
    },
    recheck: state.recheck,
  };
}
