import { ConflictException } from "@nestjs/common";

import type { ContentOrigin } from "@acropora/types";

/**
 * A TARTALOM EREDETE (Tartalom menüpont, B alak, S0; task tartalom-b-s0).
 *
 * `OWN`: mi gyártjuk, a mai út. `MIRROR`: a Drive-on vagy a Facebookon MÁR MEGLÉVŐ anyag tükre. A tükrözött tétel forrása a külső
 * felület: nálunk csak LÁTSZIK, ezért semmilyen írás nem érheti. Nem szerkeszthető, nem léptethető, nem hagyható jóvá, nem
 * ütemezhető, nem kap hozzászólást, nem köthető hozzá gyártói állítás, és a kézzel vitt heti eredmény sem írható rá. A vázlat-
 * gyújtózsinór (csak a SAJÁT ütemezett posztokra számol) és a jóváhagyási emlékeztető (csak a SAJÁT jóváhagyásra váró tételekre) sem
 * érinti.
 *
 * MIÉRT KÉT RÉTEGBEN VÉD: a szolgáltatás a belépésnél, érthető üzenettel utasít el (`assertNotMirrored`), az adatbázis-írások
 * `where`-je pedig MAGA is csak `OWN` sorra illeszkedik (`origin: "OWN"`). Ha egy jövőbeli út kifelejti az első őrzőt, a második
 * akkor is nullát ír, és a hívó a "közben megváltozott" ágra fut, nem egy csendes felülírásra. Egy forrás-vizsgálat teszt
 * (`content-origin.spec.ts`) a `contentItem` írásait a második rétegre méri.
 */
export const MIRROR_READONLY_MESSAGE =
  "A tükrözött tétel csak olvasható: a forrása a külső felület (Drive vagy Facebook), nálunk nem módosítható.";

export function isMirrored(origin: ContentOrigin | null | undefined): boolean {
  return origin === "MIRROR";
}

/** Elutasítja a tükrözött tételt (409), különben nem csinál semmit. A `null` (nincs ilyen tétel) a hívó 404-ének dolga. */
export function assertNotMirrored(
  origin: ContentOrigin | null | undefined,
): void {
  if (isMirrored(origin)) throw new ConflictException(MIRROR_READONLY_MESSAGE);
}
