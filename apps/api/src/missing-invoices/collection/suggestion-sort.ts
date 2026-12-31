import { SAME_INVOICE } from "../../billing/incoming-closed-copy.js";
import {
  classifySuggestion,
  groupCopies,
  isReceiptName,
  receiptOwners,
  type ClassifiableDocument,
  type NotInvoiceReason,
} from "./suggestion-classify.js";

/**
 * A MOSTANI DÖNTÉSRE VÁRÓ LISTA EGYSZERI ÁTSOROLÁSA (Balázs 2026-12-02, task t-20261202-javasolt-szamlak-szures; acrobot 64550, 64562): a `suggestion-classify.ts` szabálya
 * a már a listán álló `UNASSIGNED` dokumentumokra. Törlés NINCS: ami nem olvasható számla, a „Nem számla” kupacba kerül (oka a `reviewReason`), a nyugta, aminek a
 * számlája a listán vagy a tárolt dokumentumok között van, a számla melléklete lesz. A Jev javaslata (`SUGGESTED`) kimarad: azt ember már látta jelzésként.
 *
 * ALAPBÓL SZÁRAZ (`own-invoice-mark` mintájára): a jelentés megmondja, mi hova menne, az `--apply` ír, az `--undo` visszaáll. Az írás FELTÉTELES (csak a még `UNASSIGNED` sorra
 * hat), tehát egy közben meghozott döntést nem ír felül.
 */
/**
 * Amit az `--undo` visszaállít: ami ezzel (vagy a Javasolt számlák lapján) került félre. A bejövő számla átnézésénél lezárt másolat (`SAME_INVOICE`,
 * kártya 92b141d0) NEM: az a számla adatlapjáról vonható vissza, és nem erre a listára való.
 */
export const undoWhere = (ids: readonly string[]) => ({
  reviewState: { in: ["NOT_INVOICE", "RECEIPT", "COPY"] },
  // a NULL ok külön ág: az SQL „nem egyenlő” a NULL sort kihagyná
  OR: [{ reviewReason: null }, { reviewReason: { not: SAME_INVOICE } }],
  ...(ids.length > 0 ? { id: { in: [...ids] } } : {}),
});

export interface SortRow extends ClassifiableDocument {
  id: string;
  receivedAt: Date | null;
}

export interface SortDeps {
  /** A listán álló, döntésre váró (`UNASSIGNED`) dokumentumok. */
  pending: () => Promise<readonly SortRow[]>;
  /** A tárolt, nem nyugta, nem a listán álló dokumentumok (a nyugta főszámlájának keresésére): `reviewState = NULL`. */
  stored: () => Promise<readonly SortRow[]>;
  /** A kupacba küldés, okonként: a feltételes írás után a ténylegesen átírt sorok száma. */
  pile: (ids: readonly string[], reason: NotInvoiceReason) => Promise<number>;
  /** A nyugta a főszámlájához kötése. */
  attach: (receiptId: string, mainId: string) => Promise<number>;
}

export interface SortReport {
  total: number;
  /** A listán maradók (számla), a nyugták nélkül és a másolatokkal együtt. */
  invoices: number;
  pile: Record<NotInvoiceReason, string[]>;
  receipts: { receiptId: string; mainId: string; mainIsStored: boolean }[];
  /** A listán maradó saját sorok között az ugyanazon számlaszámú másolatok: a lap egy sorba vonja őket (nem írás). */
  copyGroups: number;
  copies: number;
  /** Az `--apply` ténylegesen átírt sorai. */
  written: { pile: number; receipts: number };
}

const REASONS: NotInvoiceReason[] = [
  "ORDER_CONFIRMATION",
  "PROFORMA",
  "LEGAL",
  "OTHER_DOCUMENT",
  "REMINDER",
  "UNREADABLE",
  "TEST_REDIRECT",
  "ZERO_TOTAL",
  "NOTICE",
];

export async function sortSuggestions(
  deps: SortDeps,
  apply: boolean,
): Promise<SortReport> {
  const pending = await deps.pending();
  const pile = Object.fromEntries(
    REASONS.map((reason) => [reason, [] as string[]]),
  ) as Record<NotInvoiceReason, string[]>;
  const keep: SortRow[] = [];
  for (const row of pending) {
    const result = classifySuggestion(row);
    if (result.kind === "NOT_INVOICE") pile[result.reason].push(row.id);
    else keep.push(row);
  }
  // a nyugta főszámlája: a listán maradó számlák és a tárolt dokumentumok között
  const stored = await deps.stored();
  const storedIds = new Set(stored.map((row) => row.id));
  const owners = receiptOwners([
    ...keep,
    ...stored.filter((row) => !isReceiptName(row.fileName)),
  ]);
  const receipts = keep.flatMap((row) => {
    const mainId = owners.get(row.id);
    return mainId
      ? [{ receiptId: row.id, mainId, mainIsStored: storedIds.has(mainId) }]
      : [];
  });
  const receiptIds = new Set(receipts.map((r) => r.receiptId));
  const own = keep.filter((row) => !receiptIds.has(row.id));
  const copies = groupCopies(own);
  const report: SortReport = {
    total: pending.length,
    invoices: keep.length,
    pile,
    receipts,
    copyGroups: copies.size,
    copies: [...copies.values()].reduce((sum, ids) => sum + ids.length, 0),
    written: { pile: 0, receipts: 0 },
  };
  if (apply) {
    for (const reason of REASONS)
      if (pile[reason].length > 0)
        report.written.pile += await deps.pile(pile[reason], reason);
    for (const receipt of receipts)
      report.written.receipts += await deps.attach(
        receipt.receiptId,
        receipt.mainId,
      );
  }
  return report;
}

export const REASON_LABELS: Record<NotInvoiceReason, string> = {
  ORDER_CONFIRMATION: "Rendelés-visszaigazolás",
  PROFORMA: "Díjbekérő",
  LEGAL: "Jogi tájékoztató",
  OTHER_DOCUMENT: "Ajánlat vagy szerződés",
  REMINDER: "Fizetési emlékeztető",
  UNREADABLE: "Olvashatatlan (nincs számlaszám)",
  TEST_REDIRECT: "A teszt szerver levele (próbacímre terítve)",
  ZERO_TOTAL: "Nulla összegű számla",
  NOTICE: "Értesítő, munkalap vagy űrlap",
};

/** A jelentés szövege (a száraz és az éles futás ugyanazt írja, a szám mondja meg, mi történt). */
export function sortReport(report: SortReport, apply: boolean): string {
  const pileTotal = REASONS.reduce((sum, r) => sum + report.pile[r].length, 0);
  const lines = [
    `összes döntésre váró: ${report.total}`,
    `a listán marad (számla): ${report.invoices}, ebből nyugta a számlájához: ${report.receipts.length} (tárolt számlához: ${report.receipts.filter((r) => r.mainIsStored).length})`,
    `„Nem számla” kupac: ${pileTotal}`,
    ...REASONS.filter((r) => report.pile[r].length > 0).map(
      (r) => `  ${REASON_LABELS[r]}: ${report.pile[r].length}`,
    ),
    `a lap egy sorba vonja a másolatokat: ${report.copyGroups} számlaszám, ${report.copies} másolat (nem írás)`,
  ];
  if (apply)
    lines.push(
      `átírva: kupac ${report.written.pile} / ${pileTotal}, nyugta ${report.written.receipts} / ${report.receipts.length}`,
    );
  return `${lines.join("\n")}\n`;
}
