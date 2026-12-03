import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Prisma, type PosLoyaltyUnasAccrual } from "@acropora/database";
import type { PosLoyaltyUnasIssue } from "@acropora/types";

import {
  addPoints,
  pointsFromColumn,
  samePoints,
} from "../imports/unas/unas-points-amount.js";
import { LOYALTY_CARD_ENV } from "../loyalty-card/loyalty-card.switch.js";
import {
  posLoyaltyUnasConfig,
  unasAccrualBasis,
  unasAccrualPoints,
  unasRetryDecision,
  type PosLoyaltyUnasConfig,
} from "./pos-loyalty-unas.rules.js";
import {
  UNAS_POINTS_PORT,
  type UnasPointsAccount,
  type UnasPointsPort,
} from "./pos-loyalty-unas.ports.js";
import { PosLoyaltyUnasRepository } from "./pos-loyalty-unas.repository.js";

/** Egy jóváírás állapota, ahogy a kassza és a próbafuttatás mutatja. */
export interface PosLoyaltyUnasView {
  state: PosLoyaltyUnasAccrual["state"];
  points: number;
  reason: string | null;
  balanceBefore: number | null;
  balanceAfter: number | null;
}

const view = (row: PosLoyaltyUnasAccrual): PosLoyaltyUnasView => ({
  state: row.state,
  points: row.points,
  reason: row.reason,
  balanceBefore: pointsFromColumn(row.balanceBefore),
  balanceAfter: pointsFromColumn(row.balanceAfter),
});

/** Az átmeneti hiba rövid kódja (a UNAS-hiba kódja vagy a hiba neve), szöveg nélkül: abban cím lehet. */
const failureCode = (error: unknown): string => {
  const code = (error as { code?: unknown })?.code;
  if (typeof code === "string") return code.slice(0, 80);
  return error instanceof Error ? error.name.slice(0, 80) : "unknown";
};

/** A vevő a UNAS-ban: egy fiók az e-mail-címmel, ismert egyenleggel; különben az ok, amiért nem írunk. */
export type Resolved =
  | { ok: true; account: UnasPointsAccount & { balance: number } }
  | {
      ok: false;
      reason: "NO_UNAS_ACCOUNT" | "UNAS_AMBIGUOUS" | "BALANCE_UNKNOWN";
    };

export function resolveUnasAccount(
  accounts: readonly UnasPointsAccount[],
): Resolved {
  if (accounts.length === 0) return { ok: false, reason: "NO_UNAS_ACCOUNT" };
  if (accounts.length > 1) return { ok: false, reason: "UNAS_AMBIGUOUS" };
  const [account] = accounts as [UnasPointsAccount];
  if (account.balance === null) return { ok: false, reason: "BALANCE_UNKNOWN" };
  return { ok: true, account: { ...account, balance: account.balance } };
}

/**
 * A BOLTI ELADÁS PONTJA A UNAS-EGYENLEGEN (c6607f50; Balázs 2026-12-02 21:59 UTC: a bolti és a webshopos pont KÖZÖS egyenleg, a
 * UNAS-é, költöztetés nélkül). A UNAS `setCustomer` ABSZOLÚT értéket ír, ezért egy jóváírás:
 *
 *   1. olvasás közvetlenül az írás előtt (egyetlen vevő, e-mail szerint): `balanceBefore`
 *   2. `balanceAfter = balanceBefore + pont`, és ez a sorra kerül, MIELŐTT írunk (az újrapróbálás ebből dönt)
 *   3. írás (csak `POS_LOYALTY_UNAS_WRITE=on` és megnevezett jóváhagyás mellett; különben `DRY_RUN`: a sor mutatja, mit írt volna)
 *   4. újraolvasás: `balanceAfter` -> DONE; bármi más -> DIVERGED, és nem próbálja újra magától (acrobot 65209)
 *
 * Az eladás SOHA nem áll meg a ponton: minden hiba egy sor állapota. A webshop egy pontmozgása az 1. és a 3. lépés között (egy
 * rendelés lezárása) elveszhet: a UNAS írásának nincs feltétele, ezt az ablak rövidsége szűkíti, és az újraolvasás jelzi (acrobot
 * elfogadta, 65209). A bolti BEVÁLTÁS a `pos-loyalty-unas-redemption.service.ts`, saját kapcsolóval (könyvelői kapu, emlék 2945).
 */
