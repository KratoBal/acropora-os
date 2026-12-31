import { Injectable } from "@nestjs/common";
import { Prisma, prisma } from "@acropora/database";

import { aquariumVisibilityWhere } from "../../aquariums/aquarium-visibility.js";
import {
  AQUAWIZ_CONNECTION_ID,
  AquaWizConnectionError,
  type AquaWizConnectionSettingRecord,
  type AquaWizTargetAquarium,
  type AquaWizCredentialEnvelope,
  type NormalizedAquaWizUpdate,
} from "./aquawiz-connection.types.js";

// A sanity ceiling, far above the number of internal aquariums the shop keeps: a picker is not a report.
const TARGET_AQUARIUM_LIMIT = 1000;

const SERIALIZABLE = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
};

@Injectable()
export class AquaWizConnectionRepository {
  /**
   * The aquariums the import may be pointed at: the SAME set the save accepts (the WRITE branch of `aquariumVisibilityWhere`, internal
   * scope: no ReefClub owner), active ones only, id, number and name and nothing else.
   *
   * ITS OWN QUERY, NOT THE GENERAL AQUARIUM LIST (barracuda, review of the page): that list logs a "colleague read it" event for every
   * shared ReefClub aquarium on the page it returns, so a picker built on it would write false read entries into customers' sharing logs
   * for rows the picker never shows. This query cannot return a ReefClub row, so there is nothing to log.
   */
  async targetAquariums(): Promise<AquaWizTargetAquarium[]> {
    return prisma.aquarium.findMany({
      where: {
        AND: [
          aquariumVisibilityWhere({
            scope: { kind: "internal" },
            unitIds: [],
            mode: "WRITE",
          }),
          { isActive: true },
        ],
      },
      select: { id: true, aquariumNumber: true, name: true },
      orderBy: { aquariumNumber: "asc" },
      take: TARGET_AQUARIUM_LIMIT,
    });
  }

  async getSetting(): Promise<AquaWizConnectionSettingRecord | null> {
    return prisma.aquaWizConnectionSetting.findUnique({
      where: { id: AQUAWIZ_CONNECTION_ID },
    });
  }

  /**
   * Applies the fields of one update and, when a new password came with it, its envelope under the revision the caller encrypted for.
   * The revision is checked inside the serializable transaction: a second admin who saved in between makes this one fail instead of
   * leaving an envelope whose additional authenticated data names a revision that is not the stored one.
   */
  async update(input: {
    fields: Omit<NormalizedAquaWizUpdate, "password">;
    credential: {
      envelope: AquaWizCredentialEnvelope;
      revision: number;
    } | null;
    actorUserId: string;
    now: Date;
  }): Promise<AquaWizConnectionSettingRecord> {
    return prisma.$transaction(async (transaction) => {
      const previous = await transaction.aquaWizConnectionSetting.findUnique({
        where: { id: AQUAWIZ_CONNECTION_ID },
      });
      if (!previous)
        throw new AquaWizConnectionError(
          "AQUAWIZ_CONNECTION_CONFIGURATION_MISSING",
        );
      if (input.fields.aquariumId) {
        // The target is an INTERNAL aquarium the colleague may write to: a private ReefClub aquarium (an owner account) is not one, so the
        // owner's home readings cannot land in a customer's tank by a wrong choice (barracuda, #3432).
        const aquarium = await transaction.aquarium.findFirst({
          where: {
            AND: [
              { id: input.fields.aquariumId },
              aquariumVisibilityWhere({
                scope: { kind: "internal" },
                unitIds: [],
                mode: "WRITE",
              }),
            ],
          },
          select: { id: true },
        });
        if (!aquarium)
          throw new AquaWizConnectionError(
            "AQUAWIZ_CONNECTION_AQUARIUM_NOT_FOUND",
          );
      }
      const updateData: Prisma.AquaWizConnectionSettingUncheckedUpdateInput = {
        ...input.fields,
      };
      const changedFields: string[] = Object.keys(input.fields);
      if (input.credential) {
        if (previous.credentialRevision + 1 !== input.credential.revision)
          throw new AquaWizConnectionError(
            "AQUAWIZ_CONNECTION_CONCURRENT_UPDATE",
          );
        updateData.encryptedCredentials = Uint8Array.from(
          input.credential.envelope.encryptedCredentials,
        );
        updateData.encryptionIv = Uint8Array.from(
          input.credential.envelope.encryptionIv,
        );
        updateData.authenticationTag = Uint8Array.from(
          input.credential.envelope.authenticationTag,
        );
        updateData.keyVersion = input.credential.envelope.keyVersion;
        updateData.credentialRevision = input.credential.revision;
        updateData.credentialUpdatedAt = input.now;
        updateData.credentialUpdatedByUserId = input.actorUserId;
        changedFields.push("password");
      }
      const setting = await transaction.aquaWizConnectionSetting.update({
        where: { id: AQUAWIZ_CONNECTION_ID },
        data: updateData,
      });
      await transaction.auditLog.create({
        data: {
          userId: input.actorUserId,
          action: "aquawiz.connection.updated",
          entityType: "AquaWizConnectionSetting",
          entityId: AQUAWIZ_CONNECTION_ID,
          // Field NAMES only: never the username, the serial number or anything of the password.
          metadata: {
            changedFields,
            credentialRevision: setting.credentialRevision,
          } satisfies Prisma.JsonObject,
        },
      });
      return setting;
    }, SERIALIZABLE);
  }

  async clearPassword(
    actorUserId: string,
    now: Date,
  ): Promise<AquaWizConnectionSettingRecord> {
    return prisma.$transaction(async (transaction) => {
      const previous = await transaction.aquaWizConnectionSetting.findUnique({
        where: { id: AQUAWIZ_CONNECTION_ID },
      });
      if (!previous)
        throw new AquaWizConnectionError(
          "AQUAWIZ_CONNECTION_CONFIGURATION_MISSING",
        );
      const revision = previous.credentialRevision + 1;
      const setting = await transaction.aquaWizConnectionSetting.update({
        where: { id: AQUAWIZ_CONNECTION_ID },
        data: {
          encryptedCredentials: null,
          encryptionIv: null,
          authenticationTag: null,
          keyVersion: null,
          credentialRevision: revision,
          credentialUpdatedAt: now,
          credentialUpdatedByUserId: actorUserId,
        },
      });
      await transaction.auditLog.create({
        data: {
          userId: actorUserId,
          action: "aquawiz.connection.password-cleared",
          entityType: "AquaWizConnectionSetting",
          entityId: AQUAWIZ_CONNECTION_ID,
          metadata: {
            changedFields: ["password"],
            credentialRevision: revision,
          } satisfies Prisma.JsonObject,
        },
      });
      return setting;
    }, SERIALIZABLE);
  }
}
