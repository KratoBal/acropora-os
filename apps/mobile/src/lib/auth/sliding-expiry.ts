// RELATIV UT, NEM `@/`: a teszt-fordito nem ismeri az aliast.
import type { StoredSession } from "./types";

/**
 * A CSÚSZTATOTT LEJÁRAT FRISSÍTÉSE A VÁLASZ FEJLÉCÉBŐL (kártya 35a48fd7, murena 63712).
 *
 * === A HIBA ===
 *
 * A szerver minden hitelesített kérésnél csúsztatja a munkamenetet, de a telefon a tárolt `expiresAt`-et csak hidegindításkor (a `/auth/me`
 * válaszából) frissítette. Visszatéréskor a `resumeSession` ezt a régi értéket nézte: egy 30 napnál tovább újraindítás nélkül élő app a
 * szerveren még érvényes munkamenetet eldobta, és a szerelőt kiléptette.
 *
 * === A SZABÁLY ===
 *
 * A szerver a Bearer ágon minden válaszra `X-Session-Expires-At` fejlécet tesz (a forrás: `apps/api/src/auth/cookie.util.ts`
 * `SESSION_EXPIRES_AT_HEADER`; ez kézi másolat). A tárolt lejárat csak akkor íródik:
 * - ha a kérés tokenje MOST is a tárolt token (egy kilépés vagy fiókváltás utáni, későn érkező válasz nem írhat vissza munkamenetet);
 * - ha a fejléc érvényes időpont, és ELŐRE mozdít (a szerver csak csúsztat; egy régebbi érték egy korábbi, lassú válaszé);
 * - és csak ha tényleg mozdult: a szerver 5 percenként csúsztat, tehát legfeljebb ilyen gyakran ír a titok-tárba.
 */
export const SESSION_EXPIRES_AT_HEADER = "X-Session-Expires-At";

export function nextStoredExpiry(input: {
  stored: Pick<StoredSession, "token" | "expiresAt"> | null;
  requestToken: string | null;
  header: string | null;
}): string | null {
  if (!input.stored || !input.requestToken || !input.header) return null;
  if (input.stored.token !== input.requestToken) return null;
  const uj = Date.parse(input.header);
  if (Number.isNaN(uj)) return null;
  const regi = Date.parse(input.stored.expiresAt);
  if (!Number.isNaN(regi) && uj <= regi) return null;
  return new Date(uj).toISOString();
}

/**
 * A frissítés a tárolón: a döntés a tároló soros láncán belül fut (`updateSession`), tehát a token-feltétel az ÍRÁS pillanatára is igaz
 * (barracuda 63950: egy kilépés vagy fiókváltás az olvasás és az írás közé nem fér be). A hívó nem várja meg, és a hibája nem érheti el a
 * kérést.
 */
export async function refreshStoredExpiry(
  store: {
    updateSession(
      next: (current: StoredSession | null) => StoredSession | null,
    ): Promise<boolean>;
  },
  requestToken: string | null,
  header: string | null,
): Promise<boolean> {
  if (!requestToken || !header) return false;
  return store.updateSession((stored) => {
    const expiresAt = nextStoredExpiry({ stored, requestToken, header });
    return stored && expiresAt ? { ...stored, expiresAt } : null;
  });
}
