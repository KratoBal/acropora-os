import {
  CANDIDATE_NAME_THRESHOLD,
  samePartner,
  type MatchOutcome,
} from "./missing-invoice-matching.js";

/**
 * A SZÁLLÍTÓNAK FIZETETT, PÁROSÍTOTT BANKI TERHELÉSEK A PÁROSÍTÓ MOTOR EREDMÉNYÉBŐL (acrobot 70834, kártya 4900497b: a szállítói bankszámlaszám kitöltés bizonyítéka).
 *
 * MIÉRT KELL: a kitöltő eddig a `BankTransactionMatch` táblát olvasta, az viszont csak a KÉZI párosításokat tárolja (élesen 2026-12-12-én egyetlen NAV-pár). A szabály által talált párt a motor
 * minden számításkor újra kiadja (`matchedBy` = RULE), tárolni nem tárolja. Ez a függvény ebből a kimenetből válogatja ki azt, ami egy szállító SZÁMLASZÁMÁNAK bizonyítéka lehet.
 *
 * MIT NEM VESZ BE (és miért): a pár kell hogy EGYÉRTELMŰ legyen (egy számla, megvan vagy csak az eredetije hiányzik, összeg-eltérés nélkül); a terhelés NE legyen kártyás (a kártyás fizetés
 * partner-számlaszáma a kártyaelfogadóé); a számla forrása NAV legyen (ott az adószám hiteles); és a terhelés partner-neve egyezzen a számla szállítójának nevével. Az utolsó a lényeg:
 * egy fizetési közvetítő (SimplePay, Barion, dijnet) átutalásánál a számla szállítója más, mint a terhelés partnere, és a közvetítő számlaszáma egy szállító kitöltéseként maradna meg.
 * A KÉZI párt nem veszi be: azt a betöltő a `BankTransactionMatch` táblából már olvassa (kettős számítás elkerülése).
 */
export interface PairedSupplierDebitInput {
  readonly debit: {
    readonly id: string;
    readonly counterpartyName: string | null;
    readonly counterpartyAccount: string | null;
  };
  /** a terhelés kártyás-e (`isCardTransaction`); a hívó adja, hogy ez a függvény tiszta maradjon */
  readonly card: boolean;
  readonly outcome: Pick<
    MatchOutcome,
    "state" | "documents" | "matchedBy" | "amountDifference"
  >;
}

export interface PairedSupplierDebit {
  readonly debitId: string;
  /** nyers partner-számlaszám, ahogy a bank adta; az ellenőrzést és a normalizálást a betöltő végzi */
  readonly counterpartyAccount: string;
  /** a számla szállítójának adószáma (a NAV-sorból) */
  readonly supplierTaxNumber: string;
}

export function pairedSupplierDebits(
  inputs: readonly PairedSupplierDebitInput[],
): PairedSupplierDebit[] {
  const result: PairedSupplierDebit[] = [];
  for (const { debit, card, outcome } of inputs) {
    if (outcome.matchedBy !== "RULE") continue;
    if (outcome.state !== "FOUND" && outcome.state !== "ORIGINAL_MISSING")
      continue;
    if (outcome.amountDifference || outcome.documents.length !== 1) continue;
    if (card) continue;
    const document = outcome.documents[0]!;
    if (document.source !== "NAV" || !document.supplierTaxNumber) continue;
    const account = (debit.counterpartyAccount ?? "").trim();
    if (account === "" || !debit.counterpartyName) continue;
    if (
      !samePartner(
        document.supplierName,
        debit.counterpartyName,
        CANDIDATE_NAME_THRESHOLD,
      )
    )
      continue;
    result.push({
      debitId: debit.id,
      counterpartyAccount: account,
      supplierTaxNumber: document.supplierTaxNumber,
    });
  }
  return result;
}
