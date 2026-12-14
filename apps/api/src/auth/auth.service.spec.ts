import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ForbiddenException, UnauthorizedException } from "@nestjs/common";
import { MACHINE_ROLES, type AuthenticatedUser } from "@acropora/types";
import {
  AuthService,
  MOBILE_SESSION_TTL_MS,
  MOBILE_TOKEN_PREFIX,
  SESSION_TTL_MS,
  ttlMsForToken,
} from "./auth.service.js";
import { AuthUserResolver } from "./auth-user-resolver.js";
import type { SessionRepository, StoredSession } from "./session.repository.js";
import { hashSessionToken } from "./session-token.util.js";

const internalOwner: AuthenticatedUser = {
  id: "internal-owner-id",
  email: "owner@acropora.local",
  displayName: "Acropora Tulajdonos",
  role: "OWNER",
  customerId: null,
  supplierId: null,
};

/**
 * A fake, in-memory stand-in for the real (Postgres-backed)
 * SessionRepository, used only inside this unit-test double — production
 * AuthService no longer owns any session storage itself, in-memory or
 * otherwise; it always delegates to whatever SessionRepository it is
 * given. Real, DB-backed behaviour (including "resolvable from a brand
 * new instance") is covered by auth.service.integration.spec.ts and
 * session.repository.integration.spec.ts against a real database.
 */
function createFakeSessionRepository(): SessionRepository & {
  readonly size: number;
} {
  const store = new Map<string, StoredSession>();
  let counter = 0;

  return {
    get size() {
      return store.size;
    },
    async create(userId: string, token: string, ttlMs: number) {
      const stored: StoredSession = {
        kind: "USER",
        id: `fake-session-${++counter}`,
        userId,
        expiresAt: new Date(Date.now() + ttlMs),
      };
      store.set(hashSessionToken(token), stored);
      return stored;
    },
    // A csuszo hosszabbitast (debounce, tenyleges DB-iras) a valodi
    // repository ellen mert integracios spec-ek fedik
    // (session.repository.integration.spec.ts) -- ez a fake sosem
    // hosszabbit, `extended: false` egyszeruen a legegyszerubb helyes
    // valasz, es ettol ez a spec-fajl a HITELESITESI dontesre koncentral,
    // nem a csuszas mechanikajara.
    async findActive(token: string, _ttlMs: number) {
      const hashed = hashSessionToken(token);
      const stored = store.get(hashed);
      if (!stored) return null;
      if (stored.expiresAt.getTime() <= Date.now()) {
        store.delete(hashed);
        return null;
      }
      return { session: stored, extended: false };
    },
    async deleteByToken(token: string) {
      store.delete(hashSessionToken(token));
    },
  } as unknown as SessionRepository & { readonly size: number };
}

/**
 * A FEJLESZTOI BEJELENTKEZES KET FUGGETLEN ZARON AT MEGY (lasd
 * `development-login.guard.ts`), es a masodik az `AUTH_PROVIDER` valtozon all.
 * Ezek a tesztek azt merik, ami a zarak MOGOTT van, ezert kimondottan
 * beallitjak a nyitott allapotot -- nem elrejtik a zarat, hanem elore
 * megnevezik. Magat a zarat a sajat spec-fajlja es az alabbi ket teszt meri.
 */
async function withDevelopmentAuthProvider<T>(
  run: () => Promise<T>,
): Promise<T> {
  const previous = process.env.AUTH_PROVIDER;
  process.env.AUTH_PROVIDER = "development";
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.AUTH_PROVIDER;
    else process.env.AUTH_PROVIDER = previous;
  }
}

