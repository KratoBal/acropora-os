import {
  Body,
  Controller,
  Get,
  Inject,
  Logger,
  Optional,
  Post,
  Put,
  Req,
  Res,
  UnauthorizedException,
} from "@nestjs/common";
import { visibleNavigationFor } from "@acropora/types";
import type {
  AuthenticatedUser,
  CurrentUserResponse,
  Session,
} from "@acropora/types";

import { AuthService } from "./auth.service.js";
import { NAVIGATION_ENV, navigationFeatures } from "./navigation-features.js";
import type {
  AuthenticatedRequest,
  DevelopmentLoginDto,
} from "./auth.types.js";
import { ProductionLoginDto, ThemePreferenceDto } from "./auth.types.js";
import {
  cookieOptions,
  type CookieResponse,
  CSRF_COOKIE_NAME,
  generateCsrfToken,
  SESSION_COOKIE_NAME,
} from "./cookie.util.js";
import { CurrentUser } from "./decorators/current-user.decorator.js";
import { Public } from "./decorators/public.decorator.js";
import { callerAddress } from "../common/ip-rate-limit.js";
import { sayIfSecretMissing } from "../common/visitor-address.js";
import {
  callerAddressKind,
  ownServerAddresses,
} from "./caller-address-kind.js";
import {
  accountKey,
  LoginThrottle,
  loginTooManyRequests,
  sharedLoginThrottle,
} from "./login-throttle.js";

import {
  SignInAuditRepository,
  type SignInClient,
} from "./sign-in-audit.repository.js";

type LoginRequest = Parameters<typeof callerAddress>[0];
type HeaderResponse = { setHeader?: (name: string, value: string) => void };

@Controller("auth")
export class AuthController {
  private readonly logger = new Logger(AuthController.name);
  private ownServer?: { until: number; addresses: Promise<string[] | null> };

  constructor(
    private readonly authService: AuthService,
    /** Only for the menu's server switches (`navigationFeatures`). */
    @Optional()
    @Inject(NAVIGATION_ENV)
    private readonly environment: NodeJS.ProcessEnv = process.env,
    /**
     * The password login's brake (B31). One per process, like the limiters of
     * the public controllers; a test hands in its own with a fake clock.
     */
    @Optional()
    private readonly loginThrottle: LoginThrottle = sharedLoginThrottle,
    @Optional()
    @Inject(SignInAuditRepository)
    private readonly signIns?: SignInAuditRepository,
  ) {}

  onModuleInit(): void {
    sayIfSecretMissing(this.environment, (text) => this.logger.warn(text));
  }

