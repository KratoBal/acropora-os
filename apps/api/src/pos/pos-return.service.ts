import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type {
  CreatePosReturnInput,
  PosReturnListResponse,
  PosReturnView,
  PosSaleReturns,
} from "@acropora/types";

import type { PosSaleListQueryDto } from "./dto/pos-sale-list-query.dto.js";
import {
  PosReturnRepository,
  type PosReturnFacts,
} from "./pos-return.repository.js";
import {
  lineFootprints,
  posReturnRefusal,
  returnableLines,
} from "./pos-return.rules.js";

const refusalOf = (facts: PosReturnFacts): string | null =>
  posReturnRefusal({
    orderNumber: facts.sale.orderNumber,
    status: facts.status,
    loyaltyRedeemedHuf: facts.loyaltyRedeemedHuf,
  });

/**
 * THE TILL RETURN (card 0beddccf): the goods, the money's record and nothing else. The sale's invoice, its loyalty points and the
 * cash register's own document are separate steps.
 */
@Injectable()
export class PosReturnService {
  constructor(private readonly returns: PosReturnRepository) {}

  private async tillSale(saleId: string): Promise<PosReturnFacts> {
    const facts = await this.returns.facts(saleId);
    if (!facts || facts.channel !== "POS")
      throw new NotFoundException("Az eladás nem található.");
    return facts;
  }

  async forSale(saleId: string): Promise<PosSaleReturns> {
    const facts = await this.tillSale(saleId);
    return {
      refusal: refusalOf(facts),
      wholeOnly: lineFootprints(facts.sale) === null,
      lines: returnableLines(facts.sale, facts.earlier),
      returns: await this.returns.bySale(saleId),
    };
  }

  list(query: PosSaleListQueryDto): Promise<PosReturnListResponse> {
    return this.returns.list(query);
  }

  async create(
    saleId: string,
    input: CreatePosReturnInput,
    actorUserId: string,
  ): Promise<PosReturnView> {
    const note = input.note?.trim() || null;
    if (!note && input.lines.some((line) => !line.restock))
      throw new BadRequestException(
        "A nem eladható tételhez írd be a megjegyzésbe, mi a baja.",
      );
    await this.tillSale(saleId);
    return this.returns.create({
      saleId,
      requestKey: input.key,
      actorUserId,
      refundMethod: input.refundMethod,
      note,
      lines: input.lines,
      refusal: refusalOf,
    });
  }
}