describe("AuthService user resolution", () => {
  it("stores the resolved internal User.id in a development session", async () => {
    const resolver = {
      resolveDevelopmentIdentity: async () => internalOwner,
      resolveById: async () => internalOwner,
    } as unknown as AuthUserResolver;
    const session = await withDevelopmentAuthProvider(() =>
      new AuthService(
        resolver,
        createFakeSessionRepository(),
      ).loginWithDevelopmentUser(internalOwner.email),
    );
    assert.equal(session.user.id, "internal-owner-id");
    assert.notEqual(session.user.id, "dev-owner");
    assert.equal(session.token?.startsWith("dev_"), true);
  });

  it("returns a controlled auth error when the internal User disappears", async () => {
    const resolver = {
      resolveDevelopmentIdentity: async () => internalOwner,
      resolveById: async () => {
        throw new UnauthorizedException("missing internal user");
      },
    } as unknown as AuthUserResolver;
    const service = new AuthService(resolver, createFakeSessionRepository());
    const session = await withDevelopmentAuthProvider(() =>
      service.loginWithDevelopmentUser(internalOwner.email),
    );
    await assert.rejects(
      () => service.resolveToken(session.token!),
      UnauthorizedException,
    );
  });

  it("issues a real session for loginWithPassword, delegating credential checks to the resolver", async () => {
    let receivedArgs: [string, string] | undefined;
    const resolver = {
      resolveByEmailAndPassword: async (email: string, password: string) => {
        receivedArgs = [email, password];
        return internalOwner;
      },
      resolveById: async () => internalOwner,
    } as unknown as AuthUserResolver;
    const service = new AuthService(resolver, createFakeSessionRepository());
    const session = await service.loginWithPassword(
      internalOwner.email,
      "correct horse battery staple",
    );
    assert.deepEqual(receivedArgs, [
      internalOwner.email,
      "correct horse battery staple",
    ]);
    assert.equal(session.user.id, internalOwner.id);
    assert.ok(session.token);
    assert.equal(session.token?.startsWith("dev_"), false);
    // The session this issues must be resolvable the same way a
    // development session is — same underlying SessionRepository, same
    // contract — even though production storage is now the database
    // rather than a shared map.
    assert.deepEqual(
      (await service.resolveToken(session.token!)).user,
      internalOwner,
    );
  });

  /**
   * A MOBIL 30 NAPOS MUNKAMENETET KAP, ES SAJAT ELOTAGOT -- Balazs kerese es
   * jovahagyasa (2026-09-24 08:10 es 08:15, mobil szal), a tunet: a
   * mobilalkalmazas napkozben kilepteti. Ez az allitas a HARMADIK, explicit
   * `client` argumentumot meri -- azt, amit a hivo (AuthController) ad at --
   * ES az elotagot, amitol `ttlMsForToken` kesobb felismeri a hosszat
   * uj oszlop nelkul.
   */
  it("loginWithPassword('mobile') gives a 30-day ttl AND the mobile_ token prefix", async () => {
    const resolver = {
      resolveByEmailAndPassword: async () => internalOwner,
      resolveById: async () => internalOwner,
    } as unknown as AuthUserResolver;
    const service = new AuthService(resolver, createFakeSessionRepository());
    const before = Date.now();
    const session = await service.loginWithPassword(
      internalOwner.email,
      "correct horse battery staple",
      "mobile",
    );
    const expiresInMs = new Date(session.expiresAt).getTime() - before;
    // Tolerancia a teszt sajat futasi idejere, nem a lejarat pontossagara.
    assert.ok(
      Math.abs(expiresInMs - MOBILE_SESSION_TTL_MS) < 5_000,
      `vart kb. ${MOBILE_SESSION_TTL_MS}ms, kaptam ${expiresInMs}ms`,
    );
    assert.equal(session.token?.startsWith(MOBILE_TOKEN_PREFIX), true);
  });

  it("ttlMsForToken derives the right length from the token's own prefix", () => {
    assert.equal(
      ttlMsForToken(`${MOBILE_TOKEN_PREFIX}anything`),
      MOBILE_SESSION_TTL_MS,
    );
    assert.equal(ttlMsForToken("plain-web-token"), SESSION_TTL_MS);
    assert.equal(ttlMsForToken("dev_something"), SESSION_TTL_MS);
  });

  it("loginWithPassword defaults to the web ttl (SESSION_TTL_MS) when the caller omits it", async () => {
    const resolver = {
      resolveByEmailAndPassword: async () => internalOwner,
      resolveById: async () => internalOwner,
    } as unknown as AuthUserResolver;
    const service = new AuthService(resolver, createFakeSessionRepository());
    const before = Date.now();
    const session = await service.loginWithPassword(
      internalOwner.email,
      "correct horse battery staple",
    );
    const expiresInMs = new Date(session.expiresAt).getTime() - before;
    assert.ok(
      Math.abs(expiresInMs - SESSION_TTL_MS) < 5_000,
      `vart kb. ${SESSION_TTL_MS}ms, kaptam ${expiresInMs}ms`,
    );
    // KONTROLL: a ket ertek nem egyezik, kulonben ez az allitas barmelyik
    // hosszra atmenne, es semmit nem bizonyitana.
    assert.notEqual(SESSION_TTL_MS, MOBILE_SESSION_TTL_MS);
  });

  it("propagates a bad-credentials rejection from the resolver without issuing a session", async () => {
    const sessions = createFakeSessionRepository();
    const resolver = {
      resolveByEmailAndPassword: async () => {
        throw new UnauthorizedException("Hibás e-mail cím vagy jelszó.");
      },
    } as unknown as AuthUserResolver;
    const service = new AuthService(resolver, sessions);
    await assert.rejects(
      service.loginWithPassword(internalOwner.email, "wrong"),
      UnauthorizedException,
    );
    // No session was ever written for the failed attempt.
    assert.equal(sessions.size, 0);
  });

  it("keeps development login disabled in production", async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    let resolverCalled = false;
    const resolver = {
      resolveDevelopmentIdentity: async () => {
        resolverCalled = true;
        return internalOwner;
      },
      resolveById: async () => internalOwner,
    } as unknown as AuthUserResolver;
    try {
      // A PROVIDER ITT SZANDEKOSAN NYITVA VAN. Enelkul a teszt akkor is zold
      // lenne, ha a `NODE_ENV` agat kivennenk a kodbol -- a masodik zar
      // ugyanis magatol megtagadna. Azt kell merni, amit a neve allit.
      await withDevelopmentAuthProvider(async () => {
        await assert.rejects(
          () =>
            new AuthService(
              resolver,
              createFakeSessionRepository(),
            ).loginWithDevelopmentUser(internalOwner.email),
          ForbiddenException,
        );
      });
      assert.equal(resolverCalled, false);
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
    }
  });

  /**
   * A MASODIK ZAR, AZON A BEMENETEN, AMIT AZ ELSO ATENGED.
   *
   * A `node-env.guard.ts` az ISMERETLEN erteket fogja meg; a `development`
   * ISMERT, tehat egy eles peldanyon beallitva az az orzo elengedi. Itt az
   * dol el, hogy ettol a bejelentkezes MEGIS nem mukodik.
   *
   * ES NEM A HIBAUZENETET MERI, HANEM AZT, HOGY NEM TORTENT SEMMI: nincs
   * munkamenet, es a resolver meg sem lett hivva -- ez utobbi azert szamit,
   * mert a `resolveDevelopmentIdentity` LETRE IS HOZNA a felhasznalot
   * `OWNER` szerepkorrel, ha eljutna odaig.
   */
  it("refuses the development login when NODE_ENV is development but no auth provider is set", async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    const previousProvider = process.env.AUTH_PROVIDER;
    process.env.NODE_ENV = "development";
    delete process.env.AUTH_PROVIDER;
    let resolverCalled = false;
    const resolver = {
      resolveDevelopmentIdentity: async () => {
        resolverCalled = true;
        return internalOwner;
      },
      resolveById: async () => internalOwner,
    } as unknown as AuthUserResolver;
    const sessions = createFakeSessionRepository();
    try {
      await assert.rejects(
        () =>
          new AuthService(resolver, sessions).loginWithDevelopmentUser(
            internalOwner.email,
          ),
        ForbiddenException,
      );
      assert.equal(resolverCalled, false);
      assert.equal(sessions.size, 0);
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
      if (previousProvider === undefined) delete process.env.AUTH_PROVIDER;
      else process.env.AUTH_PROVIDER = previousProvider;
    }
  });

  it("rejects an unknown or already-invalidated token with UnauthorizedException", async () => {
    const resolver = {} as unknown as AuthUserResolver;
    const service = new AuthService(resolver, createFakeSessionRepository());
    await assert.rejects(
      () => service.resolveToken("never-issued-token"),
      UnauthorizedException,
    );
  });

  it("rejects an expired session and does not resolve it against the user resolver", async () => {
    let resolveByIdCalled = false;
    const resolver = {
      resolveByEmailAndPassword: async () => internalOwner,
      resolveById: async () => {
        resolveByIdCalled = true;
        return internalOwner;
      },
    } as unknown as AuthUserResolver;
    const sessions = createFakeSessionRepository();
    const service = new AuthService(resolver, sessions);
    // TTL is baked into AuthService as a constant (8h); simulate expiry by
    // creating the session directly through the fake repository with a
    // negative TTL, exactly like SessionRepository.findActive would see an
    // already-expired row.
    const stored = await sessions.create(internalOwner.id, "expired-token", -1);
    void stored;
    await assert.rejects(
      () => service.resolveToken("expired-token"),
      UnauthorizedException,
    );
    assert.equal(resolveByIdCalled, false);
  });

  it("logout invalidates the session so a later resolveToken call rejects", async () => {
    const resolver = {
      resolveByEmailAndPassword: async () => internalOwner,
      resolveById: async () => internalOwner,
    } as unknown as AuthUserResolver;
    const service = new AuthService(resolver, createFakeSessionRepository());
    const session = await service.loginWithPassword(
      internalOwner.email,
      "correct horse battery staple",
    );
    await service.resolveToken(session.token!); // sanity check: valid before logout

    await service.logout(session.token!);

    await assert.rejects(
      () => service.resolveToken(session.token!),
      UnauthorizedException,
    );
  });
});

