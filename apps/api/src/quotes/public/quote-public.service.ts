import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma, prisma } from "@acropora/database";
import type {
  PublicQuoteAcceptInput,
  PublicQuoteDto,
  PublicQuoteTotalDto,
} from "@acropora/types";

import { QuoteAcceptanceService } from "../quote-acceptance.service.js";
import { linkTokenHash } from "../quote-link.service.js";
import { QuotePublishService } from "../quote-publish.service.js";
import {
  alternativeGroups,
  conflictingChoices,
  conflictSentence,
} from "../quote-accepted-items.js";
import {
  publicModifiedDay,
  selectionTotals,
  withAllOptionals,
} from "./quote-public-selection.js";

/**
 * ONE ANSWER FOR EVERY LINK THAT DOES NOT WORK: unknown, revoked and expired
 * are the same 404 with the same sentence, so the page tells nobody which
 * tokens once existed.
 */
export const PUBLIC_LINK_NOT_FOUND = "Ez az ajánlat-link nem érvényes.";
const notFound = () => new NotFoundException(PUBLIC_LINK_NOT_FOUND);

const OPEN = new Set(["DRAFT", "SENT", "POSTPONED"]);

/**
 * THE CUSTOMER'S PAGE BEHIND THE LINK (#1582 P4b): what the version offers,
 * its stored PDF, and the yes. No login: the token is the key, and only its
 * SHA-256 is looked up. The first opening writes one LINK_OPENED event.
 */
@Injectable()
export class QuotePublicService {
  private readonly database = prisma;

  constructor(
    private readonly acceptance: QuoteAcceptanceService,
    private readonly publishing: QuotePublishService,
  ) {}

  /** The live link of this token, or the one 404. */
  private async link(token: string) {
    if (typeof token !== "string" || token.length < 20 || token.length > 100)
      throw notFound();
    const link = await this.database.quoteAcceptanceLink.findUnique({
      where: { tokenHash: linkTokenHash(token) },
      select: {
        id: true,
        quoteId: true,
        quoteVersionId: true,
        revokedAt: true,
        expiresAt: true,
        firstOpenedAt: true,
      },
    });
    if (!link || link.revokedAt || link.expiresAt <= new Date())
      throw notFound();
    return link;
  }

  async view(token: string): Promise<PublicQuoteDto> {
    const link = await this.link(token);
    if (!link.firstOpenedAt) {
      // once: the conditional update lets only the first opening through
      const opened = await this.database.quoteAcceptanceLink.updateMany({
        where: { id: link.id, firstOpenedAt: null },
        data: { firstOpenedAt: new Date() },
      });
      if (opened.count === 1)
        await this.database.quoteEvent.create({
          data: {
            quoteId: link.quoteId,
            versionId: link.quoteVersionId,
            kind: "LINK_OPENED",
            payload: { linkId: link.id },
          },
        });
    }
    const version = await this.database.quoteVersion.findFirstOrThrow({
      where: { id: link.quoteVersionId, quoteId: link.quoteId },
      select: {
        versionNumber: true,
        status: true,
        validUntil: true,
        publishedAt: true,
        currency: true,
        priceDisplay: true,
        customerSnapshot: true,
        quote: {
          // `updatedAt`: a QuoteVersion-nek nincs, az ajánlaté a tartalék a még nem publikált verzió módosítási napjához
          select: {
            quoteNumber: true,
            title: true,
            status: true,
            updatedAt: true,
          },
        },
        acceptances: {
          where: { revokedAt: null },
          select: { acceptedAt: true, selectedOptionalItemIds: true },
        },
        blocks: {
          orderBy: { position: "asc" },
          select: {
            items: {
              orderBy: { position: "asc" },
              select: {
                id: true,
                name: true,
                quantity: true,
                unit: true,
                unitNetPrice: true,
                vatRatePercent: true,
                isOptional: true,
                replacesItemId: true,
              },
            },
          },
        },
      },
    });
    const items = version.blocks.flatMap((block) => block.items);
    const net = (item: (typeof items)[number]) =>
      item.quantity.times(item.unitNetPrice);
    const sum = (rows: typeof items) =>
      rows
        .reduce((total, item) => total.plus(net(item)), new Prisma.Decimal(0))
        .toFixed(2);
    const acceptance = version.acceptances[0] ?? null;
    const accepted = acceptance?.acceptedAt ?? null;
    // KIVÁLTOTT TÉTEL: az elfogadott kiválasztás összege és jelölései, a szerveren (ugyanaz a döntés, mint a megrendelésnél és a számlán)
    const settled = acceptance
      ? selectionTotals(items, acceptance.selectedOptionalItemIds)
      : null;
    const withOptionals = withAllOptionals(items);
    // ALTERNATÍVÁK (Luca 2026-11-27): a kiváltott tétel helye a listában, azokon az opciókon, amelyeknek van társuk
    const groups = alternativeGroups(items);
    const snapshot = version.customerSnapshot as Record<string, unknown> | null;
    return {
      quoteNumber: version.quote.quoteNumber,
      title: version.quote.title,
      versionNumber: version.versionNumber,
      validUntil: version.validUntil.toISOString().slice(0, 10),
      // a vevő által látott ajánlat utolsó változása: a verzió publikálásának napja (Budapest), annak híján az utolsó módosítás napja
      modifiedAt: publicModifiedDay(
        version.publishedAt,
        version.quote.updatedAt,
      ),
      currency: version.currency,
      priceDisplay: version.priceDisplay,
      customerName:
        typeof snapshot?.displayName === "string" ? snapshot.displayName : null,
      items: items.map((item, index) => ({
        id: item.isOptional ? item.id : null,
        name: item.name,
        quantity: item.quantity.toString(),
        unit: item.unit,
        unitNetPrice: item.unitNetPrice.toFixed(2),
        vatRatePercent: item.vatRatePercent.toString(),
        netTotal: net(item).toFixed(2),
        isOptional: item.isOptional,
        // a kiváltott (nem opcionális) tétel neve az opcionális tételen: "a X. tétel helyett" (a PDF és az oldal ezt írja ki)
        replacesName:
          items.find((other) => other.id === item.replacesItemId)?.name ?? null,
        alternativeOf:
          item.replacesItemId && groups.has(item.replacesItemId)
            ? items.findIndex((other) => other.id === item.replacesItemId)
            : null,
        // az ELFOGADOTT kiválasztás szerint: a kiváltott tétel (áthúzva), és a választott opcionális tétel
        replaced: settled?.replacedIndexes.includes(index) ?? false,
        chosen: settled?.chosenIndexes.includes(index) ?? false,
      })),
      netTotal: sum(items.filter((item) => !item.isOptional)),
      optionalNetTotal: sum(items.filter((item) => item.isOptional)),
      netTotalWithOptionals: withOptionals.net.toFixed(2),
      hasAlternatives: groups.size > 0,
      acceptedNetTotal: settled ? settled.net.toFixed(2) : null,
      // a version that is not the published one any more is not open,
      // whatever the quote's status says (acrobot 28224)
      state: accepted
        ? "ACCEPTED"
        : version.status === "PUBLISHED" && OPEN.has(version.quote.status)
          ? "OPEN"
          : "CLOSED",
      acceptedAt: accepted ? accepted.toISOString().slice(0, 10) : null,
    };
  }

