import type { Prisma } from "@acropora/database";

import {
  acceptedPages,
  doseStands,
  packSizeStands,
  type FieldRunResult,
} from "./disputed-dose.js";
import {
  modeAllowsDose,
  type LatestModeResult,
  type ModeFact,
} from "./disputed-dosing-mode.js";

/** The client or a transaction: the caller reads with its own. */
export type DoseDisputeDatabase = Pick<
  Prisma.TransactionClient,
  "productKnowledgeFact" | "productEnrichmentFieldResult"
>;

/** A product with an accepted `dosing` fact; `byRule`: no person accepted it. */
export interface AcceptedDoseOf {
  productId: string;
  byRule: boolean;
}

/**
 * OF THE PRODUCTS WITH AN ACCEPTED DOSE, THE ONES WHOSE DOSE IS DISPUTED: their
 * `dosingMode` is (`modeAllowsDose`), or a later run disputes a dose only the
 * rule accepted (`doseStands`).
 *
 * ONE RULE FOR EVERY READER THAT ACTS ON A DOSE (card 654757f2): the AI product
 * search does not send it, and the run-out reminder does not count a day from
 * it. A reader of the facts alone cannot tell: a disputed mode is no fact, or a
 * fact without a value, and looks like a mode nobody recorded.
 */
export async function productsWithDisputedDose(
  db: DoseDisputeDatabase,
  doses: readonly AcceptedDoseOf[],
): Promise<ReadonlySet<string>> {
  if (doses.length === 0) return new Set();
  const [mode, dose] = await Promise.all([
    withDisputedMode(
      db,
      doses.map((d) => d.productId),
    ),
    withDisputedValue(
      db,
      "dosing",
      doseStands,
      doses.filter((d) => d.byRule).map((d) => d.productId),
    ),
  ]);
  return new Set([...mode, ...dose]);
}

/**
 * OF THE PRODUCTS WHOSE `packSize` ONLY THE RULE ACCEPTED, THE ONES A LATER RUN
 * DISPUTES (`packSizeStands`; card 5913d106). Apart from the dose on purpose:
 * the search says the dose and never the pack, so only a reader that counts
 * from the pack asks.
 */
export async function productsWithDisputedPackSize(
  db: DoseDisputeDatabase,
  acceptedByRule: readonly string[],
): Promise<ReadonlySet<string>> {
  return new Set(
    await withDisputedValue(db, "packSize", packSizeStands, acceptedByRule),
  );
}

/** The finished checks' results of a field, as the knowledge service reads them. */
const finishedResultsOf = (field: string, productIds: readonly string[]) =>
  ({
    field,
    check: {
      productId: { in: [...productIds] },
      run: { status: { in: ["COMPLETED", "LIMIT_REACHED"] } },
    },
  }) satisfies Prisma.ProductEnrichmentFieldResultWhereInput;
const NEWEST_FIRST = [
  { check: { checkedAt: "desc" } },
  { id: "desc" },
] satisfies Prisma.ProductEnrichmentFieldResultOrderByWithRelationInput[];

async function withDisputedMode(
  db: DoseDisputeDatabase,
  productIds: readonly string[],
): Promise<string[]> {
  const [facts, results] = await Promise.all([
    db.productKnowledgeFact.findMany({
      where: {
        productId: { in: [...productIds] },
        scopeKey: "",
        field: "dosingMode",
      },
      select: {
        productId: true,
        status: true,
        value: true,
        acceptedByRule: true,
      },
    }),
    db.productEnrichmentFieldResult.findMany({
      where: finishedResultsOf("dosingMode", productIds),
      orderBy: NEWEST_FIRST,
      select: {
        status: true,
        value: true,
        check: { select: { productId: true } },
      },
    }),
  ]);
  const fact = new Map<string, ModeFact>(facts.map((f) => [f.productId, f]));
  // a run that found no mode says nothing of it: it does not end a dispute
  const latest = new Map<string, LatestModeResult>();
  for (const result of results)
    if (result.status !== "MISSING" && !latest.has(result.check.productId))
      latest.set(result.check.productId, result);
  return productIds.filter(
    (id) => !modeAllowsDose(fact.get(id) ?? null, latest.get(id) ?? null),
  );
}

async function withDisputedValue(
  db: DoseDisputeDatabase,
  field: "dosing" | "packSize",
  stands: typeof doseStands,
  productIds: readonly string[],
): Promise<string[]> {
  if (productIds.length === 0) return [];
  const [facts, results] = await Promise.all([
    db.productKnowledgeFact.findMany({
      where: {
        productId: { in: [...productIds] },
        scopeKey: "",
        field,
      },
      select: {
        productId: true,
        value: true,
        acceptedByRule: true,
        // the pages' addresses stay here: only the decision leaves
        fieldResult: { select: { evidence: true } },
      },
    }),
    db.productEnrichmentFieldResult.findMany({
      where: finishedResultsOf(field, productIds),
      orderBy: NEWEST_FIRST,
      select: {
        status: true,
        value: true,
        evidence: true,
        check: {
          select: {
            productId: true,
            fetches: {
              where: { outcome: "FETCHED" },
              select: { url: true },
            },
          },
        },
      },
    }),
  ]);
  const byProduct = new Map<string, FieldRunResult[]>();
  for (const { status, value, evidence, check } of results)
    byProduct.set(check.productId, [
      ...(byProduct.get(check.productId) ?? []),
      {
        status,
        value,
        pages: acceptedPages(evidence),
        read: check.fetches.map((f) => f.url),
      },
    ]);
  return facts
    .filter(
      (fact) =>
        !stands(
          {
            value: fact.value,
            acceptedByRule: fact.acceptedByRule,
            pages: acceptedPages(fact.fieldResult.evidence),
          },
          byProduct.get(fact.productId) ?? [],
        ),
    )
    .map((fact) => fact.productId);
}
