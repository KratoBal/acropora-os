import { Prisma } from "@acropora/database";
import type {
  DueInvoiceAccountSource,
  DueInvoiceCredit,
  DueInvoiceItem,
  DueInvoicesResponse,
  IncomingDocumentListItem,
  ProbablyNotTransferEvidence,
  ProbablyNotTransferItem,
} from "@acropora/types";

import { invoiceNumberKey } from "./external-billing-one-row.js";

/**
 * LEJÁRÓ SZÁMLÁK, AZ 1. SZELET: a lista (Balázs, Acropora OS szál, 2026-11-20 14:50 UTC; acrobot 58227, 58229). Tiszta függvény a
 * Bejövő számlák listájának soraiból (`incomingListItems`: ugyanaz a kifizetettség, ugyanaz a banki párosítás), új logika nélkül.
 *
 * MELYIK SOR: Számlázz.hu-ból érkezett fizetendő számla (`SZ`, `VS`, `ES`: a jóváíró, a sztornó és a díjbekérő nem), nem
 * sztornózott, nem „nem könyvelendő”, ÁTUTALÁSOS fizetési móddal (a mód szövege „utal” szót tartalmaz, ékezet nélkül mérve), és
 * még nincs teljesen kifizetve (a hátralék pozitív). A fizetési mód HIÁNYA nem zárja ki a sort: „nincs adat” jelzéssel marad
 * (Balázs jóváhagyta), mert egy csendben kieső tétel rosszabb egy jelzett tételnél. Egy másik módú (készpénz, bankkártya) sor kiesik.
 *
 * SORREND (Balázs jóváhagyta, 2026-11-20 14:51 UTC): a LEJÁRT, ki nem fizetett tételek elöl, külön jelölve, a legrégebben lejárt
 * legfelül; utána a mai vagy későbbi határidők növekvően (a határidőhöz legközelebbi elöl); a határidő nélküliek a végén. Azonos
 * határidőnél a cég neve, majd a számla száma dönt.
 *
 * A „VALÓSZÍNŰLEG NEM UTALANDÓ” SZAKASZ (acrobot 58830, nautilus 58712): a fizetési mód NÉLKÜLI sorok közül az, amelynek szállítójánál a MÁSIK számláit kártyával fizettük (`notTransferEvidence`), nem a főlistába,
 * hanem külön szakaszba kerül az okkal. NEM esik ki (Balázs szabálya), csak nem az utalandó összegben áll; az átutalás szavával jelölt sor soha nem kerül ide: a számla saját szava erősebb a szállító múltjánál.
 *
 * KÖZLEMÉNY: alapból a számla száma. Egy „a számla PDF-je más közleményt kér” olvasat az adatban ma NINCS (a `bankReference` a
 * banki terhelés közleményéből olvasott hivatkozás, nem a PDF kérése), ezért minden sor az alapértelmezést jelöli.
 */

/** A fizetendő feed-típusok: számla, végszámla, előlegszámla (a `feed-backfill.ts` ugyanezt a három kódot használja). */
export const PAYABLE_KINDS: ReadonlySet<string> = new Set(["SZ", "VS", "ES"]);

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "");

/** Átutalásos-e a számlán álló fizetési mód: „Átutalás”, „Banki átutalás”, „Utalás”, „Előre utalás”. */
export const isTransferMethod = (method: string | null): boolean =>
  method !== null && fold(method).toLowerCase().includes("utal");

/** Napok különbsége két `ÉÉÉÉ-HH-NN` nap között (a kisebb a korábbi). */
const dayGap = (from: string, to: string) =>
  Math.round(
    (Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10)) -
      Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10))) /
      86_400_000,
  );

const blank = (value: string | null | undefined) =>
  value === null || value === undefined || value.trim() === "";

/**
 * THE SUPPLIER'S CREDIT, STORNO AND CORRECTIVE DOCUMENTS (card 74aae2d1, slice 3; murena's review of the due list, 2026-12-11).
 * Measured on the live data 2026-12-12 (acrobot 70795): four such rows, all with a NEGATIVE gross in HUF; the three stornos (SS) name
 * the invoice they reverse (`hivszamlaszam`), the one corrective (HS, MVM, -78 700 Ft) names none; no credit note (JS) yet.
 *   - A document that REFERENCES an invoice on the list (same supplier, same currency) is subtracted from its outstanding, and the
 *     row names it. A storno whose original is already marked cancelled never meets its row (the row is out), so nothing counts twice;
 *     one whose original is still listed brings it to zero, and the row drops like any paid one.
 *   - The reference is compared by `invoiceNumberKey` (spacing and case do not make another invoice; barracuda 70804): a storno
 *     naming "sz 2026/123" meets the invoice "SZ2026/123". An exact-text match let such a storno vanish, and the reversed invoice stay
 *     payable in full, silently.
 *   - A document that is NOT subtracted is never silent: every open row of the same supplier and currency names it, so it is seen
 *     before paying. That is a document WITHOUT a reference (which invoice it reduces is a person's call), and one whose reference
 *     meets no listed row (the original is paid, paid in cash, or not in the feed at all).
 *   - The one exception: a document whose original is in the feed and marked CANCELLED did its job (the original is off the list), so
 *     it is not repeated on every later invoice of the supplier.
 * Only a negative gross counts: a positive corrective raises what is owed, and is not a credit.
 * The supplier match by the tax number's core can join two members of a VAT group (they invoice under the group's number): the
 * subtracting branch also needs the exact invoice reference and the currency, and the naming branch only names, so the risk is a line.
 */
