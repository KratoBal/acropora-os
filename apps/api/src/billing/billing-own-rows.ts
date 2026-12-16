import type { Prisma } from "@acropora/database";

/**
 * A SZÁMLÁZÁS MODUL SAJÁT SORAI: kimenő, Számlázz.hu-forrású bizonylat,
 * kitöltött `sourceType`-pal. A bejövő vagy UNAS-tükör sorok NEM ide tartoznak.
 * A sztornó sornak nincs `sourceType`-ja, tehát az sem "saját sor".
 *
 * A TELJESÍTÉSI IGAZOLÁS SZÁMLÁJA (Balázs 2026-11-11 13:22 UTC: „külső számlának jelöli a rendszer és nem tudom
 * sztornózni”): a piszkozata forrás nélküli, tehát nem saját sor és ez az út nem szerkesztheti; a KIÁLLÍTÁSKOR kapja meg
 * a `COMPLETION_CERTIFICATE` forrást, és onnantól saját sor, a többi saját számla sztornó-útjával. Eddig itt a
 * `completionCertificateId: null` feltétel a kiállított TIG-számlát is kizárta, és a feed ikre Külső sorként mutatta.
 *
 * EGY HELYEN ÁLL A KÉT ALAKBAN: `OWN_ROWS` az adatbázis-szűrő, `isOwnRow` ugyanez
 * egy már betöltött soron (a bizonylat-lánc ebből tudja, melyik tagnak van
 * részletek oldala). A két alakot a `billing-own-rows.spec.ts` összeveti, hogy ne
 * csússzanak szét; korábban a kiállítás repository-ja külön másolatot tartott.
 */
export const OWN_ROWS = {
  direction: "OUTBOUND",
  source: "SZAMLAZZ",
  sourceType: { not: null },
} satisfies Prisma.InvoiceWhereInput;

export function isOwnRow(row: {
  direction: string;
  source: string;
  sourceType: string | null;
}): boolean {
  return (
    row.direction === OWN_ROWS.direction &&
    row.source === OWN_ROWS.source &&
    row.sourceType !== null
  );
}

/**
 * A TIG-SZÁMLA PISZKOZATA A LISTÁN (Luca kérése, acrobot 61225; KT-2026-009): a piszkozat forrás nélküli sor (`sourceType` null, lásd
 * fent), ezért az `OWN_ROWS` kizárja, és a Kimenő számlák listán sehol nem volt ott (az éles mérés 2026-11-25-én: 1 ilyen piszkozat,
 * a 4 kiállítottal szemben, amik látszottak). A lista ezt a halmazt FELVESZI a saját sorok mellé, de CSAK a lista lekérdezésébe:
 * a `OWN_ROWS` nem változik, tehát a számlázás vázlat-szerkesztője, törlése, kiállítása és sztornója ugyanúgy nem éri el
 * (a tétel az igazolásból jön, nem szerkeszthető; a törlése a karbantartási modul saját útja).
 */
/**
 * A SAJÁT SZÁMLA OS-BEN KIÁLLÍTOTT SZTORNÓJA A LISTÁN (Balázs hibajelzése 2026-12-16 14:25 UTC, acrobot 75325: az E-CRPR-2026-38
 * sztornó KÜLSŐ sorként állt, mert a sztornónak nincs `sourceType`-ja, tehát az `OWN_ROWS` kizárja, és a Számlázz.hu feed-ikre
 * jelent meg helyette). A lista ezt is saját sorként mutatja, de CSAK a listában: az `OWN_ROWS` nem változik, a sztornónak nincs
 * saját részletek-oldala és szerkesztője; a sora az eredeti számla lapjára nyit (`stornoOf`), ahol a sztornó és a PDF-je áll.
 */
export const OWN_STORNO_ROWS = {
  direction: "OUTBOUND",
  source: "SZAMLAZZ",
  documentType: "STORNO",
  referencedInvoice: {
    is: {
      direction: "OUTBOUND",
      source: "SZAMLAZZ",
      sourceType: { not: null },
    },
  },
} satisfies Prisma.InvoiceWhereInput;

export const TIG_DRAFT_ROWS = {
  direction: "OUTBOUND",
  source: "SZAMLAZZ",
  status: "DRAFT",
  sourceType: null,
  completionCertificateId: { not: null },
} satisfies Prisma.InvoiceWhereInput;
