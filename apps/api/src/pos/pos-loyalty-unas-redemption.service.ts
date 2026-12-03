import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { PosLoyaltyRedemption } from "@acropora/database";
import { checkPosRedemption } from "@acropora/types";

import {
  addPoints,
  pointsFromColumn,
  samePoints,
} from "../imports/unas/unas-points-amount.js";
import {
  LOYALTY_CARD_ENV,
  LOYALTY_CARD_OFF_MESSAGE,
  loyaltyCardOn,
} from "../loyalty-card/loyalty-card.switch.js";
import {
  POS_REDEMPTION_STALE_MS,
  type PosRedemptionReservation,
} from "./pos-loyalty-redemption.service.js";
import { PosLoyaltyRepository } from "./pos-loyalty.repository.js";
import { POS_REDEEM_KEY_PATTERN } from "./pos-loyalty.rules.js";
import {
  posLoyaltyUnasConfig,
  unasRetryDecision,
  type PosLoyaltyUnasConfig,
} from "./pos-loyalty-unas.rules.js";
import {
  UNAS_POINTS_PORT,
  type UnasPointsPort,
} from "./pos-loyalty-unas.ports.js";
import { PosLoyaltyUnasRepository } from "./pos-loyalty-unas.repository.js";
import {
  resolveUnasAccount,
  type Resolved,
} from "./pos-loyalty-unas.service.js";

/** The short code of a failure (the UNAS error's code or the error's name), no text: an address could be in it. */
const failureCode = (error: unknown): string => {
  const code = (error as { code?: unknown })?.code;
  if (typeof code === "string") return code.slice(0, 80);
  return error instanceof Error ? error.name.slice(0, 80) : "unknown";
};

/**
 * THE ADDRESS NOW FINDS ANOTHER UNAS ACCOUNT (barracuda on #3198, point 2): the row's debit went to `unasCustomerId`; a balance read
 * through the OS customer's CURRENT address that lands on another account must not decide anything about this row.
 */
class AccountChanged extends Error {
  readonly code = "ACCOUNT_CHANGED";
}

const REFUSED: Record<Exclude<Resolved, { ok: true }>["reason"], string> = {
  NO_UNAS_ACCOUNT:
    "Ezzel az e-mail-címmel nincs webshop-fiók, nincs miből beváltani.",
  UNAS_AMBIGUOUS:
    "Ezzel az e-mail-címmel több webshop-fiók is van: a beváltás nem indul el.",
  BALANCE_UNKNOWN:
    "A webshop nem adta meg a vevő pontegyenlegét: a beváltás nem indul el.",
};

/**
 * A BOLTI BEVÁLTÁS A KÖZÖS UNAS-EGYENLEGBŐL (e295215d; Balázs 2026-12-02 21:59 UTC: a bolti és a webshopos pont EGY egyenleg, a UNAS-é;
 * acrobot 66056, 66058). A UNAS `setCustomer` ABSZOLÚT értéket ír, ezért a levonás a jóváírás mintáját követi
 * (`pos-loyalty-unas.service.ts`), a vevő zárja alatt (`withCustomerLock`, ugyanaz a kulcs, mint a jóváírásé):
 *
 *   1. a szabály (1 pont = 1 Ft; alapból a UNAS webshop beállítása) és a kulcs; 2. olvasás közvetlenül az írás előtt: `balanceBefore`;
 *   3. a sor a TERVVEL (`balanceAfter = balanceBefore - pont`), MIELŐTT írunk; 4. írás; 5. visszaolvasás: `balanceAfter` igazolja a
 *   levonást (`balanceRead`), és csak ekkor indul az eladás; bármi más: DIVERGED, az eladás nem indul.
 *
 * BIZONYTALAN ÍRÁSNÁL (a válasz hiba, de az írás landolhatott vagy még landolhat) NINCS azonnali döntés: a sor UNDO_PENDING, a hívás 503,
 * és az ütemező dönt `POS_REDEMPTION_STALE_MS` után (barracuda, #3198). Minden olvasás a sor UNAS-fiókjára ellenőriz: ha a vevő mostani
 * címe másik fiókot talál, a sor DIVERGED (ACCOUNT_CHANGED), írás nélkül.
 *
 * Ha az eladás nem jön létre, a levonás visszaíródik (`release`, vagy az ütemező a lezáratlan sorokra): a vevő zárja alatt az egyenleg
 * `balanceAfter` -> `balanceBefore` (a levonás meg volt, visszaírjuk); `balanceBefore` -> nem volt levonás; más -> DIVERGED (emberi
 * döntés: valami más is mozgatta az egyenleget, ráírni nem szabad). A visszaírás nem függ a kapcsolóktól: egy levont pont visszajár.
 *
 * Kapcsoló: `POS_LOYALTY_UNAS_REDEEM=on`, a UNAS-írással és a jóváhagyással együtt; alapból KI. Élesben Balázs szavára.
 */