export const CREDIT_KINDS: ReadonlySet<string> = new Set(["JS", "SS", "HS"]);

export interface DueCreditDocument {
  kindCode: string;
  documentNumber: string;
  /** `ÉÉÉÉ-HH-NN` */
  issueDate: string;
  grossAmount: string;
  currency: string;
  supplierName: string;
  supplierTaxNumber: string | null;
  referencedInvoiceNumber: string | null;
  cancelled: boolean;
}

/** The same supplier: by the tax number's core (the first eight digits) when both have one, otherwise by the name. */
const sameSupplier = (
  a: { supplierName: string; supplierTaxNumber: string | null },
  b: { supplierName: string; supplierTaxNumber: string | null },
) => {
  const core = (tax: string | null) =>
    (tax ?? "").replace(/\D/g, "").slice(0, 8);
  if (core(a.supplierTaxNumber) && core(b.supplierTaxNumber))
    return core(a.supplierTaxNumber) === core(b.supplierTaxNumber);
  return (
    a.supplierName.trim().toLowerCase() === b.supplierName.trim().toLowerCase()
  );
};

const asCredit = (doc: DueCreditDocument): DueInvoiceCredit => ({
  kindCode: doc.kindCode.toUpperCase(),
  documentNumber: doc.documentNumber,
  issueDate: doc.issueDate,
  amount: new Prisma.Decimal(doc.grossAmount).toFixed(
    doc.currency === "HUF" ? 0 : 2,
  ),
  currency: doc.currency,
  referencedInvoiceNumber: blank(doc.referencedInvoiceNumber)
    ? null
    : doc.referencedInvoiceNumber!.trim(),
});

/** Does the credit reference this document (same supplier, same currency, the number compared by `invoiceNumberKey`)? */
const references = (
  doc: DueCreditDocument,
  item: Pick<
    IncomingDocumentListItem,
    "documentNumber" | "currency" | "supplierName" | "supplierTaxNumber"
  >,
) =>
  !blank(doc.referencedInvoiceNumber) &&
  invoiceNumberKey(doc.referencedInvoiceNumber!) ===
    invoiceNumberKey(item.documentNumber) &&
  doc.currency === item.currency &&
  sameSupplier(doc, item);

