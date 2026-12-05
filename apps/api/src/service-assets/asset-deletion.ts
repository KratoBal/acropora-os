import type { AssetDeletionBlockers } from "@acropora/types";

import {
  describeRetainedDocuments,
  type RetainedDocument,
} from "../documents/document-retention-guard.js";

/**
 * MI TARTJA VISSZA AZ ESZKOZ TORLESET.
 *
 * A HAROM SZAMLALO KULON ALL, ES EZ A LENYEG. Egy osszevont "van rajta valami"
 * ellenorzes csendben atengedne azt az esetet, ahol csak az EGYIK feltetel all:
 * ugyanaz a nulla jonne ki akkor is, ha a munkalap-agat elrontjuk, es akkor is,
 * ha a hibajegy-agat. Kulon szamlalokkal mind a haromra kulon allitas irhato, es
 * a hivo is meg tudja mondani a felhasznalonak, MI tartja vissza.
 *
 * A HIBAJEGY-FELTETEL MA MINDIG TELJESUL, es ezt ki kell irni, kulonben az elso
 * valodi hibajegynel derul ki, hogy sosem futott. Merve 2026-08-31: a
 * `ServiceJob` tabla LETEZIK a semaban, de a teljes `apps/api` forrasban NULLA
 * `serviceJob.create` hivas all, es egyetlen kontroller sem hivatkozik ra -- az
 * egyetlen olvasas egy `count` a partner torlesi tervben. Vagyis ma egyetlen sor
 * sem keletkezhet benne, tehat a szamlalo mindig nulla. A feltetel ettol nem
 * folosleges: a nap, amikor az elso hibajegy elkeszul, nem az a nap lesz, amikor
 * valaki eszebe jut visszajonni ide.
 *
 * A GYEREK-ESZKOZ A HARMADIK, ES EZ AZ EN OLVASATOM, NEM BALAZS SZAVA. O ket
 * feltetelt nevezett meg (hibajegy, munkalap). A semaban viszont a szulo-gyerek
 * kapcsolat `SetNull`, tehat egy szulo torlese NEM akad el: a gyerekek CSENDBEN
 * gyoker szintre kerulnek, es a felhasznalo csak annyit lat, hogy a fa szetesett.
 * Egy elmaradt torles panaszt szul, egy csendben szetesett eszkoz-fa viszont
 * olyan allapot, amit kezzel kell visszaepiteni. Bizonytalansagnal a szukebb
 * valasz all, es ez EGY SOR, ha Balazs mast mond.
 *
 * A MEGORZES ALATT ALLO DOKUMENTUM A NEGYEDIK, ES A MASIK HAROMTOL KULON ALL: nem
 * szamlalo, hanem a nevesitett dokumentumok listaja (a mondat megmondja, MELYIK
 * dokumentum es MI tartja vissza), mert a felhasznalo azt keresi meg, hogy
 * feloldja vagy kivarja. A lista KOTELEZO parameter, nincs alapertelmezese: egy
 * kihagyott ertek "nincs visszatartott dokumentum"-nak olvasodna, vagyis csendben
 * elvenne az orzot (`documents/document-retention-guard.ts`).
 */
export function assetDeletionRefusal(
  blockers: AssetDeletionBlockers,
  retainedDocuments: readonly RetainedDocument[],
): string | null {
  const reasons: string[] = [];
  if (blockers.serviceJobs > 0)
    reasons.push(`${blockers.serviceJobs} hibajegy`);
  if (blockers.maintenanceSheets > 0)
    reasons.push(`${blockers.maintenanceSheets} karbantartási lap`);
  if (blockers.worksheetLines > 0)
    reasons.push(`${blockers.worksheetLines} munkalapsor`);
  if (blockers.childAssets > 0)
    reasons.push(`${blockers.childAssets} alárendelt eszköz`);
  if (blockers.operationsTemplates > 0)
    reasons.push(
      `${blockers.operationsTemplates} üzemeltetési naplósablon (a kivezetett is)`,
    );
  // the retained documents are their own sentence (acrobot 66517): one colon, the file names and why
  const retained =
    retainedDocuments.length > 0
      ? `megőrzés alatt álló dokumentum tartozik hozzá: ${describeRetainedDocuments(retainedDocuments)}.`
      : null;
  if (reasons.length === 0)
    return retained ? `Az eszköz nem törölhető, mert ${retained}` : null;
  const counted = `Az eszköz nem törölhető, mert tartozik hozzá: ${reasons.join(", ")}.`;
  return retained ? `${counted} Ezenkívül ${retained}` : counted;
}