@Injectable()
export class PosLoyaltyUnasRedemptionService {
  private readonly logger = new Logger(PosLoyaltyUnasRedemptionService.name);

  constructor(
    private readonly rows: PosLoyaltyRepository,
    private readonly customers: PosLoyaltyUnasRepository,
    @Inject(UNAS_POINTS_PORT) private readonly unas: UnasPointsPort,
    @Optional()
    @Inject(LOYALTY_CARD_ENV)
    private readonly environment: NodeJS.ProcessEnv = process.env,
  ) {}

  get config(): PosLoyaltyUnasConfig {
    return posLoyaltyUnasConfig(this.environment);
  }

  /**
   * Az eladás ELŐTT: ellenőrzés és levonás. Hiba: 400 (szabály, egyenleg, kapcsoló), 409 (kulcs), 503 (a UNAS nem válaszol vagy a levonás
   * nem igazolható); a hívó az eladást ilyenkor nem indítja.
   */
  async reserve(input: {
    customerId: string;
    key: string;
    points: number;
    payableGross: number;
  }): Promise<PosRedemptionReservation> {
    if (!loyaltyCardOn(this.environment))
      throw new BadRequestException(LOYALTY_CARD_OFF_MESSAGE);
    const config = this.config;
    if (!config.redeem)
      throw new BadRequestException(
        config.redeemRequested
          ? "A bolti pontbeváltáshoz a webshopba írás és a jóváhagyás is kell: most nincs bekapcsolva."
          : "A bolti pontbeváltás ki van kapcsolva.",
      );
    if (!POS_REDEEM_KEY_PATTERN.test(input.key))
      throw new BadRequestException("Érvénytelen beváltási kulcs.");
    const check = checkPosRedemption(
      input.points,
      input.payableGross,
      config.redemption,
    );
    if (!check.ok) throw new BadRequestException(check.reason);

    const existing = await this.rows.redemptionByKey(input.key);
    if (existing) this.assertReusable(existing, input.customerId, check.points);
    const email = await this.customers.customerEmail(input.customerId);
    if (!email)
      throw new BadRequestException(
        "Pontbeváltáshoz a vevőnek e-mail-cím kell (ezzel párosít a webshop).",
      );

    return this.customers.withCustomerLock(email, async () => {
      // under the lock the row is read again: a parallel request with the same key may have decided meanwhile
      const known = await this.rows.redemptionByKey(input.key);
      if (known) {
        this.assertReusable(known, input.customerId, check.points);
        if (known.balanceRead !== null) return this.reservation(known);
        return this.reservation(await this.finishDebit(known, email));
      }
      let resolved: Resolved;
      try {
        resolved = resolveUnasAccount(await this.unas.find(email));
      } catch (error) {
        throw this.unavailable(error);
      }
      if (!resolved.ok) throw new BadRequestException(REFUSED[resolved.reason]);
      const balance = resolved.account.balance;
      if (balance < check.points)
        throw new BadRequestException(
          `A vevő egyenlege ${Math.floor(balance)} pont, ennyi nem váltható be.`,
        );
      const { row } = await this.rows.claimUnasRedemption({
        redeemKey: input.key,
        customerId: input.customerId,
        unasCustomerId: resolved.account.externalId,
        points: check.points,
        valueHuf: check.valueHuf,
        balanceBefore: balance,
        // századokban: a tört egyenleg pontosan marad (902.7 - 300 = 602.7)
        balanceAfter: addPoints(balance, -check.points),
        approval: config.approval as string,
      });
      this.assertReusable(row, input.customerId, check.points);
      return this.reservation(await this.finishDebit(row, email));
    });
  }

  /** Az eladás nem jött létre: a levonás visszaírása. Nem dob: a hívó az EREDETI hibát viszi tovább. */
  async release(id: string): Promise<void> {
    try {
      if (!(await this.rows.claimUndo(id))) return;
      const row = await this.rows.findRedemption(id);
      if (row) await this.undo(row);
    } catch (error) {
      this.logger.warn(
        `UNAS-beváltás: a visszaírás nem ment át (${id}): ${failureCode(error)}`,
      );
    }
  }

