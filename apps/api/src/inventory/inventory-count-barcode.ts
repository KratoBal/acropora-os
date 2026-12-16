import { randomUUID } from "node:crypto";

import type { Prisma } from "@acropora/database";

import { barcodeType } from "../products/barcode-type.js";
import {
  equivalentBarcodeCodes,
  parseBarcode,
} from "../products/barcode.util.js";

/**
 * VONALKÓD A LELTÁRBAN, CSAK HOZZÁADÁS (os-leltar-s4; acrobot 75490, Balázs kérése: a hiányzó vonalkódot leltár közben a
 * leltározók vigyék fel). A szkennelt vagy beírt kód, a sorból vagy a lap "Vonalkód" oszlopából:
 *  - vonalkód nélküli változatnál az ELSŐDLEGES kód lesz, más kódú változatnál a MÁSODIK;
 *  - meglévő kódot nem ír felül, nem töröl, és másik változat kódját nem veszi el (a kód bármelyik GTIN-írásmódjával sem);
 *  - ugyanaz az ellenőrző-szám szabály, mint a termékoldali felvételnél (`ProductBarcodeService.add`): a belső, nem EAN kód
 *    felvehető, a hibás ellenőrző számú EAN nem;
 *  - `source` = INVENTORY_COUNT, a felvevő a `verifiedBy`, és minden felvétel auditsort kap: forrás szerint visszavonható.
 */
export interface InventoryCountBarcodeRequest {
  lineId: string;
  variantId: string;
  sku: string;
  raw: string;
  /** the sheet row, for an upload */
  row?: number;
}

export type InventoryCountBarcodeOutcome =
  | {
      request: InventoryCountBarcodeRequest;
      outcome: "ADDED";
      code: string;
      isPrimary: boolean;
    }
  | {
      request: InventoryCountBarcodeRequest;
      outcome: "ALREADY_ON_VARIANT";
      code: string;
    }
  | {
      request: InventoryCountBarcodeRequest;
      outcome: "REJECTED";
      code: string;
      /** INVALID: the code itself is wrong; OWNED_BY_OTHER: another variant has it */
      cause: "INVALID" | "OWNED_BY_OTHER";
      reason: string;
    };

export const BAD_CHECK_DIGIT_REASON =
  "Ez a vonalkód EAN/UPC alakú, de az ellenőrző számjegye hibás. Ellenőrizd a beolvasást, vagy használj belső (nem EAN) kódot.";

export async function addInventoryCountBarcodes(
  transaction: Prisma.TransactionClient,
  input: {
    inventoryCountId: string;
    userId: string;
    via: "line" | "upload";
    requests: readonly InventoryCountBarcodeRequest[];
  },
): Promise<InventoryCountBarcodeOutcome[]> {
  const parsed = input.requests.map((request) => ({
    request,
    parsed: parseBarcode(request.raw),
  }));
  const forms = new Set<string>();
  for (const { parsed: result } of parsed)
    if (result.valid)
      for (const form of equivalentBarcodeCodes(result.code)) forms.add(form);

  const owners = new Map<string, { variantId: string; sku: string }>();
  for (const barcode of forms.size
    ? await transaction.productBarcode.findMany({
        where: { code: { in: [...forms] } },
        select: {
          code: true,
          variantId: true,
          variant: { select: { sku: true } },
        },
      })
    : [])
    owners.set(barcode.code, {
      variantId: barcode.variantId,
      sku: barcode.variant.sku,
    });

  const variantIds = [...new Set(input.requests.map((r) => r.variantId))];
  const barcodeCount = new Map<string, number>();
  for (const { variantId } of variantIds.length
    ? await transaction.productBarcode.findMany({
        where: { variantId: { in: variantIds } },
        select: { variantId: true },
      })
    : [])
    barcodeCount.set(variantId, (barcodeCount.get(variantId) ?? 0) + 1);

  const outcomes: InventoryCountBarcodeOutcome[] = [];
  const added: {
    id: string;
    request: InventoryCountBarcodeRequest;
    code: string;
    isPrimary: boolean;
  }[] = [];
  for (const { request, parsed: result } of parsed) {
    if (!result.valid) {
      outcomes.push({
        request,
        outcome: "REJECTED",
        code: request.raw.trim(),
        cause: "INVALID",
        reason: result.reason,
      });
      continue;
    }
    const code = result.code;
    if (result.eanCheckDigitValid === false) {
      outcomes.push({
        request,
        outcome: "REJECTED",
        code,
        cause: "INVALID",
        reason: BAD_CHECK_DIGIT_REASON,
      });
      continue;
    }
    const owner = equivalentBarcodeCodes(code)
      .map((form) => owners.get(form))
      .find((found) => found !== undefined);
    if (owner?.variantId === request.variantId) {
      outcomes.push({ request, outcome: "ALREADY_ON_VARIANT", code });
      continue;
    }
    if (owner) {
      outcomes.push({
        request,
        outcome: "REJECTED",
        code,
        cause: "OWNED_BY_OTHER",
        reason: `Ez a vonalkód már a(z) ${owner.sku} cikkszámú változathoz tartozik.`,
      });
      continue;
    }
    // the variant's first barcode is its primary one; a variant that has one already gets a second, never a replacement
    const isPrimary = (barcodeCount.get(request.variantId) ?? 0) === 0;
    barcodeCount.set(
      request.variantId,
      (barcodeCount.get(request.variantId) ?? 0) + 1,
    );
    // a second row of the same upload with the same code now meets this one
    for (const form of equivalentBarcodeCodes(code))
      owners.set(form, { variantId: request.variantId, sku: request.sku });
    added.push({ id: randomUUID(), request, code, isPrimary });
    outcomes.push({ request, outcome: "ADDED", code, isPrimary });
  }

  if (added.length) {
    const verifiedAt = new Date();
    // no skipDuplicates: a code another writer took meanwhile fails the transaction, and the caller's retry reads it as owned
    await transaction.productBarcode.createMany({
      data: added.map(({ id, request, code, isPrimary }) => ({
        id,
        variantId: request.variantId,
        code,
        isPrimary,
        type: barcodeType(code),
        source: "INVENTORY_COUNT" as const,
        verifiedById: input.userId,
        verifiedAt,
      })),
    });
    await transaction.auditLog.createMany({
      data: added.map(({ id, request, code, isPrimary }) => ({
        userId: input.userId,
        action: "product-barcode.added-from-inventory-count",
        entityType: "ProductBarcode",
        entityId: id,
        metadata: {
          variantId: request.variantId,
          sku: request.sku,
          code,
          isPrimary,
          inventoryCountId: input.inventoryCountId,
          lineId: request.lineId,
          via: input.via,
          ...(request.row !== undefined ? { row: request.row } : {}),
        },
      })),
    });
  }
  return outcomes;
}
