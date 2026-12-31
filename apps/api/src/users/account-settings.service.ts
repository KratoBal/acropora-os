import {
  BadRequestException,
  Injectable,
  Optional,
  UnauthorizedException,
} from "@nestjs/common";

import { accountKey } from "../auth/login-throttle.js";
import {
  LoginThrottle,
  loginTooManyRequests,
  sharedLoginThrottle,
} from "../auth/login-throttle.js";
import { SignInAuditRepository } from "../auth/sign-in-audit.repository.js";
import { isWellFormedSigningCode } from "../worksheets/worksheet-signing-code.js";
import { verifyPassword } from "./password.util.js";
import { UsersRepository } from "./users.repository.js";
import type {
  ChangeOwnPasswordDto,
  ChangeOwnSigningCodeDto,
} from "./dto/account-settings.dto.js";

/**
 * WHO IS ASKING, for the brake and for the session that stays: the account's
 * e-mail (the same key the logins count on), the caller's address, and the
 * hash of the token the request came with (`Session.tokenHash`).
 */
export interface PasswordRequestContext {
  readonly email: string;
  readonly address: string;
  readonly tokenHash?: string;
}

@Injectable()
export class AccountSettingsService {
  constructor(
    private readonly repository: UsersRepository,
    /** the same brake the logins use, so a guess counts wherever it is made */
    @Optional()
    private readonly throttle: LoginThrottle = sharedLoginThrottle,
    @Optional()
    private readonly signIns?: SignInAuditRepository,
  ) {}

  async changePassword(
    input: ChangeOwnPasswordDto,
    actorUserId: string,
    context: PasswordRequestContext,
  ) {
    await this.requireCurrentPassword(
      actorUserId,
      input.currentPassword,
      context,
    );
    await this.repository.changeOwnPassword(
      actorUserId,
      input.newPassword,
      context.tokenHash,
    );
    return { updated: true };
  }

  async changeSigningCode(
    input: ChangeOwnSigningCodeDto,
    actorUserId: string,
    context: PasswordRequestContext,
  ) {
    await this.requireCurrentPassword(
      actorUserId,
      input.currentPassword,
      context,
    );
    if (!isWellFormedSigningCode(input.signingCode))
      throw new BadRequestException("Az aláírókód pontosan négy számjegy.");
    await this.repository.changeOwnSigningCode(
      actorUserId,
      input.signingCode.trim(),
    );
    return { updated: true };
  }

  /**
   * THE CURRENT PASSWORD, BEHIND THE LOGIN BRAKE. Both changes ask for it, and
   * before this a stolen session could guess it without limit. A place is
   * reserved before the check (attempts at once cannot all slip through), a
   * wrong answer counts against the account and the address, a right one
   * clears the account's count, and a locked account or address is refused
   * with 429 before the password is checked.
   */
  private async requireCurrentPassword(
    userId: string,
    password: string,
    context: PasswordRequestContext,
  ) {
    const account = accountKey(context.email);
    const decision = this.throttle.acquire(context.address, account);
    if (!decision.allowed)
      throw loginTooManyRequests(decision.retryAfterSeconds);
    try {
      const hash = await this.repository.passwordHash(userId);
      if (!hash || !(await verifyPassword(password, hash))) {
        const locked = this.throttle.recordFailure(context.address, account);
        if (locked.account)
          void this.signIns?.accountLocked(context.email, "settings");
        if (locked.address) void this.signIns?.addressLocked("settings");
        throw new UnauthorizedException("A jelenlegi jelszó nem megfelelő.");
      }
      this.throttle.recordSuccess(account);
    } finally {
      this.throttle.release(context.address, account);
    }
  }
}