  /**
   * THE CREDENTIAL CHECK BEHIND BOTH LOGINS, BEHIND THE BRAKE. Asked first, so
   * a locked account or address is refused before scrypt runs (the refusal is
   * not counted, or a victim could be kept locked by knocking). The brake also
   * RESERVES a place for the attempt until it is answered, so attempts sent
   * at once cannot all slip through before the first failure has counted
   * (`LoginThrottle.acquire`; the `finally` hands the place back). Only the
   * "wrong credentials" answer counts as a failure: a database error is not
   * the caller's guess. A correct login clears the account's count.
   */
  private async throttledLogin(
    body: ProductionLoginDto,
    request: LoginRequest | undefined,
    response: HeaderResponse | undefined,
    client?: "mobile" | "ondemand",
  ): Promise<Session> {
    const address = request ? callerAddress(request) : "unknown";
    const account = accountKey(body.email);
    const decision = this.loginThrottle.acquire(address, account);
    if (!decision.allowed) {
      response?.setHeader?.("Retry-After", String(decision.retryAfterSeconds));
      throw loginTooManyRequests(decision.retryAfterSeconds);
    }
    try {
      const session = await this.authService.loginWithPassword(
        body.email,
        body.password,
        client,
      );
      this.loginThrottle.recordSuccess(account);
      void this.signIns?.signedIn(session.user.id, client ?? "web");
      return session;
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        const locked = this.loginThrottle.recordFailure(address, account);
        const from: SignInClient = client ?? "web";
        // none of these is awaited: the answer does not wait, and its time does not tell whether the account exists
        if (locked.account) void this.signIns?.accountLocked(body.email, from);
        if (locked.address) void this.signIns?.addressLocked(from);
        void this.logFailedLogin(address, client);
      }
      throw error;
    } finally {
      // after the failure is counted, so no moment exists where neither the
      // failure nor the reservation holds the place
      this.loginThrottle.release(address, account);
    }
  }

  /** The KIND of the caller's address, never the address or the e-mail (`caller-address-kind.ts`). */
  private async logFailedLogin(
    address: string,
    client: "mobile" | "ondemand" | undefined,
  ): Promise<void> {
    // one lookup per ten minutes: a slow name server must not fill the thread
    // pool the password check also runs on
    if (!this.ownServer || this.ownServer.until < Date.now())
      this.ownServer = {
        until: Date.now() + 10 * 60_000,
        addresses: ownServerAddresses(this.environment.WEB_URL),
      };
    const own = await this.ownServer.addresses;
    this.logger.warn(
      `Failed login: client=${client ?? "web"} address=${callerAddressKind(address, own)}`,
    );
  }

  /**
   * A MUNKAMENET ES A MENU EGY VALASZBAN.
   *
   * MIERT ITT, ES NEM KULON VEGPONTON: mindket kliens MAR HIVJA ezt, pontosan
   * akkor, amikor a keretet felepiti (a mobil indulaskor, a web a munkamenet
   * betoltesekor). Egy valaszban nincs reszleges allapot. Egy testverevegpont
   * ket uj allapotot hozna letre, amelyek ma nem leteznek: mit rajzol a keret,
   * amig az a hivas tolt, es mit, ha az hibazik.
   *
   * A MEZO HOZZAADAS, NEM ALAK-VALTAS: a valasz tovabbra is tartalmazza a
   * felhasznalo osszes eddigi mezojet, tehat a mai kliensek valtozatlanul
   * mukodnek. A telefon a (3) lepesben all at ra.
   *
   * A SZURES A KOZOS FORRASBAN TORTENIK (`visibleNavigationFor`), nem itt. Ha
   * ez a metodus ujra eldontene, ki mit lat, ket forras keletkezne -- ugyanaz a
   * hiba, amit a webes es a mobil tabla kettossege jelentett, csak egy szinttel
   * feljebb.
   *
   * `expiresAt` UGYANITT, UGYANEZERT -- Balazs kerese (2026-09-24 08:37,
   * mobil szal): ez az EGYETLEN vegpont, amit a mobil kliens hidegindulaskor
   * amugy is meghiv (`restoreSession`), tehat ez az egyetlen hely, ahol a
   * csuszo hosszabbitas UTANI lejarat eljuthat hozza. Az `AuthGuard` MINDIG
   * beallitja `request.sessionExpiresAt`-et (mindket uton), tehat itt nem
   * kell kulon feloldani semmit.
   */
  @Get("me")
  getCurrentUser(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: AuthenticatedRequest,
  ): CurrentUserResponse {
    return {
      ...user,
      navigation: visibleNavigationFor(
        user,
        navigationFeatures(this.environment, user.id),
      ),
      expiresAt: request.sessionExpiresAt,
    };
  }

  /**
   * THE PERSON'S OWN THEME (Balázs, 2026-11-09: the phone's browser forgot it every time): saved on the account, so a
   * new tab, a private window or a link opened from Discord starts in it. Every signed-in person, only for themselves;
   * `/auth/me` hands it back at the next sign-in.
   */
  @Put("me/theme")
  async setThemePreference(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ThemePreferenceDto,
  ): Promise<{ themePreference: ThemePreferenceDto["preference"] }> {
    return {
      themePreference: await this.authService.setThemePreference(
        user.id,
        body.preference,
      ),
    };
  }

  @Public()
  @Post("login")
  login(@Body() body: DevelopmentLoginDto): Promise<Session> {
    return this.authService.loginWithDevelopmentUser(body.email ?? "");
  }

  /**
   * The real production login: verifies the password, then delivers the
   * session exclusively through an httpOnly cookie (never in the response
   * body) plus a separate, JS-readable CSRF cookie the frontend must echo
   * back as `X-CSRF-Token` on state-changing requests. See
   * docs/AUTHENTICATION.md for the full flow.
   */
  @Public()
  @Post("login/password")
  async loginWithPassword(
    @Body() body: ProductionLoginDto,
    @Res({ passthrough: true }) response: CookieResponse & HeaderResponse,
    @Req() request?: LoginRequest,
  ): Promise<{ user: AuthenticatedUser }> {
    const session = await this.throttledLogin(body, request, response);
    this.setSessionCookies(response, session);
    return { user: session.user };
  }

  /**
   * Mobile counterpart to `login/password`: same credential check and
   * `AuthService.loginWithPassword` call, but there is no browser cookie
   * jar shared with the API, so the token is returned directly in the JSON
   * body instead of an httpOnly cookie. Deliberately does not set — or
   * clear — any cookies (no session cookie, no CSRF cookie): a mobile
   * client authenticates every request with the returned `token` as a
   * `Authorization: Bearer` header (see AuthGuard), which the CSRF
   * double-submit check in AuthGuard does not apply to in the first place.
   */
  /**
   * A MENU ITT IS UTAZIK, ES EZ A (2) LEPES RESE VOLT.
   *
   * Akkor azt irtam, hogy mindket kliens `/auth/me`-vel epiti fel a keretet.
   * A webre igaz, es a telefon INDULASARA is igaz -- de a FRISS
   * BEJELENTKEZESRE nem: a telefon akkor ebbol a valaszbol veszi a
   * felhasznalot, es sosem hivja meg utana a `/auth/me`-t. A menu igy csak egy
   * alkalmazas-ujrainditas utan erkezett volna meg.
   *
   * A ket belepesi pontnak UGYANAZT az alakot kell adnia, kulonben a telefonon
   * ket kulonbozo allapot letezne ugyanarra a felhasznalora, es a kulonbseg
   * csak bejelentkezes utan latszana.
   */
  @Public()
  @Post("mobile/login/password")
  async loginMobileWithPassword(
    @Body() body: ProductionLoginDto,
    @Req() request?: LoginRequest,
    @Res({ passthrough: true }) response?: HeaderResponse,
  ): Promise<{ token: string; expiresAt: string; user: CurrentUserResponse }> {
    /**
     * A MOBIL 30 NAPOS, CSUSZO MUNKAMENETET KAP, A WEB VALTOZATLANUL 8 ORAT
     * -- Balazs kerese es jovahagyasa (2026-09-24 08:10 es 08:15, mobil
     * szal): a nap kozbeni kileptetes oka a fix, rovid lejarat volt, nem
     * hiba a lejarat-ellenorzesben. A `"mobile"` client egyszerre valasztja
     * a hosszt ES a token elotagjat (lasd `AuthService.loginWithPassword`
     * es `MOBILE_TOKEN_PREFIX` sajat jegyzeteben) -- ez utobbi teszi
     * lehetove, hogy `resolveToken` MINDEN kesobbi keresnel felismerje,
     * melyik hossz csuszik, uj oszlop nelkul.
     */
    return this.bearerAnswer(
      await this.throttledLogin(body, request, response, "mobile"),
    );
  }

  /**
   * THE SIGN-IN OF ACROPORA ONDEMAND (card 3ed19766): the mobile login's check, brake, length and answer, but the session only opens the
   * video projects (`ondemand-session.policy.ts`). Whether the person may use OnDemand is asked on every call, as with any session.
   */
  @Public()
  @Post("ondemand/login/password")
  async loginOndemandWithPassword(
    @Body() body: ProductionLoginDto,
    @Req() request?: LoginRequest,
    @Res({ passthrough: true }) response?: HeaderResponse,
  ): Promise<{ token: string; expiresAt: string; user: CurrentUserResponse }> {
    return this.bearerAnswer(
      await this.throttledLogin(body, request, response, "ondemand"),
    );
  }

  /** The token in the body, for a client without the browser's cookies. */
  private bearerAnswer(session: Session): {
    token: string;
    expiresAt: string;
    user: CurrentUserResponse;
  } {
    return {
      token: session.token ?? "",
      expiresAt: session.expiresAt,
      user: {
        ...session.user,
        navigation: visibleNavigationFor(
          session.user,
          navigationFeatures(this.environment, session.user.id),
        ),
      },
    };
  }

  @Post("assistant-sessions")
  async issueAssistant(
    @Req() request: AuthenticatedRequest,
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true })
    response: CookieResponse & { setHeader(name: string, value: string): void },
  ): Promise<Session> {
    response.setHeader("Cache-Control", "no-store");
    return this.authService.issueAssistantSession(user, request.sessionKind);
  }

  @Post("logout")
  async logout(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: CookieResponse,
  ) {
    if (request.authToken) await this.authService.logout(request.authToken);
    if (request.authViaCookie) {
      response.clearCookie(SESSION_COOKIE_NAME, { path: "/" });
      response.clearCookie(CSRF_COOKIE_NAME, { path: "/" });
    }
    return { success: true };
  }

  private setSessionCookies(response: CookieResponse, session: Session): void {
    const maxAgeMs = Math.max(
      0,
      new Date(session.expiresAt).getTime() - Date.now(),
    );
    response.cookie(
      SESSION_COOKIE_NAME,
      session.token ?? "",
      cookieOptions(maxAgeMs, { httpOnly: true }),
    );
    response.cookie(
      CSRF_COOKIE_NAME,
      generateCsrfToken(),
      cookieOptions(maxAgeMs, { httpOnly: false }),
    );
  }
}
