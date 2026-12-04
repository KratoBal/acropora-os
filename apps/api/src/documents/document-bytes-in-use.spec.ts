import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

/**
 * A KERET MINDEN OLYAN TABLAT SZAMOL, AMI A KOTETET FOGLALJA -- ES A LISTA A
 * SEMABOL JON.
 *
 * === MIERT KELL EGYALTALAN ===
 *
 * A keret EGY kotetrol szol. Ha egy uj tabla kimarad az osszegbol, a hiba
 * NEMA: minden feltoltesi ut a sajat, kisebb osszeget latja a hatar alatt, es
 * a lemez CSENDBEN telik be. Semmi nem hibazik, semmi nem pirosodik.
 *
 * 2026-09-14-ig ez pontosan igy allt: az osszeg KET helyen volt leirva, kezzel,
 * ket taggal -- es a harmadik gazda (a hibajegy) felvetelekor mindkettot
 * boviteni kellett volna.
 *
 * === A FELTETEL AZ ALAK, NEM A NEV, ES EZ MERT KULONBSEG ===
 *
 * Elsore a `...Document` vegu MODELLNEVEKRE kerestem. A mero azonnal pirosra
 * valtott egy NEGYEDIK modellen (`AiProductSearchDocument`), ami nem
 * csatolmany-tabla, hanem kereso-index: nincs se `sizeBytes`, se `storageKey`
 * mezoje. A nev-alapu kerdes tehat egy olyan tablat kert szamon, aminek nincs
 * mit szamolni.
 *
 * Ezert a feltetel most az ALAK: az a tabla szamit, amelyiken `sizeBytes` ES
 * `storageKey` is all -- vagyis ami TENYLEG bajtokat tart a koteten, es meg is
 * mondja, mennyit.
 *
 * === AMI EBBOL KIESIK, ES MIERT NEM DONTES ===
 *
 * A `ProductImage` UGYANARRA a kotetre ir (`storageKey`, `products/` gyoker), es
 * nincs az osszegben. Merve 2026-09-14: azert nincs, mert NEM LEHET --
 * `sizeBytes` mezoje nincs, tehat a meretet a tabla nem is orzi. Ez KORLAT, nem
 * dontes, es a feloldasa egy uj oszlop lenne, nem egy sor ebben az osszegben.
 * Kimondva, mert egy hallgatas itt ugy nezne ki, mint lefedettseg.
 */

const SEMA = "../../packages/database/prisma/schema.prisma";
const OSSZEG = "src/documents/document-bytes-in-use.ts";

/** Az a tabla, ami bajtokat tart a koteten, ES meg is mondja, mennyit. */
function kotetetFoglaloTablak(): string[] {
  const sema = readFileSync(SEMA, "utf8");
  const nevek: string[] = [];
  for (const modell of sema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)) {
    const torzs = modell[2] ?? "";
    if (
      /^\s*sizeBytes\s+Int/m.test(torzs) &&
      /^\s*storageKey\s+String/m.test(torzs)
    )
      nevek.push(modell[1]!);
  }
  return nevek;
}

/**
 * A KOTET-ALAKU, DE A KERETBE SZANDEKOSAN NEM SZAMOLO TABLAK, indokkal.
 *
 * A `Document` a kozos dokumentum-tar (task t-20261204-dokumodell-tar): a harom eredeti tabla
 * (`ServiceJobDocument`, `WorksheetDocument`, `AssetDocument`) sorainak MASOLATA, ugyanazzal az
 * azonositoval es ugyanazzal a `storageKey`-jel. A bajt az eredeti soron van, es ott mar a keretbe
 * szamit; ha a masolatot is osszegeznenk, ugyanaz a fajl KETSZER fogyna a keretbol.
 */
const NEM_SZAMIT: Record<string, string> = {
  Document:
    "a harom eredeti dokumentum-tabla tukre: a bajt az eredeti soron szamit a keretbe",
};

describe("a keret minden kötetet foglaló táblát számol", () => {
  /**
   * A KONTROLL A KERESESRE, es ez az allitas tartja a masikat.
   *
   * Egy mintaillesztes, ami URES halmazt vet ossze egy szaballyal, ZOLDEN
   * HAZUDIK: nem talal kimaradt tablat, mert nem talal tablat. Ha a sema utja
   * elcsuszik vagy a modellek alakja valtozik, ez a sor szol eloszor.
   */
  it("megtalálja a táblákat, amiket vizsgálni akar", () => {
    const tablak = kotetetFoglaloTablak();
    assert.deepEqual(
      tablak.slice().sort(),
      [
        "AssetDocument",
        "CompletionCertificateDocument",
        "ContractDocument",
        // a kozos dokumentum-tar tukre: kotet-alaku, de NEM szamit (NEM_SZAMIT)
        "Document",
        "MaintenanceOrderDocument",
        // az Üzenetek csatolmánya (2. fázis): ugyanabból a keretből fogy
        "MessageAttachment",
        // az elhullási napló fényképei (kártya 115c9740)
        "MortalityRecordDocument",
        // az üzemeltetési napló fénykép mezőinek képei (S2b)
        "OperationsLogEntryDocument",
        // a megrendelések csatolmányai (Értékesítés > Megrendelések)
        "PartnerOrderDocument",
        "ServiceJobDocument",
        "WorksheetDocument",
      ],
      `A sémából ez jött: ${tablak.join(", ")}. Ha ÚJ tábla jelent meg, vedd fel az összegbe is; ha eltűnt valamelyik, a minta vagy az útvonal elavult.`,
    );
  });

  it("mindegyik szerepel a keret összegében", () => {
    const osszeg = readFileSync(OSSZEG, "utf8");
    const kimaradt = kotetetFoglaloTablak()
      .filter((tabla) => !(tabla in NEM_SZAMIT))
      .filter((tabla) => {
        // A Prisma kliensen a modell neve kisbetus kezdobetuvel all.
        const hivas = tabla.charAt(0).toLowerCase() + tabla.slice(1);
        return !osszeg.includes(`prisma.${hivas}.aggregate(`);
      });
    assert.deepEqual(
      kimaradt,
      [],
      `Ezek a táblák nincsenek benne a keret összegében: ${kimaradt.join(", ")}. Amíg kimaradnak, a keret egy RÉSZHALMAZON mér, és a határt CSENDBEN lépjük át.`,
    );
  });

  /** A KIVETEL MASIK FELE: ami nem szamit, az az osszegben sem allhat, kulonben ketszer fogy a keret. */
  it("a nem szamito tabla nincs az összegben", () => {
    const osszeg = readFileSync(OSSZEG, "utf8");
    const benne = Object.keys(NEM_SZAMIT).filter((tabla) => {
      const hivas = tabla.charAt(0).toLowerCase() + tabla.slice(1);
      return osszeg.includes(`prisma.${hivas}.aggregate(`);
    });
    assert.deepEqual(benne, [], NEM_SZAMIT[benne[0] ?? ""] ?? "");
  });
});
