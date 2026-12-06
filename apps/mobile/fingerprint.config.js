/**
 * AZ ANDROID RUNTIMEVERSION NEM FÜGGHET A BUILD-GÉP SAJÁTOSSÁGAITÓL (task t-20261206-android-runtime-fingerprint).
 *
 * A MÉRT ESET (2026-12-06, EAS build cf624483 és 01425bf0, mindkettő a CONFIGURE_EXPO_UPDATES fázisban bukott):
 * a `runtimeVersion` policy `fingerprint`, és az EAS megköveteli, hogy a helyben számolt (`eas build` indulásakor) és a
 * build gépen számolt érték EGYEZZEN. A fingerprint diff két forrást mutatott, amelyek CSAK az EAS oldalán léteznek:
 *   1. a `GOOGLE_SERVICES_JSON` fájl-titok (`eas-environment-secrets/...`, `expoConfigExternalFile`): a valódi fájl a titkok
 *      közt van, helyben nincs, és a TARTALMA belekerül a lenyomatba;
 *   2. az `android` natív könyvtár (`bareNativeDir`): az EAS oldalán a prebuild hozza létre, és nincs gitignore-ban.
 * Az iOS-nek nincs ilyen fájl-titka és könyvtára, ezért ment át. A szeptemberi (e00087a9) bukás ugyanez volt, akkor a
 * megoldás az volt, hogy a valódi fájlnak helyben is ott kell lennie; ez a titok SECRET láthatóságú, helyben nem olvasható.
 *
 * A JAVÍTÁS: a két forrás kiesik a lenyomatból. Ez nem gyengíti a runtimeVersion célját (a natív felület változása
 * új runtimeVersiont ad): a natív felületet a függőségek, az Expo konfig és az autolinking adja, ezek bent maradnak; a
 * `google-services.json` tartalma az FCM-kulcsot és projektet hordozza, nem JS-API-t, az `android/` pedig a bent maradó
 * forrásokból generált. Kizárólag ANDROID-ra hat: az iOS runtimeVersion az ignorePaths-tól nem függ (mérve: a mai main
 * értékével azonos marad, lásd release/check-runtime-version.mjs és a PR leírása).
 */
module.exports = {
  ignorePaths: [
    "google-services.json",
    "**/google-services.json",
    "eas-environment-secrets/**",
    "android/**",
    "ios/**",
  ],
};