  /**
   * A VÉGÖSSZEG EGY KIVÁLASZTÁSRA, A SZERVEREN (Luca 2026-11-26): a lap bejelöléskor ezt kérdezi, nem számol maga. A kiválasztás ugyanazt a
   * szabályt követi, mint az elfogadás: csak ennek a verziónak az opcionális tételei lehetnek benne, különben 400.
   */
  async total(
    token: string,
    selected: string[] | undefined,
  ): Promise<PublicQuoteTotalDto> {
    const link = await this.link(token);
    const items = await this.database.quoteItem.findMany({
      where: { versionId: link.quoteVersionId },
      orderBy: [{ block: { position: "asc" } }, { position: "asc" }],
      select: {
        id: true,
        name: true,
        isOptional: true,
        replacesItemId: true,
        quantity: true,
        unitNetPrice: true,
      },
    });
    const chosen = selected ?? [];
    const optional = new Set(
      items.filter((item) => item.isOptional).map((item) => item.id),
    );
    if (
      !Array.isArray(chosen) ||
      chosen.length > 500 ||
      new Set(chosen).size !== chosen.length ||
      chosen.some((id) => typeof id !== "string" || !optional.has(id))
    )
      throw new BadRequestException("Érvénytelen opcionális tétel-lista.");
    // ALTERNATÍVÁK: egy tételt kiváltó opciók közül legfeljebb egy (a lap sosem küld kettőt, itt a kézzel összeállított kérés áll meg)
    const clash = conflictSentence(items, conflictingChoices(items, chosen));
    if (clash) throw new BadRequestException(clash);
    const totals = selectionTotals(items, chosen);
    return {
      netTotal: totals.net.toFixed(2),
      replacedItems: totals.replacedIndexes,
    };
  }

  async pdf(token: string) {
    const link = await this.link(token);
    return this.publishing.pdf(link.quoteId, link.quoteVersionId);
  }

  async accept(
    token: string,
    input: PublicQuoteAcceptInput,
  ): Promise<PublicQuoteDto> {
    const link = await this.link(token);
    await this.acceptance.acceptFromLink(
      link,
      {
        name: input?.name,
        email: input?.email,
        selectedOptionalItemIds: input?.selectedOptionalItemIds,
        requestId: input?.requestId,
      },
      notFound,
    );
    return this.view(token);
  }
}
