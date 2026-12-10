import type {
  AuthenticatedUser,
  InvoiceCollectionNotInvoiceResponse,
  InvoiceCollectionSuggestion,
  InvoiceCollectionSuggestionAttachment,
  InvoiceCollectionSuggestionDebitPair,
  InvoiceCollectionSuggestionPairNote,
  InvoiceCollectionSuggestionsResponse,
  SuggestionNotInvoiceReason,
  SupplierRuleRefusalCode,
} from "@acropora/types";
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";

import { MissingInvoicesService } from "../missing-invoices.service.js";
import { pairSignals } from "../missing-invoice-pending-suggestions.js";
import { amountlessAccepted, supplierRulesLive } from "./supplier-rule.js";
import { groupCopies, readingOf } from "./suggestion-classify.js";
import { INVOICE_COLLECTION_ENV } from "./invoice-collection.service.js";
import {
  InvoiceCollectionSuggestionsRepository,
  type AttachedRow,
  type SuggestionRow,
} from "./invoice-collection-suggestions.repository.js";

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

/**
 * A DÖNTÉS NÉLKÜL MARADT `UNASSIGNED` FÁJL FIGYELMEZTETÉSI HATÁRA (acrobot 35565,
 * 2026-10-23): ennyi nap után a lista jelzi, és a napi számla-ellenőrzés a darabszámot
 * kapja. AUTOMATIKUS TÖRLÉS NINCS: egy hozzárendeletlen szállítói számla törlése
 * könyvelési adatot vinne el. Csak az elvetés töröl (azonnal, a tartalmat).
 */
export const UNASSIGNED_STALE_AFTER_DAYS = 60;

const DAY_MS = 24 * 60 * 60 * 1000;

const attachment = (row: {
  id: string;
  fileName: string;
  subject: string | null;
  receivedAt: Date | null;
}): InvoiceCollectionSuggestionAttachment => ({
  documentId: row.id,
  fileName: row.fileName,
  subject: row.subject,
  receivedAt: row.receivedAt?.toISOString() ?? null,
});

/** Egy javasolt dokumentum a lista sorává: az olvasó mezői, ha voltak; a mellékletek, a terhelés-pár és a pár hiányának oka (a `list` számolja). */
export function toSuggestion(
  row: SuggestionRow,
  now: Date = new Date(),
  extra: {
    copies?: InvoiceCollectionSuggestionAttachment[];
    receipts?: InvoiceCollectionSuggestionAttachment[];
    debitPair?: InvoiceCollectionSuggestionDebitPair | null;
    pairNote?: InvoiceCollectionSuggestionPairNote | null;
  } = {},
): InvoiceCollectionSuggestion {
  const reading =
    row.textReading && typeof row.textReading === "object"
      ? (row.textReading as Record<string, unknown>)
      : {};
  const gross = reading.gross;
  return {
    documentId: row.id,
    state: row.reviewState === "UNASSIGNED" ? "UNASSIGNED" : "SUGGESTED",
    // from the day the file ARRIVED, not the day it was stored: a re-read stores an old file again (task os-javaslat-elavult-beerkezes)
    stale:
      row.reviewState === "UNASSIGNED" &&
      now.getTime() - (row.receivedAt ?? row.createdAt).getTime() >
        UNASSIGNED_STALE_AFTER_DAYS * DAY_MS,
    fileName: row.fileName,
    sender: row.sender,
    subject: row.subject,
    receivedAt: row.receivedAt?.toISOString() ?? null,
    confidence:
      row.suggestionConfidence === null
        ? null
        : Math.round(Number(row.suggestionConfidence) * 100) / 100,
    decisionRunId: row.suggestionDecisionRunId,
    invoiceNumber: text(reading.invoiceNumber),
    // a Számlázz.hu-forrású szállítónév, különben a szövegből olvasott eladó (t-20261202-javasolt-67-atnezes: a továbbított sorok)
    supplierName: text(reading.supplierName) ?? text(reading.sellerName),
    gross:
      typeof gross === "string" || typeof gross === "number"
        ? String(gross)
        : null,
    currency: text(reading.currency),
    createdAt: row.createdAt.toISOString(),
    ruleRefusal: row.ruleRefusal
      ? {
          reason: row.ruleRefusal as SupplierRuleRefusalCode,
          ruleLabel: row.ruleRefusalLabel,
        }
      : null,
    copies: extra.copies ?? [],
    receipts: extra.receipts ?? [],
    debitPair: extra.debitPair ?? null,
    pairNote: extra.pairNote ?? null,
  };
}