@Injectable()
export class PosLoyaltyUnasService {
  private readonly logger = new Logger(PosLoyaltyUnasService.name);

  constructor(
    private readonly rows: PosLoyaltyUnasRepository,
    @Inject(UNAS_POINTS_PORT) private readonly unas: UnasPointsPort,
    @Optional()
    @Inject(LOYALTY_CARD_ENV)
    private readonly environment: NodeJS.ProcessEnv = process.env,
  ) {}

  get config(): PosLoyaltyUnasConfig {
    return posLoyaltyUnasConfig(this.environment);
  }

  /**
   * A kassza vevő-mezőjének egyenlege a UNAS-ból: `null`, ha nincs cím, nincs (egyértelmű) fiók, vagy a UNAS nem válaszol. LEFELÉ
   * KEREKÍTVE, egészként (acrobot 65561): a UNAS törtpontot is tárol, a felület egész pontot mutat; a jóváírás a pontos értékkel számol.
   */
  async balanceFor(email: string | null): Promise<number | null> {
    if (!this.config.enabled || !email?.trim()) return null;
    try {
      const resolved = resolveUnasAccount(await this.unas.find(email.trim()));
      return resolved.ok ? Math.floor(resolved.account.balance) : null;
    } catch {
      return null;
    }
  }

  /** Az eladás pontja: a sor létrehozása és az első próba. Kikapcsolva `undefined` (a Medusa-út dönt). Nem dob. */
  async accrueForSale(sale: {
    id: string;
    orderNumber: string;
    customerId: string;
    basisGross: Prisma.Decimal.Value;
  }): Promise<PosLoyaltyUnasView | undefined> {
    const config = this.config;
    if (!config.enabled) return undefined;
    const points = unasAccrualPoints(sale.basisGross, config.percent);
    const row = await this.rows.ensureRow({
      salesOrderId: sale.id,
      customerId: sale.customerId,
      basisGross: sale.basisGross,
      percent: config.percent,
      points,
    });
    return this.attempt(row.id);
  }

  /**
   * Az eladás tételeiből: az alap az akciós termékek nélkül (a UNAS mai szabálya), a kézi tétel (változat nélkül) számít. Kikapcsolva
   * `undefined`. Nem dob.
   */
  async accrueForSaleLines(
    sale: {
      id: string;
      orderNumber: string;
      customerId: string;
      lines: ReadonlyArray<{
        variantId: string | null;
        lineGross: Prisma.Decimal.Value;
      }>;
      /** The whole receipt's discount (`PosSaleDetail.discountPercent`): it lowers every line, as it lowers the total. */
      orderDiscountPercent?: Prisma.Decimal.Value | null;
      /** The share paid in money (0..1, e295215d): the part paid with points earns none; absent, all of it was money. */
      paidShare?: Prisma.Decimal.Value;
    },
    now: Date = new Date(),
  ): Promise<PosLoyaltyUnasView | undefined> {
    if (!this.config.enabled) return undefined;
    const onSale = await this.rows.variantsOnSale(
      sale.lines.flatMap((line) => (line.variantId ? [line.variantId] : [])),
      now,
    );
    const lineBasis = unasAccrualBasis(
      sale.lines.map((line) => ({
        gross: line.lineGross,
        onSale: line.variantId !== null && onSale.has(line.variantId),
      })),
    );
    // THE RECEIPT'S DISCOUNT (barracuda, the 2nd PR): a line's gross carries only its own discount; the receipt's discount lowers the
    // total (`pos-sale.service.ts`, `orderDiscountFactor`), so the basis takes the same factor, or a 10 percent receipt would earn
    // points on money not paid
    const basisGross = lineBasis
      .times(
        new Prisma.Decimal(1).minus(
          new Prisma.Decimal(sale.orderDiscountPercent ?? 0).dividedBy(100),
        ),
      )
      .times(new Prisma.Decimal(sale.paidShare ?? 1));
    return this.accrueForSale({
      id: sale.id,
      orderNumber: sale.orderNumber,
      customerId: sale.customerId,
      basisGross,
    });
  }

