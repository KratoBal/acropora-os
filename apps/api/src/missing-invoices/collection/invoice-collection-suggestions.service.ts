import type {
  AuthenticatedUser,
  InvoiceCollectionBeforeBankData,
  InvoiceCollectionNotInvoiceResponse,
  InvoiceCollectionRejectBeforeResult,
  InvoiceCollectionSuggestion,
  InvoiceCollectionSuggestionAttachment,
  InvoiceCollectionSuggestionDebitPair,
  InvoiceCollectionSuggestionPairNote,
  InvoiceCollectionSuggestionsResponse,
  SuggestionNotInvoiceReason,
  SupplierRuleRefusalCode,
} from "@acropora/types";
import {
  BadRequestException,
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

const debitPairOf = (
  debit: InvoiceCollectionSuggestionDebitPair,
): InvoiceCollectionSuggestionDebitPair => ({
  itemId: debit.itemId,
  month: debit.month,
  bookingDate: debit.bookingDate,
  partner: debit.partner,
  amount: debit.amount,
  currency: debit.currency,
});

/** Egy javasolt dokumentum a lista sorává: az olvasó mezői, ha voltak; a mellékletek, a terhelés-pár és a pár hiányának oka (a `list` számolja). */
export function toSuggestion(
  row: SuggestionRow,
  now: Date = new Date(),
  extra: {
    copies?: InvoiceCollectionSuggestionAttachment[];
    receipts?: InvoiceCollectionSuggestionAttachment[];
    debitPair?: InvoiceCollectionSuggestionDebitPair | null;
    amountPair?: InvoiceCollectionSuggestionDebitPair | null;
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
    senderNotVerified: row.senderCheck === "NOT_VERIFIED",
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
    amountPair: extra.amountPair ?? null,
    pairNote: extra.pairNote ?? null,
  };
}

/**
 * A JEV JAVASLATAINAK JÓVÁHAGYÁSA (levél-válogatás terv, 4. szelet; acrobot
 * 25803). Balázs keretdöntése: a Jev csak javasol, ember hagyja jóvá. Egy
 * javaslat addig nem jelölt a Hiányzó számlák között; elfogadva jelölt lesz,
 * elvetve a dokumentum törlődik.
 */
/** The Budapest calendar day of an instant, `YYYY-MM-DD` (compared as text with a day). */
const BUDAPEST_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Budapest",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** The copies of each main row, as the list groups them: one invoice number one row. */
function copiesOfRows(rows: readonly SuggestionRow[]): Map<string, string[]> {
  return groupCopies(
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
}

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

  /**
   * Az ugyanazon számlaszámú másolatok azonosítói egy főlaphoz (a döntés mindet viszi: egy számlaszám egy sor). Ugyanaz a csoportosítás,
   * mint a listáé (a tartalom-hash-sel együtt): a döntés azt a másolat-kört viszi, amit a lap mutat (task os-javaslat-hatar-es-masolatkor).
   */
  private async copyIdsOf(id: string): Promise<string[]> {
    return copiesOfRows(await this.repository.list()).get(id) ?? [];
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
    const copiesOf = copiesOfRows(rows);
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
      let amountPair: InvoiceCollectionSuggestionDebitPair | null = null;
      let pairNote: InvoiceCollectionSuggestionPairNote | null = null;
      if (debits) {
        const signals = debits.map((debit) => ({
          debit,
          ...pairSignals(debit, document),
        }));
        const paired = signals.find(
          (s) => s.inWindow && s.byAmount && s.bySupplier,
        );
        // the supplier is not recognised (a mail forwarded from a private address): the amount alone is a hint, and only when it names ONE debit
        const byAmount = signals.filter((s) => s.inWindow && s.byAmount);
        if (paired) debitPair = debitPairOf(paired.debit);
        else if (byAmount.length === 1)
          amountPair = debitPairOf(byAmount[0]!.debit);
        else if (byAmount.length > 1) pairNote = "SEVERAL_AMOUNTS";
        else
          pairNote =
            readingOf(row.textReading).gross === null
              ? "NO_AMOUNT"
              : signals.some((s) => s.inWindow && s.bySupplier)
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
        amountPair,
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

  /** Az első banki terhelés hónapjának első napja (`YYYY-MM-DD`), vagy `null`, ha nincs banki adat. */
  private async bankDataStart(): Promise<string | null> {
    const first = await this.repository.firstDebitDate();
    return first ? `${first.toISOString().slice(0, 7)}-01` : null;
  }

  /**
   * A döntésre váró (`UNASSIGNED`) főlapok, amelyek a dátum ELŐTT érkeztek (a beérkezés, annak hiányában a tárolás napja), a másolataikkal,
   * ugyanabban a csoportosításban, mint a lista (egy számlaszám egy sor). A Jev javaslata (`SUGGESTED`) nem kerül ide: arról ember dönt.
   */
  private async unassignedBefore(
    before: string,
  ): Promise<{ id: string; copyIds: string[] }[]> {
    const rows = await this.repository.list();
    const copiesOf = copiesOfRows(rows);
    const copyIds = new Set([...copiesOf.values()].flat());
    // the Budapest calendar day of the arrival, as text: the bank data's month is a Budapest month (barracuda 70092)
    return rows
      .filter(
        (row) =>
          !copyIds.has(row.id) &&
          row.reviewState === "UNASSIGNED" &&
          BUDAPEST_DAY.format(row.receivedAt ?? row.createdAt) < before,
      )
      .map((row) => ({ id: row.id, copyIds: copiesOf.get(row.id) ?? [] }));
  }

  /** A banki adat előtt érkezett javaslatok száma, a gombhoz (task os-javaslat-tomeges-elvetes). Csak olvas. */
  async beforeBankData(): Promise<InvoiceCollectionBeforeBankData> {
    const before = await this.bankDataStart();
    return {
      before,
      count: before ? (await this.unassignedBefore(before)).length : 0,
    };
  }

  /**
   * A DÁTUM ELŐTT ÉRKEZETT JAVASLATOK ELVETÉSE EGYSZERRE (task os-javaslat-tomeges-elvetes, acrobot 70057): soronként ugyanaz az elvetés,
   * mint a lap gombján (a „Nem számla” kupacba, REJECTED okkal, egyenként visszaállítható, a saját naplósorával), és egy összesítő naplósor.
   * A dátum nem lehet későbbi, mint a banki adat első hónapja: így csak olyan javaslat vethető el, amihez terhelés soha nem párosodhat.
   */
  async rejectBefore(
    before: string,
    user: AuthenticatedUser,
  ): Promise<InvoiceCollectionRejectBeforeResult> {
    const start = await this.bankDataStart();
    if (!start)
      throw new BadRequestException(
        "Nincs banki adat, ezért nincs olyan javaslat, amihez biztosan nem jöhet terhelés.",
      );
    if (before > start)
      throw new BadRequestException(
        `A dátum nem lehet későbbi, mint a banki adat első hónapja (${start}).`,
      );
    const result: InvoiceCollectionRejectBeforeResult = {
      rejected: 0,
      skipped: 0,
    };
    const rejected: string[] = [];
    for (const { id, copyIds } of await this.unassignedBefore(before)) {
      if (await this.repository.reject(id, user.id, copyIds)) {
        result.rejected += 1;
        rejected.push(id);
      } else result.skipped += 1;
    }
    if (rejected.length)
      await this.repository.recordRejectedBefore(user.id, before, rejected);
    return result;
  }

  async reject(id: string, user: AuthenticatedUser): Promise<void> {
    if (!(await this.repository.reject(id, user.id, await this.copyIdsOf(id))))
      throw new ConflictException(
        "Erről a javaslatról már döntöttek, vagy nem létezik.",
      );
  }
}
