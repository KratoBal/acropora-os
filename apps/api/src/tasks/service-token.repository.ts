import { Injectable, Logger } from "@nestjs/common";
import { Repository, prisma, type ServiceToken } from "@acropora/database";

// Reused deliberately rather than reimplemented: service tokens and session
// tokens must be stored the same way (SHA-256 of the raw value, never the
// value itself), and a second hashing helper would be a second place to get
// that wrong.
import { hashSessionToken } from "../auth/session-token.util.js";

export interface ServiceTokenSummary {
  id: string;
  name: string;
  slug: string;
  /**
   * MELYIK FIÓK NEVÉBEN jár el. A listában is látszik, mert enélkül egy
   * kötetlen token semmiben nem különbözik egy kötöttől, és épp ez a különbség
   * dönti el, hogy a tartalom-bejárat átengedi-e.
   */
  userId: string | null;
  dailyLimit: number;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

/** `lastUsedAt` is written at most this often, not on every call. */
const LAST_USED_STEP_MS = 60_000;

@Injectable()
export class ServiceTokenRepository extends Repository {
  private readonly logger = new Logger(ServiceTokenRepository.name);

  constructor() {
    super(prisma);
  }

  /**
   * Resolves a raw bearer value to a live service token, or `null` if it is
   * unknown or revoked. Revoked tokens are indistinguishable from unknown
   * ones to the caller, so a leaked-then-revoked token yields no signal
   * that it was ever valid.
   *
   * A live token's use is recorded here, so every guard records it.
   */
  async findActive(rawToken: string): Promise<ServiceToken | null> {
    const token = await this.database.serviceToken.findUnique({
      where: { tokenHash: hashSessionToken(rawToken) },
    });
    if (!token || token.revokedAt) return null;
    await this.recordUse(token);
    return token;
  }

  /**
   * `lastUsedAt` is operational bookkeeping, not part of the answer: a failure
   * to record it must not turn a good call into an error for the caller.
   */
  private async recordUse(token: ServiceToken): Promise<void> {
    const now = Date.now();
    if (
      token.lastUsedAt &&
      now - token.lastUsedAt.getTime() < LAST_USED_STEP_MS
    )
      return;
    try {
      await this.database.serviceToken.update({
        where: { id: token.id },
        data: { lastUsedAt: new Date(now) },
      });
    } catch (error) {
      this.logger.warn(
        `Failed to record service token usage: ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
    }
  }

  /**
   * A `userEmail` KAPCSOLATTAL köti a tokent, nem a cím tárolásával.
   *
   * Ha nincs ilyen felhasználó, a Prisma `connect` P2025 hibával elhasal, és a
   * token LÉTRE SEM JÖN. Ez szándékos: a másik alak, vagyis felvenni a tokent
   * és a kötést csendben kihagyni, egy olyan hitelesítőt hagyna a rendszerben,
   * amiről a kiadó azt hiszi, hogy fiókhoz tartozik. A tartalom-őrző
   * elutasítaná, a kiadó pedig a hibát máshol keresné.
   *
   * One transaction with its audit row, as on the admin page (`service-token-admin.repository.ts`). Only the server's command calls this, so
   * the row has no user.
   */
  async create(input: {
    name: string;
    slug: string;
    rawToken: string;
    dailyLimit: number;
    userEmail?: string | null;
  }): Promise<ServiceTokenSummary> {
    const email = input.userEmail?.trim().toLowerCase();
    return this.database.$transaction(async (transaction) => {
      const token = await transaction.serviceToken.create({
        data: {
          name: input.name,
          slug: input.slug,
          tokenHash: hashSessionToken(input.rawToken),
          dailyLimit: input.dailyLimit,
          ...(email ? { user: { connect: { email } } } : {}),
        },
      });
      await transaction.auditLog.create({
        data: {
          action: "service_token.created",
          entityType: "ServiceToken",
          entityId: token.id,
          metadata: {
            slug: token.slug,
            name: token.name,
            boundUserId: token.userId,
            dailyLimit: token.dailyLimit,
          },
        },
      });
      return toSummary(token);
    });
  }

  async revoke(slug: string): Promise<ServiceTokenSummary | null> {
    const token = await this.database.serviceToken.findUnique({
      where: { slug },
    });
    if (!token) return null;
    if (token.revokedAt) return toSummary(token);
    return toSummary(
      await this.database.serviceToken.update({
        where: { slug },
        data: { revokedAt: new Date() },
      }),
    );
  }

  async list(): Promise<ServiceTokenSummary[]> {
    const tokens = await this.database.serviceToken.findMany({
      orderBy: [{ createdAt: "asc" }],
    });
    return tokens.map((token) => toSummary(token));
  }
}

/** Never exposes `tokenHash` - a listing has no legitimate use for it. */
export function toSummary(token: ServiceToken): ServiceTokenSummary {
  return {
    id: token.id,
    name: token.name,
    slug: token.slug,
    userId: token.userId,
    dailyLimit: token.dailyLimit,
    lastUsedAt: token.lastUsedAt?.toISOString() ?? null,
    revokedAt: token.revokedAt?.toISOString() ?? null,
    createdAt: token.createdAt.toISOString(),
  };
}
