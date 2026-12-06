import { Body, Controller, Post, Req, Res } from "@nestjs/common";
import type { AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { applyRetryAfter } from "../auth/login-throttle.js";
import { hashSessionToken } from "../auth/session-token.util.js";
import { callerAddress } from "../common/ip-rate-limit.js";
import {
  AccountSettingsService,
  type PasswordRequestContext,
} from "./account-settings.service.js";
import {
  ChangeOwnPasswordDto,
  ChangeOwnSigningCodeDto,
} from "./dto/account-settings.dto.js";

type CallerRequest = Parameters<typeof callerAddress>[0] & {
  authToken?: string;
};
type HeaderResponse = { setHeader?: (name: string, value: string) => void };

/**
 * Who is asking, for the login brake and for the session that stays. The
 * token is the one `AuthGuard` already resolved (`request.authToken`); only
 * its hash is kept, as `Session.tokenHash` stores it.
 */
function contextOf(
  user: AuthenticatedUser,
  request: CallerRequest,
): PasswordRequestContext {
  return {
    email: user.email,
    address: callerAddress(request),
    tokenHash: request.authToken
      ? hashSessionToken(request.authToken)
      : undefined,
  };
}

@Controller("account")
export class AccountSettingsController {
  constructor(private readonly service: AccountSettingsService) {}

  @Post("password")
  async changePassword(
    @Body() input: ChangeOwnPasswordDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: CallerRequest,
    @Res({ passthrough: true }) response?: HeaderResponse,
  ) {
    try {
      return await this.service.changePassword(
        input,
        user.id,
        contextOf(user, request),
      );
    } catch (error) {
      applyRetryAfter(error, response);
      throw error;
    }
  }

  @Post("signing-code")
  async changeSigningCode(
    @Body() input: ChangeOwnSigningCodeDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: CallerRequest,
    @Res({ passthrough: true }) response?: HeaderResponse,
  ) {
    try {
      return await this.service.changeSigningCode(
        input,
        user.id,
        contextOf(user, request),
      );
    } catch (error) {
      applyRetryAfter(error, response);
      throw error;
    }
  }
}
