import {
  Body,
  Controller,
  Header,
  HttpCode,
  Logger,
  Post,
  ServiceUnavailableException,
  UseGuards,
} from "@nestjs/common";
import { Public } from "../../auth/decorators/public.decorator.js";
import { UnasApiClient } from "../../imports/unas/unas-api.client.js";
import { UnasAuthService } from "../../imports/unas/unas-auth.service.js";
import { WebshopUnasLoginCheckDto } from "./webshop-unas-login.dto.js";
import { WebshopUnasLoginGuard } from "./webshop-unas-login.guard.js";

/**
 * THE WEBSHOP ASKS WHETHER AN OLD UNAS PASSWORD IS RIGHT (V1 K6, the lazy password transfer, 3195; plan v3, acrobot 74707).
 *
 * While the UNAS lives (one month after the switch), a customer moved over from it signs in to the new shop with the OLD password the
 * first time: the shop asks here, the OS asks the UNAS (`checkCustomer`, with the OS's own UNAS key, so the webshop holds none), and
 * the answer is one boolean. The shop then saves the password with its own hashing.
 *
 * `{ valid: false }` for a wrong password AND an unknown user (the UNAS answers the same, measured 2026-12-15). Any other UNAS answer,
 * or none: 503, never a guess, so an unexpected answer lets nobody in. Nothing of the request is logged (neither the username nor
 * the password), and nothing is stored. The attempt limit is the webshop's (its sign-in counter counts a failed check too,
 * barracuda 74709); this door is open only to the webshop's own service token.
 */
@Controller("integrations/webshop-unas-login")
@Public()
@UseGuards(WebshopUnasLoginGuard)
export class WebshopUnasLoginController {
  private readonly logger = new Logger(WebshopUnasLoginController.name);

  constructor(
    private readonly api: UnasApiClient,
    private readonly auth: UnasAuthService,
  ) {}

  @Post("check")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async check(
    @Body() body: WebshopUnasLoginCheckDto,
  ): Promise<{ valid: boolean }> {
    try {
      const valid = await this.api.checkCustomer(await this.auth.getToken(), {
        username: body.username,
        password: body.password,
      });
      return { valid };
    } catch (error) {
      // the code only: the request carries a password, and an UNAS error text may quote the user
      this.logger.warn(
        `UNAS checkCustomer failed: ${error instanceof Error ? ((error as { code?: string }).code ?? error.name) : "unknown"}`,
      );
      throw new ServiceUnavailableException("A régi bolt most nem válaszol.");
    }
  }
}