  /**
   * A DIVERGED SOR LEZÁRÁSA KÉZI RENDEZÉS UTÁN (barracuda, #432: e nélkül a feloldatlan riasztás sosem áll le). Egy ember a webshopban
   * (UNAS) megnézte, és ha kellett, kézzel rendbe tette a vevő egyenlegét; utána ezzel zárja le a sort: UNDONE, a megjegyzésével
   * és a nevével az audit-naplóban. A UNAS-ba ez NEM ír. 404: nincs ilyen UNAS-sor; 409: a sor nem DIVERGED.
   */
  async resolveDiverged(id: string, userId: string, note: string) {
    // the endpoint's DTO trims and checks; a caller past it gets the same rule here
    if (note.trim().length < 10)
      throw new BadRequestException(
        "Írd le röviden, mit ellenőriztél vagy javítottál a webshopban (legalább 10 karakter).",
      );
    const row = await this.rows.findRedemption(id);
    if (!row || row.ledger !== "UNAS")
      throw new NotFoundException("Nincs ilyen bolti beváltás.");
    if (row.state !== "DIVERGED")
      throw new ConflictException(
        "Csak egy ellenőrzésre váró (DIVERGED) beváltás zárható le kézzel.",
      );
    const resolved = await this.rows.resolveDivergedRedemption(
      id,
      userId,
      note.trim(),
    );
    if (!resolved)
      throw new ConflictException("A beváltást közben valaki más lezárta.");
    return { id: resolved.id, state: resolved.state, reason: resolved.reason };
  }

  /** Az ütemező köre: az elveszett (régen mozdulatlan, eladás nélküli) és a félbemaradt visszaírások; a válasz a most lezártak száma. */
  async retryUnfinished(now: Date = new Date(), limit = 50): Promise<number> {
    const rows = await this.rows.unfinishedRedemptions(
      new Date(now.getTime() - POS_REDEMPTION_STALE_MS),
      limit,
      "UNAS",
    );
    let undone = 0;
    for (const row of rows) {
      try {
        if (row.state === "DEBITED" && !(await this.rows.claimUndo(row.id)))
          continue;
        const current = await this.rows.findRedemption(row.id);
        if (current?.state === "UNDO_PENDING" && (await this.undo(current)))
          undone += 1;
      } catch (error) {
        this.logger.warn(
          `UNAS-beváltás: a visszaírás hibázott (${row.id}): ${failureCode(error)}`,
        );
      }
    }
    return undone;
  }

  private reservation(row: PosLoyaltyRedemption): PosRedemptionReservation {
    return { id: row.id, points: row.points, valueHuf: Number(row.valueHuf) };
  }

  private assertReusable(
    row: PosLoyaltyRedemption,
    customerId: string,
    points: number,
  ): void {
    if (row.ledger !== "UNAS" || row.state !== "DEBITED")
      throw new ConflictException(
        "Ez a beváltási kísérlet már lezárult, új kísérlet kell.",
      );
    if (row.customerId !== customerId || row.points !== points)
      throw new ConflictException(
        "Ez a beváltási kulcs másik vevőhöz vagy másik pontszámhoz tartozik.",
      );
  }

  /**
   * A levonás a vevő zárja alatt, a sor terve szerint: most == after -> már megvolt (igazolva); most == before -> írás, majd visszaolvasás;
   * más -> DIVERGED. Igazolt levonásnál a sort adja vissza; különben dob (és a sor vagy visszaíródik, vagy emberi döntésre vár).
   */
  private async finishDebit(
    row: PosLoyaltyRedemption,
    email: string,
  ): Promise<PosLoyaltyRedemption> {
    const before = pointsFromColumn(row.balanceBefore) as number;
    const after = pointsFromColumn(row.balanceAfter) as number;
    const attempts = row.attempts + 1;
    let current: number;
    try {
      current = await this.balance(email, row.unasCustomerId);
    } catch (error) {
      if (error instanceof AccountChanged) {
        await this.diverged(row.id, attempts, null, error.code);
        throw new ServiceUnavailableException(
          "A vevő e-mail-címe most másik webshop-fiókot talál: a beváltás nem indult el, a sor ellenőrzésre vár.",
        );
      }
      await this.rows.updateRedemption(row.id, {
        attempts,
        lastError: failureCode(error),
      });
      throw this.unavailable(error);
    }
    const decision = unasRetryDecision(current, before, after);
    if (decision === "diverged") {
      await this.diverged(row.id, attempts, current, "BALANCE_MOVED");
      throw new ServiceUnavailableException(
        "A vevő pontegyenlege közben megváltozott: a beváltás nem indult el, a sor ellenőrzésre vár.",
      );
    }
    if (decision === "write") {
      try {
        await this.unas.write(
          row.unasCustomerId as string,
          after,
          row.approval as string,
        );
      } catch (error) {
        // THE WRITE MAY OR MAY NOT HAVE LANDED, AND MAY STILL LAND (barracuda on #3198, point 1): no decision now. A read now could
        // see the old balance while the write is still on its way, call it "nothing to give back", and lose the points when it lands.
        // The row waits as UNDO_PENDING, and the scheduler decides after POS_REDEMPTION_STALE_MS, as the accrual leaves it to `later`.
        await this.rows.updateRedemption(row.id, {
          attempts,
          lastError: failureCode(error),
        });
        await this.rows.claimUndo(row.id);
        throw this.unavailable(error);
      }
    }
    let read: number;
    try {
      read = await this.balance(email, row.unasCustomerId);
    } catch (error) {
      // the write happened; whether it is the read-back's account or the read that failed, the decision is the scheduler's, later
      await this.rows.updateRedemption(row.id, {
        attempts,
        lastError: failureCode(error),
      });
      await this.rows.claimUndo(row.id);
      throw this.unavailable(error);
    }
    if (!samePoints(read, after)) {
      await this.diverged(row.id, attempts, read, "READBACK_MISMATCH");
      throw new ServiceUnavailableException(
        "A pont levonása nem igazolható: a beváltás nem indult el, a sor ellenőrzésre vár.",
      );
    }
    return this.rows.updateRedemption(row.id, {
      balanceRead: read,
      attempts,
      lastError: null,
    });
  }

