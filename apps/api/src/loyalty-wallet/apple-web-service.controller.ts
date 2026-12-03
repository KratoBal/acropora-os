import {
  Body,
  Controller,
  Delete,
  Headers,
  HttpCode,
  NotFoundException,
  Param,
  BadRequestException,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from "@nestjs/common";

import { Public } from "../auth/decorators/public.decorator.js";
import { callerAddress, IpRateLimiter } from "../common/ip-rate-limit.js";
import {
  AppleWebService,
  type AppleRegistrationOutcome,
} from "./apple-web-service.js";

type CallerRequest = Parameters<typeof callerAddress>[0];
type StatusSetter = { status(code: number): unknown };

/**
 * THE APPLE PASS WEB SERVICE'S ADDRESSES (card ec749b25): `{webServiceURL}/v1/...`, where the pass's `webServiceURL` will be
 * `<WEB_URL>/api/public/loyalty-wallet/apple-ws`. Public like the link endpoints: the Wallet app calls them, and the pass's own
 * authentication token is the authorization. The limit is looser than the links' (a device registers once per pass, but many devices
 * share carrier addresses), and its shared ceiling still bounds a flood.
 */
@Controller("public/loyalty-wallet/apple-ws/v1")
export class AppleWebServiceController {
  static readonly calls = new IpRateLimiter(60, 2000);

  constructor(private readonly web: AppleWebService) {}

  private static refuse(outcome: AppleRegistrationOutcome): void {
    if (outcome === "unauthorized") throw new UnauthorizedException();
    if (outcome === "not-found") throw new NotFoundException();
    if (outcome === "bad-request") throw new BadRequestException();
  }

  @Public()
  @Post("devices/:device/registrations/:passTypeId/:serial")
  async register(
    @Param("device") device: string,
    @Param("passTypeId") passTypeId: string,
    @Param("serial") serial: string,
    @Headers("authorization") authorization: string | undefined,
    @Body() body: { pushToken?: unknown } | undefined,
    @Req() request: CallerRequest,
    @Res({ passthrough: true }) response: StatusSetter,
  ): Promise<void> {
    AppleWebServiceController.calls.check(callerAddress(request));
    const outcome = await this.web.register({
      deviceLibraryIdentifier: device,
      passTypeId,
      serial,
      authorization,
      pushToken: body?.pushToken,
    });
    AppleWebServiceController.refuse(outcome);
    // 201: a new registration; 200: the device was already registered (the reference's two success codes)
    response.status(outcome === "created" ? 201 : 200);
  }

  @Public()
  @Delete("devices/:device/registrations/:passTypeId/:serial")
  @HttpCode(200)
  async unregister(
    @Param("device") device: string,
    @Param("passTypeId") passTypeId: string,
    @Param("serial") serial: string,
    @Headers("authorization") authorization: string | undefined,
    @Req() request: CallerRequest,
  ): Promise<void> {
    AppleWebServiceController.calls.check(callerAddress(request));
    // a device that was not registered is still "gone": the reference names 200 and 401 only, so no 404 for that
    AppleWebServiceController.refuse(
      await this.web.unregister({
        deviceLibraryIdentifier: device,
        passTypeId,
        serial,
        authorization,
      }),
    );
  }

  @Public()
  @Post("log")
  @HttpCode(200)
  log(@Body() body: unknown, @Req() request: CallerRequest): void {
    AppleWebServiceController.calls.check(callerAddress(request));
    this.web.log(body);
  }
}
