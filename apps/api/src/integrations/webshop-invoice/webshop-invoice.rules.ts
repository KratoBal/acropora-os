/**
 * MELYIK SZÁMLÁKAT LÁTJA A VENDÉG A RENDELÉSÉHEZ (V1.1; tiszta szabály, a sorokat a tároló adja).
 *
 * A vendég a SAJÁT rendelésének számláját kapja, és csak azt, ami valódi, kiállított számla:
 *  - kimenő (a bejövő a beszállítóké), kiállítva (`ISSUED`), van tárolt PDF-je;
 *  - típusa számla, előlegszámla, végszámla vagy helyesbítő számla (a vevőnek jogilag az utóbbi is számla, amit meg kell kapnia:
 *    barracuda, #2201 review; a díjbekérő, a szállítólevél és a sztornó nem);
 *  - a sztornózott számla kimarad: egy érvénytelenített számla letöltése félrevezetne.
 * A sorrend a kiállítás ideje, a legrégebbi elöl.
 */
export const GUEST_INVOICE_TYPES = [
  "INVOICE",
  "ADVANCE_INVOICE",
  "FINAL_INVOICE",
  "CORRECTION",
] as const;

export interface InvoiceCandidate {
  id: string;
  direction: string;
  status: string;
  documentType: string;
  pdfStorageKey: string | null;
  invoiceNumber: string | null;
  issueDate: Date | null;
}

export interface GuestInvoice {
  id: string;
  invoiceNumber: string | null;
  documentType: (typeof GUEST_INVOICE_TYPES)[number];
  issueDate: string | null;
}

export function guestInvoicesOf(
  candidates: readonly InvoiceCandidate[],
  /** a sztornózott számlák azonosítói (kiállított STORNO sor hivatkozik rájuk) */
  stornoedIds: ReadonlySet<string>,
): GuestInvoice[] {
  return candidates
    .filter(
      (row) =>
        row.direction === "OUTBOUND" &&
        row.status === "ISSUED" &&
        row.pdfStorageKey !== null &&
        (GUEST_INVOICE_TYPES as readonly string[]).includes(row.documentType) &&
        !stornoedIds.has(row.id),
    )
    .sort(
      (a, b) =>
        (a.issueDate?.getTime() ?? 0) - (b.issueDate?.getTime() ?? 0) ||
        a.id.localeCompare(b.id),
    )
    .map((row) => ({
      id: row.id,
      invoiceNumber: row.invoiceNumber,
      documentType: row.documentType as GuestInvoice["documentType"],
      issueDate: row.issueDate ? row.issueDate.toISOString() : null,
    }));
}

export const MAIL_PAUSE_MS = 15 * 60_000;
export const MAIL_PER_DAY = 3;
/** Surely failed requests do not hold the next one, but they have their own ceiling: each spends from the common hourly one. */
export const MAIL_FAILURES_PER_DAY = 10;

export type MailRequestState =
  "SENDING" | "SENT" | "UNCERTAIN" | "PARTIAL" | "FAILED";

export interface PastMailRequest {
  state: MailRequestState;
  sentInvoiceIds: readonly string[];
  createdAt: Date;
}

export type MailRequestDecision =
  | { kind: "send"; alreadySent: readonly string[] }
  | { kind: "paused" }
  | { kind: "daily_limit" };

/**
 * MAY ANOTHER E-MAIL REQUEST OF THIS ORDER GO (card 485f2191). A request that surely sent nothing new does not count among the
 * sent ones (ten such a day is the most). One that went out, may have gone, or is still going holds the next for 15 minutes; three a
 * day that sent anything is the most. After a partly sent request the next one may go at once, and sends only what is missing.
 */
export function mailRequestDecision(
  /** the order's requests of the last 24 hours */
  past: readonly PastMailRequest[],
  now: Date,
): MailRequestDecision {
  const counted = past.filter((request) => request.state !== "FAILED");
  if (past.length - counted.length >= MAIL_FAILURES_PER_DAY)
    return { kind: "daily_limit" };
  const held = counted.some(
    (request) =>
      request.state !== "PARTIAL" &&
      now.getTime() - request.createdAt.getTime() < MAIL_PAUSE_MS,
  );
  if (held) return { kind: "paused" };
  if (counted.length >= MAIL_PER_DAY) return { kind: "daily_limit" };
  // the latest one that sent anything: a failure in between does not make the partly sent go again
  const last = counted.reduce<PastMailRequest | null>(
    (latest, request) =>
      !latest || request.createdAt > latest.createdAt ? request : latest,
    null,
  );
  return {
    kind: "send",
    alreadySent: last?.state === "PARTIAL" ? last.sentInvoiceIds : [],
  };
}