  /** A visszaírás a vevő zárja alatt. A válasz: lezárult-e (UNDONE). */
  private async undo(row: PosLoyaltyRedemption): Promise<boolean> {
    const email = await this.customers.customerEmail(row.customerId);
    if (!email) {
      await this.diverged(row.id, row.attempts + 1, null, "NO_EMAIL");
      return false;
    }
    return this.customers.withCustomerLock(email, () =>
      this.undoLocked(row.id, email),
    );
  }

  private async undoLocked(id: string, email: string): Promise<boolean> {
    const row = await this.rows.findRedemption(id);
    if (!row || row.state !== "UNDO_PENDING") return false;
    const attempts = row.attempts + 1;
    const before = pointsFromColumn(row.balanceBefore);
    const after = pointsFromColumn(row.balanceAfter);
    if (before === null || after === null) {
      // never planned, never written
      await this.rows.updateRedemption(row.id, {
        state: "UNDONE",
        attempts,
        lastError: null,
      });
      return true;
    }
    try {
      const current = await this.balance(email, row.unasCustomerId);
      // the debit landed: the balance goes back to what it was; it did not: nothing to give back
      const decision = unasRetryDecision(current, after, before);
      if (decision === "done") {
        await this.rows.updateRedemption(row.id, {
          state: "UNDONE",
          balanceRead: current,
          attempts,
          lastError: null,
        });
        return true;
      }
      if (decision === "diverged") {
        await this.diverged(row.id, attempts, current, "UNDO_BALANCE_MOVED");
        return false;
      }
      await this.unas.write(
        row.unasCustomerId as string,
        before,
        row.approval as string,
      );
      const read = await this.balance(email, row.unasCustomerId);
      if (!samePoints(read, before)) {
        await this.diverged(row.id, attempts, read, "UNDO_READBACK_MISMATCH");
        return false;
      }
      await this.rows.updateRedemption(row.id, {
        state: "UNDONE",
        balanceRead: read,
        attempts,
        lastError: null,
      });
      return true;
    } catch (error) {
      if (error instanceof AccountChanged) {
        await this.diverged(row.id, attempts, null, error.code);
        return false;
      }
      await this.rows.updateRedemption(row.id, {
        attempts,
        lastError: failureCode(error),
      });
      this.logger.warn(
        `UNAS-beváltás: a visszaírás később megy (${row.id}): ${failureCode(error)}`,
      );
      return false;
    }
  }

  /** A vevő egyenlege most; egy nem egyértelmű fiók itt hiba (a levonás után nem dönthetünk egy másik fiókról). */
  private async balance(
    email: string,
    expectedAccount: string | null,
  ): Promise<number> {
    const resolved = resolveUnasAccount(await this.unas.find(email));
    if (!resolved.ok)
      throw Object.assign(new Error(resolved.reason), {
        code: resolved.reason,
      });
    // the row's debit went to one account: a read that lands on another decides nothing (barracuda on #3198, point 2)
    if (
      expectedAccount !== null &&
      resolved.account.externalId !== expectedAccount
    )
      throw new AccountChanged("ACCOUNT_CHANGED");
    return resolved.account.balance;
  }

  private async diverged(
    id: string,
    attempts: number,
    read: number | null,
    reason: string,
  ): Promise<void> {
    this.logger.error(
      `UNAS-beváltás: ELTÉRÉS (${reason}), a sor ${id} emberi döntésre vár`,
    );
    await this.rows.updateRedemption(id, {
      state: "DIVERGED",
      reason,
      balanceRead: read,
      attempts,
    });
  }

  private unavailable(error: unknown): ServiceUnavailableException {
    this.logger.warn(
      `UNAS-beváltás: a webshop nem érhető el: ${failureCode(error)}`,
    );
    return new ServiceUnavailableException(
      "A webshop most nem érhető el, a pont beváltása nem indult el.",
    );
  }
}
