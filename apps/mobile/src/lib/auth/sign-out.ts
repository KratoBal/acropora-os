export interface SignOutDeps {
  /**
   * Nobody counts as signed in from here on. Before `logout`: the server revokes
   * the session while the answer is still on its way, and a photo sent in that
   * window must wait in the queue, not take a 401 for a refusal.
   */
  forgetSignedInUser(): void;
  logout(): Promise<void>;
  clearSession(): Promise<void>;
  /** Wired to `queryClient.clear()` in the real app — drops every
   * user-scoped query result from the React Query cache so nothing from
   * the signed-out user's session survives into the next login. */
  clearUserScopedQueries(): void;
  /**
   * Wired to the offline asset cache in the real app. Partner equipment data
   * sits in a local SQLite copy so the technician can work without signal, and
   * a phone changes hands: that copy must not outlive the session it was
   * gathered in. Clearing it is a local operation, so it runs even when the
   * logout request never reached the server.
   */
  forgetOfflineData(): Promise<void>;
  /**
   * The signing-out user's unfinished forms. Only on a sign-out the user asked
   * for: a session that ends by itself keeps them.
   */
  forgetDrafts?(): Promise<void>;
}

export type EndSessionDeps = Pick<
  SignOutDeps,
  "clearSession" | "clearUserScopedQueries" | "forgetOfflineData"
>;

/**
 * The local end of a session, whatever ended it: signing out, an expired token
 * or a server that no longer accepts it. The next person to hold the phone must
 * find nothing of this one's downloaded data. The upload queue is not part of
 * it: a row is the only copy of a recording.
 */
export async function endLocalSession(deps: EndSessionDeps): Promise<void> {
  await deps.clearSession();
  deps.clearUserScopedQueries();
  try {
    await deps.forgetOfflineData();
  } catch (error) {
    // a failed cleanup must not leave the app stuck between two states
    console.warn("A helyi adatok törlése nem sikerült.", error);
  }
}

/**
 * Logout, per the checkpoint spec:
 * 1. call `POST /auth/logout` so the server-side session is invalidated;
 * 2. clear the local token regardless of whether that call succeeded —
 *    including when the server already returns 401 (token already
 *    expired/invalid server-side) or the network call fails entirely.
 *    The accepted trade-off when the network call fails: the device
 *    stops authenticating locally immediately, but the server-side
 *    session row may briefly outlive that until it hits its own 8h TTL
 *    or a future explicit revocation — see docs/MOBILE-DEVELOPMENT.md;
 * 3. clear every user-scoped query from the cache so a subsequent login
 *    (as the same or a different user) never sees stale data;
 * 4. drop the offline copy of the partner equipment from the device, for the
 *    same reason and with the same unconditionality.
 */
export async function signOut(deps: SignOutDeps): Promise<void> {
  deps.forgetSignedInUser();
  try {
    await deps.logout();
  } catch {
    // Intentionally swallowed — see the trade-off note above. The local
    // token is cleared unconditionally in `finally` below.
  } finally {
    // before the cleanup, so that the files only a draft names go with it
    await deps.forgetDrafts?.().catch(() => undefined);
    await endLocalSession(deps);
  }
}
