import { randomUUID } from "node:crypto";

import { ForbiddenException, Injectable } from "@nestjs/common";
import { Prisma, Repository, prisma } from "@acropora/database";
import {
  accountAccessProblem,
  isPermission,
  LAST_OWNER_PROBLEM,
  partnerMembership,
  roleChangeProblem,
  type NotificationRoleValue,
  type ServiceCapabilityValue,
  type UserDetail,
  type UserListResponse,
  type UserRole,
} from "@acropora/types";

import { listOrderBy } from "../common/list-sort.js";
import { hashPassword } from "./password.util.js";
import { retryOnSerializationConflict } from "../common/transaction-retry.util.js";
import { revokeUserSessions } from "./session-revocation.js";
import { DEFAULT_SIGNING_CODE } from "../worksheets/worksheet-signing-code.js";
import { isAdminRole, userAuditMetadata } from "./user-audit.js";
import { USER_LIST_SORT } from "./user-list-sort.js";
import { recordPermissionChange } from "./user-permissions.repository.js";
import { toUserDetail, toUserSummary } from "./user-view.js";
import type {
  CreateUserDto,
  SetUserPasswordDto,
  UpdateUserDto,
  UserListQueryDto,
} from "./dto/user.dto.js";

const displayNameOf = (firstName: string, lastName: string) =>
  `${lastName} ${firstName}`.trim();

/** An account as the rules below look at it. */
type AccountRow = {
  role: UserRole;
  isActive: boolean;
  isServiceAccount: boolean;
};

const isActiveOwner = (row: AccountRow) =>
  row.role === "OWNER" && row.isActive && !row.isServiceAccount;

/**
 * THE RULES ARE ASKED INSIDE THE WRITING TRANSACTION, from the rows as they
 * stand then: both the person's role and the account's may have changed since
 * the page was opened. An unknown person has the least right there is.
 */
async function actorRoleOf(
  tx: Prisma.TransactionClient,
  actorId: string,
): Promise<UserRole> {
  const actor = await tx.user.findUnique({
    where: { id: actorId },
    select: { role: true },
  });
  return actor?.role ?? "VIEWER";
}

function refuse(problem: string | null): void {
  if (problem) throw new ForbiddenException(problem);
}

/**
 * ONE ACTIVE OWNER ALWAYS STAYS. Counted after the write, in the same
 * Serializable transaction, so two owners taking each other's role at the same
 * moment cannot both succeed. A machine account is not somebody who could sign
 * in and put it right, so it does not count.
 */
async function requireAnOwnerLeft(
  tx: Prisma.TransactionClient,
  before: AccountRow,
  after: AccountRow,
): Promise<void> {
  if (!isActiveOwner(before) || isActiveOwner(after)) return;
  const left = await tx.user.count({
    where: { role: "OWNER", isActive: true, isServiceAccount: false },
  });
  if (left === 0) refuse(LAST_OWNER_PROBLEM);
}

/**
 * A PARTNER'S ACCOUNT HAS NO PERSONAL PERMISSIONS (`permissionOverrideChangeProblem`
 * never gives it one). An account that becomes a partner's therefore leaves the
 * given ones behind, and they do not come back if it becomes a colleague's
 * again. What was taken away stays taken away.
 */
async function dropPartnerGrants(
  tx: Prisma.TransactionClient,
  user: {
    id: string;
    role: UserRole;
    customerId: string | null;
    supplierId: string | null;
  },
  actorId: string,
): Promise<void> {
  if (
    user.role !== "PARTNER_SERVICE" &&
    partnerMembership(user).kind === "internal"
  )
    return;
  const before = (
    await tx.userPermissionOverride.findMany({
      where: { userId: user.id },
      select: { permission: true, effect: true },
      orderBy: { permission: "asc" },
    })
  ).flatMap(({ permission, effect }) =>
    isPermission(permission) ? [{ permission, effect }] : [],
  );
  const { count } = await tx.userPermissionOverride.deleteMany({
    where: { userId: user.id, effect: "GRANT" },
  });
  if (count === 0) return;
  await recordPermissionChange(tx, {
    userId: user.id,
    actorId,
    before,
    after: before.filter(({ effect }) => effect !== "GRANT"),
    gained: [],
    lost: before
      .filter(({ effect }) => effect === "GRANT")
      .map(({ permission }) => permission),
  });
}

