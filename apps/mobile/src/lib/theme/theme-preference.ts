/**
 * VILÁGOS, SÖTÉT VAGY RENDSZER SZERINT -- A DÖNTÉS, A TÁROLÁSTÓL KÜLÖN.
 *
 * Ugyanaz a szétválasztás, mint a `push-preference.ts`-nél: a tárolás
 * natív (`expo-secure-store`), a döntés viszont `node --test` alatt is
 * mérhető, és ez a rész az, amit el lehet rontani.
 */

import type { ColorScheme } from "./tokens";

export type ThemePreference = "light" | "dark" | "system";

/**
 * A HATÁLYOS SZÍNSÉMA -- a mentett választás és a készülék állása alapján.
 *
 * A BEÁLLÍTATLAN VÁLASZTÁS ("system"-ként kezelve, `null` is ide esik) a
 * rendszer beállítását követi. HA A RENDSZER ÁLLÁSA IS ISMERETLEN (a React
 * Native `useColorScheme()` Androidon néhány esetben `null`-t ad), az
 * ALAPÉRTELMEZÉS SÖTÉT -- ez a mai, kizárólag sötét app-állapot, tehát egy
 * ismeretlen rendszer-állás nem hoz be egy soha nem látott, váratlan
 * világos képernyőt.
 */
export function resolveColorScheme(input: {
  preference: ThemePreference | null;
  system: ColorScheme | null;
}): ColorScheme {
  const effective = input.preference ?? "system";
  if (effective !== "system") return effective;
  return input.system ?? "dark";
}

/**
 * A KÉSZÜLÉK ABLAKÁNAK (NATÍV) STÍLUSA -- az app választásához igazítva (task t-20261206-expo-sdk58, a 21:38-as telefonos próba).
 *
 * A MÉRT OK: az Expo SDK 58 az iOS `Info.plist`-be `UIViewControllerBasedStatusBarAppearance = true`-t ír (lokális
 * `expo prebuild`-del mérve). Ekkor a React Native `StatusBar barStyle` iOS-en NEM hat: az állapotsáv stílusát az ablak natív
 * stílusa adja. Ha a telefon SÖTÉT rendszerbeállításon van, az app viszont a mentett VILÁGOS választást használja, az állapotsáv
 * fehér ikonokat kap a világos háttéren.
 *
 * A javítás: a natív ablak stílusát is az app választásához kötjük (`Appearance.setColorScheme`). "light" vagy "dark" választás
 * esetén azt adjuk át, "system" (vagy még be nem töltött választás) esetén "unspecified" (a React Native 0.88 `ColorSchemeOverride` értéke a visszaállításra): a rendszer saját állását követi.
 */
export function nativeSchemeFor(
  preference: ThemePreference | null,
): ColorScheme | "unspecified" {
  return preference === "light" || preference === "dark"
    ? preference
    : "unspecified";
}

/**
 * A NATÍV STÍLUS BEÁLLÍTÁSA, CSAK AHOL VAN MIT (kártya 90fa37fb). A react-native-web `Appearance`-ében nincs `setColorScheme`
 * (2026-12-06 óta, a #3247 óta): a hívás a webes buildben `TypeError`-t dobott a gyökér-layoutban, és az egész oldal üres maradt.
 * A telefonon nem változik semmi (ott a függvény létezik); a webes export (a képernyőképek eszköze) újra renderel. Visszaadja,
 * hogy beállította-e.
 */
export function applyNativeScheme(
  appearance: {
    setColorScheme?: (scheme: ColorScheme | "unspecified") => void;
  },
  preference: ThemePreference | null,
): boolean {
  if (typeof appearance.setColorScheme !== "function") return false;
  appearance.setColorScheme(nativeSchemeFor(preference));
  return true;
}

/**
 * AZ ÁLLAPOTSÁV IKONJAINAK STÍLUSA A HATÁLYOS SÉMÁBÓL (task t-20261206-expo-sdk58, a 21:56-os telefonos próba: a kezdőlapon
 * a javítás hatott, de egy képernyőre lépve az óra eltűnt).
 *
 * A MÉRT OK: iOS-en, `UIViewControllerBasedStatusBarAppearance = true` mellett a `react-native-screens` natív stack
 * minden képernyője saját view controller, és ha a képernyő stílusa nincs kifejezetten megadva ("auto"), a stílust az
 * `UITraitCollection.currentTraitCollection` AKTUÁLIS, GLOBÁLIS értékéből veszi (`RNSScreenWindowTraits.mm`), nem az ablak
 * felülírásából. A kifejezett "light"/"dark" ettől független. A "light" stílus VILÁGOS ikonokat jelent (sötét háttérhez),
 * a "dark" SÖTÉT ikonokat (világos háttérhez), tehát fordítva a séma nevéhez képest.
 */
export function statusBarStyleFor(scheme: ColorScheme): "light" | "dark" {
  return scheme === "dark" ? "light" : "dark";
}