  /** Egy próba a PENDING sorból: DONE, SKIPPED, DIVERGED, DRY_RUN, vagy marad PENDING (egy átmeneti hiba a sorban). */
  async attempt(rowId: string): Promise<PosLoyaltyUnasView> {
    const row = await this.rows.find(rowId);
    if (!row) throw new Error(`Nincs ilyen UNAS-jóváírás sor: ${rowId}`);
    if (row.state !== "PENDING") return view(row);
    const attempts = row.attempts + 1;
    if (row.points < 1)
      return view(
        await this.rows.update(row.id, {
          state: "SKIPPED",
          reason: "BELOW_ONE_POINT",
          attempts,
        }),
      );
    const email = await this.rows.customerEmail(row.customerId);
    if (!email)
      return view(
        await this.rows.update(row.id, {
          state: "SKIPPED",
          reason: "NO_EMAIL",
          attempts,
        }),
      );
    return this.rows.withCustomerLock(email, () =>
      this.attemptLocked(row.id, attempts, email),
    );
  }

  /** A lánc a vevő zárja alatt (`withCustomerLock`): a sort újraolvassa, mert a zárra várás alatt más is dönthetett róla. */
  private async attemptLocked(
    rowId: string,
    attempts: number,
    email: string,
  ): Promise<PosLoyaltyUnasView> {
    const row = await this.rows.find(rowId);
    if (!row) throw new Error(`Nincs ilyen UNAS-jóváírás sor: ${rowId}`);
    if (row.state !== "PENDING") return view(row);
    const config = this.config;

    let resolved: Resolved;
    try {
      resolved = resolveUnasAccount(await this.unas.find(email));
    } catch (error) {
      return this.later(row, attempts, error);
    }
    if (!resolved.ok)
      return view(
        await this.rows.update(row.id, {
          state: "SKIPPED",
          reason: resolved.reason,
          attempts,
        }),
      );
    const { account } = resolved;

    // an earlier attempt planned this write: the stored numbers decide, not a new sum
    let before = pointsFromColumn(row.balanceBefore);
    let after = pointsFromColumn(row.balanceAfter);
    if (before !== null && after !== null) {
      const decision = unasRetryDecision(account.balance, before, after);
      if (decision === "done")
        return view(
          await this.rows.update(row.id, {
            state: "DONE",
            balanceRead: account.balance,
            attempts,
            doneAt: new Date(),
            lastError: null,
          }),
        );
      if (decision === "diverged")
        return this.diverged(
          row.id,
          attempts,
          account.balance,
          "BALANCE_MOVED",
        );
    } else {
      before = account.balance;
      // századokban: a tört egyenleg pontosan marad (902.7 + 27 = 929.7)
      after = addPoints(before, row.points);
    }
    await this.rows.update(row.id, {
      unasCustomerId: account.externalId,
      balanceBefore: before,
      balanceAfter: after,
      attempts,
    });
    if (!config.write)
      return view(
        await this.rows.update(row.id, {
          state: "DRY_RUN",
          reason: config.writeRequested ? "WRITE_NO_APPROVAL" : "WRITE_OFF",
        }),
      );

    const approval = config.approval as string;
    try {
      await this.unas.write(account.externalId, after, approval);
    } catch (error) {
      return this.later(row, attempts, error, { approval });
    }
    let reread: Resolved;
    try {
      reread = resolveUnasAccount(await this.unas.find(email));
    } catch (error) {
      // the write may or may not have landed: the next attempt reads it and decides (before, after, or something else)
      return this.later(row, attempts, error, { approval });
    }
    const read = reread.ok ? reread.account.balance : null;
    if (read !== null && samePoints(read, after))
      return view(
        await this.rows.update(row.id, {
          state: "DONE",
          balanceRead: read,
          approval,
          doneAt: new Date(),
          lastError: null,
        }),
      );
    return this.diverged(row.id, attempts, read, "READBACK_MISMATCH", approval);
  }

  /** Az ütemező: a PENDING sorok újra (a legrégebbi elöl). Kikapcsolva semmit nem csinál. */
  async retryPending(now: Date = new Date(), limit = 50): Promise<number> {
    if (!this.config.enabled) return 0;
    let done = 0;
    for (const row of await this.rows.pending(
      new Date(now.getTime() - 60_000),
      limit,
    )) {
      const result = await this.attempt(row.id);
      if (result.state === "DONE") done += 1;
    }
    return done;
  }

