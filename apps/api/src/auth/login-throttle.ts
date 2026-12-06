import { createHash } from "node:crypto";

import { HttpException, HttpStatus } from "@nestjs/common";

/**
 * THE PASSWORD LOGIN'S BRAKE (B31 precondition): a failed attempt is counted per
 * ACCOUNT and per CALLER ADDRESS, and past a limit the login answers 429 with
 * `Retry-After` before the password is even checked.
 *
 * WHAT IS COUNTED, AND WHAT IS NOT
 *   - Only FAILED attempts count. A correct login clears the account's count
 *     (a colleague who mistyped twice is not penalised for the third try), but
 *     never the address's: one address that logs in fine while guessing at
 *     other accounts must not wash its own record.
 *   - A request refused with 429 is NOT counted. Otherwise an attacker could
 *     keep a victim locked out for ever by simply continuing to knock.
 *   - The account key is the typed e-mail (trimmed, lower-cased), whether or not
 *     such an account exists. A lock that applied only to real accounts would
 *     tell a guesser which addresses are real, and the login deliberately does
 *     not (the dummy hash in `resolveByEmailAndPassword`).
 *
 * THE LOCK GROWS: the first lock lasts one window, every further lock in a row
 * doubles it, up to `maxLockMs`. A lock is not forgiven by waiting it out alone:
 * the streak resets after a full quiet window with no failure, or on a correct
 * login. The cost for a guesser is then about 5 tries per window at first and
 * ever fewer per day, while a mistyping colleague loses fifteen minutes once.
 *
 * WHAT IT DOES NOT DO, said rather than hidden (the same limits as
 * `IpRateLimiter`, which this is modelled on):
 *   - It lives in this process: a restart forgets every count, and a second
 *     replica would count separately. `docs/DEPLOYMENT.md` already requires a
 *     single `api` replica, so today this is one table.
 *   - The address comes from `callerAddress` (the first `X-Forwarded-For`
 *     hop). A forged header spreads one attacker over many address keys, so the
 *     ADDRESS limit stops only the careless; the ACCOUNT limit is what holds
 *     against guessing one account's password. Spraying one password across
 *     many accounts from a forged-address source is not stopped by either.
 *   - A guesser can lock a real colleague's account on purpose (the price of
 *     any account lock). The lock is temporary and grows only with the streak,
 *     and the owner can still reach the account after the wait.
 *   - The memory is bounded (`maxKeys`): when it is full, expired entries go
 *     first, then the oldest. Flooding it with made-up addresses can therefore
 *     push out an old count, which is the same as the restart case above.
 */
export interface LoginThrottleOptions {
  /** failed attempts per account in one window before the account is locked */
  readonly accountFailures: number;
  /** failed attempts per address in one window before the address is locked */
  readonly addressFailures: number;
  readonly windowMs: number;
  /** the longest one lock can grow to */
  readonly maxLockMs: number;
  /** how many accounts and addresses are remembered, each */
  readonly maxKeys: number;
}

export const DEFAULT_LOGIN_THROTTLE: LoginThrottleOptions = {
  accountFailures: 5,
  // an office or a shop shares one address, so this is deliberately wider
  addressFailures: 30,
  windowMs: 15 * 60_000,
  maxLockMs: 4 * 60 * 60_000,
  maxKeys: 50_000,
};

interface Entry {
  failures: number;
  windowStart: number;
  lockedUntil: number;
  /** locks in a row, for the doubling */
  streak: number;
  lastFailure: number;
}

export interface ThrottleDecision {
  readonly allowed: boolean;
  /** whole seconds until the earliest retry; 0 when allowed */
  readonly retryAfterSeconds: number;
}

export function accountKey(email: string): string {
  return createHash("sha256")
    .update(email.trim().toLowerCase())
    .digest("hex")
    .slice(0, 32);
}

