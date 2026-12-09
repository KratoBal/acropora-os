// @ts-check
const { SourceSkips } = require("@expo/fingerprint");

/**
 * AZ OTA-RUNTIME NEM FÜGGHET A package.json `scripts` MEZŐJÉTŐL (kártya 2be4f497, #2525; újraalapozva az SDK 58 utáni mainre).
 *
 * MÉRVE 2026-11-13: az @expo/fingerprint alapból a package.json `scripts` mezőjét is beleszámolja (forrás: `packageJson:scripts`). A #2393
 * (2026-11-10) csak a `test` szkriptet írta át, mégis új runtime-ot adott, és az azóta kiadott OTA-k egyike sem találta a telepített buildet.
 * MÉRVE 2026-12-09 a mostani mainen (SDK 58, @expo/fingerprint 0.22.0): a `test` szkript egy szavának átírása az android értéket
 * 5e708b4a-ról e265b425-re, az iOS-t 00c7e4d2-ről 0a9966cc-re viszi; a `sourceSkips` ezt megszünteti.
 *
 * A DEFAULT_SOURCE_SKIPS-t NEM írjuk felül, hanem megtartjuk: a konfigurációban megadott `sourceSkips` az alapértelmezést CSERÉLI
 * (Options.js), nem bővíti, ezért a `PackageJsonAndroidAndIosScriptsIfNotContainRun` is itt áll.
 *
 * A KOCKÁZAT, AMIT EZ ELVESZ (barracuda, #2525): a `PackageJsonScriptsAll` MINDEN szkriptet kivesz, a natívra hatókat is. Ma nincs a mobil
 * package.json-ban `postinstall` vagy `eas-build-*` horog (a mainen lemérve). Ha valaha olyan szkript kerül bele, ami a natív kódot
 * változtatja (postinstall-javítás, `eas-build-post-install`), az ujjlenyomat NEM látja, és egy OTA rossz binárisra mehet: akkor ezt a
 * kihagyást szűkíteni kell.
 *
 * FIGYELEM, EZ A NATÍV BUILDEKRE IS HAT: a kihagyás megváltoztatja az ujjlenyomatot, tehát az első nativ build, ami már ezt a fájlt
 * tartalmazza, új runtime-ot kap. Ezért csak a KÖVETKEZŐ nativ builddel együtt mehet ki, nem egy OTA-val.
 */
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
/** @type {import("@expo/fingerprint").Config} */
module.exports = {
  sourceSkips:
    SourceSkips.PackageJsonAndroidAndIosScriptsIfNotContainRun |
    SourceSkips.PackageJsonScriptsAll,
  ignorePaths: [
    "google-services.json",
    "**/google-services.json",
    // ON EAS THE SECRET FILE LIVES OUTSIDE THE PROJECT (measured in the log of build 44fd0e18, 2026-12-06): the fingerprint names it
    // `../../../eas-environment-secrets/<hash>/<hash>` (three levels above the project root, no file extension), so the first version of
    // this list (`eas-environment-secrets/**`, written for a path under the root) did NOT match it and the EAS value stayed different. The
    // path is relative to the project root and the depth depends on the build machine's layout: the pattern is given for one to four
    // levels up, and as `**/` for the case it ever sits inside.
    "**/eas-environment-secrets/**",
    "eas-environment-secrets/**",
    "../eas-environment-secrets/**",
    "../../eas-environment-secrets/**",
    "../../../eas-environment-secrets/**",
    "../../../../eas-environment-secrets/**",
    // the generated native directories: `android` is the directory ITSELF on EAS (`bareNativeDir`, hash null), so the bare name is listed too
    "android",
    "android/**",
    "ios",
    "ios/**",
  ],
};