/**
 * A JEV JAVASLATAINAK JÓVÁHAGYÁSA (levél-válogatás terv, 4. szelet; acrobot
 * 25803). Balázs keretdöntése: a Jev csak javasol, ember hagyja jóvá. Egy
 * javaslat addig nem jelölt a Hiányzó számlák között; elfogadva jelölt lesz,
 * elvetve a dokumentum törlődik.
 */
@Injectable()
export class InvoiceCollectionSuggestionsService {
  constructor(
    private readonly repository: InvoiceCollectionSuggestionsRepository,
    @Optional()
    @Inject(INVOICE_COLLECTION_ENV)
    private readonly environment: NodeJS.ProcessEnv = process.env,
    // the token said explicitly (task os-javaslat-terhelespar-di): a Pick<> type emits an `Object` token, which Nest cannot resolve, and
    // with @Optional() the debit pair was silently never computed in live (2026-12-02 .. 12-10)
    @Optional()
    @Inject(MissingInvoicesService)
    private readonly missing?: Pick<
      MissingInvoicesService,
      "openDebitsForSuggestions"
    >,
  ) {}

  /** Az ugyanazon számlaszámú másolatok azonosítói egy főlaphoz (a döntés mindet viszi: egy számlaszám egy sor). */
  private async copyIdsOf(id: string): Promise<string[]> {
    const rows = await this.repository.list();
    return (
      groupCopies(
        rows.map((row) => ({
          id: row.id,
          fileName: row.fileName,
          subject: row.subject,
          sender: row.sender,
          kind: null,
          receivedAt: row.receivedAt,
          textReading: row.textReading,
        })),
      ).get(id) ?? []
    );
  }

