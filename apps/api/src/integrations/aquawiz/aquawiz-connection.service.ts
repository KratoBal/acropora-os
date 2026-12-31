import { HttpException, HttpStatus, Injectable } from "@nestjs/common";

import { AquaWizConnectionRepository } from "./aquawiz-connection.repository.js";
import { normalizeAquaWizUpdate } from "./aquawiz-connection.input.js";
import {
  AquaWizConnectionError,
  isAquaWizConnectionErrorCode,
  type AquaWizConnectionErrorCode,
  type AquaWizConnectionSettingRecord,
  type AquaWizConnectionView,
  type AquaWizCredentialKeyState,
  type AquaWizTargetAquarium,
  type ResolvedAquaWizConnection,
} from "./aquawiz-connection.types.js";
import { AquaWizCredentialCryptoService } from "./aquawiz-credential-crypto.service.js";

function errorCode(error: unknown): AquaWizConnectionErrorCode {
  if (error instanceof AquaWizConnectionError) return error.code;
  // A failed serializable transaction (two admins saving at once) is a conflict, not an unknown failure.
  if (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "P2034"
  )
    return "AQUAWIZ_CONNECTION_CONCURRENT_UPDATE";
  if (error instanceof HttpException) {
    const response = error.getResponse();
    if (typeof response === "string" && isAquaWizConnectionErrorCode(response))
      return response;
  }
  // Anything else (a database error can quote values) is reduced to one code: the message never leaves the service.
  return "AQUAWIZ_CONNECTION_FAILED";
}

function httpStatus(code: AquaWizConnectionErrorCode): HttpStatus {
  if (code === "AQUAWIZ_CONNECTION_INPUT_INVALID")
    return HttpStatus.BAD_REQUEST;
  if (code === "AQUAWIZ_CONNECTION_AQUARIUM_NOT_FOUND")
    return HttpStatus.UNPROCESSABLE_ENTITY;
  if (
    code === "AQUAWIZ_CONNECTION_NOT_CONFIGURED" ||
    code === "AQUAWIZ_CONNECTION_CONCURRENT_UPDATE"
  )
    return HttpStatus.CONFLICT;
  if (code === "AQUAWIZ_CONNECTION_FAILED")
    return HttpStatus.INTERNAL_SERVER_ERROR;
  return HttpStatus.SERVICE_UNAVAILABLE;
}

function safeException(error: unknown): HttpException {
  const code = errorCode(error);
  return new HttpException(code, httpStatus(code));
}

@Injectable()
export class AquaWizConnectionService {
  constructor(
    private readonly repository: AquaWizConnectionRepository,
    private readonly crypto: AquaWizCredentialCryptoService,
  ) {}

  async get(): Promise<AquaWizConnectionView> {
    try {
      return this.view(await this.requireSetting());
    } catch (error) {
      throw safeException(error);
    }
  }

  /**
   * A partial update: absent keys stay, an absent or empty password keeps the stored one. The response is the view, which has no
   * password in it, so the new password is not echoed either.
   */
  async update(
    body: unknown,
    actorUserId: string,
    now = new Date(),
  ): Promise<AquaWizConnectionView> {
    try {
      const { password, ...fields } = normalizeAquaWizUpdate(body);
      const current = await this.requireSetting();
      if (password === undefined && Object.keys(fields).length === 0)
        return this.view(current);
      let credential: Parameters<
        AquaWizConnectionRepository["update"]
      >[0]["credential"] = null;
      if (password !== undefined) {
        this.crypto.validateActiveKey();
        const revision = current.credentialRevision + 1;
        credential = {
          envelope: this.crypto.encrypt(password, revision),
          revision,
        };
      }
      return this.view(
        await this.repository.update({
          fields,
          credential,
          actorUserId,
          now,
        }),
      );
    } catch (error) {
      throw safeException(error);
    }
  }

  async targetAquariums(): Promise<AquaWizTargetAquarium[]> {
    try {
      return await this.repository.targetAquariums();
    } catch (error) {
      throw safeException(error);
    }
  }

  async clearPassword(
    actorUserId: string,
    now = new Date(),
  ): Promise<AquaWizConnectionView> {
    try {
      return this.view(await this.repository.clearPassword(actorUserId, now));
    } catch (error) {
      throw safeException(error);
    }
  }

  /**
   * The decrypted connection for a sync run, in memory only. Every part must be set: a half-configured connection is "not configured",
   * not a partial login attempt at the manufacturer.
   */
  async resolve(): Promise<ResolvedAquaWizConnection> {
    try {
      const setting = await this.requireSetting();
      if (
        !setting.username ||
        !setting.serialNumber ||
        !setting.aquariumId ||
        !hasEnvelope(setting)
      )
        throw new AquaWizConnectionError("AQUAWIZ_CONNECTION_NOT_CONFIGURED");
      const password = this.crypto.decrypt(
        {
          encryptedCredentials: Buffer.from(setting.encryptedCredentials!),
          encryptionIv: Buffer.from(setting.encryptionIv!),
          authenticationTag: Buffer.from(setting.authenticationTag!),
          keyVersion: setting.keyVersion!,
        },
        setting.credentialRevision,
      );
      return {
        username: setting.username,
        password,
        serialNumber: setting.serialNumber,
        aquariumId: setting.aquariumId,
      };
    } catch (error) {
      throw safeException(error);
    }
  }

  /** The stored setting as the page reads it, with the state of the server's key (read at every call: the environment is the source). */
  private view(setting: AquaWizConnectionSettingRecord): AquaWizConnectionView {
    return { ...view(setting), credentialKey: this.credentialKey() };
  }

  private credentialKey(): AquaWizCredentialKeyState {
    try {
      this.crypto.validateActiveKey();
      return "CONFIGURED";
    } catch (error) {
      if (
        error instanceof AquaWizConnectionError &&
        error.code === "AQUAWIZ_CREDENTIAL_MASTER_KEY_NOT_CONFIGURED"
      )
        return "NOT_CONFIGURED";
      if (
        error instanceof AquaWizConnectionError &&
        (error.code === "AQUAWIZ_CREDENTIAL_MASTER_KEY_INVALID" ||
          error.code === "AQUAWIZ_CREDENTIAL_KEY_VERSION_UNKNOWN")
      )
        return "INVALID";
      throw error;
    }
  }

  private async requireSetting(): Promise<AquaWizConnectionSettingRecord> {
    const setting = await this.repository.getSetting();
    if (!setting)
      throw new AquaWizConnectionError(
        "AQUAWIZ_CONNECTION_CONFIGURATION_MISSING",
      );
    return setting;
  }
}

function hasEnvelope(setting: AquaWizConnectionSettingRecord): boolean {
  return Boolean(
    setting.encryptedCredentials &&
    setting.encryptionIv &&
    setting.authenticationTag &&
    setting.keyVersion,
  );
}

export function view(
  setting: AquaWizConnectionSettingRecord,
): Omit<AquaWizConnectionView, "credentialKey"> {
  const passwordSet = hasEnvelope(setting);
  const touched = Boolean(
    setting.username ||
    setting.serialNumber ||
    setting.aquariumId ||
    passwordSet ||
    setting.credentialUpdatedAt,
  );
  return {
    username: setting.username,
    serialNumber: setting.serialNumber,
    aquariumId: setting.aquariumId,
    passwordSet,
    modifiedAt: touched ? setting.updatedAt.toISOString() : null,
  };
}
