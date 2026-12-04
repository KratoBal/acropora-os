import { prisma } from "@acropora/database";

import {
  DOCUMENT_TABLES,
  type DocumentDb,
  type DocumentTable,
} from "./document-tables.js";

/**
 * A FELHASZNALT HELY, EGY HELYEN OSSZEGEZVE.
 *
 * A TABLALISTA 2026-12-04 OTA NEM ITT ALL, hanem a `document-tables.ts`-ben,
 * es a tarolo-egyezteto is onnan dolgozik. A lenti indoklas a lista
 * szuksegerol szol, es igaz maradt; csak a hely valtozott.
 *
 * === MIERT KOZOS FUGGVENY, ES MIERT NEM HAROM REPOSITORY-METODUS ===
 *
 * A keret EGY KOTETROL szol, tehat mindharom dokumentum-tablat ugyanannak az
 * osszegnek kell tartalmaznia. 2026-09-14-ig ez az osszeg KET helyen allt
 * (`service-assets.repository.ts` es `worksheets.repository.ts`), ugyanazzal a
 * ket taggal -- es a harmadik gazda (a hibajegy) felvetelekor MINDKETTOT
 * boviteni kellett volna. Ha az egyik lemarad, a hiba NEMA: az az ut a sajat,
 * kisebb osszeget latja a hatar alatt, es a keret CSENDBEN lepodik at.
 *
 * Ez pontosan az az alak, amit a `document-intake.ts` fejlece mar egyszer
 * megnevez a feltoltesi szabalyokra: egy szabaly ket helyen egyszer
 * szetcsuszik. A szam ugyanaz a fajta szabaly.
 *
 * === AMI EBBOL NEM KOVETKEZIK ===
 *
 * A fuggveny nem mondja meg, MEKKORA a keret -- azt a `document-quota.ts`
 * dontesi fuggvenye tudja. Ez csak a FELHASZNALT oldal, es szandekosan nem
 * tobb: a ket kerdes kulon romolhat el.
 */
export async function sumDocumentBytesInUse(
  tables: readonly DocumentTable[] = DOCUMENT_TABLES,
  db: DocumentDb = prisma,
): Promise<number> {
  /*
    THE LIST IS `document-tables.ts`, NOT THIS FILE (2026-12-04). A table that
    does not count is still an entry there, with the reason, so a table is never
    missing from the sum by silence. Only the entries that say `counts: true`
    are added here.
  */
  const sums = await Promise.all(
    tables.map((table) =>
      table.quota.counts ? table.quota.bytes(db) : Promise.resolve(0),
    ),
  );
  return sums.reduce((total, bytes) => total + bytes, 0);
}