  /**
   * A LISTA (Balázs 2026-12-02, task t-20261202-javasolt-szamlak-szures): a döntésre váró sorok, EGY SZÁMLASZÁM EGY SOR (a többi példány a sor másolata), a nyugta a
   * számlájánál; elöl az, amelyiknek a szállítója ÉS összege egy nyitott terheléssel egyezik (acrobot 64552), jelölve, a többi a megszokott sorrendben (a legutóbb
   * érkezett elöl). A kézi elfogadás elve marad: ez csak sorrend és jelzés.
   */
  async list(
    now: Date = new Date(),
  ): Promise<InvoiceCollectionSuggestionsResponse> {
    const rows = await this.repository.list();
    const copiesOf = groupCopies(
      rows.map((row) => ({
        id: row.id,
        fileName: row.fileName,
        subject: row.subject,
        sender: row.sender,
        sha256: row.sha256,
        kind: null,
        receivedAt: row.receivedAt,
        textReading: row.textReading,
      })),
    );
    const copyIds = new Set([...copiesOf.values()].flat());
    const byId = new Map(rows.map((row) => [row.id, row]));
    const mains = rows.filter((row) => !copyIds.has(row.id));
    const receipts = await this.repository.receiptsOf(
      mains.map((row) => row.id),
    );
    const receiptsOf = new Map<string, AttachedRow[]>();
    for (const receipt of receipts)
      receiptsOf.set(receipt.mainDocumentId, [
        ...(receiptsOf.get(receipt.mainDocumentId) ?? []),
        receipt,
      ]);
    const debits = this.missing
      ? await this.missing.openDebitsForSuggestions()
      : null;
    const built = mains.map((row) => {
      const document = {
        sender: row.sender,
        receivedAt: row.receivedAt,
        createdAt: row.createdAt,
        textReading: row.textReading,
      };
      let debitPair: InvoiceCollectionSuggestionDebitPair | null = null;
      let pairNote: InvoiceCollectionSuggestionPairNote | null = null;
      if (debits) {
        const signals = debits.map((debit) => ({
          debit,
          ...pairSignals(debit, document),
        }));
        const paired = signals.find(
          (s) => s.inWindow && s.byAmount && s.bySender,
        );
        if (paired)
          debitPair = {
            itemId: paired.debit.itemId,
            month: paired.debit.month,
            bookingDate: paired.debit.bookingDate,
            partner: paired.debit.partner,
            amount: paired.debit.amount,
            currency: paired.debit.currency,
          };
        else
          pairNote =
            readingOf(row.textReading).gross === null
              ? "NO_AMOUNT"
              : signals.some((s) => s.inWindow && s.bySender)
                ? "AMOUNT_DIFFERS"
                : "NO_OPEN_DEBIT";
      }
      return toSuggestion(row, now, {
        copies: (copiesOf.get(row.id) ?? []).flatMap((id) => {
          const copy = byId.get(id);
          return copy ? [attachment(copy)] : [];
        }),
        receipts: (receiptsOf.get(row.id) ?? []).map(attachment),
        debitPair,
        pairNote,
      });
    });
    // elöl a terhelés-párral rendelkező (a sorrendjük a megszokott), a többi a megszokott sorrendben
    const items = [
      ...built.filter((item) => item.debitPair),
      ...built.filter((item) => !item.debitPair),
    ];
    return {
      items,
      notInvoiceCount: await this.repository.notInvoiceCount(),
      staleAfterDays: UNASSIGNED_STALE_AFTER_DAYS,
      staleCount: items.filter((item) => item.stale).length,
      supplierRules: {
        live: supplierRulesLive(this.environment),
        amountlessAccepted: amountlessAccepted(this.environment),
      },
    };
  }

  /** A "Nem számla" kupac, okkal (a lap magyarul írja ki). */
  async notInvoice(): Promise<InvoiceCollectionNotInvoiceResponse> {
    return {
      items: (await this.repository.notInvoiceList()).map((row) => {
        const reading = readingOf(row.textReading);
        return {
          documentId: row.id,
          fileName: row.fileName,
          sender: row.sender,
          subject: row.subject,
          receivedAt: row.receivedAt?.toISOString() ?? null,
          reason: (row.reviewReason ??
            "UNREADABLE") as SuggestionNotInvoiceReason,
          invoiceNumber: reading.invoiceNumber,
          gross: reading.gross,
          currency: reading.currency,
        };
      }),
    };
  }

  async restore(id: string, user: AuthenticatedUser): Promise<void> {
    if (!(await this.repository.restore(id, user.id)))
      throw new ConflictException(
        "Ez a dokumentum nincs a Nem számla kupacban (már visszaállították, vagy nem létezik).",
      );
  }

  async file(id: string): Promise<{ fileName: string; content: Uint8Array }> {
    const file = await this.repository.file(id);
    if (!file)
      throw new NotFoundException("Nincs ilyen döntésre váró javaslat.");
    return file;
  }

  async accept(id: string, user: AuthenticatedUser): Promise<void> {
    if (!(await this.repository.accept(id, user.id, await this.copyIdsOf(id))))
      throw new ConflictException(
        "Erről a javaslatról már döntöttek, vagy nem létezik.",
      );
  }

  async reject(id: string, user: AuthenticatedUser): Promise<void> {
    if (!(await this.repository.reject(id, user.id, await this.copyIdsOf(id))))
      throw new ConflictException(
        "Erről a javaslatról már döntöttek, vagy nem létezik.",
      );
  }
}
