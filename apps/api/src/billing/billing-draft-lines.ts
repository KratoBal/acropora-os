import { Prisma } from "@acropora/database";
import type { BillingDocumentRow } from "./billing-documents.repository.js";

/**
 * Egy bizonylat tételei vázlat-bemenetként. Csak a tételek: a kedvezmény-sort
 * a normalizálás a tétel százalékából újraépíti, egyszer. A díjbekérő -> előlegszámla, a kiállított -> másolat és a végszámla
 * (díjbekérő sorai) ezt használja; külön modulban, hogy a forrás-sortól az XML tételig menő teszt (L8) a szolgáltatás nélkül hívja.
 */
export function draftLinesOf(row: BillingDocumentRow) {
  return row.lines
    .filter((line) => line.kind === "ITEM")
    .map((line) => ({
      productId: line.productId,
      variantId: line.variantId,
      // a díjbekérő -> előleg -> végszámla lánc a szerződés-tételt is viszi
      contractItemId: line.contractItemId,
      description: line.description,
      quantity: line.quantity.toString(),
      unit: line.unit,
      unitNet: line.unitNet.toString(),
      vatRatePercent: line.vatRatePercent.toString(),
      discountPercent: line.discountPercent?.toString() ?? null,
      comment: line.comment,
    }));
}

/**
 * A díjbekérő sorai a végszámla különbözetéhez (`proformaChangeLines`): kulcsonként a sor nettója, a kedvezménnyel. Csak a tételsorok:
 * a megjegyzés-sor nem összeg.
 */
export function proformaRateSources(row: BillingDocumentRow) {
  return row.lines
    .filter((line) => line.kind === "ITEM")
    .map((line) => ({
      net: line.quantity
        .times(line.unitNet)
        .times(
          new Prisma.Decimal(1).minus(
            (line.discountPercent ?? new Prisma.Decimal(0)).dividedBy(100),
          ),
        ),
      vatRatePercent: line.vatRatePercent,
    }));
}
