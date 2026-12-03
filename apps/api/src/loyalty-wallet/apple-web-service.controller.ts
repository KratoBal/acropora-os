import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  NotFoundException,
  Param,
  BadRequestException,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UnauthorizedException,
} from "@nestjs/common";

import { Public } from "../auth/decorators/public.decorator.js";
import { callerAddress, IpRateLimiter } from "../common/ip-rate-limit.js";
import { PKPASS_MIME } from "./apple-pass.js";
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
  /**
   * A registration writes a row, and with a pass token anyone holding it could write many (barracuda, 2026-12-03, point 7): a device
   * registers once when a pass is added, so the write has its own, much tighter limit, checked on top of the calls above.
   */
  static readonly registrations = new IpRateLimiter(10, 200);
  /** The device log carries no token and writes to our log: a much tighter limit than the calls above (barracuda, #3191). */
  static readonly logs = new IpRateLimiter(5, 100);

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
    AppleWebServiceController.registrations.check(callerAddress(request));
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
    AppleWebServiceController.logs.check(callerAddress(request));
    this.web.log(body);
  }

  /** The passes this device holds that changed since its last tag: 200 with the serials and the new tag, or 204. */
  @Public()
  @Get("devices/:device/registrations/:passTypeId")
  @Header("Cache-Control", "private, no-store")
  async updated(
    @Param("device") device: string,
    @Param("passTypeId") passTypeId: string,
    @Query("passesUpdatedSince") since: string | undefined,
    @Req() request: CallerRequest,
    @Res({ passthrough: true }) response: StatusSetter,
  ): Promise<{ serialNumbers: string[]; lastUpdated: string } | void> {
    AppleWebServiceController.calls.check(callerAddress(request));
    const result = await this.web.updatedPasses({
      deviceLibraryIdentifier: device,
      passTypeId,
      since: typeof since === "string" ? since : undefined,
    });
    if (result === "not-found") throw new NotFoundException();
    if (result === "bad-request") throw new BadRequestException();
    if (result === "none") {
      response.status(204);
      return;
    }
    return result;
  }

  /** The newest version of one pass; the pass token is the authorization. */
  @Public()
  @Get("passes/:passTypeId/:serial")
  @Header("Cache-Control", "private, no-store")
  async pass(
    @Param("passTypeId") passTypeId: string,
    @Param("serial") serial: string,
    @Headers("authorization") authorization: string | undefined,
    @Req() request: CallerRequest,
  ): Promise<StreamableFile> {
    AppleWebServiceController.calls.check(callerAddress(request));
    const bytes = await this.web.updatedPass({
      passTypeId,
      serial,
      authorization,
    });
    if (bytes === "unauthorized") throw new UnauthorizedException();
    if (bytes === "not-found") throw new NotFoundException();
    return new StreamableFile(bytes, {
      type: PKPASS_MIME,
      length: bytes.length,
    });
  }
}