export function buildDueInvoices(input: {
  items: readonly IncomingDocumentListItem[];
  /** a sor azonosítója -> a cég bankszámlaszáma (a lista sora nem hordozza); a sor saját adata, ennek hiányában a pótlás (`supplier-bank-account-resolve.ts`) */
  bankAccounts: ReadonlyMap<string, string | null>;
  /** a sor azonosítója -> a pótolt számlaszám forrása; ami nincs benne, annak a számlaszáma a sor SAJÁT adata (`OWN`) */
  bankAccountSources?: ReadonlyMap<string, DueInvoiceAccountSource>;
  /**
   * a sor azonosítója -> miért valószínűleg nem utalandó: a szállító kártyás múltja (`cardPaidSupplierEvidence`) vagy a bank saját díjának levonása (`bankDeductionEvidence`); ami nincs benne, az utalandó.
   * A betöltő egyesíti a kettőt (a kártyás ok elöl, mert a számla saját PDF-je is azt vizsgálja).
   */
  notTransferEvidence?: ReadonlyMap<string, ProbablyNotTransferEvidence>;
  /** the supplier's credit, storno and corrective documents (`CREDIT_KINDS`); absent: none */
  credits?: readonly DueCreditDocument[];
  /** `ÉÉÉÉ-HH-NN`, Budapest */
  today: string;
}): DueInvoicesResponse {
  const { today } = input;
  const credits = (input.credits ?? []).filter(
    (doc) =>
      CREDIT_KINDS.has(doc.kindCode.toUpperCase()) &&
      !doc.cancelled &&
      new Prisma.Decimal(doc.grossAmount).lt(0) &&
      // the original is in the feed and cancelled: the storno did its job, nothing to subtract or to name
      !input.items.some(
        (item) =>
          item.cancelled &&
          PAYABLE_KINDS.has(item.kindCode.toUpperCase()) &&
          references(doc, item),
      ),
  );
  // the credits subtracted from a row (also from one that then dropped as settled); the rest is named on the supplier's open rows
  const applied = new Set<DueCreditDocument>();
  const rows: DueInvoiceItem[] = [];
  const notTransfer: ProbablyNotTransferItem[] = [];
  for (const item of input.items) {
    if (!PAYABLE_KINDS.has(item.kindCode.toUpperCase())) continue;
    if (item.cancelled || item.notBookable) continue;
    if (item.paymentState === "PAID") continue;
    const methodMissing = blank(item.paymentMethod);
    if (!methodMissing && !isTransferMethod(item.paymentMethod)) continue;
    if (item.grossAmount === null) continue;
    const referencing = credits.filter((doc) => references(doc, item));
    for (const doc of referencing) applied.add(doc);
    // the referencing documents' (negative) gross comes off the outstanding
    const outstanding = referencing.reduce(
      (sum, doc) => sum.plus(new Prisma.Decimal(doc.grossAmount)),
      new Prisma.Decimal(item.grossAmount).minus(
        new Prisma.Decimal(item.paidAmount),
      ),
    );
    if (!outstanding.gt(0)) continue;
    const account = input.bankAccounts.get(item.id) ?? null;
    const dueDate = item.dueDate;
    const overdue = dueDate !== null && dueDate < today;
    const row: DueInvoiceItem = {
      id: item.id,
      documentNumber: item.documentNumber,
      supplierName: item.supplierName,
      dueDate,
      overdue,
      daysOverdue: overdue ? dayGap(dueDate, today) : null,
      supplierBankAccount: blank(account) ? null : account!.trim(),
      supplierBankAccountSource: blank(account)
        ? null
        : (input.bankAccountSources?.get(item.id) ?? "OWN"),
      outstanding: outstanding.toFixed(item.currency === "HUF" ? 0 : 2),
      currency: item.currency,
      reference: item.documentNumber,
      referenceIsDefault: true,
      paymentMethod: methodMissing ? null : item.paymentMethod,
      missing: {
        dueDate: dueDate === null,
        supplierBankAccount: blank(account),
        paymentMethod: methodMissing,
      },
      ...(referencing.length ? { credits: referencing.map(asCredit) } : {}),
    };
    const evidence = methodMissing
      ? input.notTransferEvidence?.get(item.id)
      : undefined;
    if (evidence) notTransfer.push({ ...row, evidence });
    else rows.push(row);
  }
  // what no row subtracted is named on every open row of the same supplier and currency (after the loop: a later row may apply it)
  const itemsById = new Map(input.items.map((item) => [item.id, item]));
  for (const row of [...rows, ...notTransfer]) {
    const item = itemsById.get(row.id)!;
    const unapplied = credits.filter(
      (doc) =>
        !applied.has(doc) &&
        doc.currency === item.currency &&
        sameSupplier(doc, item),
    );
    if (unapplied.length) row.unappliedCredits = unapplied.map(asCredit);
  }
  // a lejárt tételek a legkorábbi határidejük miatt eleve elöl állnak, tehát a csoportosítás csak a határidő nélkülieket választja le
  const group = (row: DueInvoiceItem) => (row.dueDate === null ? 1 : 0);
  const order = (a: DueInvoiceItem, b: DueInvoiceItem) =>
    group(a) - group(b) ||
    (a.dueDate ?? "").localeCompare(b.dueDate ?? "") ||
    a.supplierName.localeCompare(b.supplierName, "hu") ||
    a.documentNumber.localeCompare(b.documentNumber);
  rows.sort(order);
  notTransfer.sort(order);
  const sumByCurrency = (list: readonly DueInvoiceItem[]) => {
    const totals = new Map<string, Prisma.Decimal>();
    for (const row of list)
      totals.set(
        row.currency,
        (totals.get(row.currency) ?? new Prisma.Decimal(0)).plus(
          row.outstanding,
        ),
      );
    return [...totals]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, sum]) => ({
        currency,
        outstanding: sum.toFixed(currency === "HUF" ? 0 : 2),
      }));
  };
  return {
    asOf: today,
    items: rows,
    probablyNotTransfer: notTransfer,
    summary: {
      count: rows.length,
      overdue: rows.filter((r) => r.overdue).length,
      withMissingData: rows.filter(
        (r) =>
          r.missing.dueDate ||
          r.missing.supplierBankAccount ||
          r.missing.paymentMethod,
      ).length,
      totals: sumByCurrency(rows),
      probablyNotTransfer: {
        count: notTransfer.length,
        totals: sumByCurrency(notTransfer),
      },
    },
  };
}