/**
 * A MACHINE ACCOUNT GETS NO SESSION (card 3e89d0b4). What turns this red: the `isMachineRole` check taken out of `issueSession` (the
 * login answers with a session) or out of `resolveToken` (a session made before the change still opens every route). The OWNER rows
 * are the positive control: the same fakes give a person a session, so the refusal is the role's, not a broken fake.
 */
describe("a gépi szerepű fiók nem kap munkamenetet", () => {
  const machine = (role: AuthenticatedUser["role"]): AuthenticatedUser => ({
    ...internalOwner,
    id: `machine-${role}`,
    email: `${role.toLowerCase()}@acropora.local`,
    role,
  });
  const resolverFor = (user: AuthenticatedUser) =>
    ({
      resolveByEmailAndPassword: async () => user,
      resolveById: async () => user,
    }) as unknown as AuthUserResolver;

  it("POZITÍV KONTROLL: a gépi szerepek listája nem üres", () => {
    assert.deepEqual([...MACHINE_ROLES].sort(), [
      "ASSET_IMPORT_AGENT",
      "ASSISTANT",
      "CONTENT_AGENT",
    ]);
  });

  for (const role of MACHINE_ROLES)
    for (const client of ["web", "mobile"] as const)
      it(`${role}, ${client}: a jelszavas belépés a rossz jelszó válaszát adja, munkamenet nélkül`, async () => {
        const sessions = createFakeSessionRepository();
        const service = new AuthService(resolverFor(machine(role)), sessions);
        await assert.rejects(
          () => service.loginWithPassword("x@acropora.local", "jo", client),
          (error: unknown) => {
            assert.ok(error instanceof UnauthorizedException);
            assert.equal(error.message, "Hibás e-mail cím vagy jelszó.");
            return true;
          },
        );
        assert.equal(sessions.size, 0);
      });

  it("POZITÍV KONTROLL: ugyanezzel a hamis réteggel egy ember munkamenetet kap", async () => {
    const sessions = createFakeSessionRepository();
    const service = new AuthService(resolverFor(internalOwner), sessions);
    const session = await service.loginWithPassword("o@acropora.local", "jo");
    assert.equal(sessions.size, 1);
    assert.equal(
      (await service.resolveToken(session.token!)).user.role,
      "OWNER",
    );
  });

  for (const role of MACHINE_ROLES)
    it(`${role}: a korábban kiadott munkamenete sem old fel`, async () => {
      const sessions = createFakeSessionRepository();
      const user = machine(role);
      await sessions.create(user.id, "regi-gepi-token", SESSION_TTL_MS);
      const service = new AuthService(resolverFor(user), sessions);
      await assert.rejects(
        () => service.resolveToken("regi-gepi-token"),
        UnauthorizedException,
      );
    });
});
