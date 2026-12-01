import * as SecureStore from "expo-secure-store";

import { createSerialQueue } from "./serial-queue";
import type { StoredSession } from "./types";

/**
 * EGYETLEN KULCS, ES EZ SZERKEZETI GARANCIA, NEM RENDSZERETET.
 *
 * A kijelentkezes ezt az EGY rekordot torli. Amit ide teszunk -- token, lejarat,
 * profil, az ellenorzes ideje --, az vele megy. Egy MASODIK kulcs kulon torlest
 * igenyelne, es egy elmaradt torles utan a kovetkezo ember a telefonon az elozo
 * kollega adatait latna, hibauzenet nelkul.
 *
 * Ha valaha masodik kulcs kell, a `clearSession`-t ES a kijelentkezest is egyszerre
 * kell bovíteni -- a `token-store.spec.ts` szerkezeti allitasa epp ezert szol.
 */
const SESSION_KEY = "acropora.auth-session";

/** A tároló minden írása ezen a láncon megy (`serial-queue.ts`): mentés, törlés, és a lejárat olvasás-utáni-frissítése. */
const sorban = createSerialQueue();

function ment(session: StoredSession): Promise<void> {
  return SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(session), {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
}

/**
 * The only place the raw Bearer token is written to or read from disk —
 * exclusively `expo-secure-store` (iOS Keychain / Android Keystore). Never
 * AsyncStorage, never SQLite, never the React Query persist cache. Stores
 * the token together with its own server-issued `expiresAt` so an
 * unambiguously expired session can be discarded before ever calling
 * `/auth/me` (see restore-session.ts).
 *
 * This is the thin, native-runtime-only "adapter" half of the auth layer
 * — it cannot be unit tested outside a real Expo/React Native runtime
 * (SecureStore has no meaningful behavior under plain `node --test`). The
 * testable logic (restore-session.ts, sign-in.ts, sign-out.ts) depends
 * only on the `getSession`/`saveSession`/`clearSession` shape below, never
 * on `expo-secure-store` directly, so it can be exercised with a fake.
 */
export const authSessionStore = {
  async getSession(): Promise<StoredSession | null> {
    const raw = await SecureStore.getItemAsync(SESSION_KEY);
    if (!raw) return null;

    try {
      const parsed = JSON.parse(raw) as Partial<StoredSession>;
      if (
        typeof parsed.token !== "string" ||
        typeof parsed.expiresAt !== "string"
      ) {
        return null;
      }
      /**
       * A PROFIL ES AZ ELLENORZES IDEJE OPCIONALIS, ES A HIANYUK NEM ERVENYTELEN
       * MUNKAMENET. Egy meglevo telepitesen a rekordban csak a token es a
       * lejarat all -- ha ezeket kovetelnenk, minden mai felhasznalot
       * kileptetnenk egy frissitessel. A hianyuk annyit jelent, hogy offline nem
       * indulhat; a bejelentkezett allapot ettol meg all.
       */
      return {
        token: parsed.token,
        expiresAt: parsed.expiresAt,
        ...(parsed.user ? { user: parsed.user } : {}),
        ...(typeof parsed.lastVerifiedAt === "string"
          ? { lastVerifiedAt: parsed.lastVerifiedAt }
          : {}),
      };
    } catch {
      // Corrupt/unexpected content — treat as "no session" rather than
      // throwing during app startup.
      return null;
    }
  },

  async saveSession(session: StoredSession): Promise<void> {
    await sorban(() => ment(session));
  },

  /**
   * OLVASÁS, DÖNTÉS ÉS ÍRÁS EGY LÉPÉSBEN, A SOROS LÁNCON (barracuda 63950): közben kilépés vagy belépés nem írhat a tárba, tehát a döntés
   * ugyanarra a munkamenetre szól, amit felülír. A `next` `null`-ja azt jelenti: nincs írás.
   */
  async updateSession(
    next: (current: StoredSession | null) => StoredSession | null,
  ): Promise<boolean> {
    return sorban(async () => {
      const uj = next(await authSessionStore.getSession());
      if (!uj) return false;
      await ment(uj);
      return true;
    });
  },

  async clearSession(): Promise<void> {
    await sorban(() => SecureStore.deleteItemAsync(SESSION_KEY));
  },

  /** Convenience for the API client, which only ever needs the bare token
   * string for the Authorization header, not the expiry. */
  async getToken(): Promise<string | null> {
    const session = await this.getSession();
    return session?.token ?? null;
  },
};