  /** Ami emberi döntésre vár (DIVERGED, vagy egy meg nem történt sztornó), a vezérlőpultnak, a legújabb elöl. */
  async issues(limit = 100): Promise<PosLoyaltyUnasIssue[]> {
    return (await this.rows.diverged(limit)).map((row) => ({
      salesOrderId: row.salesOrderId,
      orderNumber: row.salesOrder.orderNumber,
      customerId: row.customerId,
      state: row.state === "DONE" ? "DONE" : row.state,
      reason: row.reason,
      points: row.points,
      balanceBefore: pointsFromColumn(row.balanceBefore),
      balanceAfter: pointsFromColumn(row.balanceAfter),
      balanceRead: pointsFromColumn(row.balanceRead),
      reverseReason: row.reverseReason,
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  /**
   * A PRÓBAFUTTATÁS EGY OS VEVŐN, HTTP-n (acrobot 65316): a cím a vevő azonosítójából, a szerveren oldódik fel, és a válaszba nem
   * kerül (csak a UNAS vevő-azonosító és a számok). Ugyanaz a `dryRun`: nem ír, sort sem hoz létre. Nincs ilyen vevő: 404; a UNAS
   * nem válaszol: 503, a hiba rövid kódjával.
   */
  async dryRunForCustomer(input: {
    customerId: string;
    basisGross: Prisma.Decimal.Value;
  }) {
    const customer = await this.rows.customer(input.customerId);
    if (!customer) throw new NotFoundException("Nincs ilyen vevő.");
    if (!customer.email) {
      const config = this.config;
      return {
        percent: config.percent,
        points: unasAccrualPoints(input.basisGross, config.percent),
        switches: {
          enabled: config.enabled,
          write: config.write,
          approval: config.approval,
        },
        skipped: "NO_EMAIL" as const,
      };
    }
    try {
      return await this.dryRun({
        email: customer.email,
        basisGross: input.basisGross,
      });
    } catch (error) {
      throw new ServiceUnavailableException(
        `A UNAS olvasása nem sikerült: ${failureCode(error)}`,
      );
    }
  }

  /**
   * A PRÓBAFUTTATÁS (az első éles írás előtt, acrobot 65209): egy vevőn megmondja, mit olvasna és mit írna, és NEM ír semmit, a
   * kapcsolóktól függetlenül. Sort sem hoz létre.
   */
  async dryRun(input: { email: string; basisGross: Prisma.Decimal.Value }) {
    const config = this.config;
    const points = unasAccrualPoints(input.basisGross, config.percent);
    const resolved = resolveUnasAccount(
      await this.unas.find(input.email.trim()),
    );
    return {
      percent: config.percent,
      points,
      switches: {
        enabled: config.enabled,
        write: config.write,
        approval: config.approval,
      },
      ...(resolved.ok
        ? {
            unasCustomerId: resolved.account.externalId,
            balanceBefore: resolved.account.balance,
            balanceAfter: addPoints(resolved.account.balance, points),
          }
        : { skipped: resolved.reason }),
    };
  }

  private async later(
    row: PosLoyaltyUnasAccrual,
    attempts: number,
    error: unknown,
    extra: { approval?: string } = {},
  ): Promise<PosLoyaltyUnasView> {
    const code = failureCode(error);
    this.logger.warn(
      `UNAS hűségpont (${row.salesOrderId}): átmeneti hiba (${code}), később újra`,
    );
    return view(
      await this.rows.update(row.id, { attempts, lastError: code, ...extra }),
    );
  }

  private async diverged(
    id: string,
    attempts: number,
    read: number | null,
    reason: string,
    approval?: string,
  ): Promise<PosLoyaltyUnasView> {
    this.logger.error(
      `UNAS hűségpont: ELTÉRÉS (${reason}), a sor ${id} emberi döntésre vár`,
    );
    return view(
      await this.rows.update(id, {
        state: "DIVERGED",
        reason,
        balanceRead: read,
        attempts,
        ...(approval ? { approval } : {}),
      }),
    );
  }
}
