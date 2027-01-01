import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type ReactNode,
} from "react";
import { Alert } from "react-native";
import { useQueryClient } from "@tanstack/react-query";

import { environment } from "@/config/env";

import {
  getCurrentUser,
  invalidateToken,
  loginWithPassword,
  logout as logoutRequest,
} from "./api";
import { subscribeToAppState } from "./app-state";
import { authReducer, initialAuthState, type AuthState } from "./auth-reducer";
import { unlockWithBiometrics } from "./biometric-unlock";
import { watchForegroundLock } from "./foreground-watcher";
import { offlineDatabase } from "@/lib/offline/database";
import { forgetOfflineData } from "@/lib/offline/forget-offline-data";
import {
  countUnfinishedDrafts,
  forgetDraftsOfUser,
} from "@/lib/offline/operations-draft-store";
import {
  establishDeviceUser,
  rememberSignedInUser,
} from "@/lib/offline/queue-owner";

import { personDisplayName } from "./person-name";
import { restoreSession } from "./restore-session";
import { resumeSession } from "./resume-session";
import { signIn as signInFlow, type SignInOutcome } from "./sign-in";
import { endLocalSession, signOut as signOutFlow } from "./sign-out";
import { authSessionStore } from "./token-store";
import type { AuthenticatedUser } from "./types";

/**
 * Writes the queue owner. A database that does not even open has no queue to
 * protect (nothing can be recorded or sent), so it does not block signing in; a
 * database that opens but cannot be written does.
 */
async function recordDeviceUser(
  user: AuthenticatedUser,
): Promise<{ changed: boolean }> {
  const deviceUser = { id: user.id, name: personDisplayName(user) };
  rememberSignedInUser(deviceUser);
  let database;
  try {
    database = await offlineDatabase();
  } catch (error) {
    console.warn("A helyi adatbázis nem nyílt meg.", error);
    return { changed: true };
  }
  return establishDeviceUser(database, deviceUser);
}

/** The end of a session: nobody is signed in, and then the token is gone. */
function forgetSessionAndUser(): Promise<void> {
  rememberSignedInUser(null);
  return authSessionStore.clearSession();
}

