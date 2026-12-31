import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { validateSync } from "class-validator";
import { hasPermission, NAVIGATION_ENTRIES, USER_ROLES } from "@acropora/types";
import type { AuthenticatedUser, Session } from "@acropora/types";

import { AuthController } from "./auth.controller.js";
import type { AuthService } from "./auth.service.js";
import { ThemePreferenceDto, type AuthenticatedRequest } from "./auth.types.js";
import {
  CSRF_COOKIE_NAME,
  type CookieOptions,
  type CookieResponse,
  SESSION_COOKIE_NAME,
} from "./cookie.util.js";

const testUser: AuthenticatedUser = {
  id: "user-1",
  email: "owner@acropora.hu",
  displayName: "Teszt Owner",
  role: "OWNER",
  customerId: null,
  supplierId: null,
};

function fakeSession(token: string): Session {
  return {
    id: "session-1",
    user: testUser,
    token,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
}

/**
 * Minimal `AuthenticatedRequest`, csak a `getCurrentUser` masodik
 * argumentumahoz -- a legtobb allitas nem a lejaratrol szol, tehat
 * alapertelmezesben ures `sessionExpiresAt`-tel jon (a valasz mezoje
 * `undefined` lesz, ami helyes: az `AuthGuard` a valosagban MINDIG
 * beallitja, de ez a fake nem az AuthGuard-ot teszteli).
 */
function fakeRequest(sessionExpiresAt?: string): AuthenticatedRequest {
  return { headers: {}, sessionExpiresAt } as unknown as AuthenticatedRequest;
}

function fakeCookieResponse(): CookieResponse & {
  cookies: Record<string, string>;
  cleared: string[];
} {
  const cookies: Record<string, string> = {};
  const cleared: string[] = [];
  return {
    cookies,
    cleared,
    cookie(name: string, value: string, _options: CookieOptions) {
      cookies[name] = value;
    },
    clearCookie(name: string, _options: { path: string }) {
      cleared.push(name);
    },
  };
}

describe("AuthController", () => {
  it("web login/password returns only { user } — the token never appears in the JSON body", async () => {
    const authService = {
      loginWithPassword: async () => fakeSession("web-token-abc"),
    } as unknown as AuthService;
    const controller = new AuthController(authService);
    const response = fakeCookieResponse();

    const body = await controller.loginWithPassword(
      { email: testUser.email, password: "secret" },
      response,
    );

    assert.deepEqual(Object.keys(body), ["user"]);
    assert.deepEqual(body.user, testUser);
    assert.equal(JSON.stringify(body).includes("web-token-abc"), false);
    // ...but the httpOnly session cookie and the separate CSRF cookie are
    // still set exactly as before.
    assert.equal(response.cookies[SESSION_COOKIE_NAME], "web-token-abc");
    assert.ok(response.cookies[CSRF_COOKIE_NAME]);
  });

  it("mobile login/password returns a Bearer token in the JSON body and sets no cookies at all", async () => {
    const authService = {
      loginWithPassword: async () => fakeSession("mobile-token-xyz"),
    } as unknown as AuthService;
    const controller = new AuthController(authService);

    const body = await controller.loginMobileWithPassword({
      email: testUser.email,
      password: "secret",
    });

    assert.equal(body.token, "mobile-token-xyz");
    assert.ok(body.expiresAt);

    // A MENU KULON, A TOBBI VALTOZATLANUL. A `navigation` mezo 2026-09-02-en
    // kerult ide, es szandekosan NEM a `testUser` resze: az a felhasznalo
    // AZONOSSAGA, ez pedig azt irja le, mit LAT. A ket dolgot kulon allitjuk,
    // hogy a "semmi tobb nem szivarog ki" tulajdonsag megmaradjon a tobbi
    // mezore -- egy `deepEqual` a teljes torzsre ezt adta, es ezt tartjuk meg.
    const { navigation, ...identity } = body.user;
    assert.deepEqual(identity, testUser);
    assert.ok(Array.isArray(navigation) && navigation.length > 0);
  });

  /**
   * A MOBIL 30 NAPOS MUNKAMENETET KAP, A WEB VALTOZATLANUL 8 ORAT -- Balazs
   * kerese es jovahagyasa (2026-09-24 08:10, mobil szal). A ket vegpont
   * UGYANAZT az `authService.loginWithPassword`-t hivja: a kulonbseg
   * KIZAROLAG a harmadik, `ttlMs` argumentumban all, es EZ az allitas azt
   * meri, hogy a hivo tenyleg at is adja a helyes erteket -- nem csak azt,
   * hogy a valasz alakja jo (azt a ket korabbi teszt mar fedi).
   */
  it("mobile login passes client='mobile', web login passes no client at all", async () => {
    let mobileReceivedClient: string | undefined;
    const mobileAuthService = {
      loginWithPassword: async (
        _email: string,
        _password: string,
        client?: string,
      ) => {
        mobileReceivedClient = client;
        return fakeSession("mobile-token-xyz");
      },
    } as unknown as AuthService;
    await new AuthController(mobileAuthService).loginMobileWithPassword({
      email: testUser.email,
      password: "secret",
    });
    assert.equal(mobileReceivedClient, "mobile");

    let webReceivedClient: string | undefined = "not-called";
    const webAuthService = {
      loginWithPassword: async (
        _email: string,
        _password: string,
        client?: string,
      ) => {
        webReceivedClient = client;
        return fakeSession("web-token-abc");
      },
    } as unknown as AuthService;
    await new AuthController(webAuthService).loginWithPassword(
      { email: testUser.email, password: "secret" },
      fakeCookieResponse(),
    );
    // A webes vegpont NEM ad at harmadik argumentumot -- a "web"
    // alapertelmezes a szolgaltatas oldalan dol el, nem itt. `undefined`
    // a helyes ertek, NEM a "web" szoveg maga.
    assert.equal(webReceivedClient, undefined);
  });

  /**
   * A KET BELEPESI PONT UGYANAZT A MENUT ADJA.
   *
   * Ez a (2) lepes RESE volt, es a (3)-ban derult ki: a telefon FRISS
   * BEJELENTKEZESKOR ebbol a valaszbol veszi a felhasznalot, es sosem hivja meg
   * utana a `/auth/me`-t. Amig a menu csak ott utazott, a telefon csak egy
   * alkalmazas-ujrainditas utan kapta volna meg -- vagyis ugyanaz a felhasznalo
   * ket kulonbozo allapotban letezett volna, es a kulonbseg csak bejelentkezes
   * utan latszott volna.
   *
   * MI PIROSIT: ha barmelyik belepesi pont maskepp szur, vagy ha az egyikbol
   * kimarad a mezo.
   */
  it("both entry points hand back the same menu for the same user", async () => {
    const authService = {
      loginWithPassword: async () => fakeSession("mobile-token-xyz"),
    } as unknown as AuthService;
    const controller = new AuthController(authService);

    const bejelentkezes = await controller.loginMobileWithPassword({
      email: testUser.email,
      password: "secret",
    });
    const munkamenet = controller.getCurrentUser(testUser, fakeRequest());

    assert.deepEqual(bejelentkezes.user.navigation, munkamenet.navigation);
    // KONTROLL: nem ket ures listat vetunk ossze.
    assert.ok(munkamenet.navigation.length > 0);
  });

  /**
   * A /AUTH/ME VALASZA HORDOZZA A CSUSZO HOSSZABBITAS UTANI LEJARATOT --
   * Balazs kerese (2026-09-24 08:37, mobil szal): ez az egyetlen hely,
   * ahonnan a mobil kliens hidegindulaskor a friss `expiresAt`-et
   * megtudhatja, tehat az `AuthGuard` altal beallitott
   * `request.sessionExpiresAt`-nek VALTOZATLANUL at kell jutnia a
   * valaszba.
   */
  it("a /auth/me valasza az AuthGuard altal beallitott sessionExpiresAt-et adja vissza", () => {
    const controller = new AuthController({} as never);
    const friss = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    const valasz = controller.getCurrentUser(testUser, fakeRequest(friss));

    assert.equal(valasz.expiresAt, friss);
  });

  it("a /auth/me valasza undefined-et ad, ha az AuthGuard (elvileg sosem) nem allitotta be", () => {
    const controller = new AuthController({} as never);

    const valasz = controller.getCurrentUser(testUser, fakeRequest());

    assert.equal(valasz.expiresAt, undefined);
  });

  /**
   * A HATOKOR KET MEZOJE BENNE VAN A KIADOTT TORZSBEN -- PARTNER FIOKNAL IS.
   *
   * MIERT KELL EZ AZ ALLITAS (merve 2026-09-22): a telefon a munkalap-gombot a
   * hatokorhoz akarja kotni, es ahhoz a `customerId` / `supplierId` mezot kell
   * olvasnia a `/auth/me` valaszabol. Eddig HAROM forras tamasztotta ala, hogy
   * a ket mezo "a droton van": a kozos TIPUS, a kezelo KODJA es a feloldo.
   *
   * MIND A HAROM A SZERVER OLDALA -- es pontosan ez a bizonyitek-fajta bukott
   * meg ma este ketszer: a mobil `apiRequest<ServiceJobDetail>` alakot kert,
   * es a tipus nyugtatta meg a forditot, mikozben a szerver mast adott.
   *
   * EZ AZ ALLITAS A TENYLEG ELOALLITOTT TORZSET nezi: meghivja a kezelot, es a
   * VALASZ kulcsait allitja. Nem a tipusbol olvas.
   *
   * AMIT EZ MEG IGY SEM BIZONYIT, es ezert all itt kiirva: nem a dróton mert
   * valasz. Kozbe eshetne egy valasz-szerializalo -- MERVE: nincs ilyen. Az
   * `app.configuration.ts` EGYETLEN globalis eleme egy `ValidationPipe`
   * (`transform`, `whitelist`), es az a BEJOVO torzset szuri, nem a kimenot.
   * Global interceptor es `ClassSerializerInterceptor` sehol.
   */
  it("a /auth/me valasza VISZI a hatokor ket mezojet, partner fioknal is", () => {
    const controller = new AuthController({} as never);
    const partner: AuthenticatedUser = {
      ...testUser,
      id: "user-partner",
      role: "PARTNER_SERVICE",
      customerId: "customer-1",
      supplierId: null,
    };

    const valasz = controller.getCurrentUser(partner, fakeRequest());

    // A KULCS LETEZESE es az ERTEKE kulon allitas: egy `undefined` ertek ugyanugy
    // atmenne egy puszta "in" vizsgalaton, es a telefon ugyanugy nem tudna
    // eldonteni a hatokort.
    assert.equal("customerId" in valasz, true);
    assert.equal("supplierId" in valasz, true);
    assert.equal(valasz.customerId, "customer-1");
    assert.equal(valasz.supplierId, null);

    // KONTROLL: belso fioknal MIND A KETTO `null` -- tehat a mezok nem
    // veletlenul allnak ott, hanem a hatokort kovetik.
    const belso = controller.getCurrentUser(testUser, fakeRequest());
    assert.equal(belso.customerId, null);
    assert.equal(belso.supplierId, null);
  });

  it("logout invalidates a Bearer-authenticated session without touching any cookies", async () => {
    let loggedOutToken: string | undefined;
    const authService = {
      logout: async (token: string) => {
        loggedOutToken = token;
      },
    } as unknown as AuthService;
    const controller = new AuthController(authService);
    const response = fakeCookieResponse();
    const request = {
      headers: {},
      authToken: "bearer-token",
      authViaCookie: false,
    } as unknown as AuthenticatedRequest;

    const result = await controller.logout(request, response);

    assert.equal(loggedOutToken, "bearer-token");
    assert.deepEqual(response.cleared, []);
    assert.deepEqual(result, { success: true });
  });

  it("logout invalidates a cookie-authenticated session and clears both cookies", async () => {
    let loggedOutToken: string | undefined;
    const authService = {
      logout: async (token: string) => {
        loggedOutToken = token;
      },
    } as unknown as AuthService;
    const controller = new AuthController(authService);
    const response = fakeCookieResponse();
    const request = {
      headers: {},
      authToken: "cookie-token",
      authViaCookie: true,
    } as unknown as AuthenticatedRequest;

    await controller.logout(request, response);

    assert.equal(loggedOutToken, "cookie-token");
    assert.deepEqual(
      response.cleared.sort(),
      [CSRF_COOKIE_NAME, SESSION_COOKIE_NAME].sort(),
    );
  });

  /**
   * A KIADOTT MENU EGYEZIK A KOZOS FORRASSAL, MINDEN SZEREPRE, MINDKET IRANYBAN.
   *
   * EZ AZ ALLITAS A MAI `mobile-capability-values.spec.ts` LEENDO UTODJA, es
   * SZANDEKOSAN MAR MOST all, mielott az kiesne. A sorrend a terv resze: elobb
   * alljon az uj allitas, csak azutan essen ki a regi -- kulonben van egy kor,
   * amiben semmi nem meri.
   *
   * A VARAKOZAST A TESZT SZAMOLJA KI, NEM A `visibleNavigationFor`-t hivja. Ha
   * onnan kerne, azt allitana, hogy a fuggveny egyenlo onmagaval, es akkor is
   * zold maradna, ha a szures teljesen kiesne. Itt a szabalyt a teszt
   * fuggetlenul ertekeli ki: jog-alapu tetelnel `hasPermission`, szereplistas
   * tetelnel a lista tartalmazasa.
   *
   * MINDKET IRANY KELL. Az "amit lat" onmagaban akkor is teljesul, ha MINDENKI
   * MINDENT lat; a szukitest csak a masodik ciklus meri.
   */
  it("serves the catalogue data-quality entry only with the JEV switch on and products.view", () => {
    const served = (
      env: NodeJS.ProcessEnv,
      role: (typeof USER_ROLES)[number],
    ) =>
      new AuthController(
        {} as unknown as ConstructorParameters<typeof AuthController>[0],
        env,
      )
        .getCurrentUser({ ...testUser, role }, fakeRequest())
        .navigation.map((entry) => entry.id)
        .includes("product-data-quality");
    const pilot = { JEV_PILOT_USER_IDS: testUser.id };
    for (const value of [undefined, "", "off", "live", "REVIEW"])
      assert.equal(
        served({ JEV_PRODUCT_ENRICHMENT: value, ...pilot }, "OWNER"),
        false,
        `JEV_PRODUCT_ENRICHMENT=${value}`,
      );
    for (const value of ["benchmark", "review", "production-review"])
      assert.equal(
        served({ JEV_PRODUCT_ENRICHMENT: value, ...pilot }, "OWNER"),
        true,
      );
    // products.view is still needed: SERVICE has no product access
    assert.equal(
      served({ JEV_PRODUCT_ENRICHMENT: "review", ...pilot }, "SERVICE"),
      false,
    );
    assert.equal(
      served({ JEV_PRODUCT_ENRICHMENT: "review", ...pilot }, "VIEWER"),
      true,
    );
  });

  // PD-013: in benchmark/review mode only the pilot list sees the entry; a
  // colleague not on it does not, however the switch stands. In
  // production-review the list no longer narrows.
  it("serves the entry in review mode only to the pilot list", () => {
    const served = (env: NodeJS.ProcessEnv) =>
      new AuthController(
        {} as unknown as ConstructorParameters<typeof AuthController>[0],
        env,
      )
        .getCurrentUser(testUser, fakeRequest())
        .navigation.some((entry) => entry.id === "product-data-quality");
    assert.equal(served({ JEV_PRODUCT_ENRICHMENT: "review" }), false);
    assert.equal(
      served({
        JEV_PRODUCT_ENRICHMENT: "review",
        JEV_PILOT_USER_IDS: "masik-kollega",
      }),
      false,
    );
    assert.equal(
      served({
        JEV_PRODUCT_ENRICHMENT: "review",
        JEV_PILOT_USER_IDS: `masik-kollega, ${testUser.id}`,
      }),
      true,
    );
    assert.equal(served({ JEV_PRODUCT_ENRICHMENT: "production-review" }), true);
  });

  it("serves each role exactly what the shared source says it may see", () => {
    let osszevetes = 0;

    // both positions of every server switch: off (unset) and on
    for (const env of [
      {},
      {
        JEV_PRODUCT_ENRICHMENT: "review",
        JEV_PILOT_USER_IDS: testUser.id,
        QUOTES_ENABLED: "pilot",
        QUOTES_PILOT_USER_IDS: testUser.id,
        MEDUSA_PROJECT_HOMEPAGE_CONTENT: "true",
        REEFCLUB_WEB_URL: "https://reefclub-staging.acropora.hu",
        REEFCLUB_LINKING_ENABLED: "true",
        MEDUSA_WEBSHOP_COUPONS: "true",
        MEDUSA_WEBSHOP_SHIPPING_SETTINGS: "true",
        MEDUSA_WEBSHOP_MAIL_EVENTS: "true",
        MEDUSA_WEBSHOP_PRICE_RULES: "true",
        MEDUSA_WEBSHOP_CUSTOMER_TEXTS: "true",
        AI_GLOSSARY_EDITOR: "true",
        MEDUSA_WEBSHOP_GIFT_CARDS: "true",
        LOYALTY_CARD: "on",
        MEDUSA_ADMIN_URL: "https://shop.example.test",
      },
    ]) {
      const controller = new AuthController(
        {} as unknown as ConstructorParameters<typeof AuthController>[0],
        env,
      );
      const switchOn = "JEV_PRODUCT_ENRICHMENT" in env;
      for (const role of USER_ROLES) {
        const user = { ...testUser, role };
        const kiadott = controller.getCurrentUser(
          user,
          fakeRequest(),
        ).navigation;
        const kiadottIds = kiadott.map((entry) => entry.id);

        for (const entry of NAVIGATION_ENTRIES) {
          osszevetes += 1;
          const rule = entry.visibility;
          const lathato =
            (rule.kind === "roles"
              ? rule.roles.includes(role)
              : rule.kind === "permissions"
                ? rule.permissions.every((value) =>
                    hasPermission({ role: role }, value),
                  )
                : hasPermission({ role: role }, rule.permission)) &&
            (entry.feature === undefined || switchOn);

          assert.equal(
            kiadottIds.includes(entry.id),
            lathato,
            `${role} / ${entry.id}: a kiadott válasz ${kiadottIds.includes(entry.id)}, ` +
              `a forrás szabálya ${lathato}`,
          );
        }

        // A FELULETEK IS ATMENNEK, nem csak az azonositok. Enelkul a telefon nem
        // tudna megkulonboztetni a "nem ismerem" esetet a "nem nekem valo"-tol.
        for (const entry of kiadott) {
          const forras = NAVIGATION_ENTRIES.find((e) => e.id === entry.id);
          assert.deepEqual(entry.surfaces, forras?.surfaces);
        }
      }
    }

    // KONTROLL: het szerep es huszonhet tetel. Egy ures forras vagy egy elromlott
    // ciklus nulla osszevetest adna, es a ket ciklus zolden menne vegig.
    assert.equal(osszevetes, 2 * USER_ROLES.length * NAVIGATION_ENTRIES.length);
  });

  /**
   * A SZEREP-LISTAS AG A SZERVEREN IS UGY VISELKEDIK, MINT A FORRASBAN.
   *
   * ===================================================================
   * AMIT EZ AZ ALLITAS MA NEM TUD MEGFOGNI, ES MIERT NEM HIBA
   * ===================================================================
   *
   * KALIBRALVA 2026-09-02: ha valaki a kiadaskor a szerep-listat
   * `purchasing.view` jogra csereli -- pontosan az a hiba, ami ellen ez a sor
   * all --, EGYETLEN teszt sem valik pirosra. Nem a teszt hibaja: a
   * `purchasing.view` szerep-halmaza MA PONTOSAN a NAV-csempe listaja (OWNER,
   * ADMIN, MANAGER, WAREHOUSE, VIEWER), tehat a ket szabaly azonos kimenetet ad,
   * es kimenetbol nem lehet megkulonboztetni oket.
   *
   * DE AZ ALLITAS NEM HALOTT, CSAK VAR, es ezt is lemertem: ha a SALES szerep
   * megkapja a `purchasing.view` jogot, a ket szabaly SZETVALIK, es MIND A KET
   * itteni allitas azonnal pirosra valt. Vagyis a vedelem pontosan abban a
   * pillanatban lep mukodesbe, amikor a kockazat valora valik.
   *
   * ES EZ AZ EGYIK OK, AMIERT A `retiredBy` MEZO KOTELEZO a forrasban: amig a
   * ket halmaz egybeesik, a kulonbseg csak leirva letezik.
   *
   * Kulon all, mert ez az EGYETLEN tetel, ami nem jog-alapu, es epp ez az, amit
   * egy szerver-oldali "majd itt is leszurom" konnyen maskepp csinalna. A SALES
   * szerepnek van `purchasing.view` joga -- ha valaki a kiadaskor jogra
   * cserelne a szabalyt, a csempe megjelenne nala, es senki nem kotne ehhez a
   * lepeshez.
   */
  it("keeps the role-list entry role-based when it serves it", () => {
    const controller = new AuthController(
      {} as unknown as ConstructorParameters<typeof AuthController>[0],
    );
    const idsFor = (role: (typeof USER_ROLES)[number]) =>
      controller
        .getCurrentUser({ ...testUser, role }, fakeRequest())
        .navigation.map((entry) => entry.id);

    assert.equal(idsFor("ADMIN").includes("nav-integration-mobile"), true);
    assert.equal(idsFor("SALES").includes("nav-integration-mobile"), false);
    // A KONTROLL, hogy a SALES-nel nem egy ures valasz adja a hamisat:
    assert.ok(idsFor("SALES").length > 0);
  });

  /*
    THE PERSON'S OWN THEME (Balázs, 2026-11-09, card 302951c0). WHAT TURNS THIS RED: the save written for anyone but
    the signed-in person, or the stored value not handed back.
  */
  it("PUT /auth/me/theme saves the signed-in person's own theme and hands it back", async () => {
    const calls: unknown[][] = [];
    const controller = new AuthController({
      setThemePreference: async (userId: string, preference: string) => {
        calls.push([userId, preference]);
        return preference;
      },
    } as unknown as AuthService);
    const result = await controller.setThemePreference(testUser, {
      preference: "light",
    });
    assert.deepEqual(calls, [["user-1", "light"]]);
    assert.deepEqual(result, { themePreference: "light" });
  });

  it("the theme body takes only light, dark or system", () => {
    const check = (preference: unknown) =>
      validateSync(Object.assign(new ThemePreferenceDto(), { preference }))
        .length;
    assert.equal(check("light"), 0);
    assert.equal(check("dark"), 0);
    assert.equal(check("system"), 0);
    assert.ok(check("blue") > 0);
    assert.ok(check(undefined) > 0);
    assert.ok(check("LIGHT") > 0);
  });
});
