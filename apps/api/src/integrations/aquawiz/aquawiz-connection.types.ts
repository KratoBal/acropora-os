import type {
  AquaWizConnectionUpdateInput,
  AquaWizConnectionView,
  AquaWizCredentialKeyState,
  AquaWizTargetAquarium,
} from "@acropora/types";
import { ServiceUnavailableException } from "@nestjs/common";

export const AQUAWIZ_CONNECTION_ID = "aquawiz";

export const AQUAWIZ_CONNECTION_ERROR_CODES = [
  "AQUAWIZ_CONNECTION_CONFIGURATION_MISSING",
  "AQUAWIZ_CONNECTION_NOT_CONFIGURED",
  "AQUAWIZ_CONNECTION_INPUT_INVALID",
  "AQUAWIZ_CONNECTION_AQUARIUM_NOT_FOUND",
  "AQUAWIZ_CONNECTION_CONCURRENT_UPDATE",
  "AQUAWIZ_CONNECTION_FAILED",
  "AQUAWIZ_CREDENTIAL_MASTER_KEY_NOT_CONFIGURED",
  "AQUAWIZ_CREDENTIAL_MASTER_KEY_INVALID",
  "AQUAWIZ_CREDENTIAL_KEY_VERSION_UNKNOWN",
  "AQUAWIZ_CREDENTIAL_ENVELOPE_INVALID",
  "AQUAWIZ_CREDENTIAL_DECRYPT_FAILED",
] as const;

export type AquaWizConnectionErrorCode =
  (typeof AQUAWIZ_CONNECTION_ERROR_CODES)[number];

const ERROR_CODE_SET = new Set<string>(AQUAWIZ_CONNECTION_ERROR_CODES);

export function isAquaWizConnectionErrorCode(
  value: unknown,
): value is AquaWizConnectionErrorCode {
  return typeof value === "string" && ERROR_CODE_SET.has(value);
}

/** Carries only a code: never the request body, the password or the stored bytes. */
export class AquaWizConnectionError extends ServiceUnavailableException {
  constructor(readonly code: AquaWizConnectionErrorCode) {
    super(code);
    this.name = "AquaWizConnectionError";
  }
}

export interface AquaWizCredentialEnvelope {
  encryptedCredentials: Buffer;
  encryptionIv: Buffer;
  authenticationTag: Buffer;
  keyVersion: string;
}

export interface AquaWizConnectionSettingRecord {
  id: string;
  username: string | null;
  serialNumber: string | null;
  aquariumId: string | null;
  encryptedCredentials: Uint8Array | null;
  encryptionIv: Uint8Array | null;
  authenticationTag: Uint8Array | null;
  keyVersion: string | null;
  credentialRevision: number;
  credentialUpdatedAt: Date | null;
  updatedAt: Date;
}

/** What a sync run needs, after the password was decrypted. Lives in memory only. */
export interface ResolvedAquaWizConnection {
  username: string;
  password: string;
  serialNumber: string;
  aquariumId: string;
}

/** The validated update: `password` is present only when a new one must be stored. */
export interface NormalizedAquaWizUpdate {
  username?: string;
  password?: string;
  serialNumber?: string;
  aquariumId?: string | null;
}

export type {
  AquaWizConnectionUpdateInput,
  AquaWizConnectionView,
  AquaWizCredentialKeyState,
  AquaWizTargetAquarium,
};
