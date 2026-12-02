import {
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  Redirect,
  Req,
  StreamableFile,
} from "@nestjs/common";

import { Public } from "../auth/decorators/public.decorator.js";
import { callerAddress, IpRateLimiter } from "../common/ip-rate-limit.js";
import { PKPASS_MIME } from "./apple-pass.js";
import { LoyaltyWalletLinks } from "./loyalty-wallet.service.js";

type CallerRequest = Parameters<typeof callerAddress>[0];

/**
 * A WALLET LINKJEINEK VÉGPONTJAI, bejelentkezés nélkül (a vevő a levélből nyitja). A link aláírt és lejáró; minden hiba (hamis, lejárt,
 * kikapcsolt, nincs beállítva, megszűnt vevő) UGYANAZ a 404, hogy a válaszból ne derüljön ki, melyik volt. Hívónként korlátozva.
 */
@Controller("public/loyalty-wallet")
export class LoyaltyWalletController {
  static readonly reads = new IpRateLimiter(20, 400);

  constructor(private readonly wallet: LoyaltyWalletLinks) {}

  @Public()
  @Get("apple/:token")
  @Header("Cache-Control", "private, no-store")
  async apple(@Param("token") token: string, @Req() request: CallerRequest) {
    LoyaltyWalletController.reads.check(callerAddress(request));
    const pass = await this.wallet.applePass(token);
    if (!pass) throw new NotFoundException();
    return new StreamableFile(pass.bytes, {
      type: PKPASS_MIME,
      length: pass.bytes.length,
      disposition: `attachment; filename="${pass.fileName}"`,
    });
  }

  @Public()
  @Get("google/:token")
  @Header("Cache-Control", "private, no-store")
  @Redirect()
  async google(@Param("token") token: string, @Req() request: CallerRequest) {
    LoyaltyWalletController.reads.check(callerAddress(request));
    const url = await this.wallet.googleUrl(token);
    if (!url) throw new NotFoundException();
    return { url, statusCode: 302 };
  }

  /** A Google a kártya logóját innen tölti le: nyilvános, nem személyes, ezért link nélkül. */
  @Public()
  @Get("logo.png")
  @Header("Cache-Control", "public, max-age=86400")
  async logo(@Req() request: CallerRequest) {
    LoyaltyWalletController.reads.check(callerAddress(request));
    const png = await this.wallet.logo();
    if (!png) throw new NotFoundException();
    return new StreamableFile(png, { type: "image/png", length: png.length });
  }

  /** The optional hero image (55864e4c): public, not personal, no link; the address carries the picture's hash, so a replacement shows at once. */
  @Public()
  @Get("hero.png")
  @Header("Cache-Control", "public, max-age=86400")
  async hero(@Req() request: CallerRequest) {
    LoyaltyWalletController.reads.check(callerAddress(request));
    const png = await this.wallet.heroImage();
    if (!png) throw new NotFoundException();
    return new StreamableFile(png, { type: "image/png", length: png.length });
  }
}