export class LoginThrottle {
  private readonly accounts = new Map<string, Entry>();
  private readonly addresses = new Map<string, Entry>();

  constructor(
    private readonly options: LoginThrottleOptions = DEFAULT_LOGIN_THROTTLE,
    private readonly now: () => number = Date.now,
  ) {}

  /** how many accounts and addresses are remembered now (for the test of the bound) */
  get size(): { accounts: number; addresses: number } {
    return { accounts: this.accounts.size, addresses: this.addresses.size };
  }

  /** Asked BEFORE the password is checked. Does not count anything. */
  check(address: string, account: string): ThrottleDecision {
    const now = this.now();
    const wait = Math.max(
      this.remaining(this.accounts.get(account), now),
      this.remaining(this.addresses.get(address), now),
    );
    return wait > 0
      ? { allowed: false, retryAfterSeconds: Math.ceil(wait / 1000) }
      : { allowed: true, retryAfterSeconds: 0 };
  }

  /** A wrong password or unknown account. Returns true if this failure locked the ACCOUNT. */
  recordFailure(address: string, account: string): boolean {
    const now = this.now();
    this.bump(this.addresses, address, this.options.addressFailures, now);
    return this.bump(this.accounts, account, this.options.accountFailures, now);
  }

  /** A correct login: the account's record goes, the address's stays. */
  recordSuccess(account: string): void {
    this.accounts.delete(account);
  }

  private remaining(entry: Entry | undefined, now: number): number {
    return entry && entry.lockedUntil > now ? entry.lockedUntil - now : 0;
  }

  private bump(
    table: Map<string, Entry>,
    key: string,
    limit: number,
    now: number,
  ): boolean {
    const { windowMs, maxLockMs } = this.options;
    let entry = table.get(key);
    if (entry && entry.lockedUntil <= now) {
      // a full quiet window after the last failure (or after the lock ended,
      // whichever is later) forgets the whole streak; a window that merely
      // ended starts the count again but keeps the streak
      if (now - Math.max(entry.lastFailure, entry.lockedUntil) >= windowMs) {
        table.delete(key);
        entry = undefined;
      } else if (now - entry.windowStart >= windowMs) {
        entry.failures = 0;
        entry.windowStart = now;
      }
    }
    if (!entry) {
      this.makeRoom(table, now);
      entry = {
        failures: 0,
        windowStart: now,
        lockedUntil: 0,
        streak: 0,
        lastFailure: now,
      };
      table.set(key, entry);
    }
    entry.failures += 1;
    entry.lastFailure = now;
    if (entry.failures < limit) return false;
    entry.streak += 1;
    entry.failures = 0;
    entry.windowStart = now;
    entry.lockedUntil =
      now + Math.min(windowMs * 2 ** (entry.streak - 1), maxLockMs);
    return true;
  }

  private makeRoom(table: Map<string, Entry>, now: number): void {
    if (table.size < this.options.maxKeys) return;
    for (const [key, entry] of table) {
      if (
        entry.lockedUntil <= now &&
        now - Math.max(entry.lastFailure, entry.lockedUntil) >=
          this.options.windowMs
      )
        table.delete(key);
    }
    // still full: the oldest goes (a Map iterates in insertion order)
    while (table.size >= this.options.maxKeys) {
      const oldest = table.keys().next();
      if (oldest.done) break;
      table.delete(oldest.value);
    }
  }
}

/** The 429 the login answers with. `retryAfterSeconds` is also sent as `Retry-After` by the controller. */
export function loginTooManyRequests(retryAfterSeconds: number): HttpException {
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  return new HttpException(
    {
      statusCode: HttpStatus.TOO_MANY_REQUESTS,
      message: `Túl sok sikertelen bejelentkezési kísérlet. Próbáld újra ${minutes} perc múlva.`,
      error: "Too Many Requests",
      retryAfterSeconds,
    },
    HttpStatus.TOO_MANY_REQUESTS,
  );
}