/** Unfinished forms are lost on a chosen sign-out, so the user is asked. */
async function confirmDraftLoss(userId: string): Promise<boolean> {
  let count = 0;
  try {
    count = await countUnfinishedDrafts(await offlineDatabase(), userId);
  } catch {
    return true;
  }
  if (count === 0) return true;
  return new Promise((resolve) => {
    Alert.alert(
      "Félbehagyott naplóbejegyzés",
      "Van félbehagyott, még el nem mentett üzemeltetési naplóbejegyzése. Kijelentkezéskor törlődik.",
      [
        { text: "Mégsem", style: "cancel", onPress: () => resolve(false) },
        {
          text: "Kijelentkezem",
          style: "destructive",
          onPress: () => resolve(true),
        },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

export interface AuthContextValue extends AuthState {
  /** Resolves once the attempt finishes; check the returned outcome (or
   * the updated `signInError` state) for the result — this never throws. */
  signIn(email: string, password: string): Promise<SignInOutcome>;
  signOut(): Promise<void>;
  /** Re-attempts app-start session restore after a network-error state. */
  retryRestore(): void;
  /** Asks the device to confirm the owner again from the locked state. */
  unlock(): Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(authReducer, initialAuthState);
  const queryClient = useQueryClient();
  // Guards against a slow restore attempt resolving after a newer one
  // (e.g. the user tapped "retry") has already started.
  const restoreAttemptId = useRef(0);

  // a session that ends by itself is cleaned up the same way as a sign-out
  const endSession = useCallback(
    () =>
      endLocalSession({
        clearSession: forgetSessionAndUser,
        clearUserScopedQueries: () => {
          queryClient.clear();
        },
        forgetOfflineData,
      }),
    [queryClient],
  );

  const runRestore = useCallback(async () => {
    const attemptId = ++restoreAttemptId.current;
    const outcome = await restoreSession({
      getSession: () => authSessionStore.getSession(),
      clearSession: endSession,
      getCurrentUser,
      unlock: unlockWithBiometrics,
      // A csuszo munkamenet helyi tukre (2026-09-24, mobil szal) -- lasd
      // `restoreSession` sajat jegyzeteben, MIERT kell a lemezre irni.
      saveSession: (session) => authSessionStore.saveSession(session),
    });

    if (
      outcome.type === "authenticated" ||
      outcome.type === "authenticated-offline"
    ) {
      // the same person as before: nothing is wiped, the queue gets its owner
      await recordDeviceUser(outcome.user).catch((error: unknown) => {
        console.warn("A készülék felhasználója nem rögzíthető.", error);
      });
    }

    if (attemptId !== restoreAttemptId.current) return; // superseded

    switch (outcome.type) {
      case "authenticated":
        dispatch({
          type: "RESTORE_AUTHENTICATED",
          user: outcome.user,
          expiresAt: outcome.expiresAt,
        });
        break;
      case "unauthenticated":
        dispatch({ type: "RESTORE_UNAUTHENTICATED" });
        break;
      case "authenticated-offline":
        /**
         * A TAROLT MUNKAMENETTEL INDULUNK, HALOZAT NELKUL.
         *
         * Eddig ez az ag `network-error`-kent vegzodott, es az app a
         * ujraprobalas-kepernyon allt meg -- vagyis repulogep uzemmodban EL SEM
         * INDULT. A `restoreSession` mostantol megkulonbozteti a ket esetet, es
         * ez a nehany sor az, amitol a kulonbseg a KEPERNYON is latszik.
         */
        dispatch({
          type: "RESTORE_AUTHENTICATED_OFFLINE",
          user: outcome.user,
          expiresAt: outcome.expiresAt,
          /**
           * A `verifiedAgeMs` a KORT adja, a felulet viszont IDOPONTOT tud
           * megjeleniteni -- ezert itt szamoljuk vissza, egyszer, ahol a kor
           * meg friss. A kepernyon ujraszamolva minden ujrarajzolasnal mas
           * erteket adna.
           */
          lastVerifiedAt: new Date(
            Date.now() - outcome.verifiedAgeMs,
          ).toISOString(),
        });
        break;
      case "network-error":
        dispatch({ type: "RESTORE_NETWORK_ERROR" });
        break;
      case "locked":
        dispatch({ type: "SESSION_LOCKED", reason: outcome.reason });
        break;
    }
  }, [endSession]);

  useEffect(() => {
    void runRestore();
    // Intentionally runs once on mount; `retryRestore` re-triggers it
    // explicitly rather than this effect re-running.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const retryRestore = useCallback(() => {
    dispatch({ type: "RESTORE_RETRY" });
    void runRestore();
  }, [runRestore]);

  // Held in a ref so the foreground watcher can be mounted once and still
  // see who is signed in now. Re-subscribing on every state change would
  // restart the clock that measures how long the app was away.
  //
  // Written from an effect rather than during render: the watcher reads it
  // from a callback, long after the commit, so there is nothing to gain
  // from updating it earlier and a lint rule against doing so.
  const currentUser = useRef(state.user);
  useEffect(() => {
    currentUser.current = state.user;
  }, [state.user]);

  const unlock = useCallback(async () => {
    const user = currentUser.current;
    if (!user) {
      // Locked before anyone was restored - a cold start. There is no
      // session in memory to return to, so the full restore runs again,
      // server check included.
      retryRestore();
      return;
    }

    const outcome = await resumeSession(
      {
        getSession: () => authSessionStore.getSession(),
        clearSession: endSession,
        unlock: unlockWithBiometrics,
      },
      user,
    );

    switch (outcome.type) {
      case "authenticated":
        dispatch({
          type: "RESTORE_AUTHENTICATED",
          user: outcome.user,
          expiresAt: outcome.expiresAt,
        });
        break;
      case "unauthenticated":
        dispatch({ type: "RESTORE_UNAUTHENTICATED" });
        break;
      case "locked":
        dispatch({ type: "SESSION_LOCKED", reason: outcome.reason });
        break;
    }
  }, [retryRestore, endSession]);

  // One subscription for the life of the provider. The watcher itself
  // decides whether an absence was long enough to matter; see
  // lock-policy.ts for the threshold and foreground-watcher.ts for the
  // events it deliberately ignores.
  useEffect(
    () =>
      watchForegroundLock({
        subscribe: subscribeToAppState,
        now: Date.now,
        thresholdMs: environment.ok
          ? environment.config.foregroundLockThresholdMs
          : 0,
        onLock: () => {
          // Only worth locking something that is open. Nothing to shut on
          // the login screen, and re-locking an already locked app would
          // throw away the reason it locked for.
          if (currentUser.current) {
            // No reason: nobody has been asked yet. The locked screen
            // takes it from here.
            dispatch({ type: "SESSION_LOCKED" });
          }
        },
      }),
    [],
  );

  const signIn = useCallback(
    async (email: string, password: string) => {
      dispatch({ type: "SIGN_IN_START" });
      const outcome = await signInFlow(
        {
          loginWithPassword,
          saveSession: (session) => authSessionStore.saveSession(session),
          invalidateToken,
          establishDeviceUser: async (user) => {
            const { changed } = await recordDeviceUser(user);
            if (!changed) return;
            queryClient.clear();
            await forgetOfflineData().catch((error: unknown) => {
              console.warn("A helyi adatok törlése nem sikerült.", error);
            });
          },
        },
        email,
        password,
      );

      if (outcome.type === "success") {
        dispatch({
          type: "SIGN_IN_SUCCESS",
          user: outcome.user,
          expiresAt: outcome.expiresAt,
        });
      } else {
        dispatch({ type: "SIGN_IN_ERROR", message: outcome.message });
      }

      return outcome;
    },
    [queryClient],
  );

  const signOut = useCallback(async () => {
    const userId = currentUser.current?.id;
    if (userId && !(await confirmDraftLoss(userId))) return;
    dispatch({ type: "SIGN_OUT_START" });
    await signOutFlow({
      forgetSignedInUser: () => rememberSignedInUser(null),
      logout: logoutRequest,
      clearSession: forgetSessionAndUser,
      clearUserScopedQueries: () => {
        queryClient.clear();
      },
      forgetOfflineData,
      forgetDrafts: async () => {
        if (userId) await forgetDraftsOfUser(await offlineDatabase(), userId);
      },
    });
    dispatch({ type: "SIGN_OUT_DONE" });
  }, [queryClient]);

  const value = useMemo<AuthContextValue>(
    () => ({ ...state, signIn, signOut, retryRestore, unlock }),
    [state, signIn, signOut, retryRestore, unlock],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider.");
  }
  return context;
}