@Injectable()
export class UsersRepository extends Repository {
  constructor() {
    super(prisma);
  }

  async list(query: UserListQueryDto): Promise<UserListResponse> {
    const where: Prisma.UserWhereInput = {
      ...(query.status === "ALL"
        ? {}
        : { isActive: query.status === "ACTIVE" }),
      ...(query.role ? { role: query.role } : {}),
      ...(query.search
        ? {
            OR: [
              { displayName: { contains: query.search, mode: "insensitive" } },
              { firstName: { contains: query.search, mode: "insensitive" } },
              { lastName: { contains: query.search, mode: "insensitive" } },
              { email: { contains: query.search, mode: "insensitive" } },
            ],
          }
        : {}),
    };
    const [users, totalItems] = await Promise.all([
      prisma.user.findMany({
        where,
        orderBy: listOrderBy(USER_LIST_SORT, query.sort, query.direction),
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      prisma.user.count({ where }),
    ]);
    return {
      items: users.map((user) => toUserSummary(user)),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
        totalPages: Math.ceil(totalItems / query.pageSize),
      },
    };
  }

  /**
   * AZ ERTESITESI SZEREPEK EGY HELYROL JONNEK, MINDEN VALASZHOZ.
   *
   * Az elso valtozatban mind az ot hivasi hely URES tombot adott at -- a
   * fordito atengedte (a tipus stimmelt), es a kepernyon egy BEJELOLT
   * felhasznalo jelolonegyzete URESNEK latszott volna. Pont az a hiba, amit a
   * `user-view.ts` fejlece leir: a mezo kiesik, a fordito hallgat.
   *
   * A `tx` parameter azert all itt, mert a frissites TRANZAKCIOBAN olvassa
   * vissza: a tranzakcion kivuli kliens a MAR MEGIRT, de meg nem commitolt
   * sorokat nem latna, es a valasz a MENTES ELOTTI allapotot adna vissza.
   */
  private async szerepekOlvasasa(
    tx: Prisma.TransactionClient | typeof prisma,
    userId: string,
  ): Promise<NotificationRoleValue[]> {
    const sorok = await tx.userNotificationRole.findMany({
      where: { userId },
      select: { role: true },
      orderBy: { role: "asc" },
    });
    return sorok.map((sor) => sor.role as NotificationRoleValue);
  }

  /**
   * A PARJA, UGYANAZZAL AZ OKKAL ES UGYANAZZAL AZ ALAKKAL -- lasd a fenti
   * fejlecet. Kulon kapcsolotabla (`UserServiceCapability`), tehat kulon
   * olvaso, nem a `szerepekOlvasasa` bovitese.
   */
  private async kepessegekOlvasasa(
    tx: Prisma.TransactionClient | typeof prisma,
    userId: string,
  ): Promise<ServiceCapabilityValue[]> {
    const sorok = await tx.userServiceCapability.findMany({
      where: { userId },
      select: { capability: true },
      orderBy: { capability: "asc" },
    });
    return sorok.map((sor) => sor.capability as ServiceCapabilityValue);
  }

  async detail(id: string): Promise<UserDetail | null> {
    const user = await prisma.user.findUnique({ where: { id } });
    return user
      ? toUserDetail(
          user,
          await this.szerepekOlvasasa(prisma, id),
          await this.kepessegekOlvasasa(prisma, id),
        )
      : null;
  }

  async passwordHash(id: string): Promise<string | null> {
    const user = await prisma.user.findUnique({
      where: { id },
      select: { passwordHash: true },
    });
    return user?.passwordHash ?? null;
  }

  /**
   * `keepTokenHash` is the session the change was sent from; every OTHER
   * session of the account ends in the same transaction. Without it (no token
   * known) every session ends, the safe direction.
   */
  async changeOwnPassword(
    id: string,
    password: string,
    keepTokenHash?: string,
  ) {
    const passwordHash = await hashPassword(password);
    await this.changeOwnCredential(
      id,
      { passwordHash },
      "user.password-changed",
      ["password"],
      { keepTokenHash },
    );
  }

  async changeOwnSigningCode(id: string, signingCode: string) {
    const signatureCodeHash = await hashPassword(signingCode);
    await this.changeOwnCredential(
      id,
      { signatureCodeHash },
      "user.signing-code-changed",
      ["signatureCode"],
    );
  }

  private async changeOwnCredential(
    id: string,
    data: Prisma.UserUpdateInput,
    action: string,
    changedFields: string[],
    revokeOtherSessions?: { keepTokenHash?: string },
  ) {
    await prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id }, data });
      const revoked = revokeOtherSessions
        ? await revokeUserSessions(
            tx,
            id,
            new Date(),
            revokeOtherSessions.keepTokenHash,
          )
        : null;
      await this.event(tx, action, id, id, {});
      await tx.auditLog.create({
        data: {
          userId: id,
          action,
          entityType: "User",
          entityId: id,
          metadata: {
            changedFields,
            selfService: true,
            ...(revoked && {
              revokedSessions: revoked.user,
              revokedAssistantSessions: revoked.assistant,
              keptCurrentSession: Boolean(revokeOtherSessions?.keepTokenHash),
            }),
          } satisfies Prisma.JsonObject,
        },
      });
    });
  }

  create(input: CreateUserDto, actorId: string) {
    const firstName = input.firstName.trim();
    const lastName = input.lastName.trim();
    const email = input.email.trim().toLowerCase();
    return prisma.$transaction(
      async (tx) => {
        refuse(
          roleChangeProblem({
            actorRole: await actorRoleOf(tx, actorId),
            self: false,
            from: null,
            to: input.role,
          }),
        );
        const passwordHash = input.password
          ? await hashPassword(input.password)
          : null;
        const user = await tx.user.create({
          data: {
            email,
            firstName,
            lastName,
            displayName: displayNameOf(firstName, lastName),
            role: input.role,
            passwordHash,
            passwordUpdatedAt: passwordHash ? new Date() : null,
            /**
             * AZ ALAIROKOD A LETREHOZASKOR KERUL RA, MINDENKIRE.
             *
             * Balazs kerese: a felhasznalo a felvitelekor kap egy
             * alapertelmezett kodot. NEM szurunk arra, hogy vevohoz kotott-e:
             * egy fiokot KESOBB is hozza lehet kotni egy vevohoz, es a
             * "csak a vevo-oldaliaknak" szabaly epp azt a kesobbi esetet
             * hagyna kod nelkul -- ott derulne ki, az ugyfel elott allva.
             *
             * A MEGLEVO fiokokon `null` marad: azokra nem osztunk kodot
             * visszamenoleg, mert az egy alairo-kepesseget vinne ra
             * mindenkire, amit senki nem kert.
             */
            signatureCodeHash: await hashPassword(DEFAULT_SIGNING_CODE),
            /**
             * Absent and null both mean "our own colleague". The column is
             * nullable, so writing null is the same as leaving it out - the
             * spread keeps the create payload readable when it is absent.
             */
            ...(input.customerId ? { customerId: input.customerId } : {}),
          },
        });
        await this.event(tx, "user.created", user.id, actorId, {
          email,
          role: input.role,
          /**
           * THE SCOPE GOES INTO THE TRAIL, not just the name of the field.
           * `customerId` decides what this account can see, so an entry saying
           * only that it was set would not answer the one question an audit is
           * read for: set to WHICH customer.
           */
          customerId: input.customerId ?? null,
        });
        await tx.auditLog.create({
          data: {
            userId: actorId,
            action: "user.created",
            entityType: "User",
            entityId: user.id,
            metadata: {
              email,
              role: input.role,
              passwordSet: Boolean(passwordHash),
            } satisfies Prisma.JsonObject,
          },
        });
        return toUserDetail(
          user,
          await this.szerepekOlvasasa(tx, user.id),
          await this.kepessegekOlvasasa(tx, user.id),
        );
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  /**
   * LETEZIK-E EZ A VEVO.
   *
   * A SZOLGALTATASBAN allna a legkezenfekvobben, de a Prisma kliens ebben a
   * modulban CSAK itt all: egy szolgaltatas, ami kozvetlenul lekerdez, a sajat
   * tesztjeit is adatbazishoz kotne. Igy a dontes (mit mondunk a
   * felhasznalonak) merheto marad, a lekerdezes pedig ott van, ahol a tobbi.
   */
  async customerExists(id: string): Promise<boolean> {
    const customer = await prisma.customer.findUnique({
      where: { id },
      select: { id: true },
    });
    return customer !== null;
  }

  update(id: string, input: UpdateUserDto, actorId: string) {
    // two owners changing each other at once: one of them starts again and meets the other's change
    return retryOnSerializationConflict(() =>
      prisma.$transaction(
        async (tx) => {
          const existing = await tx.user.findUniqueOrThrow({ where: { id } });
          const firstName = input.firstName?.trim() ?? existing.firstName;
          const lastName = input.lastName?.trim() ?? existing.lastName;
          const email = input.email?.trim().toLowerCase();
          const actorRole = await actorRoleOf(tx, actorId);
          refuse(
            roleChangeProblem({
              actorRole,
              self: id === actorId,
              from: existing.role,
              to: input.role ?? existing.role,
            }),
          );
          if (
            (email && email !== existing.email) ||
            (input.isServiceAccount !== undefined &&
              input.isServiceAccount !== existing.isServiceAccount)
          )
            refuse(accountAccessProblem(actorRole, existing.role));
          const changed = await tx.user.updateMany({
            where: { id, updatedAt: new Date(input.expectedUpdatedAt) },
            data: {
              firstName,
              lastName,
              displayName: displayNameOf(firstName, lastName),
              // An empty string clears it, which is why this checks for
              // undefined rather than for truthiness.
              ...(input.nickname === undefined
                ? {}
                : { nickname: input.nickname.trim() || null }),
              ...(email ? { email } : {}),
              ...(input.role ? { role: input.role } : {}),
              /**
               * Absent leaves the tie alone; null cuts it. Same shape as the
               * nickname, different weight: cutting the tie makes the account
               * internal, and an internal account sees everything.
               */
              ...(input.customerId === undefined
                ? {}
                : { customerId: input.customerId || null }),
              // a gépi / flotta fiók jelölő: hiányzó mező nem nyúl hozzá (card b2e74712)
              ...(input.isServiceAccount === undefined
                ? {}
                : { isServiceAccount: input.isServiceAccount }),
            },
          });
          if (changed.count !== 1) throw new Error("STALE_UPDATE");

          /**
           * AZ ERTESITESI SZEREPEK -- TELJES CSERE, UGYANABBAN A TRANZAKCIOBAN.
           *
           * A HIANYZO MEZO NEM NYUL HOZZAJUK: egy nev- vagy szerep-javitas nem
           * szedheti le a jelolonegyzeteket. A tomb viszont a TELJES halmaz,
           * ugyanaz az alak, mint a delegaltaknal -- aki nincs rajta, lekerul,
           * es az ures tomb a kimondott „egyiket sem".
           *
           * EGY TRANZAKCIOBAN a felhasznalo sorával: ha a szerep-iras elhasalna,
           * a nev-valtozas sem marad ott. Ket kulon irassal a lap FELIG mentett
           * allapotot mutatna, es a kezelo nem tudna, melyik fele ment at.
           *
           * AZ OPTIMISTA ZAR A FENTI `updateMany`-ben all, es EZ A SOR IS ALATTA
           * van: a `changed.count !== 1` mar eldobta a kort, mielott ide erunk.
           */
          if (input.notificationRoles !== undefined) {
            await tx.userNotificationRole.deleteMany({ where: { userId: id } });
            if (input.notificationRoles.length > 0)
              await tx.userNotificationRole.createMany({
                data: input.notificationRoles.map((role) => ({
                  userId: id,
                  role,
                })),
                skipDuplicates: true,
              });
          }

          /**
           * A PARJA, UGYANAZZAL A SZABALLYAL -- lasd a fenti jegyzetet. Kulon
           * kapcsolotabla (`UserServiceCapability`), tehat kulon TELJES csere,
           * nem a fenti blokk bovitese.
           */
          if (input.serviceCapabilities !== undefined) {
            await tx.userServiceCapability.deleteMany({
              where: { userId: id },
            });
            if (input.serviceCapabilities.length > 0)
              await tx.userServiceCapability.createMany({
                data: input.serviceCapabilities.map((capability) => ({
                  userId: id,
                  capability,
                })),
                skipDuplicates: true,
              });
          }

          const user = await tx.user.findUniqueOrThrow({ where: { id } });
          await requireAnOwnerLeft(tx, existing, user);
          await dropPartnerGrants(tx, user, actorId);
          /**
           * A NAPLO ALAKJA A `user-audit.ts`-BEN DOL EL, mert ott MERHETO: ez a
           * fajl a Prisma klienst importalja, tehat barmi, ami itt all, csak elo
           * adatbazissal probalhato ki.
           */
          const metadata = userAuditMetadata({
            fields: input as unknown as Record<string, unknown>,
            before: existing,
            after: user,
          });
          await this.event(tx, "user.updated", id, actorId, metadata);
          await tx.auditLog.create({
            data: {
              userId: actorId,
              action: "user.updated",
              entityType: "User",
              entityId: id,
              metadata: metadata satisfies Prisma.JsonObject,
            },
          });
          return toUserDetail(
            user,
            await this.szerepekOlvasasa(tx, user.id),
            await this.kepessegekOlvasasa(tx, user.id),
          );
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
  }

  setPassword(id: string, input: SetUserPasswordDto, actorId: string) {
    // a Serializable transaction can lose to a concurrent write of the same
    // row (the target's sliding session expiry, now that the sessions are
    // written here too): P2034, so retry the WHOLE transaction (barracuda, #3258)
    return retryOnSerializationConflict(() =>
      prisma.$transaction(
        async (tx) => {
          const existing = await tx.user.findUniqueOrThrow({ where: { id } });
          refuse(
            accountAccessProblem(await actorRoleOf(tx, actorId), existing.role),
          );
          const passwordHash = await hashPassword(input.password);
          const user = await tx.user.update({
            where: { id },
            data: { passwordHash, passwordUpdatedAt: new Date() },
          });
          // the old password's sessions end in the same transaction (B31)
          const revoked = await revokeUserSessions(tx, id);
          await this.event(tx, "user.password-changed", id, actorId, {});
          await tx.auditLog.create({
            data: {
              userId: actorId,
              action: "user.password-changed",
              entityType: "User",
              entityId: id,
              metadata: {
                changedFields: ["password"],
                targetUserId: id,
                revokedSessions: revoked.user,
                revokedAssistantSessions: revoked.assistant,
              } satisfies Prisma.JsonObject,
            },
          });
          return toUserDetail(
            user,
            await this.szerepekOlvasasa(tx, user.id),
            await this.kepessegekOlvasasa(tx, user.id),
          );
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
  }

  setActive(id: string, isActive: boolean, actorId: string) {
    // a Serializable transaction can lose to a concurrent write of the same
    // row (the target's sliding session expiry, now that the sessions are
    // written here too): P2034, so retry the WHOLE transaction (barracuda, #3258)
    return retryOnSerializationConflict(() =>
      prisma.$transaction(
        async (tx) => {
          const existing = await tx.user.findUniqueOrThrow({ where: { id } });
          refuse(
            accountAccessProblem(await actorRoleOf(tx, actorId), existing.role),
          );
          const user = await tx.user.update({
            where: { id },
            data: { isActive },
          });
          await requireAnOwnerLeft(tx, existing, user);
          // a deactivated account's sessions end now, in the same transaction:
          // without it, reactivating the account would bring its old sessions
          // back (the per-request `isActive` check only hides them meanwhile)
          const revoked = isActive ? null : await revokeUserSessions(tx, id);
          const eventType = isActive ? "user.activated" : "user.deactivated";
          await this.event(tx, eventType, id, actorId, { email: user.email });
          await tx.auditLog.create({
            data: {
              userId: actorId,
              action: eventType,
              entityType: "User",
              entityId: id,
              metadata: {
                email: user.email,
                ...(!isActive &&
                  isAdminRole(user.role) && { adminEmail: user.email }),
                ...(revoked && {
                  revokedSessions: revoked.user,
                  revokedAssistantSessions: revoked.assistant,
                }),
              } satisfies Prisma.JsonObject,
            },
          });
          return toUserDetail(
            user,
            await this.szerepekOlvasasa(tx, user.id),
            await this.kepessegekOlvasasa(tx, user.id),
          );
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
  }

  private event(
    tx: Prisma.TransactionClient,
    eventType: string,
    aggregateId: string,
    actorUserId: string,
    payload: Prisma.JsonObject,
  ) {
    return tx.domainEvent.create({
      data: {
        id: randomUUID(),
        eventType,
        aggregateType: "User",
        aggregateId,
        actorUserId,
        payload,
        occurredAt: new Date(),
        schemaVersion: 1,
      },
    });
  }
}
